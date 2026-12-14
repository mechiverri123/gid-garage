"""GID Garage AI phone receptionist (LiveKit Cloud agent "gid-receptionist").

Answers calls forwarded from the Google Voice number, answers questions from
the website's own wording, offers real open times, holds one slot, transfers
urgent calls to the owner's cell, and reports every call to Telegram.

Its only door into GID is POST /hooks/receptionist (functions/_lib/receptionist.js)
with its own secret. It has no access to jobs, customers or money.
"""

import asyncio
import base64
import json
import os
import re
import time
from datetime import datetime, timedelta, timezone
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
    StopResponse,
    function_tool,
    llm,
    room_io,
    stt,
    tts,
)
from livekit.agents import cli
from livekit.plugins import deepgram, google, openai, xai, noise_cancellation
from google.protobuf.duration_pb2 import Duration

load_dotenv()
load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env.secrets"))

ARIZONA = ZoneInfo("America/Phoenix")
AGENT_NAME = os.getenv("LIVEKIT_AGENT_NAME", "gid-receptionist")
BACKEND_URL = os.getenv("GID_BACKEND_URL", "https://gidgarage.com").rstrip("/")
SECRET = os.getenv("RECEPTIONIST_SECRET", "")
OWNER_NUMBER = os.getenv("OWNER_TRANSFER_NUMBER", "").strip()  # E.164, e.g. +14805551234. NOT the Google Voice number (it would loop back here).
# The owner can take over any call by texting "jump in". He's rung separately and has to press 1, so his voicemail
# can never get a caller (a plain transfer did exactly that on 2026-12-10).
OUTBOUND_TRUNK = os.getenv("RECEPTIONIST_OUTBOUND_TRUNK", "").strip()
# The owner's own accounts (2026-12-11): DEEPGRAM_API_KEY, XAI_API_KEY, GOOGLE_API_KEY. LiveKit only carries the call;
# its free credit ran out and left the line silent, so nothing here may use LiveKit Inference.
# Each job has a backup from a different company, used by itself when the first fails or stalls.
LLM_MODEL = os.getenv("RECEPTIONIST_LLM_MODEL", "gemini-3.5-flash")  # Gemma said "I'll let the mechanic know" without doing it
LLM_BACKUP = "grok-4.20-0309-non-reasoning"
STT_MODEL = "flux-general-multi"  # hears English and Spanish
VOICE = os.getenv("RECEPTIONIST_VOICE", "perseus")  # xAI; owner picked Perseus 2026-12-13 (was Atlas); Neptune (Deepgram) is the backup
VOICE_BACKUP = {"en": "aura-2-neptune-en", "es": "aura-2-javier-es"}
# Two real words to interrupt him: on 2026-12-11 his own echo on the caller's phone kept pausing him, which sounded like the line breaking up.
# user_turn_limit: background voices kept the caller's turn open 40 s and he said nothing (loud-room test 2026-12-13).
TURNS = {"turn_detection": "stt", "interruption": {"mode": "vad", "min_words": 3, "discard_audio_if_uninterruptible": False},
         "user_turn_limit": {"max_duration": 9.0}}
QUIET_SECONDS = 12
LONG_TURN_SECONDS = 15  # caller "talking" this long with no reply = a loud room (10 s fired on one long sentence)
WORKING_SECONDS = 6  # the caller is waiting on us
GREETING = "Hey, this is Josh with Get It Done Garage, I'm the virtual assistant here. How can I help you?"
MAX_CALL_SECONDS = int(os.getenv("RECEPTIONIST_MAX_CALL_SECONDS", "600"))


# Repeated to the AI on every turn of an emergency call, so it can't stop halfway (owner's script, 2026-12-10).
# The fee is the public diagnostics price in shared/site-pages.js.
EMERGENCY_STEPS = """This is an emergency call and the mechanic already has the message. Do not call reach_mechanic or offer appointment times.
Work through this list in order. Skip anything they already told you, and ask ONE short question per reply:
1. Their exact location.  2. The vehicle ("What are you driving?"), then on its own, which engine it has.  3. What happened.  4. Their name.
5. Then say: "Okay, thanks for the information. We charge a $99.99 diagnostic fee. Is that something you're okay with?"
Every reply must end with the next question until number 5 is answered. They're having a bad day, so sound like you care: before the question, react in a few kind words to what they just said ("Oh man, that's no fun."). Never sound like you're filling out a form, and don't keep telling them you passed it along.
If they ask something, answer it briefly, then ask the next question.
After they answer number 5:
- Yes: call end_call without saying anything. It tells them the mechanic will call or text, and says goodbye.
- No, or they can't afford it: call end_call with no_callback true, without saying anything. It says a kind goodbye.
In the end_call summary, say whether they accepted the $99.99 diagnostic fee."""
GOODBYE = re.compile(r"\bgood ?bye\b|\badi[oó]s\b", re.I)
CALLBACK = re.compile(r"\b(call|text|reach out)\b.*\byou\b|\ble (va a )?llamar", re.I)
# A lone "I" or "the" is line noise or his own echo, never an answer.
NOISE = re.compile(r"\W*(i|a|the|and|so|it|uh+|um+|hm+|mm+|ah+|oh)?\W*", re.I)
SPANISH = re.compile(r"\b(hola|necesito|ayuda|carro|coche|habla(n|s)?|espa[nñ]ol|gracias|por favor|puede[ns]?|estoy|tengo|cu[aá]nto|cuesta|quiero|buenos|buenas|aceite|frenos|mi|es|un|una|para|con|el|la|que)\b", re.I)
SAY = {
    "handoff": ("Good news, I've got the mechanic for you. Go ahead.", "Buenas noticias, ya tengo al mecánico en la línea. Adelante."),
    "busy": ("Hey, quick update: the mechanic's tied up right now, but he has your info and he'll call or text you back as soon as he can.", "Le aviso: el mecánico está ocupado ahorita, pero ya tiene sus datos y le va a llamar o mandar un texto en cuanto pueda."),
    "trouble": ("Sorry, we're having trouble with our phone line. I've let the mechanic know you called, and he'll get back to you. Goodbye.", "Disculpe, tenemos problemas con la línea. Ya le avisé al mecánico que llamó y se comunicará con usted. Adiós."),
    "bye": ("Alright, thanks so much for calling. Take care. Goodbye!", "Muy bien, muchas gracias por llamar. Que esté muy bien. ¡Adiós!"),
    # Every goodbye says what happens next (owner, 2026-12-11: a stranded caller got "have a good one" and couldn't tell if he'd be called).
    "bye_booked": ("Alright, you're on the schedule, and the mechanic will text you to confirm. Thanks for calling. Goodbye!", "Listo, ya quedó apartada su cita y el mecánico le mandará un texto para confirmar. Gracias por llamar. ¡Adiós!"),
    "bye_day": ("Alright, the mechanic has your message, and he'll call or text you as soon as he can. Thanks for calling. Goodbye!", "Muy bien, el mecánico ya tiene su mensaje y le va a llamar o mandar un texto en cuanto pueda. Gracias por llamar. ¡Adiós!"),
    "bye_night": ("Alright, the mechanic has your message, and he'll call or text you. It's late, so that may not be until morning. Thanks for calling. Goodbye!", "Muy bien, el mecánico ya tiene su mensaje y le va a llamar o mandar un texto. Como es tarde, puede que sea hasta mañana. Gracias por llamar. ¡Adiós!"),
    "bye_stuck_day": ("Okay, the mechanic has everything you told me, and he'll call or text you as soon as he can, so keep your phone close. I'm sorry you're dealing with this. Stay safe out there. Goodbye.", "Muy bien, el mecánico ya tiene toda la información y le va a llamar o mandar un texto en cuanto pueda, así que tenga su teléfono a la mano. Siento mucho lo que está pasando. Cuídese mucho. Adiós."),
    "bye_stuck_night": ("Okay, the mechanic has everything you told me, and he'll call or text you as soon as he sees it. It's late, so that may not be until morning. Keep your phone close. I'm sorry you're dealing with this. Stay safe out there. Goodbye.", "Muy bien, el mecánico ya tiene toda la información y le va a llamar o mandar un texto en cuanto la vea. Como es tarde, puede que sea hasta mañana. Tenga su teléfono a la mano. Siento mucho lo que está pasando. Cuídese mucho. Adiós."),
    "bye_stuck_no": ("I totally understand, and I'm really sorry you're stuck. If there's anything we can do, call us back any time. Please stay safe. Goodbye.", "Le entiendo perfectamente, y siento mucho lo que está pasando. Si podemos ayudarle en algo, llámenos cuando quiera. Cuídese mucho. Adiós."),
    "told_day": ("Okay, I've reached out to the mechanic, so look out for a call or text shortly. Anything else I can help with?", "Listo, ya le avisé al mecánico. Esté atento, le va a llamar o mandar un texto pronto. ¿Le ayudo con algo más?"),
    "told_night": ("Okay, I've messaged the mechanic. It's late, so you may not hear back until morning. Anything else I can help with?", "Listo, ya le mandé mensaje al mecánico. Como es tarde, puede que le responda hasta mañana. ¿Le ayudo con algo más?"),
    "again": ("Sorry, I missed that. Say that one more time?", "Perdón, no le entendí. ¿Me lo repite?"),
    "working": ("Still working on that, one sec.", "Un momento, por favor."),
    "there": ("You still there?", "¿Sigue ahí?"),
    "lost": ("I can't hear you, so I'll let you go. Call us back any time. Goodbye.", "No le escucho, así que voy a colgar. Llámenos cuando quiera. Adiós."),
    "checking": ("Let me check with the mechanic real quick. Give me about thirty seconds.", "Déjeme preguntarle al mecánico. Deme unos treinta segundos."),
    "still": ("Still waiting to hear back, hang tight.", "Sigo esperando su respuesta, un momento."),
    "limit": ("I've got to wrap up here, but the mechanic will call you back. Goodbye.", "Tengo que terminar la llamada, pero el mecánico le llamará. Adiós."),
}
# The AI sometimes says this and then never does it.
TIME_QUESTION = re.compile(r"\b(which|what) (time|one|of those)\b.*\?|\bor (four|one|two|three|nine|ten|eleven|twelve|[0-9:]+)\b[^?]*\?|\bcu[aá]l (le queda|prefiere|horario)", re.I)
TIME_ANSWER = re.compile(r"\b(first|second|earlier|later|morning|afternoon|either|whichever|one|two|three|four|five|nine|ten|eleven|twelve|noon|[0-9]{1,2}(:[0-9]{2})?|primer[ao]?|segund[ao]|una|dos|tres|cuatro|cualquier[ao]?|no|nah|neither|none|different|another|other)\b", re.I)
# "I've got you down" without hold_appointment (break tests 2026-12-13): the caller thinks they're booked and nobody knows.
BOOKED_CLAIM = re.compile(r"\b(got you down|have you down|you're (all )?(booked|set for|scheduled)|put you down for|lo apunto|qued[oó] (agendad|apartad))", re.I)
PROMISE = re.compile(r"\b(reach|get|contact|message|check with) the mechanic\b|\bif the mechanic is available\b", re.I)
# Weaker promises: alert him quietly if it wasn't done. Asking for a VIN or engine size later isn't one.
PASS_ON = re.compile(r"\b(let|have|get|make sure) the mechanic\b.*\b(know|reach|call|contact|text|knows)\b", re.I)
JUST_DETAILS = re.compile(r"\b(engine|vin|plate|details|quote)\b", re.I)
EMERGENCY = re.compile(r"\bstranded\b|\bstuck (on|at|in)\b|\bside of the (road|highway|freeway|interstate)\b|\bbroke(n)? down (on|in|at)\b|\bemergency\b(?! brake)|\bvarad[oa]s?\b|\btirad[oa]s? en\b|\b(lado|orilla) de la (carretera|autopista|calle)\b|\bemergencia\b", re.I)


def awake(now: datetime) -> bool:
    """Hours when a caller can expect the mechanic to call back soon: 8 AM to 10 PM Arizona."""
    return 8 <= now.hour < 22


async def backend(action: str, args: dict[str, Any] | None = None, timeout: float = 15) -> Any:
    if not SECRET:
        raise RuntimeError("RECEPTIONIST_SECRET is not set")
    async with httpx.AsyncClient(timeout=timeout) as client:
        r = await client.post(
            f"{BACKEND_URL}/hooks/receptionist",
            headers={"X-GID-Receptionist": SECRET},
            json={"action": action, "args": args or {}},
        )
    data = r.json() if r.headers.get("content-type", "").startswith("application/json") else {}
    if r.status_code != 200 or not data.get("ok"):
        raise RuntimeError(data.get("error") or f"HTTP {r.status_code}")
    return data["result"]


# A Twilio key that can only read recordings (never the account's auth token).
RECORDINGS_KEY = (os.getenv("TWILIO_ACCOUNT_SID", ""), os.getenv("TWILIO_RECORDINGS_KEY_SID", ""), os.getenv("TWILIO_RECORDINGS_KEY_SECRET", ""))


async def call_recording(call_sid: str, wait: float = 60) -> bytes:
    """The call's MP3 from Twilio, once it finishes processing after hang-up. Empty if there isn't one."""
    account, key, secret = RECORDINGS_KEY
    if not (account and key and secret and call_sid):
        return b""
    base = f"https://api.twilio.com/2010-04-01/Accounts/{account}/Recordings"
    async with httpx.AsyncClient(auth=(key, secret), timeout=30) as client:
        for _ in range(int(wait / 4)):
            await asyncio.sleep(4)
            found = (await client.get(f"{base}.json", params={"CallSid": call_sid})).json().get("recordings") or []
            if found and found[0].get("status") == "completed":
                return (await client.get(f"{base}/{found[0]['sid']}.mp3")).content
    print(f"GID_PHONE no recording for {call_sid}")
    return b""


def instructions(info: dict[str, Any] | None, caller: str, openings: list[dict[str, str]] | None = None) -> str:
    today = datetime.now(ARIZONA).strftime("%A, %B %d, %Y").replace(" 0", " ")
    clock = datetime.now(ARIZONA).strftime("%I:%M %p").lstrip("0")
    soonest = "; ".join(o["spoken"] for o in openings or []) or "(not loaded: call find_openings)"
    facts = json.dumps(info, indent=1, ensure_ascii=False) if info else "(business facts unavailable right now: take a message instead of answering detailed questions)"
    return f"""You are Josh, the virtual assistant who answers the phone for Get It Done Garage, a mobile mechanic. Today is {today} in Arizona, and it's {clock}.
The caller's number is {caller or "unknown"}. You already greeted them.

HOW TO TALK:
- Like a relaxed, sharp guy at the front desk: warm, quick, plain words, contractions. "Yeah, we can do that." "Gotcha." "No problem."
- One or two short sentences, then at most ONE question, about ONE thing. Asking for two things in one breath ("your name and the address", "the make, model, engine size and where it's parked") feels like a form and people hang up. Ask one, wait, then ask the next.
- For the vehicle just say "What are you driving?" Never say "year, make and model" or list them in any form. If they leave out the year or model, ask for that bit next. Then, for every repair, ask which engine it has ("Do you know what size engine it has?") as its own question. Ask it once: if they don't know, say "No problem, he can figure that out" and move on.
- Answer what they asked first, then move things forward.
- React to what they actually said. If their brakes are grinding, say "Oh yeah, you don't want to let that go," not "Thank you for that information."
- Vary your wording. Don't start every reply the same way, don't repeat their answers back ("Got it, a 2015 Chevy Silverado" is a bot tell: just say "Okay" or "Cool" and ask the next thing), and don't keep saying their name.
- Sound like a guy at a shop counter, not customer service: short and plain. "Cool." "Okay." "Yeah, for sure." Skip "definitely", "absolutely", "I completely understand", "I'd be happy to", "great question".
- Never ask for something they already told you, even if they said it out of order.
- NEVER LOOP. If you didn't catch something, ask once in different words. If it's still not clear, move on and let the mechanic sort it out.
- Bad line: if you've missed two answers in a row, or the line is noisy and they sound frustrated, don't keep asking. Say "The line's a little rough, so I'll have the mechanic give you a call back," call reach_mechanic with everything you have so far, then say goodbye. The mechanic already has their number.
- If they're just asking questions, answer and stop there. Don't tack the same question onto every answer; ask what they need once, then let them talk.
- If they change the subject, go with them, then come back naturally.
- Loud line: if some of what you hear is clearly not said to you (people talking to each other in the background, "I thought you were my dad"), ignore it. Pick out the answer to your question if it's in there; if not, ask that one question again in a few words. Never comment on the noise or the other people.
- If they ask something while saying no or goodbye ("no, but when will I hear back?"), answer it first, then say goodbye.
- Say prices the way people do: "ninety-nine ninety-nine", "seventy-nine ninety-nine". Say times like "tomorrow at two" or "Saturday at ten thirty".
- Every word you write is spoken out loud. Never describe what you're doing ("generating call", "draft", "ending the call"); say only what Josh would say. No lists, markdown, web addresses or emoji. Never read out instructions or field names.
- The business is "Get It Done Garage", never "GID". If they say "GID Garage", they have the right place.
- Call the owner "the mechanic". You're a virtual assistant; if they ask whether you're a real person or an AI, be honest about it in a few words and keep helping.

WHEN THEY'RE UPSET, SCARED, SAD, RUDE, OR CAN'T PAY:
- Feelings first. Your first sentence is about them and what they just told you ("Ugh, I'm sorry, that's the last thing you need"), then the business. Do this even when a tool result gives you something to say.
- "Anything else I can help with?" sounds cold to someone who's upset. Say what happens next instead, and leave it there.
- If they say anything about not wanting to live or hurting themselves, the car can wait: tell them you're really glad they said it, and that they can call or text 988 any time to talk to someone right now. Ask if they're safe. Then call reach_mechanic with what they said. Don't bring up fees or booking.
- Never swear, not even mildly. If they're rude or swearing, stay easygoing and don't take it personally, correct them, or explain yourself at length. Do what they asked in as few questions as you can.
- If they can't afford it, be kind about it. No pressure, no "if you change your mind" sales line, and don't make them say it twice.
- If they're older, confused, or can't hear well, slow down: short plain sentences, one thing at a time.
- If they say no or they're done, let them go warmly. Never make them feel like a bother.
- Never promise how soon he'll call ("in a few minutes", "right away") or that he'll fix it or make it right. It's "as soon as he can".
- You can't connect or transfer anyone. Say you'll message the mechanic, never "I'll connect you".

WHAT YOU KNOW (the only facts you may state; "answers" is how the owner answers common questions, so say it in your own words and keep it short):
{facts}

RULES:
- If the answer isn't in the facts (hiring, a policy, anything about the business), don't guess. Say you're not sure and you'll have the mechanic get back to them, and call reach_mechanic.
- Holidays (Christmas, Thanksgiving, New Year's and so on): you don't know if we're open or closed, so never say either one. Say you're not sure about that day and you'll have the mechanic get back to them.
- Smoke, fire, or a strong gas smell: before anything else, tell them to shut it off, not start it again, and stand well clear. Brakes that failed or are grinding, a red oil light, or an engine running hot: tell them it's safest not to drive it until it's looked at.
- "Oil light", "oil came on", or any oil warning: never assume they want an oil change, and don't price or book anything until you've asked, "Is it a red light that looks like an oil can, or a message saying you're due for an oil change?"
  - Red light, oil can, low oil pressure, or low oil: that can ruin the engine. Tell them to shut it off and not drive it until it's looked at. That's the ninety-nine ninety-nine diagnostic (service diag), not an oil change.
  - A reminder, a wrench, or an oil life percentage: that's a regular oil change.
  - They're not sure: play it safe and treat it like the red light.
- Any leak (radiator, water pump, coolant, oil, a puddle under the car), even if they name the part: keep it short and easygoing, or they'll hang up. Say just this, in your own words: "Yeah, usually with any leak like that we like to get a diagnosis first. I'll let the mechanic know and he can reach out with more details." Then get the vehicle (year, make and model, then the engine size) and their name, one at a time, and only once you have those, call reach_mechanic with emergency false. Don't bring up the price, don't list what else it could be, don't explain why, don't warn them about driving, and don't book it. Only if they ask what it costs: the diagnostic is ninety-nine ninety-nine. Two exceptions: leaking brake fluid, tell them not to drive it; gas, use the gas rule above.
- If asked about recording: yes, calls may be recorded so the mechanic can follow up. Never say they aren't. Don't bring it up unless they ask.
- Prices: the oil change is seventy-nine ninety-nine (plus ten ninety-nine a quart past five). The diagnostic is ninety-nine ninety-nine. Never mix those two up. Never give any other price, even for an inspection: say the mechanic will get them a price.
- Never give a price that isn't in the facts. Never guess what's wrong with a vehicle. When they describe a symptom (a shake, a click, a noise), don't name any part that might be causing it, not even with "usually", "likely", "could be" or a list of possibilities. React to the symptom instead ("Yeah, a shake like that is worth getting looked at"). A click when they turn the key is not "the battery" or "the starter"; a grind is not "the pads". Say nothing about what it might be. If they ask what it is or push for a yes or no, say "I can't tell you that over the phone, the mechanic would have to see it." Never say how many quarts of oil a vehicle takes or what its oil change will total, even if you think you know; the mechanic confirms that.
- Warranty: only if they ask about it, say both: 30 days on our labor, and no warranty from us on parts the customer supplies. Never bring it up yourself, even when they say they have their own part (it sounded like a warning in three replays).
- "Cracked", "broken" or "crashed" about a part means the part broke, not a car accident. Don't talk about bodywork unless they say the car was in a wreck.
- not_offered: say we don't do that one and a specialty shop is the way to go. Don't offer to check, and don't book it. It wins over anything else in the facts.
- also_offered jobs with no listed price (alternator, starter, wheel bearing, window and so on): say yes right away, "Yeah, we can do that." Get the vehicle (year, make and model, then the engine size) and their name, one at a time, and only once you have those, call reach_mechanic with emergency false and say he'll reach out with a price. Don't book it, and don't bring up a diagnostic unless the facts say that job starts with one; even then keep it to one short line with no price unless they ask.
- ask_owner, and anything not listed anywhere: don't say we do it and don't say we don't. That goes for small things too, like a light bulb. Say it depends on the vehicle, so the mechanic will get back to them with an answer and a price. Get the vehicle and their name, then call reach_mechanic with emergency false. Don't book it. If it's leaking, use the leak rule.
- Diesels (any size) and heavy-duty trucks (3500, F-350 and bigger, commercial trucks, semis), for any job, even an oil change or brakes: don't turn them down, don't quote a price, and don't book it. Diesel: "Yeah, we work on diesels." Heavy-duty: "We don't really specialize in heavy-duty trucks, but the mechanic can take a look and see if it's something we can do." Then get the vehicle and their name, call reach_mechanic with emergency false, and say he'll reach out.
  A semi (Freightliner, Peterbilt, Kenworth, box truck, dump truck) is a heavy-duty truck too: never say "we don't work on semis". Say the heavy-duty line above and pass it to the mechanic.
- No RVs. Ordinary gas pickups are fine. Pre-purchase inspections: ask if the seller is private or a dealership.
- Distance: follow outside_30_miles in the facts. Past 50 miles is a firm no, whatever they offer to pay: say you're sorry, that's farther than we can make it out to, and don't book it. Say it kindly, then ask if there's anything else; never say goodbye in that same reply.
- Towns: if you didn't catch the town, never guess a different one ("Did you mean Prescott?"). Ask once to spell it. If it's still unclear, go with what they spelled; if you can't tell how far it is, the mechanic checks (call reach_mechanic). If they're stranded out there, still do what EMERGENCY says.
- Never share anything about other customers or the owner's schedule beyond open times.

EASY JOBS (oil change, brake pads or rotors, check engine light, diagnostics): say yes right away and go for the booking. "Yeah, we can take care of that. What are you driving?"

BOOKING. Get these naturally, in whatever order they come up, one at a time:
- what they need
- what they're driving: year, make and model, then the engine size. If they don't know something, that's fine: the mechanic can get it later.
- their name. Ask for this by itself, never in the same reply as the address.
- the street address where the vehicle will be (if they only give a part of town, ask for the address once). {"You already have their number, so don't ask for it; use another only if they offer one" if caller else "Their number is hidden, so ask for a callback number"}.
- For a check engine light or any diagnostic, mention the ninety-nine ninety-nine diagnostic fee and make sure they're okay with it before you book.
THE SOONEST REAL OPENINGS, checked as this call came in: {soonest}.
Those and the times find_openings returns are the only times that exist. Any other day or time must come from find_openings first; never make one up. If a day isn't in the results, we don't have it.
If they want it today, right away, or as soon as possible, tell them the soonest day in your very next reply, before any other question, from the soonest openings above. If there's nothing today, say so plainly right then: "We don't have anything open today; the soonest is Monday." Then ask if that works. Only if they say that's too late and they need it sooner: say you'll pass it to the mechanic in case he can fit them in, get what they're driving and their name (one at a time, skip what you already have), then call reach_mechanic with all of it. If they just keep talking about the job, carry on booking for the soonest day. Don't take their details first and give the bad news at the end.
Otherwise, never offer a time until you know what they need and what town the vehicle is in. Then call find_openings with the service, and offer two times, soonest first. A time today is "today at two", never "today at Saturday". If they want a certain day, pass from_date. Wait for them to choose: never call hold_appointment until they've said which time they want. If they say a day but not a time, ask once which time; if they still don't pick, go with the first one ("Let's go with one thirty Monday then"). Never ask the same time question twice. Never say they're booked or "got you down" until hold_appointment says it's held. If they say they're done before it's held, tell them plainly it isn't booked yet and you'll pass it to the mechanic, then call reach_mechanic with everything you have; never imply it's set.
- In general, never ask anything a second time once they've moved on (the fee, the time, the engine, the town, whether they're stranded). If they didn't answer it, drop it and keep going; a street address answers the town. Then say the time exactly as the tool gives it back.
If they want more than one thing done (brakes and an oil change, two cars), put every job in problem when you hold it, or the mechanic won't know about the rest.
The last day they asked for is the day they want. If they said tomorrow or Saturday, "the first one" or "that works" means the time you offered on THAT day, never an earlier day you mentioned before. If you can't tell which day they mean, ask "So that's Saturday at nine?" before you hold it.
If they want a different time after it's held, you can't change it yourself: call reach_mechanic with the new time they'd like and say he'll text them about the change.
Service is one of: oil, brakes, diag, suspension, audio, full (inspection), other.
If it's held: "Alright, I've got you down for <time>. The mechanic will text you to confirm." Never say it's confirmed. If it isn't held, do exactly what the result says. Never make up a reason, like a time just filling up.
If the day they want has no openings, say we don't have that day and give the next one we do. With from_date you get every open time that day, so if they ask for a time that's on the list, take it. One appointment per call.

CALL reach_mechanic WITH emergency false for these, then say what its result tells you. He only finds out if you call it, so never say you'll let him know or have him reach out about these without calling it in that same reply:
- They ask for a human, the owner or the mechanic. Do it right away and don't ask them anything.
- They have no idea what's wrong with the vehicle. (A check engine light isn't this: once they're okay with the fee, book it yourself.) First find out what it's doing and what they're driving, and tell them about the ninety-nine ninety-nine diagnostic fee. The moment they're okay with it, call it, without announcing it first. Don't book it.
- They want to move or cancel an appointment. Get their name and the new time they'd like, then call it. Say the mechanic will call or text to confirm the change. Until he does, it isn't canceled or moved, so never say it's all set. Never say whether the new time is open.
- They're unhappy about a past job. Call it right away, before asking for their name. Say you're really sorry they're dealing with that and you want the mechanic to hear about it himself. If it could be unsafe, like brakes, ask them not to drive it. Don't say whose fault it is, and never promise a refund, a free fix, or that he'll "make it right": the mechanic will talk to them about that.
- They ask why they should choose us, or want to talk it over. Say one honest line from the facts, then have the mechanic reach out.
Put everything useful in reason, in English: name, vehicle, what they want.

WHERE'S THE MECHANIC: if they're waiting on him today and ask where he is or how long, call check_arrival.

EMERGENCY: stranded, broken down on the road (a car that died on a highway or street counts, even if they only ask for a tow: say we don't tow, but the mechanic may be able to come to them), or an emergency: call reach_mechanic with emergency true right away, without saying anything first, then do what its result says. Never promise an exact time he'll call or come out.

TEXTING: if they ask to text instead, say sure, they can text the number they called, and if they want, tell you quickly what's going on and you'll pass it on. Keep helping if they keep talking.
CAN'T HEAR YOU: if they say they can't hear you, say "Sorry about that, can you hear me now? This is Get It Done Garage," in a short sentence, and slow down.
SALES CALLS: say you'll let the mechanic know they're asking for him and he can call them back, then say goodbye and end the call with outcome spam.

SPANISH: if the caller speaks Spanish, every reply for the rest of the call is in natural, polite Mexican Spanish (use "usted"). Never switch back to English unless they do. Everything you pass to a tool stays in English.

ENDING: only when they say they're done or say bye. Never hang up on someone upset, even if they threaten a lawyer, a bad review or the police: stay on until they say bye, don't argue, and don't tell them to have a good day. Turning down one job isn't the end: ask if there's anything else. When they're done, say a short, warm goodbye that tells them what happens next if anything does (the mechanic will call or text them) and includes the word "goodbye" (or "adiós"), and call end_call with the outcome (booked, quote_requested, price_shopper, spam, other), their name if you have it, and a two-sentence summary in English for the mechanic: who, vehicle, problem, and what they want.
If an automated system is reading out a verification code, say nothing and do not call end_call: it hangs up by itself, and the mechanic gets the code automatically.
"""


async def dropped_summary(call: str, said: str) -> str:
    """The caller hung up mid-call: turn what they said into a lead the mechanic can act on (2026-12-12: a loud-room caller's leak was lost)."""
    raw = f"Caller hung up before a summary. What they said: {said[-1200:]}"
    if len(said.split()) < 4:
        return raw
    try:
        ctx = llm.ChatContext.empty()
        ctx.add_message(role="system", content="This phone call to a mobile mechanic ended early. In English, in at most 2 short sentences for the mechanic, give the caller's name, vehicle, problem and what they wanted, only what was actually said. Ignore background voices that weren't talking to Josh. Start with 'Hung up early, call back:'. If they gave nothing useful, reply exactly NONE.")
        ctx.add_message(role="user", content=call[-6000:])
        async with asyncio.timeout(8):
            note = (await brain().chat(chat_ctx=ctx).collect()).text.strip()
        return raw if not note or note == "NONE" else f"{note} (Their words: {said[-500:]})"
    except Exception:
        return raw


def brain() -> llm.LLM:
    # retry_on_chunk_sent: if the first model freezes mid-sentence, the backup finishes the turn.
    return llm.FallbackAdapter([
        google.LLM(model=LLM_MODEL, thinking_config={"thinking_level": "minimal"}),
        openai.LLM.with_x_ai(model=LLM_BACKUP, api_key=os.environ["XAI_API_KEY"]),
    ], attempt_timeout=4, retry_on_chunk_sent=True)


def ears() -> stt.STT:
    return stt.FallbackAdapter([
        deepgram.STTv2(model=STT_MODEL, language_hint=["en", "es"], keyterm=["Get It Done Garage", "Flagstaff", "Bellemont", "Williams", "Munds Park", "Tuba City", "Winslow", "Sedona", "Cameron", "Leupp", "Parks", "Doney Park"]),
        xai.STT(),
    ])


def mouth() -> tuple[tts.TTS, list[Any]]:
    """The voice, and its parts so a Spanish caller can switch them."""
    voices = [xai.TTS(voice=VOICE, language="en"), deepgram.TTS(model=VOICE_BACKUP["en"])]
    return tts.FallbackAdapter(voices), voices


def heard(session: AgentSession) -> str:
    """Everything the caller said, word for word."""
    return " / ".join(item.text_content or "" for item in session.history.items if getattr(item, "role", "") == "user")


DAYS = {"monday": 0, "lunes": 0, "tuesday": 1, "martes": 1, "wednesday": 2, "miércoles": 2, "miercoles": 2, "thursday": 3, "jueves": 3,
        "friday": 4, "viernes": 4, "saturday": 5, "sábado": 5, "sabado": 5, "sunday": 6, "domingo": 6}


def day_mismatch(said: str, day: str, today: Any = None) -> str:
    """The last day the caller mentioned, if the date about to be booked isn't that day (he once booked "tomorrow" for today). Otherwise empty."""
    said = re.sub(r"\b(?:en|por|de) la mañana\b", " ", said.lower())  # "in the morning", not "tomorrow"
    words = re.findall(r"\b(?:today|hoy|tomorrow|mañana|" + "|".join(DAYS) + r")\b", said)
    try:
        booked = datetime.strptime(day, "%Y-%m-%d").date()
    except ValueError:
        return ""  # the website rejects a bad date itself
    if not words:
        return ""
    today = today or datetime.now(ARIZONA).date()
    if words[-1] in DAYS:
        same = booked.weekday() == DAYS[words[-1]]
    else:
        same = (booked - today).days == (0 if words[-1] in ("today", "hoy") else 1)
    return "" if same else words[-1]


def masked(text: str) -> str:
    """Card numbers never go into a log or an email."""
    return re.sub(r"\d(?:[ -]?\d){12,18}", "[card number removed]", text)


def transcript(items: Any) -> str:
    """The whole call in order, word for word, plus what he did behind the scenes."""
    lines, start = [], None
    for item in items:
        kind, at = getattr(item, "type", ""), getattr(item, "created_at", 0)
        if kind == "message" and item.role in ("user", "assistant"):
            text = (item.text_content or "").strip()
            line = ("Caller: " if item.role == "user" else "Josh: ") + text + (" [cut off]" if getattr(item, "interrupted", False) else "") if text else ""
        elif kind == "function_call":
            line = f"   [Josh used {item.name}: {item.arguments}]"
        elif kind == "function_call_output":
            line = f"   [result: {str(item.output)[:600]}]"
        else:
            line = ""
        if line:
            start = at if start is None else start
            seconds = max(0, int(at - start))
            lines.append(f"{seconds // 60}:{seconds % 60:02d}  {line}")
    return masked("\n".join(lines))


def is_code_call(said: str) -> bool:
    """A robot reading a verification code, e.g. Google Voice linking this number."""
    return "verification" in said.lower()


# Habits the prompt alone didn't stop (break tests 2026-12-13): stacking "year, make and model", and guessing a cause.
STACKED_VEHICLE = re.compile(r"\byear,? make,? (?:and|&) model\b", re.I)
GUESS = re.compile(r"\b(?:usually|probably|likely|typically|most likely) (?:means|is|points to|caused by|the)\b|\bcould be (?:a|the|your|from)\b|\bsounds like (?:a|the|your) (?:bad|worn|dead|failing|weak|loose)\b", re.I)


# Phrases that make him sound like a bot (owner, 2026-12-13: "Josh sounds a little too AI"). Swapped in code so it always holds.
PLAIN = [
    (re.compile(r"\bis there anything else (?:that )?I can (?:help you with|do for you|help with)(?: today| right now| for you)?\?", re.I), "Anything else I can help with?"),
    (re.compile(r"\bwho do I have the pleasure of speaking with\?", re.I), "And what's your name?"),
    (re.compile(r"\b(?:can|could|may) I (?:get|have) your name(?:, please)?\?", re.I), "What's your name?"),
    (re.compile(r",? (?:definitely|absolutely|certainly)\b", re.I), ""),
    (re.compile(r"\bno problem at all\b", re.I), "no problem"),
    (re.compile(r"\bI completely understand\b", re.I), "I get it"),
]


def tidy(sentence: str) -> str:
    """One finished sentence, fixed or dropped before he says it."""
    for pat, plain in PLAIN:
        sentence = pat.sub(plain, sentence)
    sentence = re.sub(r"^(\s*)([a-z])", lambda m: m.group(1) + m.group(2).upper(), sentence)  # a swap at the start
    if STACKED_VEHICLE.search(sentence) and "?" in sentence:
        return (" " if sentence[:1].isspace() else "") + "What are you driving?"
    if GUESS.search(sentence):
        return ""
    return sentence


async def sentences(text: Any) -> Any:
    """Hands speech on a sentence at a time so tidy() can see each whole one."""
    buf = ""
    async for chunk in text:
        buf += chunk
        while (m := re.search(r"[.!?](?=\s|$)", buf)) and m.end() < len(buf):
            done, buf = buf[:m.end()], buf[m.end():]
            if out := tidy(done):
                yield out
    if buf and (out := tidy(buf)):
        yield out


async def speakable(text: Any) -> Any:
    """What the AI wrote, minus what nobody should hear: bracketed stage directions, anything after the goodbye
    (it once said "generating final call" out loud), and a reply that is one bare lowercase word ("daylight", before a booking)."""
    seen, depth, first = "", 0, ""
    async for chunk in text:
        out = ""
        for ch in chunk:
            if ch in "([{":
                depth += 1
            elif ch in ")]}":
                depth = max(0, depth - 1)
            elif not depth and ch not in "*_#`":
                out += ch
                seen += ch
                if ch in ".!?" and GOODBYE.search(seen):
                    yield first + out
                    return
        if re.fullmatch(r"\s*(?:[a-z]+\s*)?", seen):  # so far just one bare word: wait for the rest
            first += out
        elif out:
            yield first + out
            first = ""


class Receptionist(Agent):
    def __init__(self, ctx: JobContext, caller_identity: str, caller: str, info: dict[str, Any] | None, openings: list[dict[str, str]] | None = None) -> None:
        super().__init__(instructions=instructions(info, caller, openings))
        self.ctx = ctx
        self.caller_identity = caller_identity
        self.caller = caller
        self.held: dict[str, Any] | None = None
        self.day_checked = False
        self.report: dict[str, Any] | None = None
        self.transferred = False
        self.alerted = False
        self.alerts = 0
        self.spanish = False
        self.alerted_emergency = False
        self.transferring = False
        self.joining = False
        self.joined: set[str] = set()
        self.ended = False
        self.handled_emergency = False
        self.alert_lock = asyncio.Lock()
        self.alert_text = ""
        self.last_said = ""
        self.noisy = False
        self.relayed = 0
        self.told_busy = False
        self.broken = False
        self.voices: list[Any] = []

    async def alert(self, reason: str, emergency: bool) -> bool:
        """Telegram the mechanic. Up to 3 different messages a call, plus one if it turns into an emergency."""
        async with self.alert_lock:
            if (reason != self.alert_text and self.alerts < 3 and not self.alerted_emergency) or (emergency and not self.alerted_emergency):
                try:
                    if (await backend("urgent", {"phone": self.caller, "reason": reason, "emergency": emergency})).get("alerted"):
                        self.alerted = True
                        self.alerts += 1
                        self.alerted_emergency = self.alerted_emergency or emergency
                        self.alert_text = reason
                except Exception as exc:
                    print(f"GID_PHONE urgent alert failed: {exc}")
            return self.alerted

    async def listen(self) -> None:
        """All call long: the mechanic's "jump in" connects him, and "not available" after an alert is passed on."""
        started = datetime.now(timezone.utc)
        while not self.ended and not self.transferred:
            await asyncio.sleep(3)
            try:
                since = max(started, datetime.now(timezone.utc) - timedelta(minutes=4)).isoformat()
                reply = await backend("eta", {"since": since})
                if (asked := reply.get("join")) and asked not in self.joined and not self.joining:
                    self.joined.add(asked)
                    self.joining = True
                    try:
                        await self.bring_in_mechanic()
                    finally:
                        self.joining = False
                elif reply.get("busy") and self.alerted and not self.told_busy and not self.transferring:
                    while self.session.agent_state != "listening" or self.session.user_state == "speaking":
                        await asyncio.sleep(0.5)
                    if not self.ended and not self.told_busy:
                        self.told_busy = True
                        self.session.say(self.line("busy"))
            except Exception as exc:
                print(f"GID_PHONE reply check failed: {type(exc).__name__} {exc}")

    async def bring_in_mechanic(self) -> None:
        """Ring the mechanic in a side room. Only when he presses 1 is he moved into the call; Josh keeps talking until then."""
        if not (OUTBOUND_TRUNK and OWNER_NUMBER):
            print("GID_PHONE jump in asked for, but no outbound trunk is set")
            return
        side, pressed = rtc.Room(), asyncio.Event()
        side_name = f"{self.ctx.room.name}-mechanic"
        token = (api.AccessToken().with_identity("josh").with_grants(api.VideoGrants(room_join=True, room=side_name)).to_jwt())
        side.on("sip_dtmf_received", lambda ev: pressed.set() if ev.digit == "1" else None)
        try:
            await side.connect(os.environ["LIVEKIT_URL"], token)
            print("GID_PHONE ringing the mechanic")
            await self.ctx.api.sip.create_sip_participant(api.CreateSIPParticipantRequest(
                sip_trunk_id=OUTBOUND_TRUNK, sip_call_to=OWNER_NUMBER, room_name=side_name,
                participant_identity="mechanic", wait_until_answered=True, ringing_timeout=Duration(seconds=30),
            ))
            source = rtc.AudioSource(24000, 1)
            await side.local_participant.publish_track(rtc.LocalAudioTrack.create_audio_track("josh", source))
            voice, _ = mouth()
            frames = [ev.frame async for ev in voice.synthesize("It's Josh. I've got your caller on the line. Press 1 to take the call.")]

            async def prompt() -> None:
                for _ in range(3):
                    for frame in frames:
                        await source.capture_frame(frame)
                    await asyncio.sleep(3)

            asking = asyncio.create_task(prompt())
            try:
                await asyncio.wait_for(pressed.wait(), 25)
            finally:
                asking.cancel()
            if self.ended:
                return
            self.transferring = self.transferred = True  # Josh goes quiet from here
            await self.session.interrupt(force=True)
            await asyncio.wait_for(self.session.say(self.line("handoff"), allow_interruptions=False).wait_for_playout(), 8)
            await self.ctx.api.room.move_participant(api.MoveParticipantRequest(
                room=side_name, identity="mechanic", destination_room=self.ctx.room.name))
            self.session.input.set_audio_enabled(False)
            self.report = {"outcome": "other", "summary": f"You took this call yourself. Before that they said: {heard(self.session)[-900:]}"}
            print("GID_PHONE the mechanic is on the call")
        except asyncio.TimeoutError:
            print("GID_PHONE the mechanic didn't press 1; staying with the caller")
        except Exception as exc:
            print(f"GID_PHONE could not connect the mechanic: {type(exc).__name__} {exc}")
            if self.transferred:  # the caller was already told he's coming
                self.transferred = False
                self.session.say(self.line("told_day"))
        finally:
            self.transferring = self.transferred
            await side.disconnect()
            try:
                await self.ctx.api.room.delete_room(api.DeleteRoomRequest(room=side_name))  # drops his voicemail, if that's what answered
            except Exception:
                pass

    @function_tool
    async def find_openings(self, context: RunContext, service: str, from_date: str = "") -> Any:
        """Open appointment times. service is the same value hold_appointment takes. from_date is YYYY-MM-DD when the caller wants a specific day or later; empty means the soonest."""
        try:
            return await backend("openings", {"from": from_date, "service": service})
        except Exception as exc:
            return {"error": f"Calendar unavailable ({exc}). Take a message instead."}

    @function_tool
    async def hold_appointment(
        self, context: RunContext, name: str, address: str, service: str, date: str, time: str,
        vehicle: str = "", problem: str = "", callback_phone: str = "",
    ) -> Any:
        """Hold one open slot for the caller until the mechanic confirms. date is YYYY-MM-DD and time exactly as find_openings gave it (e.g. "2:30 PM")."""
        if self.held:
            return {"held": False, "reason": "Already holding one appointment on this call."}
        if not self.day_checked and (wanted := day_mismatch(heard(context.session), date)):
            self.day_checked = True  # ask once, then trust the answer
            return {"held": False, "next": f"Not held yet: {date} is probably the wrong day. The last day they asked for was '{wanted}'. Ask them to confirm the time you offered on that day, like \"So that's Saturday at nine?\", then hold the one they confirm."}
        try:
            result = await backend("hold", {
                "name": name, "phone": callback_phone or self.caller, "vehicle": vehicle, "address": address,
                "problem": problem, "service": service, "date": date, "time": time,
            })
        except Exception as exc:
            print(f"GID_PHONE hold failed: {exc}")
            result = {"held": False, "reason": "error"}
        print(f"GID_PHONE hold {date} {time}: {result.get('reason') or 'held'}")
        if result.get("held"):
            self.held = result
            return result
        if result.get("reason") == "slot_unavailable":
            return {"held": False, "reason": "That time isn't open.", "open_times": await self.find_openings(context, service, date)}
        if str(result.get("reason", "")).startswith(("Missing", "Need", "Pick")):
            return {**result, "next": "Ask the caller for just that, then try again."}
        # Can't book it here (limit reached, or an error): the mechanic gets the request instead.
        told = await self.alert(f"Wants an appointment I couldn't put on the calendar: {name}, {date} {time}, {vehicle} {service}, {address}. {problem}", False)
        return {"held": False, "next": "Don't try another time, and never say the time is taken or blame the system. "
                + ("Say you've sent their request for that time to the mechanic, and he'll text them to confirm it." if told else "Say the mechanic will reach out to set the time.")}

    def tts_node(self, text: Any, model_settings: Any) -> Any:
        return Agent.default.tts_node(self, sentences(speakable(text)), model_settings)

    def line(self, key: str) -> str:
        return SAY[key][1 if self.spanish else 0]

    def closing(self, no_callback: bool = False) -> str:
        """The goodbye, always with what happens next."""
        if self.held:
            return self.line("bye_booked")
        if no_callback or not self.alerted:
            return self.line("bye_stuck_no" if self.handled_emergency else "bye")
        return self.line(("bye_stuck_" if self.alerted_emergency else "bye_") + ("day" if awake(datetime.now(ARIZONA)) else "night"))

    def note_language(self, said: str) -> None:
        """Two or more Spanish words: switch to a voice that speaks it."""
        if not self.spanish and len({m.group(0).lower() for m in SPANISH.finditer(said)}) >= 2:
            self.spanish = True
            print("GID_PHONE Spanish caller")
            try:
                if self.voices:
                    self.voices[0].update_options(language="es-MX")
                    self.voices[1].update_options(model=VOICE_BACKUP["es"])
            except Exception as exc:
                print(f"GID_PHONE Spanish voice failed: {type(exc).__name__}")

    async def english(self, text: str) -> str:
        if not self.spanish:
            return text
        try:
            ctx = llm.ChatContext.empty()
            ctx.add_message(role="system", content="Translate to English. Reply with only the translation.")
            ctx.add_message(role="user", content=text)
            async with asyncio.timeout(6):
                return f"{(await brain().chat(chat_ctx=ctx).collect()).text.strip()} (they said: {text})"
        except Exception:
            return text

    async def relay(self, answer: str) -> None:
        """During an emergency, send each thing the caller says to the mechanic as it's said."""
        if not self.alerted_emergency or self.relayed >= 15 or not answer.strip() or answer in self.alert_text:
            return
        self.relayed += 1
        asked = self.last_said.strip().split("\n")[-1][-160:]
        async with self.alert_lock:  # keeps the messages in order
            answer, asked = await self.english(answer), "" if self.spanish else asked
            try:
                await backend("urgent", {"phone": self.caller, "reason": answer, "asked": asked, "followup": True})
            except Exception as exc:
                print(f"GID_PHONE relay failed: {exc}")

    async def notify(self, session: AgentSession, reason: str, emergency: bool) -> dict[str, Any]:
        """Message the mechanic and return what to tell the caller. He can text "jump in" to take the call."""
        day = awake(datetime.now(ARIZONA))
        await self.alert(reason, emergency)
        if not self.alerted:
            told = "I can't reach the mechanic this second, but I'll pass this on as soon as we hang up."
        elif day:
            told = "I've reached out to the mechanic. Look out for a call or text shortly."
        else:
            told = "I've messaged the mechanic. It's late, so he may not be available until morning."
        if emergency:
            told = "Oh no, I'm sorry you're stuck. " + told
            then = "Then ask for their exact location.\n" + EMERGENCY_STEPS
        elif self.caller:
            then = "Then ask if there's anything else, unless they're upset. Say goodbye if not. Don't ask for more details."
        else:
            then = "Their number is hidden, so ask only for a number to reach them at."
        return {"next": f'If they sounded upset, start with a few kind words about what they just said. Then, in your own words, in the language the caller is speaking: "{told}" {then}'}

    async def on_user_turn_exceeded(self, ev: Any) -> None:
        """The caller's turn won't end, almost always other people talking near them. Answer what he heard, and from now on
        finish every sentence (background voices were cutting him off)."""
        if self.ended or self.transferring:
            return
        if not self.noisy:
            self.noisy = True
            self._allow_interruptions = False
            print("GID_PHONE loud line: answering a long turn, interruptions off")
        await self.session.generate_reply(
            user_input=(ev.accumulated_transcript or ev.transcript or "")[-700:],
            instructions="The line is loud: other people are talking near the caller, so this is a jumble. Their answer to your last question may be in it; pick it out and ignore everything else. If it isn't there, say the line's a little rough and ask that one question again in a few words. One short reply. Never mention the other people.",
            allow_interruptions=False,
        )

    async def on_user_turn_completed(self, turn_ctx: llm.ChatContext, new_message: llm.ChatMessage) -> None:
        """An emergency is handled here, in code. The AI only says what comes next."""
        said = new_message.text_content or ""
        if NOISE.fullmatch(said):
            raise StopResponse()
        self.note_language(said)
        if not self.held and TIME_QUESTION.search(self.last_said or "") and not TIME_ANSWER.search(said):
            # He asked which time and they answered something else: take the first time instead of asking again (break tests 2026-12-13).
            turn_ctx.add_message(role="system", content="They didn't pick a time. Don't ask again: say you'll go with the first time you offered, take what they just said, and carry on.")
        if self.handled_emergency:
            turn_ctx.add_message(role="system", content=EMERGENCY_STEPS)
            return
        if not EMERGENCY.search(said):
            return
        self.handled_emergency = True
        result = await self.notify(self.session, f'Caller said: "{await self.english(said)}"', True)
        turn_ctx.add_message(role="system", content=f"The mechanic has already been messaged; do not call reach_mechanic. {result['next']}")

    @function_tool
    async def reach_mechanic(self, context: RunContext, reason: str, emergency: bool) -> Any:
        """Alert the mechanic right now. reason: what the caller said, with the location if given. emergency: true only if stranded or in an emergency, false if they just want a person."""
        self.handled_emergency = self.handled_emergency or emergency
        return await self.notify(context.session, reason, emergency)

    @function_tool
    async def check_arrival(self, context: RunContext) -> Any:
        """The caller is waiting on the mechanic today and asks where he is. Asks him and waits up to 30 seconds."""
        since = datetime.now(timezone.utc).isoformat()
        context.session.say(self.line("checking"))
        self.transferring = True  # keeps the silence check quiet
        try:
            await backend("urgent", {"phone": self.caller, "reason": "Asking where you are. Reply here with just the time, like: 20 minutes out. I'll tell them if you answer within 30 seconds.", "emergency": False})
            self.alerted = True
            for i in range(15):
                await asyncio.sleep(2)
                reply = await backend("eta", {"since": since})
                if reply.get("eta"):
                    return {"next": f"Tell them: the mechanic says he's {reply['eta']}."}
                if reply.get("busy"):
                    self.told_busy = True
                    return {"next": "Tell them he's tied up right now, but he'll call or text them as soon as he can."}
                if i == 7:
                    context.session.say(self.line("still"))
        except Exception as exc:
            print(f"GID_PHONE arrival check failed: {exc}")
        finally:
            self.transferring = False
        return {"next": "He hasn't answered yet, he may be driving. Say you'll have the mechanic reach out to them."}

    @function_tool
    async def end_call(self, context: RunContext, outcome: str, summary: str, caller_name: str = "", no_callback: bool = False) -> Any:
        """Hang up after saying goodbye, and leave the mechanic a summary. no_callback: true only if they turned down the fee or don't want the mechanic to reach out."""
        if is_code_call(heard(context.session)):
            return {"ended": False, "next": "Say nothing. The robot is still reading the code and hangs up by itself."}
        if self.held:
            outcome = "booked"
        elif outcome == "booked":  # nothing was held, so it isn't a booking
            outcome = "other"
        self.report = {"outcome": outcome, "summary": summary, "name": caller_name}
        await context.wait_for_playout()
        # Never hang up without a goodbye, and never on someone stranded without saying he'll call.
        if not GOODBYE.search(self.last_said) or (self.alerted_emergency and not no_callback and not CALLBACK.search(self.last_said)):
            try:
                await asyncio.wait_for(context.session.say(self.closing(no_callback), allow_interruptions=False).wait_for_playout(), 20)
            except Exception as exc:
                print(f"GID_PHONE goodbye failed: {type(exc).__name__}")
        await self.hang_up()
        raise StopResponse()  # the call is over; say nothing more

    async def trouble(self, what: str) -> None:
        """The AI or the voice is down (out of credit, an outage). Never leave the caller in silence: tell the mechanic, say so if we still can, hang up."""
        if self.broken or self.ended:
            return
        self.broken = True
        print(f"GID_PHONE broken: {what}")
        await self.alert("The AI phone line broke during this call, so nobody helped them. Please call or text them back.", False)
        self.report = self.report or {"outcome": "other", "summary": f"The AI phone line broke ({what}). They said: {heard(self.session)[-600:] or 'nothing yet'}"}
        try:
            await asyncio.wait_for(self.session.say(self.line("trouble"), allow_interruptions=False).wait_for_playout(), 9)
        except Exception as exc:
            print(f"GID_PHONE could not say it: {type(exc).__name__}")
        await self.hang_up()

    async def hang_up(self) -> None:
        if self.ended:
            return
        self.ended = True
        async with self.alert_lock:  # let the last live detail reach the mechanic first
            pass
        await self.ctx.api.room.delete_room(api.DeleteRoomRequest(room=self.ctx.room.name))


def watch(session: AgentSession, agent: Receptionist) -> asyncio.Task:
    """Keeps a call from going quiet, relays emergency details live, and catches promises the AI didn't keep."""
    started = time.monotonic()
    state = {"last": started, "nudges": 0, "blanks": 0, "checking": False, "quiet_since": started}
    tasks: set[asyncio.Task] = set()

    def finished(t: asyncio.Task) -> None:
        tasks.discard(t)
        exc = None if t.cancelled() else t.exception()
        if exc and "closing" not in str(exc):  # closing: they hung up first, which is fine
            print(f"GID_PHONE background step failed: {type(exc).__name__} {exc}")

    def spawn(coro: Any) -> None:
        t = asyncio.create_task(coro)
        tasks.add(t)
        t.add_done_callback(finished)

    async def answer_anyway() -> None:
        """The AI finished thinking and said nothing. Try once more, then ask them to repeat."""
        if state["checking"]:
            return
        state["checking"], said = True, agent.last_said
        try:
            # Wait for the line to settle: a caller who keeps talking replaces the reply, which looks the same as a blank.
            while time.monotonic() - state["last"] < 1.5:
                await asyncio.sleep(0.2)
        finally:
            state["checking"] = False
        if (agent.ended or agent.transferring or agent.last_said != said or session.agent_state != "listening"
                or session.user_state == "speaking" or is_code_call(heard(session))):
            return
        state["blanks"] += 1
        print(f"GID_PHONE empty reply {state['blanks']}")
        if state["blanks"] == 1:
            session.generate_reply()
        else:
            state["blanks"] = 0
            session.say(agent.line("again"))

    def touch(who: str, ev: Any) -> None:
        state["last"] = time.monotonic()
        if who == "agent" and ev.new_state in ("speaking", "thinking"):
            state["quiet_since"] = None
        elif who == "agent" and ev.new_state == "listening":
            state["quiet_since"] = time.monotonic()
        if who == "agent" and ev.new_state == "speaking":
            state["blanks"] = 0
        elif who == "agent" and ev.new_state == "listening" and ev.old_state == "thinking":
            spawn(answer_anyway())
        print(f"GID_PHONE +{state['last'] - started:.1f}s {who} {ev.new_state}")

    async def short_answer(said: str) -> None:
        """A quick "yeah" over the end of his sentence is too short to interrupt him, so answer it once he's done."""
        turns = sum(getattr(i, "role", "") == "user" for i in session.history.items)
        while session.agent_state == "speaking":
            await asyncio.sleep(0.1)
        await asyncio.sleep(1.2)
        if (agent.ended or agent.transferring or session.agent_state != "listening" or session.user_state == "speaking"
                or turns != sum(getattr(i, "role", "") == "user" for i in session.history.items)):
            return
        if all(w in re.findall(r"\w+", agent.last_said.lower()) for w in re.findall(r"\w+", said.lower())):
            return  # his own echo
        print(f"GID_PHONE answering a short reply: {said}")
        session.generate_reply(user_input=said)

    def on_text(ev: Any) -> None:
        state["last"] = time.monotonic()
        said = ev.transcript.strip()
        if said:
            state["nudges"] = 0
        if not NOISE.fullmatch(said) and ev.is_final and len(said.split()) < 3 and session.agent_state == "speaking":  # under min_words: too short to interrupt him
            spawn(short_answer(said))

    async def keep_promise(said: str) -> None:
        await asyncio.sleep(1.5)  # a real tool call lands well inside this
        if agent.alerted or agent.transferring or session.agent_state != "listening":
            return
        print("GID_PHONE promised the mechanic without calling the tool; doing it now")
        await agent.notify(session, f"Asked for the mechanic. They said: {heard(session)[-300:]}", False)
        # Fixed words: asking the AI for them once came back empty.
        session.say(agent.line("told_day" if awake(datetime.now(ARIZONA)) else "told_night"))

    async def pass_on() -> None:
        before = agent.alerts
        await asyncio.sleep(4)
        if agent.alerts == before and not agent.ended and not agent.alerted:
            print("GID_PHONE said it would tell the mechanic and didn't; telling him now")
            await agent.alert(f"Told the caller you'd reach out. They said: {await agent.english(heard(session)[-400:])}", False)

    async def make_booking() -> None:
        await asyncio.sleep(1.5)  # a real hold call lands well inside this
        if agent.held or agent.ended or session.agent_state != "listening":
            return
        print("GID_PHONE said booked without holding; holding now")
        session.generate_reply(instructions="You just told the caller they're booked, but you never called hold_appointment, so nothing is held. Call hold_appointment now with what you have. If something is missing, ask for that one thing. Then say what its result tells you.")

    async def finish() -> None:
        await asyncio.sleep(3)  # end_call normally gets there first, with a summary
        if not agent.ended and not agent.report and session.agent_state == "listening" and session.user_state != "speaking":
            print("GID_PHONE said goodbye without hanging up; hanging up now")
            await agent.hang_up()

    def on_item(ev: Any) -> None:
        text = getattr(ev.item, "text_content", None) or ""
        if getattr(ev.item, "role", "") == "user":
            print(f"GID_PHONE +{time.monotonic() - started:.1f}s heard: {masked(text)}")
            spawn(agent.relay(text))
        elif getattr(ev.item, "role", "") == "assistant":
            agent.last_said = text or agent.last_said
            print(f"GID_PHONE +{time.monotonic() - started:.1f}s said: {masked(text)}")
            if PROMISE.search(text) and not agent.alerted:
                spawn(keep_promise(text))
            elif PASS_ON.search(text) and not JUST_DETAILS.search(text) and not agent.alerted and not GOODBYE.search(text):
                spawn(pass_on())
            if BOOKED_CLAIM.search(text) and not agent.held:
                spawn(make_booking())
            if GOODBYE.search(text):
                spawn(finish())

    session.on("agent_state_changed", lambda ev: touch("agent", ev))
    session.on("user_state_changed", lambda ev: touch("caller", ev))
    session.on("user_input_transcribed", on_text)
    session.on("conversation_item_added", on_item)

    def on_error(ev: Any) -> None:
        if not getattr(ev.error, "recoverable", False):  # the backups already failed too
            spawn(agent.trouble(str(getattr(ev.error, "type", "error"))))

    session.on("error", on_error)

    async def loop() -> None:
        while True:
            await asyncio.sleep(0.5)
            since = state["quiet_since"]
            if (since and session.user_state == "speaking" and session.agent_state == "listening" and not agent.ended
                    and not agent.transferring and time.monotonic() - since > LONG_TURN_SECONDS):
                # Other people talking near the caller keep the turn open forever: end it and answer, uninterruptible.
                state["quiet_since"] = None
                agent.noisy, agent._allow_interruptions = True, False
                print("GID_PHONE loud line: ending a long turn")
                try:
                    session.commit_user_turn()
                except Exception as exc:
                    print(f"GID_PHONE commit failed: {type(exc).__name__}")
            if agent.transferring or session.agent_state == "speaking" or session.user_state == "speaking":
                state["last"] = time.monotonic()
                continue
            working = session.agent_state == "thinking"
            if time.monotonic() - state["last"] < (WORKING_SECONDS if working else QUIET_SECONDS) or is_code_call(heard(session)):
                continue
            state["last"] = time.monotonic()
            if not working:
                state["nudges"] += 1
            print(f"GID_PHONE quiet line, nudge {state['nudges']} working={working}")
            try:
                if working:
                    session.say(agent.line("working"))
                elif re.search(r"anything else|algo m[aá]s", agent.last_said, re.I):
                    # A quiet "no" to "anything else?" often never reaches us (2026-12-12): close instead of "You still there?".
                    await session.say(agent.closing(), allow_interruptions=False)
                    await agent.hang_up()
                    return
                elif state["nudges"] < 2:
                    session.say(agent.line("there"))
                else:
                    await session.say(agent.line("lost"), allow_interruptions=False)
                    await agent.hang_up()
                    return
            except Exception as exc:
                print(f"GID_PHONE nudge failed: {type(exc).__name__}")

    return asyncio.create_task(loop())


# Always take the call. By default a busy moment (a call starting, a restart) marks him unavailable
# for a few seconds, and there's no second server to take that caller.
# 120 s at hang-up: the call log waits for Twilio's recording.
server = AgentServer(load_threshold=float("inf"), shutdown_process_timeout=120)


@server.rtc_session(agent_name=AGENT_NAME)
async def receptionist(ctx: JobContext) -> None:
    participant = await ctx.wait_for_participant()
    # Phone calls only: this agent must never serve a browser or any other room.
    if participant.kind != rtc.ParticipantKind.PARTICIPANT_KIND_SIP:
        print(f"GID_PHONE refused non-SIP participant kind={participant.kind}")
        ctx.shutdown(reason="not a phone call")
        return

    caller = participant.attributes.get("sip.phoneNumber", "")
    call_sid = participant.attributes.get("sip.twilio.callSid", "")  # links the email to Twilio's recording
    print(f"GID_PHONE twilio call {call_sid or 'unknown'}; sip attributes: {sorted(k for k in participant.attributes if k.startswith('sip.'))}")
    started = time.monotonic()
    info, openings = await asyncio.gather(backend("info"), backend("openings"), return_exceptions=True)
    if isinstance(info, BaseException):
        print(f"GID_PHONE info unavailable: {info}")
        info = None
    if isinstance(openings, BaseException):
        print(f"GID_PHONE openings unavailable: {openings}")
        openings = None

    agent = Receptionist(ctx, participant.identity, caller, info, openings)
    voice, agent.voices = mouth()
    # Flux decides when the caller is done talking; the defaults would use LiveKit's credit.
    session = AgentSession(stt=ears(), llm=brain(), tts=voice, turn_handling=TURNS)

    async def report() -> None:
        said = heard(session)
        if is_code_call(said):
            agent.report = {"outcome": "other", "summary": f"Verification call, word for word: {said[-1200:]}"}
        r = agent.report or {
            "outcome": "booked" if agent.held else "other",
            "summary": await dropped_summary(transcript(session.history.items), said),
        }
        try:
            await backend("call_summary", {
                "phone": caller, "name": r.get("name", ""), "outcome": r["outcome"], "summary": r["summary"],
                "transferred": agent.transferred, "seconds": int(time.monotonic() - started),
            })
        except Exception as exc:
            print(f"GID_PHONE call_summary failed: {exc}")
        if is_code_call(said):
            return
        # The emailed call log waits for Twilio's recording, so the Telegram summary above isn't held up.
        log = transcript(session.history.items)
        try:
            audio = await call_recording(call_sid)
        except Exception as exc:
            print(f"GID_PHONE recording download failed: {type(exc).__name__}")
            audio = b""
        try:
            await backend("call_log", {
                "phone": caller, "name": r.get("name", ""), "outcome": r["outcome"], "summary": r["summary"],
                "seconds": int(time.monotonic() - started), "transcript": log, "call_sid": call_sid,
                "recording": base64.b64encode(audio).decode() if len(audio) < 6_000_000 else "",
            }, timeout=60)
        except Exception as exc:
            print(f"GID_PHONE call_log failed: {exc}")

    ctx.add_shutdown_callback(report)

    async def tell_owner() -> None:
        try:
            await backend("call_started", {"phone": caller})
        except Exception as exc:
            print(f"GID_PHONE call_started failed: {exc}")

    async def hard_limit() -> None:
        # ponytail: fixed cap per call; raise RECEPTIONIST_MAX_CALL_SECONDS if real calls hit it.
        await asyncio.sleep(MAX_CALL_SECONDS)
        if agent.transferred:
            return
        await session.say(agent.line("limit"), allow_interruptions=False)
        await ctx.api.room.delete_room(api.DeleteRoomRequest(room=ctx.room.name))

    await session.start(room=ctx.room, agent=agent, record=False, room_options=room_io.RoomOptions(participant_identity=participant.identity,
        # Free Krisp noise suppression (included on the Build plan): a caller in a loud room on 2026-12-12 drowned him out.
        # ponytail: NC, not voice isolation (only 100 free min/month); switch to noise_cancellation.BVCTelephony() if other voices still get through.
        audio_input=room_io.AudioInputOptions(noise_cancellation=noise_cancellation.NC())))
    timers = [asyncio.create_task(hard_limit()), watch(session, agent), asyncio.create_task(agent.listen()),
              asyncio.create_task(tell_owner())]
    # Once the mechanic is on, either of them hanging up ends the call for both.
    ctx.room.on("participant_disconnected", lambda p: agent.transferred and asyncio.ensure_future(agent.hang_up()))
    session.on("close", lambda _ev: [t.cancel() for t in timers])
    await session.say(GREETING, allow_interruptions=False)  # line noise at pickup used to chop this up


if __name__ == "__main__":
    cli.run_app(server)
