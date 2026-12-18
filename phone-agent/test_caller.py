"""A test customer that really listens: dials Josh over LiveKit's outbound line and only answers once he stops talking.
Run from phone-agent/:  .venv/Scripts/python test_caller.py ryan|kim   (dials Josh for real, about 2 minutes)"""
import asyncio, os, sys, time, uuid
from dotenv import load_dotenv
load_dotenv(".env"); load_dotenv(".env.secrets")
from livekit import api, rtc
from livekit.agents import Agent, AgentSession, function_tool, room_io
from livekit.plugins import xai, google, deepgram
from google.protobuf.duration_pb2 import Duration

JOSH = "+19284370557"
PERSONAS = {
    "ryan": """You are Ryan, a regular guy calling a mobile mechanic about your truck. Facts, only give each one when asked:
2014 Ford F-150, loud clunking from the front end over bumps for about two weeks. You're in Flagstaff near Lone Tree,
address 2700 South Lone Tree Road. Tomorrow could work. You're a little worried about cost and ask if it'll be expensive.
Later you ask how long it usually takes, and once you ask if you can talk to the mechanic directly. When he's answered
everything and asks if there's anything else, say "nope, that's it, thanks" and then call hang_up.""",
    "mike": """You are Mike, calling a mobile mechanic. Facts, give each only when asked: 2016 Toyota Tacoma, brakes squealing
and grinding when you stop, started last week. You're in Flagstaff, 4650 East Route 66. Answer the assistant's questions.
Once he has your details (after he says he's sent them to the mechanic), say "Actually, can I speak to the mechanic?"
After that, if you're told he'll reach out later, say "okay, I'll wait a sec" and stay on the line quietly.
When someone says they're the mechanic (or a new person starts talking), talk with him like a normal customer: answer what
he asks, ask him how much it'll probably cost and when he can come out, and agree to what he offers. Only call hang_up
after HE says goodbye. Never hang up before that.""",
    "kim": """You are Kim, calling about an oil change for a 2019 Honda CR-V. You're at work, 1820 South Plaza Way in Flagstaff.
You'd like Saturday morning if possible. You ask what oil they use. When asked if there's anything else, say no thanks, bye, then call hang_up.""",
    "tyler": """You are Tyler. Your car just died and it's sitting in your driveway at home. Start with "Hello. My car just died. I was
wondering if you guys can help me." Facts, only when asked: 2018 Cadillac XT5, 997 East Pinal Drive in Flagstaff. Any day this week
works; take the first time offered. When asked if there's anything else, say no, thanks, bye, then call hang_up.""",
    "linda": """You are Linda. Your check engine light came on yesterday on your 2012 Honda Civic, it runs fine. When you hear the
diagnostic price, say "ninety nine just to look at it?" and ask if it goes toward the repair, then agree. You're at 2200 North
Fourth Street, Flagstaff. Tomorrow afternoon works. When asked if there's anything else, say nope, bye, then call hang_up.""",
    "jess": """You are Jessica. Your 2010 Toyota Corolla overheated and shut off on I-17 southbound near mile marker 330, hazards on,
and you're nervous. Start with "Hi, my car just overheated and died on the I-17, can someone come out?" Ask once how soon someone
can come. Answer what's asked. When he says goodbye or asks anything else, say okay thanks, bye, then call hang_up.""",
    "dan": """You are Dan, a bit skeptical. First ask "Wait, is this a real person?" Then: you need a starter replaced on a 2011 Ford
Ranger, you're sure it's the starter. You're at 300 West Route 66 in Flagstaff. Take the first time offered. When asked if there's
anything else, say nope, bye, then call hang_up.""",
}
STYLE = """
You're on a phone call. Talk like a normal person: short, casual, one or two sentences. Never list things, never use
markdown. Don't volunteer everything at once; answer what's asked. If the call goes quiet, say "hello?" once."""


class Customer(Agent):
    def __init__(self, persona: str, done: asyncio.Event):
        super().__init__(instructions=PERSONAS[persona] + STYLE)
        self.done = done

    @function_tool
    async def hang_up(self) -> str:
        """Hang up after you've said goodbye."""
        self.done.set()
        return "ok"


async def main(persona: str) -> None:
    from livekit.agents.utils import http_context
    http_context._new_session_ctx()
    lk = api.LiveKitAPI()
    room_name = f"test-caller-{uuid.uuid4().hex[:6]}"
    room, done = rtc.Room(), asyncio.Event()
    token = api.AccessToken().with_identity("customer").with_grants(api.VideoGrants(room_join=True, room=room_name)).to_jwt()
    await room.connect(os.environ["LIVEKIT_URL"], token)
    room.on("participant_disconnected", lambda p: done.set())
    print(f"dialing Josh as {persona}")
    await lk.sip.create_sip_participant(api.CreateSIPParticipantRequest(
        sip_trunk_id=os.environ["RECEPTIONIST_OUTBOUND_TRUNK"], sip_call_to=JOSH, room_name=room_name,
        participant_identity="josh-line", wait_until_answered=True, ringing_timeout=Duration(seconds=30)))
    started = time.monotonic()
    session = AgentSession(
        stt=deepgram.STTv2(model="flux-general-en"), llm=google.LLM(model="gemini-3.5-flash", thinking_config={"thinking_level": "minimal"}),
        tts=xai.TTS(voice="rex", language="en"), turn_handling={"turn_detection": "stt"})
    session.on("conversation_item_added", lambda ev: print(f"+{time.monotonic() - started:5.1f}s {'JOSH' if ev.item.role == 'user' else 'CUSTOMER'}: {ev.item.text_content}", flush=True)
               if getattr(ev.item, "role", "") in ("user", "assistant") else None)
    await session.start(Customer(persona, done), room=room, room_options=room_io.RoomOptions(participant_identity="josh-line"))
    try:
        await asyncio.wait_for(done.wait(), 480)
    except asyncio.TimeoutError:
        print("8 minutes, hanging up")
    await asyncio.sleep(2)
    await lk.room.delete_room(api.DeleteRoomRequest(room=room_name))
    await lk.aclose()
    await http_context._close_http_ctx()
    print(f"call over after {time.monotonic() - started:.0f}s")


asyncio.run(main(sys.argv[1] if len(sys.argv) > 1 else "ryan"))
