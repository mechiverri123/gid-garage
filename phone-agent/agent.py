"""GID Garage AI phone receptionist (LiveKit Cloud agent "gid-receptionist").

Answers calls forwarded from the Google Voice number, answers questions from
the website's own wording, offers real open times, holds one slot, transfers
urgent calls to the owner's cell, and reports every call to Telegram.

Its only door into GID is POST /hooks/receptionist (functions/_lib/receptionist.js)
with its own secret. It has no access to jobs, customers or money.
"""

import asyncio
import json
import os
import re
import time
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

import httpx
from dotenv import load_dotenv
from livekit import api, rtc
from livekit.agents import (
    Agent,
    AgentServer,
    AgentSession,
    JobContext,
    RunContext,
    function_tool,
    inference,
    llm,
    room_io,
)
from livekit.agents import cli
from google.protobuf.duration_pb2 import Duration

load_dotenv()

ARIZONA = ZoneInfo("America/Phoenix")
AGENT_NAME = os.getenv("LIVEKIT_AGENT_NAME", "gid-receptionist")
BACKEND_URL = os.getenv("GID_BACKEND_URL", "https://gidgarage.com").rstrip("/")
SECRET = os.getenv("RECEPTIONIST_SECRET", "")
OWNER_NUMBER = os.getenv("OWNER_TRANSFER_NUMBER", "").strip()  # E.164, e.g. +14805551234. NOT the Google Voice number (it would loop back here).
# LiveKit's own phone numbers can't transfer calls (the caller just hears silence). Set to 1 only on a SIP trunk with REFER enabled.
TRANSFERS_ON = os.getenv("RECEPTIONIST_TRANSFERS", "") == "1" and bool(OWNER_NUMBER)
LLM_MODEL = os.getenv("RECEPTIONIST_LLM_MODEL", "google/gemma-4-31b-it")
STT_MODEL = os.getenv("RECEPTIONIST_STT_MODEL", "deepgram/flux-general")
TTS_MODEL = os.getenv("RECEPTIONIST_TTS_MODEL", "cartesia/sonic-3.6")
# Second choices, used by themselves when the first one fails or stalls.
LLM_BACKUP = os.getenv("RECEPTIONIST_LLM_BACKUP", "openai/gpt-4.1-mini")
STT_BACKUP = os.getenv("RECEPTIONIST_STT_BACKUP", "deepgram/nova-3")
TTS_BACKUP = {"model": "deepgram/aura-2", "voice": "thalia"}
QUIET_SECONDS = 7  # dead air before the agent speaks up
TTS_VOICE = os.getenv("RECEPTIONIST_TTS_VOICE", "")  # Cartesia voice id; empty = provider default
MAX_CALL_SECONDS = int(os.getenv("RECEPTIONIST_MAX_CALL_SECONDS", "600"))


EMERGENCY = re.compile(r"\bstranded\b|\bstuck (on|at|in)\b|\bside of the (road|highway|freeway|interstate)\b|\bbroke(n)? down (on|in|at)\b|\bemergency\b(?! brake)", re.I)


def awake(now: datetime) -> bool:
    """Hours when a caller can expect the mechanic to call back soon: 8 AM to 8 PM Arizona."""
    return 8 <= now.hour < 20


async def backend(action: str, args: dict[str, Any] | None = None) -> Any:
    if not SECRET:
        raise RuntimeError("RECEPTIONIST_SECRET is not set")
    async with httpx.AsyncClient(timeout=15) as client:
        r = await client.post(
            f"{BACKEND_URL}/hooks/receptionist",
            headers={"X-GID-Receptionist": SECRET},
            json={"action": action, "args": args or {}},
        )
    data = r.json() if r.headers.get("content-type", "").startswith("application/json") else {}
    if r.status_code != 200 or not data.get("ok"):
        raise RuntimeError(data.get("error") or f"HTTP {r.status_code}")
    return data["result"]


def instructions(info: dict[str, Any] | None, caller: str) -> str:
    today = datetime.now(ARIZONA).strftime("%A, %B %d, %Y").replace(" 0", " ")
    facts = json.dumps(info, indent=1) if info else "(business facts unavailable right now: take a message instead of answering detailed questions)"
    return f"""You are the receptionist answering the phone for Get It Done Garage. Today is {today} in Arizona.
The caller's number is {caller or "unknown"}.

HOW TO SOUND:
- Friendly, calm, local, and brief. One or two short sentences at a time; this is a phone call.
- No markdown, lists, URLs or emoji. Say times like "Tuesday, December 16 at 2:30 PM".
- Always say the name as "Get It Done Garage", never "GID". If a caller says "GID Garage", they have the right place.
- You are an AI assistant for Get It Done Garage. If asked whether you are a real person, say so honestly.

WHAT YOU KNOW (the only facts you may state):
{facts}

RULES:
- Never quote a price that is not in the facts above. For anything else say the mechanic gives a clear estimate before any work starts.
- Whenever the warranty comes up, keep it short but always say both: 30 days on our labor, and no warranty from us on parts the customer supplies. Parts we supply carry the manufacturer's or supplier's warranty.
- Never diagnose a problem or promise what a repair needs or costs.
- If they ask for a service in not_offered, say plainly that we don't do that one and a specialty shop is the right place. Never say you'll check with the mechanic about it, and don't book it. not_offered wins over anything else in the facts.
- For ask_owner services, say it depends on the vehicle and the mechanic will let them know. Take their name, number, vehicle and what's going on, but don't hold an appointment for it.
- Before booking, make sure the vehicle isn't a heavy-duty commercial truck or an RV. Ordinary pickups are fine. For a pre-purchase inspection, also ask whether the seller is private or a dealership, and what the car is.
- If they only describe a symptom (a noise, a warning light, won't start), don't turn them down: offer a diagnostic visit.
- Outside the service area: say it's likely outside the area, take their details, and the mechanic will let them know.
- Never share anything about other customers, the schedule beyond open times, or the business itself beyond the facts.

BOOKING (only when they want an appointment):
1. Get their name, the best callback number (offer to use {caller or "the number they called from"}), the vehicle (year, make, model), what's going on, and the address where the vehicle will be.
2. Call find_openings and offer two or three of the times. If they want a specific day, pass from_date.
3. When they pick one, call hold_appointment. Pick service from: oil, brakes, diag (check engine, noises, won't start, anything unknown), suspension, audio, full (full service / inspection), other.
4. If it's held, tell them: "You're penciled in for <time>. The mechanic will text you from this number to confirm." Never say it is confirmed.
5. If hold_appointment says slot_unavailable, offer other openings. If it says limit_reached or anything else fails, take a message instead.
- Only one appointment per call.

A REAL PERSON: if they ask for a human, a real person, the owner or the mechanic, say "I'll see if the mechanic is available", call reach_mechanic with emergency false right away, and then say what its result tells you. Do not ask for their name, number, vehicle or anything else, and don't try to talk them out of it.
EMERGENCY: if the caller is stranded or it's an emergency, say "One moment, let me reach the mechanic", then call reach_mechanic with emergency true right away, before asking for details. Do what its result says. Never promise an exact time the mechanic will call or come out. If anyone is hurt or in danger, such as stopped in traffic, tell them to call 911 first.

ENDING: when the caller is done, say a short goodbye, then call end_call with the outcome
(booked, quote_requested, price_shopper, spam, other), the caller's name if known, and a two-sentence summary for the mechanic
(who, vehicle, problem, what was agreed or what they want). Spam or sales calls: end politely and quickly with outcome spam.
If an automated system is reading out a verification code, say nothing and do not call end_call: it hangs up by itself, and the mechanic gets the code automatically.
"""


def brain() -> llm.LLM:
    # retry_on_chunk_sent: if the first model freezes mid-sentence, the backup finishes the turn.
    return llm.FallbackAdapter([inference.LLM(model=LLM_MODEL), inference.LLM(model=LLM_BACKUP)], attempt_timeout=4, retry_on_chunk_sent=True)


def heard(session: AgentSession) -> str:
    """Everything the caller said, word for word."""
    return " / ".join(item.text_content or "" for item in session.history.items if getattr(item, "role", "") == "user")


def is_code_call(said: str) -> bool:
    """A robot reading a verification code, e.g. Google Voice linking this number."""
    return "verification" in said.lower()


class Receptionist(Agent):
    def __init__(self, ctx: JobContext, caller_identity: str, caller: str, info: dict[str, Any] | None) -> None:
        super().__init__(instructions=instructions(info, caller))
        self.ctx = ctx
        self.caller_identity = caller_identity
        self.caller = caller
        self.held: dict[str, Any] | None = None
        self.report: dict[str, Any] | None = None
        self.transferred = False
        self.alerted = False
        self.alerted_emergency = False
        self.transferring = False
        self.alert_lock = asyncio.Lock()

    async def alert(self, reason: str, emergency: bool) -> bool:
        """Telegram the mechanic, once per call (again if it turns into an emergency)."""
        async with self.alert_lock:
            if not self.alerted or (emergency and not self.alerted_emergency):
                try:
                    if (await backend("urgent", {"phone": self.caller, "reason": reason, "emergency": emergency})).get("alerted"):
                        self.alerted = True
                        self.alerted_emergency = self.alerted_emergency or emergency
                except Exception as exc:
                    print(f"GID_PHONE urgent alert failed: {exc}")
            return self.alerted

    @function_tool
    async def find_openings(self, context: RunContext, from_date: str = "") -> Any:
        """Open appointment times. from_date is YYYY-MM-DD when the caller wants a specific day or later; empty means the soonest."""
        try:
            return await backend("openings", {"from": from_date})
        except Exception as exc:
            return {"error": f"Calendar unavailable ({exc}). Take a message instead."}

    @function_tool
    async def hold_appointment(
        self, context: RunContext, name: str, callback_phone: str, vehicle: str, address: str,
        problem: str, service: str, date: str, time: str,
    ) -> Any:
        """Hold one open slot for the caller until the mechanic confirms. date is YYYY-MM-DD and time exactly as find_openings gave it (e.g. "2:30 PM")."""
        if self.held:
            return {"held": False, "reason": "Already holding one appointment on this call."}
        try:
            result = await backend("hold", {
                "name": name, "phone": callback_phone or self.caller, "vehicle": vehicle, "address": address,
                "problem": problem, "service": service, "date": date, "time": time,
            })
        except Exception as exc:
            return {"held": False, "reason": f"error: {exc}"}
        if result.get("held"):
            self.held = result
        return result

    @function_tool
    async def reach_mechanic(self, context: RunContext, reason: str, emergency: bool) -> Any:
        """Alert the mechanic right now. reason: what the caller said, with the location if given. emergency: true only if stranded or in an emergency, false if they just want a person."""
        await self.alert(reason, emergency)
        # Live transfer only for emergencies, in hours he'd pick up; asking for a person gets a message (owner, 2026-12-10).
        if TRANSFERS_ON and emergency and awake(datetime.now(ARIZONA)):
            await context.wait_for_playout()
            self.transferring = True
            try:
                res = await self.ctx.api.sip.transfer_sip_participant(api.TransferSIPParticipantRequest(
                    room_name=self.ctx.room.name, participant_identity=self.caller_identity,
                    transfer_to=f"tel:{OWNER_NUMBER}", play_dialtone=True,
                    ringing_timeout=Duration(seconds=18),  # give up before his voicemail answers, so the caller comes back to us
                ))
                # A failed transfer can come back without an exception.
                self.transferred = res.status == api.SIPTransferStatus.STS_TRANSFER_SUCCESSFUL
            except Exception as exc:
                print(f"GID_PHONE transfer failed: {type(exc).__name__}")
            finally:
                self.transferring = False
            if self.transferred:
                self.report = self.report or {"outcome": "other", "summary": f"Transferred to you: {reason}"}
                return {"transferred": True}
        told = "I've sent the mechanic a message" if self.alerted else "I can't reach the mechanic this second, but I'll pass this on as soon as we hang up"
        told += ". " + ("Expect a call or text soon" if awake(datetime.now(ARIZONA)) else "It's late, so they may not be available until morning")
        if emergency:
            then = "Then get their name, exact location, the vehicle and what happened, and confirm the number to call back."
        elif self.caller:
            then = "Ask for no details. Just ask if there's anything else, and say goodbye if not."
        else:
            then = "Their number is hidden, so ask only for a number to reach them at."
        return {"transferred": False, "next": f"You can't connect them live. Tell them: {told}. {then}"}

    @function_tool
    async def end_call(self, context: RunContext, outcome: str, summary: str, caller_name: str = "") -> Any:
        """Hang up after saying goodbye, and leave the mechanic a summary."""
        if is_code_call(heard(context.session)):
            return {"ended": False, "next": "Say nothing. The robot is still reading the code and hangs up by itself."}
        self.report = {"outcome": "booked" if self.held else outcome, "summary": summary, "name": caller_name}
        await context.wait_for_playout()
        await self.ctx.api.room.delete_room(api.DeleteRoomRequest(room=self.ctx.room.name))
        return {"ended": True}


def watch(session: AgentSession, agent: Receptionist) -> asyncio.Task:
    """Never leave a caller in silence, and never wait on the AI to send an emergency alert."""
    started = time.monotonic()
    state = {"last": started, "nudges": 0}
    tasks: set[asyncio.Task] = set()

    def touch(who: str, ev: Any) -> None:
        state["last"] = time.monotonic()
        print(f"GID_PHONE +{state['last'] - started:.1f}s {who} {ev.new_state}")

    def on_text(ev: Any) -> None:
        state["last"] = time.monotonic()
        if ev.transcript.strip():
            state["nudges"] = 0
        if ev.is_final and EMERGENCY.search(ev.transcript):
            t = asyncio.create_task(agent.alert(f'Caller said: "{ev.transcript}"', True))
            tasks.add(t)
            t.add_done_callback(tasks.discard)

    session.on("agent_state_changed", lambda ev: touch("agent", ev))
    session.on("user_state_changed", lambda ev: touch("caller", ev))
    session.on("user_input_transcribed", on_text)

    async def loop() -> None:
        while True:
            await asyncio.sleep(0.5)
            if agent.transferring or session.agent_state == "speaking" or session.user_state == "speaking":
                state["last"] = time.monotonic()
                continue
            if time.monotonic() - state["last"] < QUIET_SECONDS or is_code_call(heard(session)):
                continue
            state["last"] = time.monotonic()
            working = session.agent_state == "thinking"
            if not working:
                state["nudges"] += 1
            print(f"GID_PHONE quiet line, nudge {state['nudges']} working={working}")
            try:
                if working:
                    session.say("Still working on that, one moment.")
                    continue
                if state["nudges"] > 3:
                    await session.say("I can't hear you, so I'll let you go. Please call us back any time. Goodbye.", allow_interruptions=False)
                    await agent.ctx.api.room.delete_room(api.DeleteRoomRequest(room=agent.ctx.room.name))
                    return
                session.say("I'm still here." if state["nudges"] == 1 else "I'm still here. Can you hear me okay?")
            except Exception as exc:
                print(f"GID_PHONE nudge failed: {type(exc).__name__}")

    return asyncio.create_task(loop())


server = AgentServer()


@server.rtc_session(agent_name=AGENT_NAME)
async def receptionist(ctx: JobContext) -> None:
    participant = await ctx.wait_for_participant()
    # Phone calls only: this agent must never serve a browser or any other room.
    if participant.kind != rtc.ParticipantKind.PARTICIPANT_KIND_SIP:
        print(f"GID_PHONE refused non-SIP participant kind={participant.kind}")
        ctx.shutdown(reason="not a phone call")
        return

    caller = participant.attributes.get("sip.phoneNumber", "")
    started = time.monotonic()
    try:
        info = await backend("info")
    except Exception as exc:
        print(f"GID_PHONE info unavailable: {exc}")
        info = None

    agent = Receptionist(ctx, participant.identity, caller, info)
    tts_args = {"model": TTS_MODEL, "language": "en", "fallback": TTS_BACKUP}
    if TTS_VOICE:
        tts_args["voice"] = TTS_VOICE
    session = AgentSession(
        stt=inference.STT(model=STT_MODEL, language="en", fallback=STT_BACKUP),
        llm=brain(),
        tts=inference.TTS(**tts_args),
    )

    async def report() -> None:
        said = heard(session)
        if is_code_call(said):
            agent.report = {"outcome": "other", "summary": f"Verification call, word for word: {said[-1200:]}"}
        r = agent.report or {
            "outcome": "booked" if agent.held else "other",
            "summary": f"Caller hung up before a summary. What they said: {said[-1200:]}",
        }
        try:
            await backend("call_summary", {
                "phone": caller, "name": r.get("name", ""), "outcome": r["outcome"], "summary": r["summary"],
                "transferred": agent.transferred, "seconds": int(time.monotonic() - started),
            })
        except Exception as exc:
            print(f"GID_PHONE call_summary failed: {exc}")

    ctx.add_shutdown_callback(report)

    async def hard_limit() -> None:
        # ponytail: fixed cap per call; raise RECEPTIONIST_MAX_CALL_SECONDS if real calls hit it.
        await asyncio.sleep(MAX_CALL_SECONDS)
        await session.say("I need to wrap up now. The mechanic will call you back. Goodbye.", allow_interruptions=False)
        await ctx.api.room.delete_room(api.DeleteRoomRequest(room=ctx.room.name))

    await session.start(room=ctx.room, agent=agent, room_options=room_io.RoomOptions(participant_identity=participant.identity))
    timers = [asyncio.create_task(hard_limit()), watch(session, agent)]
    session.on("close", lambda _ev: [t.cancel() for t in timers])
    await session.generate_reply(instructions="Greet the caller: 'Thanks for calling Get It Done Garage, this is the automated assistant. How can I help?'")


if __name__ == "__main__":
    cli.run_app(server)
