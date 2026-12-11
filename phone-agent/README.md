# GID AI phone receptionist

A LiveKit Cloud agent that answers calls to the GID Garage Google Voice number.

On a call it:

- answers questions using the website's own wording (services, prices, area, hours, warranty);
- offers real open times, using the same rules as the website booking calendar;
- holds one slot: it creates a BOOKED job and sends you a Telegram message with **Confirm / Decline**;
- sends you an urgent Telegram during the call if the caller is stranded, it's an emergency, or they insist (text Jarvis "jump in" and your cell rings; press 1 to take the call);
- sends you a Telegram summary of every call and saves it in the calls log.

The agent can only reach `POST /hooks/receptionist`, using its own secret. It cannot see jobs, customers or money. Code: `agent.py`, `functions/_lib/receptionist.js`, `shared/phone-receptionist.js`. Tests: `tests/phone-receptionist.test.js`.

## Setup (one time)

### 1. Cloudflare Pages

Go to the project's Settings → Environment variables (Production) and add:

- `RECEPTIONIST_SECRET`: a long random string, at least 32 characters. Use the same value in step 3.

Then redeploy, or push any commit.

### 2. Telegram buttons

The Confirm/Decline buttons need your bot to receive button presses. In a browser, open
`https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/getWebhookInfo`.

- If `allowed_updates` is missing or includes `callback_query`, you're done.
- Otherwise, set the webhook again with
  `"allowed_updates": ["message", "callback_query"]`.

### 3. LiveKit: deploy the agent

On the PC, in this folder:

1. Create a file named `.env.secrets` (git ignores it) containing:

   ```
   RECEPTIONIST_SECRET=<same value as step 1>
   OWNER_TRANSFER_NUMBER=+1XXXXXXXXXX
   ```

   `OWNER_TRANSFER_NUMBER` is your personal cell, not the Google Voice number. A transfer to the Google Voice number would ring this agent again.

2. Run:

   ```
   lk agent create --secrets-file .env.secrets
   lk agent deploy
   ```

   `lk agent create` writes `livekit.toml`. Commit that file.

To change a secret later, run:

```
lk agent update-secrets --secrets-file .env.secrets
```

Optional settings, all with working defaults:

- `RECEPTIONIST_LLM_MODEL`
- `RECEPTIONIST_VOICE` (an xAI voice, default `atlas`)
- `RECEPTIONIST_OUTBOUND_TRUNK` (LiveKit outbound trunk that rings your cell when you text "jump in")

Required keys, your own accounts: `DEEPGRAM_API_KEY`, `XAI_API_KEY`, `GOOGLE_API_KEY`.
- `RECEPTIONIST_MAX_CALL_SECONDS` (default 600)

### 4. LiveKit: phone number

In the LiveKit Cloud dashboard (the same project as Jarvis), open **Telephony**:

1. **Phone numbers**: get a US number. A 928 area code looks local.
2. **Dispatch rules**: create a rule for that number:
   - type: Individual (a new room per call);
   - room prefix: `call-`;
   - agent: `gid-receptionist`.

Call the number from your cell to test it. You should get a Telegram summary within a few seconds of hanging up.

### 5. Google Voice: forward your calls to it

1. In Google Voice, open Settings → Account → Linked numbers → New linked number, and enter the LiveKit number.
2. Choose to verify by phone call. Google calls the number, the agent answers, and the **code Google reads out arrives in Telegram**. Type it into Google Voice.
3. In Settings → Calls:
   - turn **Call forwarding** on for the new linked number;
   - turn **Screen calls off**, otherwise the agent hears Google's "say your name" prompt instead of the caller.
4. Call your Google Voice number from another phone. The agent should answer.

If Google refuses to link the number, it's because it's an internet number. The fallback is to move your Google Voice number to an iPhone (see the chat notes). The agent works the same either way.

## Costs

LiveKit carries the call. Speech-to-text (Deepgram), the voice (xAI) and the AI model (Google) are billed per minute to your own accounts, never through LiveKit Inference. Each call is capped at `RECEPTIONIST_MAX_CALL_SECONDS`, and the per-caller limit is 2 held slots a day.
