"""Watches Josh from his own server and reports to the owner's Telegram through the website
(functions/_lib/alerts.js). Runs as the systemd service "josh-watch", separate from Josh, so it
still reports when he crashes. If the website itself is down, it phones the owner instead.

Every 2 minutes: Josh running and on the phone line, website up, new errors in Josh's log and
Twilio's error log. Once an hour: a tiny real request to each AI account (that's the only way to
notice a balance ran out) and the Twilio balance.
"""

import json
import os
import subprocess
import time
from datetime import datetime, timezone
from urllib.parse import parse_qs
from zoneinfo import ZoneInfo

import httpx

E = os.environ
SITE = "https://gidgarage.com"
LOW_BALANCE = 5.0
AZ = ZoneInfo("America/Phoenix")
http = httpx.Client(timeout=15)
twilio = (E.get("TWILIO_ACCOUNT_SID", ""), E.get("TWILIO_AUTH_TOKEN", ""))


def bad(name, code, detail):
    return {"name": name, "ok": False, "code": str(code), "detail": str(detail)[:300]}


def probe(name, method, url, **kw):
    """One real request, tried twice so a blip isn't reported as an outage."""
    result = None
    for attempt in range(2):
        if attempt:
            time.sleep(3)
        try:
            r = http.request(method, url, **kw)
            if r.status_code < 400:
                return {"name": name, "ok": True}
            try:
                body = r.json()
                body = body[0] if isinstance(body, list) else body
                err = body.get("error", body.get("err_msg") or body.get("message") or r.text)
                detail = err.get("message", err) if isinstance(err, dict) else err
            except Exception:
                detail = r.text
            result = bad(name, r.status_code, detail)
        except httpx.TimeoutException:
            result = bad(name, "TIMEOUT", "No answer in 15 seconds")
        except httpx.HTTPError as exc:
            result = bad(name, "NO ANSWER", f"{type(exc).__name__} {exc}")
    return result


def quick():
    active = subprocess.run(["systemctl", "is-active", "josh"], capture_output=True, text=True).stdout.strip()
    checks = [probe("site", "GET", SITE)]
    if active == "deactivating":  # an update waiting for a call to finish
        return checks + [{"name": "josh-line", "ok": True}]
    if active != "active":
        # Restarts take a few seconds; only report it if he isn't back.
        time.sleep(30)
        active = subprocess.run(["systemctl", "is-active", "josh"], capture_output=True, text=True).stdout.strip()
    if active != "active":
        return checks + [bad("josh-line", active.upper() or "STOPPED", "Josh isn't running on his server")]
    # His own health page: an error here means he lost the connection to the phone service.
    return checks + [probe("josh-line", "GET", "http://127.0.0.1:8081/")]


def hourly():
    say = [{"role": "user", "content": "hi"}]
    checks = [
        probe("brain", "POST", "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent",
              headers={"x-goog-api-key": E.get("GOOGLE_API_KEY", "")},
              json={"contents": [{"parts": [{"text": "hi"}]}], "generationConfig": {"maxOutputTokens": 1}}),
        probe("brain-backup", "POST", "https://api.x.ai/v1/chat/completions", headers={"Authorization": f"Bearer {E.get('XAI_API_KEY', '')}"},
              json={"model": "grok-4.20-0309-non-reasoning", "max_tokens": 1, "messages": say}),
        probe("hearing", "POST", "https://api.deepgram.com/v1/speak?model=aura-2-neptune-en", headers={"Authorization": f"Token {E.get('DEEPGRAM_API_KEY', '')}"},
              json={"text": "hi"}),
    ]
    url = f"https://api.twilio.com/2010-04-01/Accounts/{twilio[0]}/Balance.json"
    t = probe("twilio", "GET", url, auth=twilio)
    if t["ok"]:
        try:
            left = float(http.get(url, auth=twilio).json()["balance"])
            if left < LOW_BALANCE:
                t = bad("twilio", "LOW BALANCE", f"${left:.2f} left. Add money at twilio.com")
        except (httpx.HTTPError, KeyError, ValueError):
            pass
    return checks + [t]


# Said by the LiveKit library at the end of every normal call.
HARMLESS = ("data channel",)
# One of his AI services failed and a backup took over, or none is left.
SWITCHED = ("switching to", "are unavailable")


def log_problem(line):
    """One line of Josh's log -> a problem, or None. His own lines start with GID_PHONE, the library's are JSON."""
    if line.startswith("GID_PHONE +"):  # what was said on a call
        return None
    if line.startswith("GID_PHONE"):
        return {"where": "josh-log", "detail": line[10:]} if any(w in line for w in (" failed:", "could not", "unavailable:", "no outbound trunk")) else None
    if line.startswith("Traceback"):
        return {"where": "josh-log", "code": "CRASH", "detail": "Josh's program crashed and restarted"}
    try:
        d = json.loads(line)
    except ValueError:
        return None
    if not isinstance(d, dict):
        return None
    msg = str(d.get("message", ""))
    if any(h in msg for h in HARMLESS) or not (d.get("level") in ("ERROR", "CRITICAL") or any(s in msg for s in SWITCHED)):
        return None
    lines = [x.strip() for x in (msg + "\n" + str(d.get("exc_info", ""))).splitlines() if x.strip()]
    last = lines[-1] if len(lines) > 1 else ""
    code = next((w.split("status_code=")[1].split(",")[0].strip(" )") for w in lines if "status_code=" in w), "")
    return {"where": "josh-log", "code": code, "detail": f"{lines[0] if lines else 'error'} {d.get('llm') or d.get('tts') or d.get('stt') or ''} {last}"}


def log_events(since):
    out = subprocess.run(["journalctl", "-u", "josh", "--since", f"@{int(since)}", "--no-pager", "-o", "cat"], capture_output=True, text=True).stdout
    found = {}
    for line in out.splitlines():
        p = log_problem(line)
        if p:
            found.setdefault(p["detail"][:80], p)
    return list(found.values())


def twilio_events(since):
    start = (datetime.fromtimestamp(since, timezone.utc)).strftime("%Y-%m-%dT%H:%M:%SZ")
    try:
        rows = http.get("https://monitor.twilio.com/v1/Alerts", params={"StartDate": start, "PageSize": 5}, auth=twilio).json().get("alerts", [])
    except (httpx.HTTPError, ValueError):
        return []
    return [{"where": "twilio", "code": a.get("error_code"), "detail": (parse_qs(a.get("alert_text") or "").get("Msg") or [a.get("alert_text") or ""])[0]} for a in rows]


def phone_owner(reason):
    """Telegram goes through the website, so when that's down this is the only way to reach him."""
    http.post(f"https://api.twilio.com/2010-04-01/Accounts/{twilio[0]}/Calls.json", auth=twilio, data={
        "From": E["TWILIO_NUMBER"], "To": E["OWNER_TRANSFER_NUMBER"],
        "Twiml": f"<Response><Pause length='1'/><Say>This is your Get It Done Garage system. Your website is not responding. {reason}. I could not send this on Telegram.</Say><Pause length='1'/><Say>Again, your website is not responding. {reason}.</Say></Response>",
    }).raise_for_status()


def main():
    last_hourly, hourly_checks, events = 0.0, [], []
    since, failed_since, phoned = time.time(), None, 0.0
    while True:
        now = time.time()
        try:
            checks = quick()
            if now - last_hourly > 3600:
                hourly_checks, last_hourly = hourly(), now
            events = (events + log_events(since) + twilio_events(since))[-10:]
            since = now
            r = http.post(f"{SITE}/hooks/receptionist", headers={"X-GID-Receptionist": E["RECEPTIONIST_SECRET"]},
                          json={"action": "heartbeat", "args": {"checks": checks + hourly_checks, "events": events[:5]}})
            if r.status_code != 200:
                raise RuntimeError(f"Error {r.status_code}")
            events, failed_since = events[5:], None
            print("ok", *(f"{c['name']}:{c['code']}" for c in checks + hourly_checks if not c["ok"]), flush=True)
        except Exception as exc:
            failed_since = failed_since or now
            reason = str(exc) if isinstance(exc, RuntimeError) else "No answer"
            print("could not report:", type(exc).__name__, exc, flush=True)
            # Ten minutes down, in daytime, at most one call every 6 hours.
            if now - failed_since > 600 and 7 <= datetime.now(AZ).hour < 22 and now - phoned > 6 * 3600:
                try:
                    phone_owner(reason)
                    phoned = now
                except Exception as exc2:
                    print("could not phone him:", type(exc2).__name__, flush=True)
        time.sleep(120)


if __name__ == "__main__":
    main()
