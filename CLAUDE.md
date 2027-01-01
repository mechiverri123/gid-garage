# CLAUDE.md — GID Garage / Jarvis
## Permanent repo instructions + exact current project status

This file is intended to be the primary handoff/instruction file for Claude Code.

The project is a real production system for **GID Garage**, a mobile mechanic business.
Treat all business data, customer data, schedules, payments, outbound messages, and automation as production-critical.

---

# 0. PERMANENT ARCHITECTURE RULE — CLOUDFLARE ZERO TRUST ROUTES

**All Cloudflare Zero Trust protected-hostname/destination slots are used up.** No new destination can be added.

- Any route (UI or API) that needs Cloudflare Access protection **must live under an existing protected tree**:
  - `/jarvis/*`
  - `/admin/*`
  It then inherits the existing Access application automatically.
- **Do not** create new protected top-level routes (`/seo-data`, `/tools`, `/settings`, `/analytics`, `/growth`, …). If it needs Access, nest it: e.g. `functions/jarvis/<name>.js` → `/jarvis/<name>`.
- A top-level route is fine only if it genuinely does **not** need Zero Trust. Examples: public pages, webhooks with their own signature or secret, and cron endpoints like `/seo-sync`.
- Access-protected functions must still verify the Access JWT server-side with `verifyAccess()` in `functions/_lib/access-auth.js` (signature, issuer, audience, expiry). Header presence alone is not auth. Older admin endpoints that only check header presence predate this rule.
- **`/seo-sync` is the deliberate exception.** It's server-to-server: Supabase `pg_cron` calls it with `X-GID-SEO-Secret`, verified in constant time against `SEO_SYNC_SECRET`. It must stay **outside** Access and must never gain a header-based admin bypass.
- **The Access app matches every path that *starts with* `jarvis`,** not only `/jarvis/*`. So `/jarvis-telegram`, `/jarvis-proactive` and `/jarvis-business` get a 302 to the Access login page. That caused the Telegram, reminder and voice-tool outage found on 2026-09-28.
- **Server-to-server hooks live under `/hooks/*`** (outside Access). Each is a one-line re-export of its handler, and its own shared secret is its auth:
  - `/hooks/telegram`: the Telegram webhook URL.
  - `/hooks/proactive`: the `pg_cron` target.
  - `/hooks/business`: the voice agent's business tools.
  Never point a webhook, cron job or agent at a `/jarvis*` path.
- Preserve this rule in every future architecture change or refactor.


# 0.45 PERMANENT TIME, TIMEZONE & MONEY INTEGRITY RULES

**Production timezone:** GID Garage operates in Arizona. Business-day/month boundaries and human-facing local times use `America/Phoenix`. Never use the browser/server's implicit timezone for business logic.

## Database timestamp contract

- Every column representing a real instant/event MUST be PostgreSQL `timestamptz` (`timestamp with time zone`). Examples: `created_at`, `updated_at`, `paid_at`, `signed_at`, `sent_at`, `completed_at`, `cancelled_at`, webhook/event timestamps, audit timestamps.
- NEVER create or migrate a real event timestamp as `timestamp without time zone`.
- Date-only concepts (scheduled service date, birthday, reporting date when intentionally date-only) may use PostgreSQL `date`.
- A local wall-clock value should only use a timezone-less type when it intentionally has no instant/timezone semantics; document that exception next to the schema.
- Application writes for real instants must be UTC ISO-8601 (`new Date().toISOString()`) or database `now()`. Preserve the offset/`Z` end-to-end.
- Never strip `Z`/offsets before persisting or parsing. Never append `Z` to an unknown timezone-less value as a guess.
- For legacy `timestamp without time zone` migrations, first determine what timezone the stored values actually represent. If they were produced from UTC ISO timestamps, convert with `USING column AT TIME ZONE 'UTC'`. Do not blindly convert historical data.

## Display and business-boundary contract

- Display customer/business times explicitly in `America/Phoenix` unless a feature explicitly requires another zone.
- "Today", "this week", "this month", reports, revenue periods, calendar boundaries and day grouping MUST be resolved in `America/Phoenix`, not UTC and not the runtime machine timezone.
- Do not derive a Phoenix business date with `toISOString().slice(0,10)`; that is a UTC date. Use the project's timezone helpers.
- Do not parse date-only `YYYY-MM-DD` strings through `new Date(dateString)` for calendar logic; JS interprets them as UTC. Keep date-only values as date-only strings or use the shared Phoenix date helpers.
- Centralize timezone conversion. Do not scatter ad-hoc `new Date(...)`, `toLocaleString(...)`, manual `-7 hours`, or offset arithmetic through components. Arizona has no DST, but still use the IANA zone `America/Phoenix`, never a hard-coded `-07:00` as the architecture.

## Canonical money/accounting contract

- `payments[]` payment events are the canonical source for **when cash was collected**. Each payment's timestamp determines the accounting period.
- `paid_at` is job/status metadata (when the job became fully paid), NOT a substitute for individual payment timestamps when allocating revenue by day/month.
- Revenue, sales tax, net profit, paid-job/reporting counts, charts, Jarvis answers, Money mode and exports MUST use the same canonical shared accounting functions. Never implement a second period calculation in a UI component.
- Partial payments that cross day/month/year boundaries must be allocated by their actual payment timestamps. Never assign the whole invoice to the final `paid_at` period.
- If legacy data has `amount_paid` greater than the sum of recorded `payments[]`, synthesize only the missing remainder at the best verified payment timestamp; never double-count the invoice.
- Net profit for a period must be derived from the same collected-payment basis as revenue. Tax and job-level costs must be allocated consistently by the canonical business-metrics logic.
- Card/processing fees must be identified from the actual payment processor/method metadata (including Tap to Pay/Stripe IDs), not one fragile display-string equality.
- Money displayed by Admin, Jarvis, Money mode, reports and exports must reconcile to the same canonical functions.

## Required checks before shipping any time/money change

1. Search schema/migrations for newly introduced `timestamp without time zone`; reject it for real event timestamps.
2. Search changed code for UTC-date shortcuts (`toISOString().slice(0, 10)`), implicit `new Date('YYYY-MM-DD')`, manual timezone offsets, and duplicate revenue/profit math.
3. Run the focused money/time regression tests plus normal typecheck/build/tests.
4. Maintain boundary regression tests covering at minimum:
   - Sep 30 5:xx PM Phoenix represented as Oct 1 00:xxZ stays in September.
   - Oct 1 local payment stays in October.
   - signed/paid timestamps display the original Arizona wall time.
   - partial payments on opposite sides of a month boundary allocate correctly.
   - revenue and net-profit period filters cannot disagree about which payment belongs to the period.
5. For a database migration, provide the owner with additive/safe SQL and a verification query. Never silently reinterpret production timestamps.

**Incident that established this rule (2026-10-01):** `bookings.paid_at`, `signed_at`, and `created_at` were `timestamp without time zone` even though the app wrote UTC ISO timestamps. PostgreSQL/Supabase discarded the timezone semantics. This made Sep 30 Arizona payments appear as Oct 1 to some calculations, caused Revenue and Net Profit to disagree, and displayed a 1:27 PM Arizona signature as 8:27 PM. These columns were migrated to `timestamptz`. Do not reintroduce this class of bug.

---
# 0.46 AI PHONE RECEPTIONIST (2026-12-11)

- **What it is:** `phone-agent/`, a separate LiveKit Cloud agent (`gid-receptionist`). Google Voice forwards calls to its LiveKit number, and it answers every call (owner decision). Setup: `phone-agent/README.md`.
- **Its only access:** `POST /hooks/receptionist` (`functions/_lib/receptionist.js`), authenticated by `RECEPTIONIST_SECRET` and never the Jarvis secret. The actions are `info` (public site wording and the owner's phone answers), `openings`, `hold`, `urgent`, `eta` and `call_summary`. **Never give it job, customer or money tools.** The agent refuses any participant that isn't a phone (SIP) call.
- **The call, in the owner's words (roleplay 2026-12-13):** the greeting is "Hi, this is Josh, the virtual assistant at Get It Done Garage. How can we help?" (owner, 2026-12-17: shorter, after 6 of 14 callers hung up silent; the name is asked right after the service address); then the issue, "What's the year, make and model of your vehicle?" (repeated back), "Are you located in the Flagstaff area?", "What's a good service address to put on file?", the soonest real opening offered as "does that work, or is there another time?" (never held; other days via `find_openings`, noted for the mechanic), then `reach_mechanic` with `new_job`, "look out for a text or call from him at this number", and "Thanks for calling Get It Done Garage. Have a great day!" The four example calls in `instructions()` are the owner's; change them only with him. His own phrases aren't filtered anymore. After hours starts at 5 PM (`awake`; owner kept 5 PM, 2026-12-18): "it might not be until tomorrow"; a stranded caller hears that he might not be able to make it out or call back until the morning (`notify`, `bye_stuck_night`). Stranded: "Try your best to stay as safe as possible", never advice either way, and no 911 line (owner). `hold_appointment` is kept but not a tool; re-add `@function_tool` to turn holds back on. The hold notes below describe that mode.
- **Live call page (owner, 2026-12-13):** `/jarvis/phone` (`src/phone/LiveCall.tsx`, Access) shows the current or last call line by line, polling `/jarvis/live-call` every second. Josh posts each line and event (Telegram sent, checking openings, call ended) in order through `/hooks/receptionist` `live`/`live_end`; one call is kept in R2 `private/live-call.json` and replaced by the next, never stored in the database (`shared/live-call.js`, tests `tests/live-call.test.js`). Card numbers are masked and caller names removed, the same as his speech. A **Jump in** button on the page (`requestJoin`, POST `/jarvis/live-call`) does the same as texting "jump in": `eta` returns it for that room, and Josh rings the owner's cell. **Listen (muted)** (owner: only if truly silent to both sides) rings his cell into a side room `<call>-listen`; a hidden subscribe-only tap in the call room copies the caller's and Josh's audio into it, and nothing goes back, so he can't be heard by design (`listen_in`). Revoking publish was tried first: the SIP leg never sent audio again after it was granted back (2026-12-13). Jump in while listening says the handoff line and moves him into the call (`unmute_listener`). Saved to the home screen it is its own app, "Josh Live" (`public/manifests/phone.json`).
- **Holds:** a held slot is a real BOOKED job with `garage_notes = HOLD_NOTE`, so the website calendar sees the slot as taken.
  - The lead is `source: phone`, `campaign: ai_receptionist`. The proactive website-booking alert doesn't pick it up.
  - Limits: one hold per call, and 2 per caller phone per 24 h (declined ones don't count). When a hold fails, the owner gets the request on Telegram and the caller is told he'll text; Josh never invents a reason or a time (`hold_appointment` returns the exact next step, and live openings are loaded into the prompt at pickup).
  - The owner gets a Telegram message with Confirm / Decline (`rcpt:ok|no:<id>`, handled in `jarvis-telegram.js`).
  - Confirm keeps the job and marks the lead booked. Decline runs `cancelJobPlan` and marks the lead lost.
  - Either way the owner gets a text to paste in Google Voice. Both buttons act only while the hold note is still on the job.
- **Phone-only rules (owner, 2026-12-10):** it says "Get It Done Garage", never "GID" (`spokenName`); it offers and holds nothing before 9 AM (`PHONE_EARLIEST_HOUR`; the website keeps its 5 AM weekend slots); the owner's service list is `PHONE_NOT_OFFERED` (turned down), `PHONE_ASK_OWNER` (take details, no hold) and `PHONE_ALSO_OFFERED`. It replaces the SEO catalog's offered/unknown flags on calls.
- **Stranded callers:** LiveKit's own numbers can't transfer calls (a test caller got dead silence), so `reach_mechanic` sends an `urgent` Telegram during the call and the agent keeps talking. A caller who only asks for a human gets a short answer and **no questions** (owner, 2026-12-10): "expect a call or text soon" from 8 AM to 10 PM, otherwise "may not be available until morning" (`awake` in `agent.py`). The owner takes over a live call by texting "jump in" (below).
- **Josh (owner's answers, 2026-12-10):** the agent is "Josh", a virtual assistant. Voice: Perseus (xAI, owner picked it 2026-12-13 over Atlas; he doesn't want female voices), backup Neptune (Deepgram). What he says to common questions is `PHONE_ANSWERS` (the owner's own wording; change it there), how he talks is `instructions()` in `agent.py`: one question at a time, never loops, always honest about being a virtual assistant.
  - **Same-day, phone only:** `isPhoneBookable` allows today when the call is before noon, with 2 h notice and done by about 5 PM. The website stays next-day. Offers keep 2 h clear around booked jobs.
  - **Reschedules, past-job complaints, "no idea what's wrong":** never handled on the call; they alert the owner, who calls or texts.
  - **"Where's the mechanic?"** (`check_arrival`): asks on Telegram and polls `eta` for 30 s. `parseEta` accepts only a plain arrival time, so nothing else the owner types can reach a caller. It reads `jarvis_text_messages`; the Telegram bridge is untouched.
  - **Mobile fee (owner, 2026-12-11):** $25 on every visit, already inside the $79.99 and $99.99 (his invoices split them that way); $3/mile past 30 miles is extra. The $99.99 does not go toward the repair.
  - **"not available"** texted to Jarvis within 3 minutes of an alert: Josh tells the caller he's tied up and will get back to them (`parseBusy`, strict like `parseEta`).
  - **Noise and echo (2026-12-11):** his own voice echoing off the caller's phone kept pausing him, which sounded like a bad line. It takes two real words to interrupt him (`TURNS`), the greeting can't be interrupted, lone filler words are ignored (`NOISE`), and a one-word answer said over him is answered once he finishes (`short_answer`).
  - **Not in the facts** (holidays, hiring, policies): he says he's not sure and alerts the owner. Audio is recorded by Twilio, not the agent (`record=False` stays).
  - **Outage or no credit:** `trouble()` messages the owner, says so if the voice still works, and hangs up.
  - **Goodbyes (owner, 2026-12-11):** a stranded caller got "have a good one, goodbye" and couldn't tell if he'd be called. Every goodbye now says what happens next, in fixed words (`closing()` and the `bye_*` lines in `agent.py`), and emergency replies stay calm and plain: no "oh no", "sorry to hear that" or other sympathy lines (owner, 2026-12-17: "nobody wants to hear pathos language from a robot"; `PATHOS` in `tidy()` strips them). AI practice calls (2026-12-17, 12 personas, a Gemini caller in text): a yes to the offered time gets "Perfect." and the send, never "I'll note that time preference"; "nothing today" only for callers who asked for today (`tidy` rewrites it); leaked tokens like `PAD_FOR_TOOL_CALL...` and "Got you down." are dropped; a Spanish call keeps numbers as digits and gets the Spanish goodbye.
  - **Leaks (owner, 2026-12-11):** any leak, even a named part: "usually with any leak like that we like to get a diagnosis first, I'll let the mechanic know and he can reach out with more details". Short, no reasons, no price unless asked, not booked (a speech about fees makes people hang up). Jobs with no listed price (`PHONE_ALSO_OFFERED`): say yes, take the vehicle and name, message the owner. Oil light: ask red can or reminder before offering anything. Jobs on no list: never a yes or no.
  - **Guards from the break tests (2026-12-11):** engine size is asked on every repair, once, as its own question; `day_mismatch` blocks a hold that isn't on the last day the caller named until they confirm it; `speakable` drops a lone stray word. He never names a possible cause, never says open or closed on a holiday, and never hangs up on someone upset. From the Tuba City call (2026-12-12): no times offered before he knows the job and the town, never guesses a different town (asks to spell it), a distance no is kind and followed by "anything else?", and silence after "anything else?" gets the goodbye instead of "You still there?" (a quiet "no" there often isn't heard). A caller who wants it today or ASAP hears the soonest day in the very next reply (owner, 2026-12-12: Taylor was strung along through name and address before hearing "Monday" and hung up); if that's too late, Josh messages the owner. Loud rooms (2026-12-12, a caller's family talking drowned him out and he went silent): free Krisp noise suppression `noise_cancellation.NC()` on his audio input (LiveKit Build plan includes it; voice isolation `BVCTelephony` only has 100 free min/month), and he ignores talk not aimed at him and answers a question asked with a goodbye. A caller who hangs up mid-call still reaches the owner as a lead (`dropped_summary`: name/vehicle/problem in 2 sentences, plus their words); after two missed answers he says the line's rough, calls `reach_mechanic` and ends; interrupting him takes 3 words (`TURNS`). Human break tests (2026-12-13, ~20 messy callers): code now rewrites "year, make and model" to "What are you driving?" and drops a sentence that guesses a cause (`tidy`/`sentences` before TTS); "got you down" without a hold makes him hold (`BOOKED_CLAIM`/`make_booking`); a non-time answer to "which time?" takes the first time (`TIME_QUESTION`); never re-ask once they've moved on; oil $79.99 vs diag $99.99 never mixed; pre-purchase inspection $175 flat, private sellers only, and "inspection" for a problem on their own car is the $99.99 diagnostic (owner, 2026-12-18); a car dead on a road is an emergency even if they ask for a tow. Loud-room audio test (2026-12-13, synthetic family chatter mixed under the caller): background voices kept Flux's turn open 35+ s and he said nothing. Now `watch()` ends a turn that's been "caller speaking" for `LONG_TURN_SECONDS` (10) with no reply (`commit_user_turn`), and turns interruptions off for the rest of the call (`agent.noisy`); `user_turn_limit` + `on_user_turn_exceeded` back it up. Retest: he answered at 19 s, never got cut off, picked out the engine and fell back to the rough-line callback. Tests: `phone-agent/test_speech.py`.
  - **Call transcripts (owner, 2026-12-11):** every call is emailed word for word to info@gidgarage.com (`callLogEmail`, sent by `call_log` through Brevo), with the tools he used. Never stored in the database; card numbers are removed (`masked`). **Audio (owner, 2026-12-11):** Twilio records every call on the "GID receptionist" trunk (`record-from-answer-dual`, caller and Josh on separate tracks; Twilio console → Monitor → Call Recordings). After hang-up the agent waits up to 60 s for the MP3 (`call_recording`, a read-only Twilio key `TWILIO_RECORDINGS_KEY_SID/SECRET` in `/opt/josh/.env`, never the auth token) and sends `call_log`, which emails transcript + attachment; `shutdown_process_timeout=120` allows the wait. Owner chose no announcement in the greeting (Arizona is one-party consent); if asked, Josh says calls may be recorded and never denies it.
  - **Distance (owner, 2026-12-11):** 50 miles from Flagstaff is the hard limit; $3 a mile between 30 and 50. **Diesels and heavy-duty trucks, semis included:** never refused, quoted or booked; he messages the owner. RVs are still a no.
  - **Spanish:** he switches language (Atlas speaks both); everything sent to the owner is in English.
  - **Accounts (2026-12-11):** hearing (Deepgram Flux), voice (xAI) and brain (Google Gemini) run on the owner's own keys in `phone-agent/.env.secrets`; LiveKit only carries the call. Never use LiveKit Inference in `agent.py` (its free credit ran out and the line went dead), including the default turn detector (`TURNS`). Backups from another company: Grok, Neptune/Javier (Deepgram), xAI speech-to-text.
  - **Model:** Gemini 3.5 Flash. Gemma said "I'll let the mechanic know" without doing it; `PASS_ON` in `watch()` catches that too.
- **Never silent (owner, 2026-12-10):** a test caller got dead air after "one moment". The AI had announced the mechanic and never called the tool, so `on_user_turn_completed` handles emergencies in code (`EMERGENCY` words → `notify`), and `watch()` catches a promise made without the tool, relays each emergency answer to Telegram live, asks "Are you still there?" once after 12 s of quiet and then hangs up, and hangs up by itself after a goodbye. Emergency calls follow the owner's script (`EMERGENCY_STEPS`: location, vehicle, what happened, name, OK with the $99.99 diagnostic fee, then goodbye); `brain()` switches to a backup model after a 4 s stall, and speech in/out have fallbacks. `GID_PHONE +Ns` log lines give the timing of each call.
- **Twilio (owner, 2026-12-10):** 480-757-0476 stays on Google Voice, which rings the owner's cell and Josh's number together; texts stay there too (2026-12-11, no number move). Josh's number +1 928-437-0557 sits on the Elastic SIP trunk "GID receptionist" → LiveKit inbound trunk "Twilio GID". **Jump in (2026-12-11):** each call sends the owner a silent Telegram; replying "jump in" (`parseJoin`, strict) rings his cell in a side room from LiveKit outbound trunk `RECEPTIONIST_OUTBOUND_TRUNK` → Twilio termination, and only pressing 1 moves him into the call (`bring_in_mechanic`). Never use a plain SIP transfer: on 2026-12-10 his voicemail answered one and trapped the caller. The trunk's Disaster Recovery URL covers only LiveKit being down: with Josh off, the 928 number rang 50 s and nothing happened (tested 2026-12-11). `/hooks/phone` + `phone-agent/route-calls.cjs` (Josh 12 s, then the owner's cell, plus an alert) is built but NOT switched on, because Google Voice may already ring his cell. Keys: git-ignored `phone-agent/.env.secrets`.
- **Hosting (2026-12-11):** DigitalOcean server 134.199.227.95 ($16/month, SFO3), systemd service `josh`, runs as a restricted user, restarts itself after a crash or reboot, keys in `/opt/josh/.env`. After changing `agent.py`, run `bash phone-agent/deploy.sh` (pushing to GitHub does not update him). Never also run `agent.py start` on the owner's PC: LiveKit would split calls between the two copies. Phone number: Twilio +1 928-437-0557.
- **Call review (2026-12-17, recordings of Dec 14-17):** "currently on Interstate 40" / "back on the road" count as an emergency (`EMERGENCY`); asking for a person (`WANTS_PERSON`) always gets "one sec" and skips the offer-a-time gate; the caller's number is not in the prompt (he read it aloud); the diagnostic fee is said before the address; an F-150 is never heavy-duty; he never adds up miles; a part that makes no sense is asked about once ("coach" was a clutch). "My car just died" with no road mentioned gets "Is it at home, or are you stuck on the road?" first; only a car dead on a road is an emergency (Tyler, 2026-12-17, died at home, was treated as stranded and hung up). Times offered are checked against real openings (`not_open`), and the example calls use [placeholders].
- **Rules and tests:** `shared/phone-receptionist.js`, `tests/phone-receptionist.test.js`.

# 0.48 CASE STUDIES TOOL (2026-12-18)

- **Where it lives:** `/jarvis/case-studies` (`src/caseStudies/CaseStudyStudio.tsx`, Access). API `/jarvis/case-study-data` (`functions/jarvis/case-study-data.js`, verifies the Access JWT).
- **Flow:** pick a finished job with photos → Haiku drafts the text from the work notes, line items and photo notes (never the address, phone, name or prices: `draftInput`; budget-governed) or says nothing was fixed → the owner edits, picks, orders and rotates photos (canvas re-encode, 1200px, EXIF/GPS dropped) → the live preview is the real `CaseStudyPage` → Publish makes ONE GitHub commit (photos in `public/case/`, `shared/case-studies-data.js`, `public/sitemap.xml`) and Cloudflare redeploys. Remove takes one down the same way.
- **Data:** published case studies are in `shared/case-studies-data.js` (JSON in a JS export; the tool rewrites it, so keep it plain). `site-pages.js` adds `path`/`canonical`.
- **Rules (owner):** only jobs where something was fixed; no screenshots or photos of text; photos upright; no customer details. `validateCaseStudy` (server and screen) blocks phone numbers, emails, addresses, VINs and booking ids.
- **Needs `GITHUB_TOKEN`** in Cloudflare Pages (fine-grained, this repo only, Contents read/write). The owner sets it; never paste it in chat. Tests `tests/case-study-publish.test.js`.

# 0.485 HOMEPAGE PHOTOS (2026-12-18)

- **"From the Garage"** (`RealJobsStrip` in `src/App.tsx`) rotates through photos picked automatically from recent jobs (any status but cancelled), topped up with the hand-picked `GARAGE_SHOTS`. On desktop it shows 8 tiles; every 4 s one tile preloads its next photo and crossfades over 1.6 s (`garage-fade` in `index.css`), and a photo that fails to load is skipped. On phones the row slides by itself every 5 s until touched. The old slider under the map and `/gallery-list` were removed because they duplicated it.
- **Picker:** `functions/_lib/gallery.js`, run once an hour (minute 23) by the every-minute proactive worker (`jarvis-proactive.js`), not the SEO sync (that starts one run a day), so a backlog clears with no owner action (owner, 2026-12-18). It judges up to 6 new job JPEGs per run, under 1.5 MB each, through the AI budget. Haiku fetches each cleaned copy itself via a 10-minute signed `/garage-photos?id=&exp=&sig=` link: never base64-encode photos in a function (6 photos = ~260 ms CPU hourly; Cloudflare then held the whole site to the free 10 ms limit and cron calls failed, 2026-12-18). Rules are in `shared/garage-gallery.js`: score 7/10 or better, sharp and upright, the work or the vehicle itself (owner, 2026-12-18), and never a face, readable plate, VIN, screen, paper, house number or street. "Pick new photos now" checks 12 (`PER_PRESS`).
- **Privacy:** every camera-data block is stripped (`cleanJpeg`) into `gallery/<id>.jpg`, and that copy is what the public `/garage-photos?id=` serves. Job photo keys never reach the page. A photo flagged as sideways is skipped.
- **Owner control:** `/jarvis/case-studies` → Homepage photos (Hide/Show, "Pick new photos now"). Tests are in `tests/garage-gallery.test.js`.

# 0.486 JOB LENGTHS ON THE CALENDAR (2026-12-30)

- **Rule (owner):** a signed job keeps the booking calendar busy for its AI-predicted length + 1 hour (`busySlots`/`takenFromRows` in `shared/booking-slots.js`). Unsigned bookings keep only their own slot. Every booking also takes the slots less than `LEAD_HOURS` (2) before it, so a new job has room before the next one (owner, 2026-12-31: 1:30 was offered 1.5 h before a 3 PM job).
- **Predictions:** `functions/_lib/job-durations.js` `predictDurations`, run every 10 min by the proactive worker (minute%10==4, at most 3 AI calls, reuses `suggestLaborHours`), once per job and again only if its scope changes. Stored in R2 `private/job-durations.json`, never the database. `takenByDate` is the one "taken times" query for the website calendar, the next-visit page and Josh.
- **New Job → Service date and job Overview → Edit Appointment** (`src/ScheduleDayPicker.tsx`): a 14-day strip, that day's jobs with status tags (`jobTag`), and a 7 AM–7 PM time grid; busy times stay tappable with a warning naming the job (owner may overbook). Lengths come from `/admin-api-data` `job-durations`.
- **Toasts and delete collapse** (`src/toast.ts`): `toast(text, 'ok'|'error')` stacks bottom-right and leaves by itself (use it instead of `alert()` for errors; say what to do next); `collapseThen(event target, remove)` folds a `data-row` row shut after a confirmed delete. A busy button gets `aria-busy` and shows a sliding bar (index.css). No hold-to-confirm or anything that slows quick edits (owner, 2026-12-30).
- **Public booking widget motion:** steps slide forward/back and a tapped service card grows into its page (`move()` in `BookingWidget.tsx`, same-document View Transitions, `.bw-step` in index.css; the logo's own transition name is switched off during it), field errors say how to fix them and ease in (`.field-err`), the Book/Send buttons show the progress bar while saving.
- **Motion helpers:** `src/glide.tsx` (`useGlide`, the selection pill that slides between options) and `.grow-open` / `.skel` in `index.css`; all off under reduced motion. Tests `tests/job-durations.test.js`.

# 0.487 ADMIN DESIGN SYSTEM (2026-12-31)

- **Look (owner):** /admin, /admin/pay and the Tech app (/jarvis/tech) follow Attio's CRM look: a light sidebar, table views with status dots and pills, one set of buttons and inputs, and a light/dark toggle that wipes the new theme in as a circle from the button (View Transitions). It's the design only; the owner said "don't change functionality".
- **Rollback:** git tag `backup-pre-admin-redesign-2026-12-30` is the exact site before the redesign.
- **Scoping:** every rule lives under `.at` (the admin root) or `html[data-at]`, so customer pages and Jarvis (`.jv-skin`) never change. Shared panels (JobDetailPanel, ExternalLeadModal, BusinessHub…) get only class hooks (`at-drawer`, `jdp-*`, `at-dup`); never change their logic for the look.
- **Files:** `src/admin/theme.css` (tokens and components), `src/admin/AtShell.tsx` (shell, palette Ctrl/⌘K, `useAtTheme`, `ThemeToggle`), `src/admin/parts.tsx` (Avatar, pill, dot), plus the generated `src/admin/theme.gen.css`.
  - The generated file remaps the old Tailwind color classes to theme tokens. **Re-run `node scripts/gen-admin-theme.mjs` after adding Tailwind color classes to admin files.**
- **Theme:** localStorage `gg_admin_theme`, defaulting to the system setting. Inter loads only while an admin screen is open.
- **Motion pass 2 (2026-12-31):** `src/fx.tsx` (`startPointerFx` magnetic primary buttons + `[data-spot]` spotlight, mouse only; `<Count>` KPI counters; `useFlip` row re-sort on `[data-flip]`), glide ink/segment pills (`glide-ink`, `glide-seg`), `data-slide` calendar/Tech-list paging, and `toast(text, kind, ms, {label, run})` Undo on status-bar clicks (JobDetailPanel `moveStatus`, Tech `advance`; undo = `statusChangeFields(next, prev)`). Don't confuse it with `src/motion.tsx` (public scroll effects). Outside libraries (2026-12-31, all free): transitions.dev skills in `.agents/skills/transitions-*` (recipes used: modal open on the Fleet dialog, list-row enter on Josh Live); affectUI `ThinkingLoader` + `ToolCallCard` copied into `src/components/ui/` (MIT, adapted for React 18: styles injected once, `inert` as a string) and used in `JarvisPanel`. Josh Live's talking bars follow transcript timing only (the page has no audio), never a fake waveform.

# 0.488 HOMEPAGE FEEL (2026-12-31)

- **Pieces** (`src/feel.tsx`, CSS "Feel pieces" block in `index.css`): the tach gauge (needle follows page scroll, redline at the bottom; in the phone top bar next to the menu), the giant service marquee after Services, "a visit in 4 beats" after Auto Repair (owner's wording: Book in one minute / We come to you / Fix or find your issue / Done. Pay in person or on your phone), one strut photo wipe after Why Us, sparks from every Book button (`.btn-primary` or `data-book`). Owner dropped the "Your driveway is the shop" wipe.
- **Phones scroll smoothly (owner):** pinned `Stage`s take a shorter `phoneHold` under 768px (No Shop 0, 4 beats 150vh, Before & After 40vh with a 0.6 lead, wipe 125svh). Long freezes under a thumb read as hard stops; keep phone holds short.
- Rollback point: the commit before `d72d44f`.

# 0.47 FAILURE ALERTS (2026-12-11)

- **What it is:** when any part breaks, the owner gets a Telegram with the error code, plus "FIXED" when a standing problem clears. Code: `functions/_lib/alerts.js`; tests `tests/alerts.test.js`. Silent from 10 PM to 7 AM.
- **Website functions:** `functions/_middleware.js` reports every 5xx or crash and never changes the response. **Every new function needs a line in `public/_routes.json`**, or it is unreachable (a test checks). Never list a page there: it would skip `_redirects`.
- **Failures that still answer 200** (an email that didn't send, a booking not confirmed after the card saved) call `alertFailure()` themselves. Do the same for new ones; `reportError()` also does it. The same problem is sent once per 6 hours, 12 an hour at most, with keys, links and customer contact details removed.
- **Standing checks:** `runHealth` in the every-minute worker (Josh's server every 5 min; Brevo, Stripe, Claude, Cartesia, Deepgram, Telegram, backup age, Facebook leads and SEO sources hourly). State is in R2 so a Supabase outage can still be reported.
- **Josh's server:** `phone-agent/watch.py` (service `josh-watch`, its own keys in `/opt/josh-watch/.env`, readable only by root) checks Josh, the website, his AI accounts, Twilio's balance (under $5) and error log, and posts `heartbeat` to `/hooks/receptionist` every 2 minutes. Each side reports the other going quiet. If the website is down 10 minutes it phones the owner (7 AM to 10 PM).

# 0.44 WARRANTY AND SIGNED TERMS (permanent, 2026-11-06)

- **The warranty is a 30-day limited workmanship warranty. Never lengthen it** (owner decision).
- **One source:** `shared/warranty-policy.js` feeds Terms, estimates, invoices, receipts, emails and FAQs. Don't write warranty wording anywhere else. `index.html` repeats the FAQ line; `tests/warranty-policy.test.js` keeps them equal.
- **Never edit a published estimate term.** Add a version in `shared/estimate-terms.js` with a start time after the deploy lands. `estimateTermsFor(job)` shows each signed estimate the wording in force when it was signed.

# 0.4 JARVIS VISUAL-FIRST INTERACTION RULE (permanent)

Jarvis is the interactive command interface for GID Garage, not primarily a chatbot.

- **Show, don't narrate.** When an answer can be shown with a real interface, Jarvis opens it on `/jarvis`. That covers jobs, one job's estimate/payment/inspection/notes/parts, the calendar, revenue for any period, the jobs list and customers.
  - Voice/text gives one short sentence; the screen carries the detail.
  - Examples: "Pull Jill's jobs" opens the job cards. "Revenue this month" opens the chart. "Show the last 13 days" redraws it for exactly today and the 12 days before.
- **One workspace, never stacked modals.** Every view goes through one state machine, `shared/jarvis-workspace.js` (tested in `tests/jarvis-workspace.test.js`):
  - it renders in the lazy overlay `src/command-center/workspace/`;
  - the backend opens views by streaming `{type:'ui', action}` events from the `UI_TOOLS` in `admin-ai-chat.js` (`show_jobs`, `show_revenue`, `show_calendar`, `show_job_list`, `show_customers`, `control_screen`).
  - UI tools are offered only when the request carries `ui.enabled` (the `/jarvis` page), never on Telegram.
- **Context follow-ups.** Each question sends what's on screen (`describeScreen`), so "open the middle one", "its payment" and "close it" act on the visible content.
  - Clear screen commands are handled on the page with no AI round trip (`parseLocalCommand`): close, tabs, positions, day counts, calendar words.
  - Spoken ones work through the LiveKit user transcript.
- **Reuse /admin logic, never redirect or copy data.** Jarvis views read and write the same bookings rows through the same calls as `/admin` (`get-booking`, `list-bookings`, `patch-booking`).
  - Editing reuses the admin panels themselves (`EstimatePanel`, `PaymentPanel`, `InspectionPanel`, `PartsCostPanel`, `JobDetailPanel` as "Full editor", `ExternalLeadModal` as New Job). They're re-themed by the `.jv-skin` CSS, which is scoped so `/admin` looks unchanged.
  - Status clicks use the shared `statusChangeFields` in `shared/business-rules.js`.
  - Don't modify `/admin` for a Jarvis feature unless a truly shared backend abstraction needs a safe refactor.
- **Money on screen is canonical.** `revenueRange` (business-data.js) uses inclusive Arizona day ranges (`resolveDayRange`/`dayRangeWindow`) and the canonical collected / net-profit math.
  - On `/jarvis` the spoken number comes from the same `show_revenue` result as the chart.
  - Test: `revenueRange` this month equals `revenueSummary` this month.
- **Legacy LiveKit path (rollback only):** the LiveKit agent's `show_on_screen` tool calls `/hooks/business` (`show_*`, the same `functions/_lib/jarvis-screen.js` as the chat) and forwards the returned `__ui` actions to the page on the `gid.ui` topic. The page applies them through the same workspace, and on-screen follow-ups use the user transcript. Agent changes need `lk agent deploy` from `jarvis-agent/`.
- **Voice = direct providers (2026-09-28, owner's decision, supersedes "LiveKit only").**
  - **Pipeline:** browser `src/command-center/voice/useDirectVoice.ts`
    - mic → AudioWorklet 16 kHz PCM → local VAD → Deepgram nova-3 WebSocket (only speech plus a 300 ms pre-roll is sent; KeepAlive in silence);
    - the final utterance goes to the SAME `command` path as typing (`parseLocalCommand`: screen, mode and global commands with no AI cost), otherwise to `admin-ai-chat.js` with `voice:true, stream:true`;
    - `say` events stream sentences → Cartesia WebSocket (Benedict) → WebAudio.
  - **Streamed speech guard:** narration Claude writes before a tool call is never spoken, and sentences pass the write-claim guard before they're said.
  - **Barge-in:** stops playback, cancels the Cartesia context, and aborts the chat request.
  - **Tokens:** `functions/jarvis/voice.js` (Access plus verified JWT) mints 10-minute Deepgram/Cartesia tokens; the master keys stay server-side. It resolves Benedict ("Benedict — Measured Mediator") once per isolate unless `CARTESIA_VOICE_ID` is set.
  - **Budget governor:** `functions/_lib/ai-budget.js`, backed by the `jarvis_ai_usage` table and the `jarvis_add_usage` RPC (`jarvis_ai_usage_migration.sql`).
    - Tracks estimated Anthropic, STT and TTS spend against `JARVIS_MONTHLY_AI_BUDGET_USD` (default 25).
    - Thresholds: warn at 80%; cost-conscious at 92% (shorter spoken replies); blocked at 100% (no new Claude turns or voice sessions; screen commands still work). Settings → Usage shows it.
    - It's an estimate, never a billing guarantee.
  - **Failure handling:** provider failures show "Voice unavailable" and typed Jarvis keeps working. Quota errors pause voice (localStorage) with no retry loop. Deepgram reconnects at most 3 times, with backoff.
  - **Rollback:** the LiveKit agent + `useLiveKitJarvis` are the legacy path, off unless `VITE_JARVIS_VOICE=livekit`. Delete them only after the direct stack has run in production for a while.
  - **Fewer Claude calls:** plain "revenue for <period>", "what's on <day/week>" and "pull up <name>'s jobs" are answered with no Claude call (`functions/_lib/jarvis-fastpath.js`; grammar in `shared/jarvis-workspace.js`). The line is built from the same tool result as the screen; anything else goes to Claude.
  - **Prompt cache:** the system prompt is cached for 1 hour (2× write, 0.1× read).
  - **SEO tools:** only offered when the turn is about SEO or the owner is on the SEO page.
  - **Persona:** JARVIS-style British butler, "sir" in every reply (SYSTEM_PROMPT → PERSONA). Instant screen commands get short spoken acknowledgements (`ackFor` in CommandCenterPage).
  - **Tests:** `tests/voice-stack.test.js`, plus the global commands in `tests/jarvis-workspace.test.js`. The dev-only hook `window.__jarvisVoiceUtterance(text)` injects a final utterance for browser regression runs.
- **Feed panels** (`functions/_lib/jarvis-feeds.js`, `/jarvis/feeds`, `workspace/FeedViews.tsx`) are brief, reviews, social and mail.
  - "Brief me", "show me my reviews", "any new followers" and "check my email" are answered by the fast path (`parsePanelRequest` → `show_panel`) with no Claude call.
  - Outside calls are cached in R2 (`GID_PHOTOS`: `cache/`; tokens and history in `private/`, which the photo routes refuse to serve).
  - They're read-only toward Google, Meta and Zoho, with two exceptions:
    - Messenger replies, double-confirmed.
    - SEO link-outreach emails (`functions/_lib/seo/outreach.js`), each reviewed and confirmed. They go only to the address the site publishes, once per site, 10 a day at most, and they need `ZohoMail.messages.CREATE`.
  - The wake word (`voice/wakeWord.tsx`) is the browser's free speech recognition and only starts Deepgram after "Jarvis".
- The only remaining `/admin` link on `/jarvis` is the explicit "Admin dashboard" item in the account menu. Settings opens the admin Hub re-themed; new customers are created with their first job (New Job), same as `/admin`.

# 0.35 MONEY TAB (2026-09-30)

- **Where it lives:** the sidebar "Money" item. It's a mode next to ops and seo (`seo/uiMode.ts` `AppMode`), shown by `src/command-center/money/MoneyMode.tsx`. "Money", "finances" and "the books" open it with no AI call.
  - It replaced the sidebar "Reports" item. The revenue chart is one button away.
  - The dashboard's RevenueTrend panel moved here.
  - Chat turns (`ui_mode: ops`) don't pull the owner off the Money page.
- **Data:** `/jarvis/money` (`functions/jarvis/money.js`, Access plus verified JWT).
  - Uploads: Bluevine "Transactions" CSV and Zoho Books "Expense Details" CSV, told apart by their header row. They're stored in R2 at `private/money/{bluevine,zoho,decisions}.json`.
  - Re-uploading merges rows by id, so nothing is ever counted twice.
- **Reconciliation** (`shared/money.js`, tested in `tests/money.test.js`):
  - A Zoho expense and its bank charge are one entry (same amount; bank date 3 days before to 7 days after the Zoho date).
  - A Zoho receipt that covers several same-merchant charges (Meta ads billing) is also one entry.
  - A second Zoho copy of the same receipt is not counted, and is flagged.
  - Zoho-only expenses dated before the bank export starts count as paid personally, which makes them owner contributions.
  - Zoho-only expenses after that go to review (personal card or business cash?).
  - Ambiguous stores (Walmart, Amazon, Best Buy…) also go to review. Until decided, review items count as business expenses.
  - Every bank row and every Zoho expense lands exactly once, and there's a test for it.
- **Totals:**
  - Revenue is the canonical collected figure from the jobs, not bank deposits.
  - Net = revenue − sales tax collected − expenses + interest.
  - Owner's equity out (Venmo, SoFi, anything marked "Personal") and TPT payments never count as expenses.
- **Stripe fees:** read-only from the Stripe API (`loadStripeFees` in `functions/jarvis/money.js`, the existing `STRIPE_SECRET_KEY`, cached 6 h in R2 `private/money/stripe-fees.json`, fails soft). `stripeFeeEntries` makes one "Card Processing Fees" expense per Arizona day (`st:fees:YYYY-MM-DD`). Revenue is gross and Stripe pays out net, so nothing else records these; they never double count.
- **Decisions:** the owner's choices (`decide`) are kept separately from the uploads.
- **Categories (owner, 2026-12-31):** `Technology` is what runs the business itself (Josh: Twilio, Grok/xAI, Google Cloud, LiveKit, Deepgram, Gemini, DigitalOcean; the site and data: Anthropic, OpenAI, Supabase, Cloudflare, GitHub). `Software and Subscriptions` is office apps (Zoho, Workspace, Brevo). Also Phone and Internet, Licenses and Permits, Office Supplies, Training and Education, Uniforms and Safety Gear. Mixed stores (Walmart, Amazon, eBay, Best Buy, Walgreens) always ask.
- **Export for taxes (2026-12-31):** the Money page button saves the chosen period as one CSV (`taxExportRows` in `shared/money.js`): income (gross receipts = collected − sales tax), deductible categories with their usual Schedule C line, helper pay (Line 11), mileage from the mileage log (Line 9, standard rate), fuel under "check with your preparer" (not allowed on top of standard mileage), the not-deductible money (equity, owner pay, sales tax sent), then every transaction. A guide, not tax advice. Admin Mileage has its own per-year export.
- **Owner's equity totals come from the admin Owner's Equity ledger** (`equity_entries`, Hub → Banking & Credit). Bank transfers are only matched against it (same amount, ±5 days), and ones missing from the ledger are shown separately. Never compute equity from bank transfers or Zoho funding.
- **"Why net profit isn't your bank balance" card:** net + sales tax still owed + equity net = what the business should have. The remainder beyond the bank balance is cash/Stripe/Venmo in transit or spending after the last upload.

# 0.39 HELPER PAY (2026-10-06)

- **Where it lives:** `/admin/pay` (Access via /admin/*, same PIN as /admin) and the admin "👷 Team" tab. Component `src/pay/HelperPay.tsx`. The older admin "💵 Pay" tab is the owner's own take-home calculator, a different thing.
- **Data:** `pay_migration.sql` (additive; the owner runs it): `pay_people`, `pay_entries` (earned: hours × rate, or a flat amount for a job/bonus, optional `booking_id`), `pay_payouts` (paid: date-only `paid_on`). Owed = earned − paid. Rules `shared/pay.js`; server `functions/_lib/pay.js` (`pay-*` in /admin-api-data). Tests `tests/pay.test.js`.
- **Money (owner decision):** helper PAYOUTS are a business cost on the day paid. `netProfit(jobs, inWindow, payouts)` and `laborPaid` in `shared/business-metrics.js` — dashboard card/breakdown, Hub chart, Owner Pay, Jarvis revenue/compare/take-home all pass payouts. Date-only `paid_on` is tested as noon UTC (same Arizona day).
- **Money tab:** a bank transfer out (Venmo) with the same amount as a logged payout (±5 days) becomes `helper_pay`, not owner equity; "Paid a helper" marks one by hand; the owner's explicit decision wins. Helper pay totals come from the payouts ledger plus marked bank transfers never logged, each once.
- **1099-NEC:** flagged at $2,000+ paid to one person in a calendar year (2026 rule).
- **Team & owner pay (v2):** `pay_people.role` = owner | contractor | employee (one owner). The owner logs labor hours; weeks are Mon–Sun (`weekStart`/`weeklySummary`). GID is a single-owner LLC (owner decision 2026-10-06): paying himself for his work is **OWNER PAY** — never an expense (`laborPaid` skips `owner_draw` payouts) and **kept separate from the Owner's Equity ledger**, which is only money he put in and got back. Payouts to the owner are stored with `owner_draw: true` and write nothing to `equity_entries` (rows from before this split that have `equity_entry_id` delete that ledger row with them). Money tab: a transfer matching a logged owner payout (±5 days) is kind `owner_pay` ("Your pay" section), not `owner_out`; "My pay (for my work)" marks one by hand; the bank-balance card subtracts owner pay. Employees (W-2) need outside payroll; only contractors get the 1099 flag. Admin tab "👷 Team".
- **Line quantities / job hours (2026-10-17):** estimate lines (`EstimatePanel`, New Job `ExternalLeadModal`) have `qty` (hours on labor, count on parts, default 1); parts: $ = unit price and `amount` = rate × qty; labor: $ = the flat labor total and hours are only recorded (never change the price); `amount` is always the line total, so all totals/tax/money paths are unchanged and old lines count as 1 (`shared/line-items.js`, tests `tests/line-items.test.js`). Customers see a part count ("×2 @ $45") but never labor hours: labor shows as one price (owner decision). Team tab shows labor hours on this week's jobs (`jobLaborHours`), and picking a job in "Log my hours" fills in its hours.
- **Taxable lines are priced from cost (2026-12-07, owner decision):** on every taxable line (types `parts`/`fixed`/`other`, i.e. Parts in New Job or Tax ticked in the Estimate tab) the $ box is the owner's unit cost; `withCost` sets `rate` = cost × `PARTS_MARKUP` (1.25) and `amount` = rate × qty, so tax and every total use the marked-up price, unchanged. Grey hint shows `$cost × 1.25 = $price`. Old lines with no `cost` keep their price (box shows price ÷ 1.25) until a new cost is typed; blur never re-prices. Becoming exempt (`withType` → labor/mobile/discount) drops the cost. `cost` is private: `publicJob` in `api-customer.js` strips it from every customer read. It does NOT fill `parts_cost` (net profit still uses the Parts tab). Tests `tests/line-items.test.js`.

# 0.40 AI JOB SUMMARY + JARVIS VOCABULARY (2026-10-15)

- **AI summary button** (`src/JobAISummary.tsx`): admin job panel Overview tab (so Jarvis "Full editor" too) and Tech app Job tab. Server `functions/_lib/job-summary.js` via `/admin-api-data` `job-summary { id, cachedOnly? }`.
  - **Input:** `jobEvidence(row, {detail:true})` (the same fact sheet Jarvis reads), plus the Next-Visit recommendations/answers and up to 5 past jobs for the customer. Address, phone, email and last name are never sent.
  - **Model:** Haiku, "facts only", under 90 words.
  - **Caching:** R2 `private/job-summaries/<id>.json`, keyed by a SHA-256 of the input plus `VERSION`. An unchanged job costs nothing; opening a job shows the saved summary via `cachedOnly`, with no AI call.
  - **Cost and budget:** about 0.2¢ per summary, governed by the AI budget. Bump `VERSION` when you change the prompt or input. Tests: `tests/job-summary.test.js`.
- **Jarvis vocabulary** (`functions/_lib/vocabulary.js`, R2 `private/jarvis-vocabulary.json`, max 80 entries):
  - **Entries:** "when I say X I mean Y".
  - **Where it's edited:**
    - Hub → 🧠 Jarvis Vocabulary (`src/VocabularySettings.tsx`, which Jarvis Settings opens);
    - the "Wrong?" button under the latest reply on /jarvis (saves a `correction`).
  - **Chat:** `admin-ai-chat.js` adds `vocabularyPrompt()` as a second, UNCACHED system block after the cached `SYSTEM_PROMPT`, so edits never break the prompt cache. Telegram gets it too, because it's the same brain.
  - **Voice:** `jarvis/voice.js` session returns `deepgram.keyterms` = brand words + short vocabulary terms + names of customers with jobs ±14 days and of open leads. That's at most 50 terms and about 1,400 chars, under Deepgram's 500-token limit; failures fall back to the brand words.
  - Tests: `tests/vocabulary.test.js`.

# 0.38 TECH APP (2026-10-01)

- **Where it lives:** `/jarvis/tech` (`src/tech/TechApp.tsx`), the phone app saved to the home screen (manifest `public/manifests/tech.json`). It's under /jarvis, so Access protects it.
- **What it does:**
  - Job picker: Today / Upcoming / Recent / Search.
  - Job screen: call / text (open the Google Voice app, work line only; the number or pay message is copied to paste, since `googlevoice://` can't carry it) / drive / copy VIN, one next-status button (`statusChangeFields`), and tabs Job (technician notes = the Estimate tab's Scope Notes = the job Overview's Scope Notes / `estimate_notes`, one field edited from three places (owner decision 2026-11-19); `bookings.notes` is the customer's original request, shown read-only and never overwritten; both autosave 3s after typing via `useAutoSave`, patching only that field), Photos (`PhotoPanel`/`VideoPanel`), Next (`NextVisitCheck`), Parts (`PartsCostPanel`) and Pay.
  - Pay shows the balance from `jobMoney`, sends the `/invoice?action=pay` link, and includes `PaymentPanel`.
- **Same data as admin:** the same bookings and calls (`getAllJobs`, `getJobById`, `patchJob`). Admin's UI is unchanged.
- **Photo/video notes autosave (2026-12-09):** notes on job photos, videos and admin photos save 3s after typing (`useNotesAutoSave` on top of `useAutoSave` in JobOps), always to the job they were typed on, paused while an upload runs; a failed save shows a tap-to-retry bar. No Save Notes button.
- **Tap to Pay:** impossible from a web page (Apple allows it only in native apps). Take it in the Bluevine app and record it in Pay.
- **Automatic job mileage (2026-11-21):** the admin Jobs screen calls `auto-mileage` on open and every 10 minutes (`functions/_lib/auto-mileage.js`, rules + IRS rates `shared/mileage.js`, tests `tests/mileage.test.js`). Each finished day since `AUTO_MILEAGE_SINCE` becomes one route, home → finished jobs in appointment order → home (Google Routes per leg), written as one `mileage_logs` row per job; today waits until all of today's jobs are finished. A day with any hand-logged job is skipped, so nothing is double counted. Parts runs: when a receipt is read, `log-parts-run` logs a round trip to the store address printed on it, always from home (`partsRunPlan`, owner decision 2026-12-03); one trip per store per day, rows with no `job_id`, never guessed without an address.
- **Snap to fill (2026-11-21):** `read-photo` (`functions/_lib/receipt-read.js`, Haiku 5.5, budget-governed, tests `tests/receipt-read.test.js`) reads a parts receipt total (one tap adds it to parts cost), a VIN (📷 by the VIN fields: Edit Appointment, New Job, Tech app) or an odometer (📷 by Mileage). The phone shrinks photos to a 1600px JPEG first (`receiptForAI`); nothing is saved until the owner confirms or saves.
- **Card payments record themselves (2026-11-21):** Bluevine card payments (Tap to Pay, pay links) run on Stripe. The admin Jobs screen calls `stripe-sync` on open and every 2 minutes (`functions/_lib/stripe-sync.js`, rules `shared/stripe-sync.js`, tests `tests/stripe-sync.test.js`): a succeeded charge since `AUTO_RECORD_SINCE` equal to exactly ONE open job's balance is recorded there through `planPayment` (charge time, Stripe id, PATCH guarded on `amount_paid`). Zero or several matches are never guessed; they show as a yellow notice to record by hand. Read-only toward Stripe.

# 0.37 NEXT-VISIT CHECK (2026-10-01)

- **What it is:** a free "what's next" checklist on any job (admin → job → Inspection tab → Next-Visit Check, `src/nextVisit/NextVisitCheck.tsx`). Each item is Good / Soon / Now.
- **Recommendations:** Soon and Now items become recommended services on the customer's invoice (`NextVisitInvoice`). There are no prices; they're quoted later.
- **Storage:** `bookings.inspection_data.nextVisit`. The Inspection tab's own Save keeps it, and checklist saves merge into the server's current record.
- **Customer answer:** on the invoice the customer approves or declines every item and picks a slot. `/api-customer` `next-visit-respond`:
  - creates ONE booking (`nextVisitJobRow`) with their details, vehicle/VIN, the slot, the requested services, `"A", "B" were declined at this time.`, and the inspection link;
  - marks the original job answered (answered once; the checklist then locks);
  - leaves a `jarvis_reminders` row, which reaches Telegram through the proactive worker. No Telegram code changed.
- **Slots:** `shared/booking-slots.js`, also used by the booking widget. The slot is re-checked on the server.
- **Pages:** `/inspection?id=` is the inspection-only page (`InspectionPage`), with the same print rules as the invoice.
- **Media:** photos are compressed (1600px JPEG); videos have an 80MB cap. Both use the customer upload routes.
- **Offline:** with no signal, changes go to localStorage and media to IndexedDB, then upload on reconnect.
- **Labor hours:** `suggest-labor-hours` (functions/_lib/labor-hours.js) decodes the VIN with vPIC and asks Haiku for hours only. It's budget-governed and the owner's private number; the public `get-job` strips `laborHours`.
- **Checklist template:** Hub → Next-Visit Checklist (`business_settings.next_visit_checklist`, `next_visit_migration.sql`, which the owner runs). The default list is in `shared/next-visit.js`.
- **Tests:** `tests/next-visit.test.js`, `tests/labor-hours.test.js`.

# 0.375 PRE-PURCHASE INSPECTIONS (2026-12-18)

- **Editor:** `PPIEditor` in `src/JobOps.tsx` is the one checklist editor. It's used by the PrePI window and by the job's **PPI** tab, which replaces Inspection on PPI jobs (`isPPIJob`: service `ppi`, the inspection line item, or the `[Pre-Purchase Inspection]` note tag). A job's inspection is `PPI-<job id>`; the tab starts one from the job's details when none exists.
- It autosaves 1.5 s after a change (the first save creates the row), uploads several photos at once (3 in parallel, shrunk to a 1600px JPEG on the phone first), and offers "Rest pass" per section. Complete & Share sits at the bottom.
- **Customer report:** `/ppi?id=` (`PPIPage`). Its photos come from the public `/ppi-photo`, which serves only keys listed on that inspection and prefers the `small/<key>` copy. Never point customer pages at `/admin-photo-serve` (Access-only).

# 0.36 FLEET (2026-10-01; plan and owner decisions: FLEET_PLAN.md)

- **Hierarchy:** Fleet → Company (permanent 4-digit Fleet #) → Vehicles → Unit #N → its record.
- **Data:** `fleet_migration.sql`, additive; the owner runs it.
  - `fleet_accounts`: `company_number` UNIQUE 1000–9999, assigned by a database trigger and locked against change.
  - `fleet_vehicles`: `unit_number` stored without "#", UNIQUE per fleet (`fleet_id, lower(unit_number)`).
  - Nullable `bookings.fleet_id` / `fleet_vehicle_id`.
- **A fleet job is a normal booking** (`fleetJobRow`), so the job screens, money and time are unchanged. Invoices go to the company. Service history is worked out from bookings, never stored.
- **Code:**
  - `shared/fleet.js` (rules; tests in `tests/fleet.test.js`).
  - `functions/_lib/fleet.js` (the `fleet-*` actions in `/admin-api-data`).
  - `src/fleet/FleetApp.tsx`: one component with skins `admin` (the Fleet tab, `FleetAdminTab`) and `jarvis` (the workspace view `fleet`).
- **Retail views leave fleet jobs out:** Jarvis Customers only.
- **Views that keep fleet jobs:**
  - admin Schedule (`getSupabaseBookings`) and the Jarvis calendar (owner changed his mind 2026-11-15: fleet jobs belong on the main calendar);
  - the Jobs lists (with a Fleet # / unit badge);
  - public booking availability;
  - revenue, Money and net profit.
- **`list-bookings`** adds the fleet columns and falls back to the old select before the migration.
- **Jarvis voice/typed commands** (`parseFleetCommand`, no AI call): "open fleet", "fleet calendar", "pull up truck 36", "what's been done to 36", "add a job for unit 36", "what vehicles does X have", and "open <fleet name>".
  - Several fleets with the same unit → show the choices; never guess.

# 0.3 COMMAND CENTER UI (redesign, 2026-09-28)

- Design system: `src/command-center/ui/` (`theme.ts` palette, `primitives.tsx`, `charts.tsx` custom SVG, `JarvisOrb.tsx`, `useMapLibre.ts`, `command-center.css` scoped to `.cc-root`). Shell in `shell/`, dashboard sections in `dashboard/`, SEO in `seo/`.
- Dashboard extras come from `get-command-center-summary` (`trend`, `activity`, `todayRoute`, `weather`, `monthStats`, `collectedTotals`), built in `functions/_lib/command-center-extras.js`. Headline money totals must use `collectedRevenue`; `collectedByDay` is only for per-day bars (summing days double-counts invoice fallbacks).
- SEO page reads `/jarvis/seo-data?action=queries|technical` plus `overview.series`. Show only measured values; no fabricated ranking grids.
- Rules: no text under 11px, no horizontal scroll. Fix the layout rather than hiding overflow.

# 0.2 OWNER NOTES ↔ CUSTOMER LINKS

- `jarvis_note_links_migration.sql` adds nullable `customer_id` and `booking_id` to `jarvis_business_notes`. It's additive, and the owner runs it.
- The code works before and after the migration. Before it, notes save exactly as they always have.
- **When a note links:** only on strong evidence (`noteLinkFor` in `functions/_lib/business-data.js`):
  - the same 10-digit phone, or
  - a full name that exactly one customer has.
  First-name-only or ambiguous names never link, and name matching keeps working for them.
- **Effect of a link:** a linked note belongs only to that customer (`noteMatch`), and "waiting on" groups by `customer_id`.
- **Backfill:** `node scripts/link-notes.mjs` is a dry run. Add `--apply` to write, which only sets `customer_id` on notes, and the script hard-refuses to write any other table.

# 0.1 SEO / GROWTH MODE — CURRENT STATE

- **Supabase SEO schema is initialized in production.** `seo_migration.sql` ran successfully. The checked-in file is the exact corrected version that ran: plain SQL, and the `seo_gsc_period` / `seo_gsc_service_daily` RPCs have quoted `"position"`, `g.`-qualified columns, `::bigint` sums and explicit aliases. Do not re-run it or change the existing tables casually. Schema changes need a new, additive migration.
- **These Cloudflare Pages variables already exist.** Don't ask the owner to create them again:
  - `CF_ACCESS_TEAM_DOMAIN`
  - `CF_ACCESS_AUD`
  - `SEO_SYNC_SECRET`
- **Local SEO agent** (see `SEO_SETUP.md`): the action queue, Top-5 gap, blueprint, rankings, research and history/learning tabs in SEO Mode.
  - Code: `shared/seo/agent*.js`, `shared/seo/knowledge.js`, `functions/_lib/seo/agent-ops.js`, `seo/SeoAgent.tsx`.
  - Tables: `seo_agent_migration.sql`, additive; the owner runs it.
  - Recommendations cite `knowledge.js` entries.
  - Never scrape Google or auto-publish site changes.
  - **Where you rank** (`whereYouRank` in `shared/seo/agent.js`): local strength, review count and rating vs in-area competitors, best map-pack check and AI mentions. GID also sits in the Competitors table at its place; Jarvis answers "where do I rank" with `get_seo_rankings`.
  - **Scorecard tab** (view id `rankings`, `Scorecard` in `SeoAgent.tsx`): every ranking number in one place (adds `searchStanding`: Search Console position for `CORE_SEARCHES` plus the busiest local service searches, 28 days vs the 28 before; and `reviewRace`: new reviews in 30 days vs the other mobile mechanics; both in `ranks()`, tests `tests/seo-scorecard.test.js`). Live check: per search and chosen area, buttons open real Google (location via `uule`), Google Maps / Bing / Apple Maps centred on that area, plus AI-assistant and own-listing links; the owner types the Maps position and Log saves it with `add_rank` (1–3 = map pack). Still no scraping: links open in the owner's browser.
  - **Google Maps position, automatic** (`maps_rank` in `functions/_lib/seo/monitors.js`, daily via `/seo-sync`; Scorecard "Check now" = `run_monitor maps_rank`): Places Text Search (official API, field mask id+name = Pro free tier) for every `CORE_SEARCHES` × `RANK_AREAS` (6 towns, 36 searches), GID found by `GOOGLE_PLACE_ID` or name, saved to `seo_rank_observations` with `method: 'api'`; `mapsStanding` (latest day vs a week earlier) feeds the Scorecard and Jarvis `get_seo_rankings` (`googleMapsDaily`). Close to the Maps app, not identical. The same call also records each top-3 rival's main Google category (`primaryTypeDisplayName`, still Pro tier) and GID's own (`competitors` = `{name, category, you?}`; older rows are plain names); `mapsStanding().categories` shows which categories the businesses above GID use (Scorecard card, Jarvis `googleCategories`). Tests `tests/seo-maps-rank.test.js`.
- **Free recall check** (`functions/_lib/recalls.js`, `/api/customer` `recalls {id}`): job VIN → vPIC year/make/model → NHTSA model-wide recall list (no key, cached a day). `RecallCheck` in JobOps shows it on the invoice, the estimate and the admin job view; nothing shows without a VIN. Tests `tests/recalls.test.js`.
- **Public pages** (2026-09-29): one page per offered service plus one `/service-area` page.
  - Content is in `shared/site-pages.js`, rendered by `src/ServicePages.tsx`.
  - Pre-rendered at build time by the Vite plugin → `scripts/prerender.mjs`, which also writes `dist/app-shell.html` and a real `dist/404.html`.
  - `dist/404.html` turns off Cloudflare's SPA fallback, so **every client route must be listed in `public/_redirects`** (rewritten to `/app-shell`), or it will 404. Add new app routes there.
  - Old `/service-area/<town>` URLs 301 to `/service-area`.
  - Tests: `tests/site-pages.test.js`.
- **Monitors** (`functions/_lib/seo/monitors.js`, see `SEO_SETUP.md`):
  - `search_news`: daily; Google status plus the Google and Bing blogs.
  - `indexnow`: weekly.
  - `ai_visibility`: weekly; Claude plus web search, ~$0.05 a week in the AI budget.
  - Places also looks up competitor websites.
  - `competitor_listings` (monthly) records where competitors are listed and whether GID is.
  - `link_outreach` (weekly) finds link sites and drafts emails. It never sends; see §0 feed panels.
  - State is kept in R2 `private/`.
  - The site serves `/llms.txt` and per-service JSON-LD, both from `scripts/prerender.mjs`.
- **SEO routes:**
  - `/jarvis/seo-data` (`functions/jarvis/seo-data.js`): admin API, Access plus verified JWT; also runs "Sync now".
  - `/seo-sync`: cron only.
- **Details:** `SEO_SETUP.md`. The architecture is local-first: GID serves about 30 miles around Flagstaff.
  - Every geography decision goes through `isInsideServiceArea()`.
  - Only explicitly offered services (`shared/seo/services.js`) may produce recommendations.

---

# 1. GRAPHIFY — REQUIRED CODEBASE NAVIGATION

This project has a knowledge graph at `graphify-out/` with god nodes, community structure, and cross-file relationships.

Rules:
- For codebase questions, first run `graphify query "<question>"` when `graphify-out/graph.json` exists.
- Use `graphify path "<A>" "<B>"` for relationships.
- Use `graphify explain "<concept>"` for focused concepts.
- These return a scoped subgraph and should be preferred over broad grep/source crawling.
- If `graphify-out/wiki/index.md` exists, use it for broad navigation instead of raw source browsing.
- Read `graphify-out/GRAPH_REPORT.md` only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).

Examples relevant to the current work:

```bash
graphify query "How is revenue calculated in the admin dashboard and Jarvis?"
graphify query "Where are amount_paid payments tax_amount parts_cost and paid_at used?"
graphify query "How does Telegram route into admin-ai-chat?"
graphify query "How are proactive reminders delivered?"
graphify query "Where is lead follow-up logic duplicated?"
graphify explain "get_owner_pay_summary"
graphify explain "jarvis-proactive"
graphify path "admin-ai-chat" "BookingWidget"
```

Do not skip Graphify and immediately make broad architectural changes.

---

# 2. FIRST RULE: SOURCE WINS

Before editing:

1. Read this file.
2. Read:
   - `CODEBASE.md`
   - `README.md`
   - `LIVEKIT_JARVIS_SETUP.md`
   - `MANUAL_STEPS.md`
3. Inspect the actual current source.
4. Use Graphify before broad browsing.
5. Run the current validation commands before and after changes:
   - `npm run typecheck`
   - `npm run build`
6. If a document disagrees with source, source wins.
7. If a historical note in this file disagrees with live source or database behavior, verify before changing anything.

Do not rewrite working systems merely because a cleaner architecture is imaginable.

---

# 3. PROJECT GOAL

The target is not "a chatbot with many tools."

The target is an owner-level business operating assistant that is:

- correct
- fast
- concise
- context-aware
- proactive without being annoying
- able to safely act on real business data
- consistent across website, Telegram, proactive automation, and voice
- trustworthy enough to actually help run GID Garage

A great Jarvis should feel like:

```text
business intelligence
+ executive assistant
+ scheduler
+ CRM context
+ safe action layer
+ proactive operations monitor
```

It should NOT feel like:
- a generic chat bot
- a fake sci-fi terminal
- a pile of disconnected tools
- an assistant that invents facts or priorities
- an assistant that gives different numbers depending on interface

---

# 4. CORE STACK

## Website
- React
- TypeScript
- Vite
- Cloudflare Pages
- Cloudflare Pages Functions

## Backend / data
- Supabase / Postgres
- Cloudflare Functions
- Claude API

## Realtime voice
- LiveKit Cloud
- Deepgram Flux STT
- LiveKit inference LLM
- Cartesia TTS

## Text
- Telegram Bot API
- Telegram messages route into the same website/business AI backend

## Business timezone
- `America/Phoenix`

Do not use browser/local-machine time implicitly for production business rules.

---

# 5. IMPORTANT CURRENT FILES

Inspect these first.

```text
functions/admin-ai-chat.js
functions/admin-api-data.js
functions/jarvis-telegram.js
functions/jarvis-proactive.js
functions/jarvis-livekit-token.js
functions/lead-capture.js

src/BookingWidget.tsx
src/JobOps.tsx
src/command-center/CommandCenterPage.tsx
src/command-center/hooks/useAdminAI.ts
src/command-center/hooks/useBusinessSummary.ts
src/command-center/hooks/useLiveKitJarvis.ts
src/command-center/components/RealtimeVoiceControl.tsx
src/command-center/utils/resultRenderer.tsx

jarvis-agent/agent.py
```

Also search the repo for:

```text
revenue
net profit
amount_paid
paid_at
payments
invoice_amount
tax_amount
parts_cost
owner_pay
follow_up_at
unpaid
this month
last 30
reminder
jarvis_notes
jarvis_reminders
```

---

# 6. LIVE / CONFIRMED WORKING STATUS

The following has been confirmed working in production during current development.

## A. Website Jarvis / business AI

Primary backend:
`functions/admin-ai-chat.js`

It:
- calls Claude
- supports real tool-calling into Supabase
- streams NDJSON events
- reads and writes live business data

Important event types:
```text
tool_call
tool_result
data
final
error
```

The frontend consumes the streaming response.

## B. Existing business tools

Working tool areas include:
- business summary
- leads
- lead status updates
- jobs
- customer search
- rescheduling
- job status
- payment recording
- pricing history
- tax/business settings
- marketing spend
- call logging
- owner pay/take-home
- customer email

Do not remove or rename tools casually because frontend, Telegram, voice, or proactive logic may depend on them.

## C. Confirmation-gated actions

These must keep explicit confirmation:
- `mark_job_paid`
- `send_customer_email`

Pattern:
1. tool call without `confirmed=true`
2. tool returns `needs_confirmation`
3. Jarvis explains exactly what will happen
4. owner explicitly confirms
5. tool is called again with `confirmed=true`

Any future irreversible financial or external action should follow this model.

## D. Telegram Jarvis

Confirmed working.

Flow:

```text
owner phone
→ Telegram
→ functions/jarvis-telegram.js
→ admin-ai-chat.js
→ Supabase/business tools
→ Telegram reply
```

Telegram should remain a transport layer, not a separate business brain.

Current owner access is restricted by Telegram chat ID.

Do not log, print, or hard-code Telegram secrets.

## E. Reminders

Confirmed working end-to-end.

Examples:
```text
Remind me tomorrow at 9 AM to check the parts order.
Remind me in 2 minutes to test reminders.
What reminders do I have?
```

The reminder system:
- stores reminders in Supabase
- supports relative reminders
- proactively sends Telegram reminders
- uses Supabase cron to call `functions/jarvis-proactive.js`

A historical bug was fixed:
- model previously guessed current clock time
- relative reminders like "in 2 minutes" were stored hours off
- relative time must be computed from server time, not model-estimated time

## F. Proactive cron

Confirmed working after a configuration mistake was corrected.

Current Supabase cron behavior:
- job runs every minute
- calls `https://gidgarage.com/hooks/proactive` (was `/jarvis-proactive`, which Access now intercepts; see §0)
- authenticates with `X-GID-Proactive-Secret`

During setup, cron job 1 was created with a literal placeholder secret.
It was replaced with working cron job 2.

Do not assume IDs remain permanent; inspect `cron.job` / `cron.job_run_details` if modifying scheduling.

The webhook/proactive secret was exposed during setup and should be rotated when practical.
Do NOT put the secret value in source or documentation.

## G. Proactive business intelligence

Implemented and deployed around:
- due reminder delivery
- morning briefing
- evening/tomorrow preview
- lead follow-up alerts
- unpaid alerts
- duplicate suppression

**Callback list (owner, 2026-12-18):** the old "Lead follow-ups (N)" alert is gone (60 had piled up). At 6 PM Arizona (`JARVIS_CALLBACK_HOUR`) one Telegram lists everyone from the last 24 h who still needs a call back: open uncontacted leads plus Josh calls that never became a lead, each with a line of what we know (`shared/callback-list.js`, tests `tests/callback-list.test.js`). Nothing is sent when nobody needs one. A lead silent for 7 days (`SILENT_LEAD_MS`) stops counting as a follow-up everywhere.

Behavior goal:
- notify only when useful
- do not repeat the same alert every minute
- do not spam "everything is fine" messages

## H. Owner notes / Action Center

Implemented and working.

Examples:
```text
Jake called, 2013 F150, grinding front brakes, maybe Friday, quoted 350.
What notes do I have about Jake?
What needs my attention?
Lisa might want an oil change sometime next week.
```

Confirmed behavior:
- natural notes can be saved
- notes can be recalled
- action center combines relevant owner attention items
- vague language such as "maybe Friday" does NOT automatically book an appointment

A routing bug was fixed where a natural note about Lisa was initially hijacked by the broad Action Center response.

## I. Focused-response routing

Implemented and working.

Specific requests should stay specific.

Examples:
- reminder request → reminder confirmation only
- lead follow-up question → lead answer only
- money question → financial answer only
- note lookup → notes only
- customer lookup → customer context
- `Brief me` → broad summary
- `What needs my attention?` → broad cross-domain summary

A historical issue existed where Jarvis appended unrelated reminders/jobs/leads to focused requests.
Do not regress this.

## J. Test-reminder cleanup

Command such as:

```text
Clear test reminders
```

was added to remove obvious test reminder clutter without touching normal reminders.

---

# 7. CURRENT FINANCIAL CONSISTENCY ISSUE — HIGHEST PRIORITY

A major inconsistency was discovered.

The admin Schedule dashboard showed approximately:

```text
Jobs This Month: 17
Revenue This Month: $4,414.02
Net Profit This Month: $2,951.80
```

Jarvis previously answered a revenue question with approximately:

```text
gross collected: $2,008.05
```

This is not acceptable when the period/metric should match.

There are two separate issues:

## A. Period mismatch

These are different:
- `this month` = current calendar month in Arizona
- `last 30 days` = rolling 30-day window

Jarvis must preserve the user's requested period exactly.

## B. Formula/source mismatch

The older owner-pay logic in `admin-ai-chat.js` used:

```text
amount_paid
filtered by paid_at
```

The dashboard uses more robust payment logic involving current booking/payment information and fallback behavior.

The old Jarvis logic also allowed a revenue question to be answered via an owner take-home estimator.

That is semantically wrong.

---

# 8. LATEST REVENUE ACCURACY PATCH STATUS

A patch was created to improve this.

Expected/current intent:

## `get_revenue_summary`
Use for:
- revenue
- gross
- sales
- collected
- net profit

It should:
- distinguish period semantics
- match the production Schedule dashboard's collection logic
- handle payment history/fallback logic
- calculate dashboard-style net profit

## `get_owner_pay_summary`
Use ONLY for:
- owner take-home
- after-fees/reserve
- owner pay

It should not be described as:
- revenue
- gross sales
- dashboard net profit

**VALIDATED 2026-09-28:** the owner confirmed Jarvis's "this month" revenue matches the live Schedule dashboard. Jarvis and voice returned $4,439.02 revenue and $2,976.80 net profit through the canonical `shared/business-metrics.js`. Re-validate after any finance change.

IMPORTANT:
If a later finance change hasn't been validated against live dashboard values, treat it as **pending validation**, not proven correct.

First manual tests after any finance-related change:

```text
What is my revenue this month?
What is my net profit this month?
What is my revenue for the last 30 days?
What is my take-home for the last 30 days?
```

Compare:
- `revenue this month`
- `net profit this month`

directly against the live Schedule dashboard.

Do not consider the finance work complete until those match.

---

# 9. FINANCIAL DEFINITIONS

These definitions must become explicit and canonical.

## Revenue / Gross / Sales / Collected

Meaning:
**actual customer money collected during the requested period**

Do not substitute:
- owner take-home
- invoice total
- estimates
- future booked value

## Net Profit

Use the exact same definition as the Schedule dashboard.

Do not casually redefine it.

Inspect the production calculation and centralize it.

## Owner Take-Home

Separate metric.

Existing concept:
- gross collected
- minus estimated Stripe fees
- minus owner tax reserve
- minus prorated monthly overhead

This may be useful, but it is not revenue and is not necessarily the dashboard's net profit.

## Owner's equity (owner's decision, 2026-09-30)

- **The owner doesn't pay himself a salary or draw.** He paid for GID with his own money, and still does (gas on his personal card, early tools and parts).
- **Transfers from the business account to the owner's personal accounts are repayment of owner's equity** (for example Venmo payments and transfers to his SoFi account), **unless they are his pay for his work recorded in Team & Pay (`/admin/pay`), which is "owner pay": its own section, also not an expense (owner decision 2026-10-06; see §0.39).** Either way they are:
  - not a business expense;
  - not owner pay or take-home;
  - not a reduction of revenue or net profit.
- **Money the owner deposits into the business is an owner contribution, not revenue.** An example is "miko echiverri – Deposit Account" on the Bluevine export.
- **Any bank or cash-flow feature** (for example a Bluevine CSV import) must classify these as equity movements and never count them as spending.
- **Mileage is tracked in /admin.** Fuel goes on the personal card, so it's missing from the business bank account by design.

## Ambiguous phrase

User:
```text
What did I actually make this month?
```

Prefer a concise clarification by returning both relevant concepts if available:

```text
Dashboard net profit: $X.
Estimated owner take-home after reserve/fees/overhead: $Y.
```

Do not silently choose the wrong metric.

---

# 10. CANONICAL BUSINESS LOGIC — REQUIRED DIRECTION

The biggest architecture problem now is duplicated business logic.

Jarvis, dashboard, proactive worker, and voice must not each invent their own version of:

- revenue
- net profit
- unpaid
- lead follow-up
- schedule windows
- status normalization
- timezone handling

Create shared canonical logic where practical.

A likely structure:

```text
functions/_lib/
  business-metrics.js
  business-time.js
  business-status.js
```

Names may differ if repo conventions suggest something better.

Possible helpers:

```text
resolvePeriodWindow(period, now, timezone)
computeCollectedRevenue(bookings, window)
computeNetProfit(bookings, window)
computeUnpaidInvoices(bookings)
computeLeadFollowups(leads, now)
computeTodayJobs(bookings, today)
computeTomorrowJobs(bookings, tomorrow)
```

Do not create another copy/paste formula.

Refactor incrementally:
1. identify existing behavior
2. add tests
3. extract helper
4. prove parity
5. replace duplicate logic

---

# 11. REQUIRED CONSISTENCY AUDIT

Create:

`JARVIS_CONSISTENCY_AUDIT.md`

Audit at minimum:

| Concept | Dashboard | admin-ai-chat | proactive | Telegram | LiveKit voice |
|---|---|---|---|---|---|
| revenue | | | | | |
| net profit | | | | | |
| owner take-home | | | | | |
| unpaid | | | | | |
| jobs today | | | | | |
| jobs this month | | | | | |
| lead follow-up | | | | | |
| tomorrow schedule | | | | | |
| customer lookup | | | | | |
| reminder timing | | | | | |

For each:
- table(s)
- fields
- formula
- timezone
- date window
- statuses excluded
- fallback logic
- known edge cases
- whether it can disagree with another surface

Do not trust names like "revenue" without tracing implementation.

---

# 12. AUTOMATED TESTS THAT SHOULD EXIST

Business-critical calculations need deterministic tests.

## Revenue tests
- multiple partial payments
- one full payment
- payment history present
- amount_paid present but payment history incomplete
- tax stored separately
- cancelled job
- exact period boundary
- current month vs last 30 days

## Net profit tests
- parts cost
- no parts cost
- tax handling
- cancelled job
- partial payment behavior
- parity with dashboard formula

## Owner take-home tests
- correct gross base
- Stripe fee percent
- reserve percent
- prorated overhead
- clearly distinct from revenue/net profit

## Follow-up tests
- booked/lost lead excluded
- follow_up_at overdue
- stale uncontacted lead
- fresh lead not flagged

## Reminder tests
- `in 2 minutes`
- tomorrow at exact time
- timezone
- one delivery only

## Intent routing tests
- "revenue this month" → revenue tool
- "take-home this month" → owner-pay tool
- "lead follow-up" → leads only
- "remind me" → reminders only
- "what needs attention" → broad cross-domain logic

Do not use model prose as the assertion for financial calculations.
Assert exact numeric outputs from fixtures.

---

# 13. SOURCE OF TRUTH BY DOMAIN

Use explicit authoritative sources.

```text
Customer identity/contact       -> customers
Lead lifecycle                  -> leads
Booked jobs/workflow            -> bookings
Revenue/payments                -> canonical payment calculation
Owner notes                     -> Jarvis notes table
Reminders                       -> Jarvis reminders table
Calls                           -> calls
Marketing spend                 -> marketing_spend
Business settings               -> business_settings
```

Do not answer live business facts from conversation history if database state exists.

Conversation history is context, not the source of truth.

---

# 14. LIVEKIT / VOICE STATUS

Named LiveKit agent:
`gid-jarvis`

Voice has previously been confirmed working.

Architecture:

```text
browser mic
→ LiveKit WebRTC
→ STT
→ LLM
→ business tools / Jarvis behavior
→ Cartesia TTS
→ browser
```

The exact current `agent.py` must be inspected before changing it.

Known important behavior:
- startup chatter such as "standing by" was intentionally removed
- agent should be silent on connect
- typed website commands should still use the website business AI path
- Quick Commands must not be broken
- voice should not become an independent business-data implementation

Important direction:
Voice must eventually share the same canonical business semantics as text.

If `jarvis-agent/agent.py` duplicates:
- revenue
- follow-up
- unpaid
- scheduling
- customer logic

either route it through authoritative backend logic or maintain parity with tests.

---

# 15. EMAIL STATUS

Jarvis can send real email through Brevo.

Current sender/reply-to behavior has previously been configured.

Do not change live sender behavior without inspecting current code/env.

`send_customer_email` remains confirmation-gated.

---

# 16. META / LEAD ADS STATUS

Direct Meta lead integration was attempted and became a time sink.

Current important status:
- existing `leads` table is the canonical lead database
- website quick quote/booking already creates leads
- `functions/lead-capture.js` exists
- direct Meta webhook/app work was partially configured
- Meta UI/app association became unreliable/confusing
- this is NOT the current priority

Do not spend time rebuilding Meta integration unless explicitly requested.

The leads system itself is useful and should continue to be improved independently of Meta.

---

# 17. LEAD INTELLIGENCE DIRECTION

Jarvis should understand messy lead data safely.

Example:

```text
Hello! I filled out your form...
Full name: Allison Taylor
Issue: Nothing just going bad
Vehicle: Brakes change
Date/time: Whenever
```

Desired interpretation:
- person: Allison Taylor
- likely requested service: brakes
- vehicle info: missing
- issue text: vague
- scheduling intent: flexible
- do NOT auto-book "whenever"
- do NOT invent vehicle
- do NOT claim something is stored unless actually verified

Natural-language interpretation is useful.
Fabrication is not.

---

# 18. ACTION CENTER / NOTES DIRECTION

Current behavior is useful but should evolve.

Jarvis should answer:

```text
What needs my attention?
What am I waiting on?
Who should I contact next?
What's blocking tomorrow?
What is the next action for Richard?
What did I last tell Lisa?
```

The next major feature should be **business threads / active context / next-action intelligence**.

---

# 19. BUSINESS THREADS — NEXT MAJOR PRODUCT DIRECTION

Example owner input:

```text
Richard's Ranger estimate is sent, waiting on him to confirm Tuesday.
```

Desired structured understanding:
- subject: Richard
- vehicle: 2011 Ford Ranger
- current state: estimate sent
- dependency: customer response
- tentative timing: Tuesday
- next action: wait / follow up if no response
- no appointment change unless explicitly instructed

Potential concept:
`jarvis_threads`

But do NOT immediately create a new table.

First inspect whether:
- bookings
- leads
- calls
- notes
- reminders

already contain enough structure.

A thread should link context, not duplicate the CRM.

---

# 20. DATA HEALTH / SELF-AUDIT

Jarvis should eventually detect inconsistencies rather than inherit them.

Useful read-only checks:
- PAID job with no `paid_at`
- PAID job with no payment value/history
- payment total differs materially from invoice
- tax omitted from a revenue path
- invoiced job fully paid but not marked paid
- past appointment still in pre-service state
- lead booked but no booking link
- reminder overdue but notification state inconsistent
- duplicate customer/lead relationships

Build a read-only "data health" tool before considering auto-fixes.

Never auto-repair financial records without explicit confirmation.

---

# 21. TIME HANDLING

Timezone:
`America/Phoenix`

Rules:
- server computes relative time
- model parses intent
- model is not the clock
- do not use UTC dates without converting where business-day semantics matter

Must test:
```text
in 2 minutes
tomorrow at 9
Friday afternoon
midnight boundary
this month
last 30 days
```

---

# 22. RESPONSE STYLE

Default:
- 1–3 useful sentences
- concise
- owner-focused
- no unnecessary recap
- no generic filler
- no "standing by"
- no fake system status language

Specific request → specific answer.

Broad commands allowed to combine domains:
```text
Brief me
What needs my attention?
What am I waiting on?
```

Examples:

Bad:
> No leads need follow-up. You also have three reminders and Richard's job is...

Good:
> No leads need follow-up right now.

---

# 23. PROACTIVE BEHAVIOR

Jarvis should be proactive only when useful.

Good proactive triggers:
- reminder due
- lead follow-up overdue
- important unpaid item
- tomorrow job has unresolved blocker
- morning owner briefing
- evening prep
- meaningful business anomaly

Avoid:
- repeated identical alerts
- "everything is fine" every hour
- generic check-ins
- duplicate morning/evening messages

---

# 24. SAFETY RULES FOR WRITES

## Can usually execute directly
Low-risk reversible writes such as:
- reminder creation
- note creation
- lead status changes
- job pipeline status changes other than paid
- rescheduling
- call logs
- marketing spend logs

Still report exactly what changed.

## Must confirm first
- mark job paid
- send customer email
- future destructive deletes
- future external purchases/financial transactions

## Never silently infer
- tentative date → appointment
- quote → payment
- "maybe" → commitment
- "whenever" → arbitrary scheduled time

---

# 25. WHAT "AMAZING JARVIS" MEANS

The product should eventually behave like this:

Owner:
```text
Brief me.
```

Jarvis:
```text
Two jobs remain today. Richard's 3 PM estimate is overdue for a response.
One lead needs follow-up. $X collected this week. Tomorrow is clear except
the parts-order reminder at 4 PM.
```

Owner:
```text
Richard called. He wants Tuesday but has to check with work.
```

Jarvis:
```text
Saved. Tuesday is tentative; I didn't change his appointment.
```

Later:

Owner:
```text
What am I waiting on?
```

Jarvis:
```text
Richard — waiting on Tuesday confirmation.
Lisa — deciding on an oil change next week.
Parts order — reminder due tomorrow at 4.
```

The impressive part should be correctness and useful context, not visual gimmicks.

---

# 26. DO NOT DO THESE THINGS

- do not create a second independent business brain
- do not duplicate financial formulas again
- do not send all focused questions through `get_business_summary`
- do not rebuild working Telegram transport
- do not rebuild LiveKit unless needed
- do not add generic delete tools
- do not invent business facts
- do not invent priorities without rules
- do not hard-code current dashboard totals
- do not store secrets in repo files
- do not "fix" money records automatically
- do not create more tables before inspecting existing schema
- do not call a take-home estimate "revenue"
- do not treat calendar month and rolling 30 days as equivalent

---

# 27. NEXT CLAUDE CODE WORK ORDER

Execute in this order.

## Phase A — Graphify-driven architecture audit

Use:

```bash
graphify query "How are revenue net profit and owner take-home calculated across the project?"
graphify query "Where are lead follow-up and unpaid-job rules implemented?"
graphify query "How do Telegram proactive and LiveKit connect to business logic?"
graphify query "Where are Phoenix timezone and date window calculations implemented?"
```

Then inspect source.

## Phase B — Produce consistency report

Create:

```text
JARVIS_CONSISTENCY_AUDIT.md
```

Document every mismatch found.

## Phase C — Add tests

Prioritize:
1. revenue
2. net profit
3. take-home distinction
4. period semantics
5. follow-up rules
6. reminder timing
7. intent routing

## Phase D — Centralize proven duplicated rules

Do the smallest safe refactor.

## Phase E — Validate production behavior

Run:

```bash
npm run typecheck
npm run build
graphify update .
```

Then manual Jarvis checks:

```text
What is my revenue this month?
What is my net profit this month?
What is my revenue for the last 30 days?
What is my take-home for the last 30 days?
Brief me.
Who needs a lead follow-up?
What needs my attention?
What notes do I have about Lisa?
Remind me in 2 minutes to test reminders.
```

Revenue/net-profit answers for `this month` must match the live admin dashboard.

## Phase F — Only then design the next capability

Propose and implement the smallest reliable version of:
**business threads / active context / next-action intelligence**

Do not jump into a huge rewrite in the same pass.

---

# 28. FINAL QUALITY BAR

Before saying a change is finished, prove:

1. same data + same period = same answer across dashboard and Jarvis
2. financial terminology is unambiguous
3. focused questions stay focused
4. no relative time is guessed by the model
5. proactive messages do not spam
6. risky writes still require confirmation
7. Telegram still works
8. reminders still deliver
9. voice still works if touched
10. typecheck passes
11. build passes
12. Graphify is updated
13. every changed business rule has a test

The goal is a Jarvis the owner can trust enough to run the business through.
