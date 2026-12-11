"""python test_speech.py: what Josh may say out loud."""
import asyncio
from datetime import date

from agent import day_mismatch, speakable


async def said(*chunks):
    async def src():
        for c in chunks:
            yield c
    return "".join([c async for c in speakable(src())])


async def main():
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
    print("ok")


asyncio.run(main())
