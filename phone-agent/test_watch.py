"""python test_watch.py: which lines of Josh's log count as a problem."""
import json

import watch as w

j = lambda **k: w.log_problem(json.dumps(k))
assert w.log_problem("GID_PHONE +3.0s said: the mechanic could not make it, call failed: sorry") is None
assert w.log_problem("GID_PHONE hold 2026-12-12 9:00 AM: held") is None
assert w.log_problem("GID_PHONE call_summary failed: HTTP 500")["detail"] == "call_summary failed: HTTP 500"
assert w.log_problem("GID_PHONE could not connect the mechanic: TimeoutError")
assert j(message="publisher data channel '_lossy' closed unexpectedly", level="ERROR") is None
assert j(message="LLM failed; switching to next model\nAPIStatusError: message='no response generated', status_code=-1", level="WARNING") is None
assert j(message="event loop blocked", level="WARNING") is None
p = j(message="LLM failed; switching to the next model", level="WARNING", llm="google.LLM", exc_info="Traceback\n  File x\nlivekit.agents.APIStatusError: quota exceeded (status_code=429, request_id=None)")
assert p["code"] == "429" and "google.LLM" in p["detail"] and "quota exceeded" in p["detail"], p
assert j(message="all TTSs are unavailable, retrying", level="ERROR")
assert w.log_problem("plain text") is None and w.log_problem("[1]") is None
print("ok")
