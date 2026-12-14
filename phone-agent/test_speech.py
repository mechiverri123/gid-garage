"""python test_speech.py: what Josh may say out loud."""
import asyncio
from datetime import date

from types import SimpleNamespace as Item

import agent
from agent import day_mismatch, sentences, speakable, transcript


async def said(*chunks):
    async def src():
        for c in chunks:
            yield c
    return "".join([c async for c in speakable(src())])


async def spoken(*chunks):
    async def src():
        for c in chunks:
            yield c
    return "".join([c async for c in sentences(src())])


async def main():
    assert await spoken("Got it, a Versa", ". What year, make, and model is it?") == "Got it, a Versa. What are you driving?"
    assert await spoken("Gotcha. That squealing usually means new pads. What are you driving?") == "Gotcha. What are you driving?"
    assert await spoken("A click like that could be the starter. Do you know the engine size?") == " Do you know the engine size?"
    assert await spoken("We're at 1.5 miles. Ok") == "We're at 1.5 miles. Ok"
    assert await spoken("Yeah, we can do that.") == "Yeah, we can do that."
    assert await spoken("Yeah, we can definitely do that. Is there anything else I can help you with today?") == "Yeah, we can do that. Anything else I can help with?"
    assert await spoken("Who do I have the pleasure of speaking with?") == "And what's your name?"
    from datetime import datetime as dt
    noon = dt(2026, 12, 13, 12, tzinfo=agent.ARIZONA)
    assert agent.availability([{"date": "2026-12-14"}], noon).startswith("We don't have anything open today")
    assert agent.availability([{"date": "2026-12-13"}], noon).startswith("We might be able to get you in today")
    assert agent.availability(None, noon) == "He'll reach out to see when we can get you scheduled."
    assert agent.availability([{"date": "2026-12-14"}], noon.replace(hour=23)).startswith("It's late")
    assert await spoken("No problem at all, he can look it up.") == "No problem, he can look it up."
    assert await said("day", "light") == ""
    assert await said("yeah", " we can", " do that.") == "yeah we can do that."
    assert await said("Sure") == "Sure"
    assert await said("okay", ".") == "okay."
    assert await said("claro que", " sí") == "claro que sí"
    assert await said("Thanks. Goodbye! generating call") == "Thanks. Goodbye!"
    assert await said("goodbye", "! more") == "goodbye!"
    assert await said("Got it [hangs up] now.") == "Got it  now."
    fri = date(2026, 12, 11)
    assert day_mismatch("oil change / tomorrow morning / the first one", "2026-12-11", fri)
    assert not day_mismatch("tomorrow morning / the first one", "2026-12-12", fri)
    assert not day_mismatch("not today, what about Saturday", "2026-12-12", fri)
    assert day_mismatch("Saturday / wait, Sunday", "2026-12-12", fri)
    assert not day_mismatch("the first one", "2026-12-11", fri)
    assert day_mismatch("mañana en la mañana / la primera", "2026-12-11", fri)
    assert not day_mismatch("el sábado en la mañana", "2026-12-12", fri)
    log = transcript([
        Item(type="message", role="system", text_content="secret rules", created_at=0),
        Item(type="message", role="assistant", text_content="Hi, this is Josh.", created_at=100),
        Item(type="message", role="user", text_content="card is 4242 4242 4242 4242, call 928-555-0100", created_at=165),
        Item(type="function_call", name="find_openings", arguments="{}", created_at=166),
        Item(type="function_call_output", output="[]", created_at=167),
        Item(type="message", role="assistant", text_content="Oh,", interrupted=True, created_at=168)])
    assert log.splitlines() == ["0:00  Josh: Hi, this is Josh.", "1:05  Caller: card is [card number removed], call 928-555-0100",
                                "1:06     [Josh used find_openings: {}]", "1:07     [result: []]", "1:08  Josh: Oh, [cut off]"], log
    print("ok")


asyncio.run(main())
