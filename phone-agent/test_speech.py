"""python test_speech.py: what Josh may say out loud."""
import asyncio
from datetime import date

from types import SimpleNamespace as Item

from agent import day_mismatch, sentences, speakable, tidy, transcript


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
    from agent import caller_names, unnamed
    from agent import EMERGENCY, WANTS_PERSON
    for words in ("I'm currently on Interstate forty just east of exit one fifty one.", "I need something today to get on the road again."):
        assert EMERGENCY.search(words), words
    for words in ("It shakes when I'm on the highway.", "I live off Route 66.", "It clunks on the freeway."):
        assert not EMERGENCY.search(words), words
    assert WANTS_PERSON.search("Can I speak to a real person?") and not WANTS_PERSON.search("How long does it take?")
    from agent import still_asking, caller_done
    assert caller_done("Nope, that's it. Thanks.") and caller_done("alright thanks bye")
    assert not caller_done("Got it.") and caller_done("Okay, sounds good.")
    assert not caller_done("okay I'll hold on") and not caller_done("Hello? Is this the mechanic?")
    assert still_asking("I'll hold on / Hello? Is this the mechanic?")
    assert not still_asking("okay / Alright, thanks. Bye.")
    assert not still_asking("Is that all? / Nope, that's it.")
    from agent import opening_slots, not_open
    mon = date(2026, 12, 14)  # a Monday
    real = opening_slots([{"date": "2026-12-14", "time": "1:30 PM"}, {"date": "2026-12-15", "time": "9:00 AM"}])
    assert not_open("We have availability tomorrow at eleven, does that work?", real, date(2026, 12, 13)) == [("2026-12-14", 11, 0)]
    assert not_open("We have availability tomorrow at nine", real, date(2026, 12, 13)) == [("2026-12-14", 9, 0)]
    assert not not_open("We have availability today at one thirty, or Tuesday at 9", real, mon)
    assert not not_open("We do have one thirty open, at 1:30", real, mon)
    names = caller_names("Hey. My name is Michael. / I'm located in Parkside")
    assert names == {"Michael"}, names
    assert unnamed("Hey Michael, how can we help you today?", names) == "Hey, how can we help you today?"
    assert unnamed("Thanks, Michael.", names) == "Thanks."
    assert caller_names("this is just a question") == set()
    assert (await spoken("Oof. Yeah, that clunk is worth a look.")).strip() == "Yeah, that clunk is worth a look."
    assert (await spoken("Oh no, sorry to hear about that. What's the year, make and model of your vehicle?")).strip() == "What's the year, make and model of your vehicle?"
    assert tidy("Oh no, I'm sorry you're stuck out there.") == ""
    assert tidy("Sorry, which part was that?") == "Sorry, which part was that?"
    assert tidy("Sorry, I missed that. Say that one more time?") == "Sorry, I missed that. Say that one more time?"
    assert tidy("Ugh, that's the last thing you need. Where is it parked?") == "Where is it parked?"
    assert tidy("Ah, gotcha, a dying battery is definitely no fun.") == ""
    assert tidy("Sorry to hear that, what's the year, make and model?") == "What's the year, make and model?"
    assert tidy("Podemos hacer un cambio de aceite para un Honda Civic 2016.") == "Podemos hacer un cambio de aceite para un Honda Civic 2016."
    assert tidy("No problem, thanks for calling. Have a great day!PAD_FOR_TOOL_CALL_END_OF_STRING_INSTRUCTION") == "No problem, thanks for calling. Have a great day!"
    assert tidy("We don't have any availability in the schedule today, but we can take a look starting Friday at one thirty, does that work?") == "The soonest we can take a look is Friday at one thirty, does that work?"
    assert tidy("1200 West Kaibab Lane, anotado.", True) == "1200 West Kaibab Lane, anotado."
    assert unnamed("Wilbur, got it.", {"Wilbur"}) == "Got it."
    assert caller_names("I'm at 300 West Route 66 / Dan.") == {"Dan"} and caller_names("Tyler Sophie.") == {"Tyler"}
    assert caller_names("Yes. / Okay. / Friday.") == set()
    assert caller_names("Name's Tyler.") == {"Tyler"} and caller_names("My name's Harold.") == {"Harold"}
    assert await spoken("2700 South Lone Tree Road, got it.") == "twenty seven hundred South Lone Tree Road, got it."
    assert await spoken("4650 East Route 66, and 1820 Plaza Way.") == "forty six fifty East Route 66, and eighteen twenty Plaza Way."
    assert await spoken("It's 1005 N Beaver.") == "It's ten oh five N Beaver."
    assert await spoken("2017 Chevrolet Equinox, got it.") == "twenty seventeen Chevrolet Equinox, got it."
    assert await spoken("A 2004 Jeep and a 1994 Silverado.") == "A two thousand four Jeep and a nineteen ninety four Silverado."
    assert await spoken("Our 2020 price is fine.") == "Our twenty twenty price is fine."
    assert await spoken("Got it, a Versa", ". What year, make, and model is it?") == "Got it, a Versa. What year, make, and model is it?"
    assert await spoken("Gotcha. That squealing usually means new pads. What are you driving?") == "Gotcha. What are you driving?"
    assert await spoken("A click like that could be the starter. Do you know the engine size?") == " Do you know the engine size?"
    assert await spoken("We're at 1.5 miles. Ok") == "We're at 1.5 miles. Ok"
    assert await spoken("Yeah, we can do that.") == "Yeah, we can do that."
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
