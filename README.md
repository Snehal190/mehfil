# Mehfil: every guest, celebrated

The host uploads one Excel guest list. The system emails every guest, chases the quiet ones (at most two reminders), reads replies written in guests' own words, and sends the host **one** `Final headcount` email when RSVPs close. VIPs who don't reply get their own `ESCALATION [Gxxx]` email. The system only ever emails guests and the host. It never contacts the caterer.

## Run it

```bash
npm install
npm start            # http://localhost:3000
npm test             # 45 tests covering the case matrix
npm run template     # writes the template and demo files to samples/
```

Guests are always emailed in English; they can reply in English, Hindi (Devanagari) or Hinglish. Reminder timing and the RSVP window come from the event sheet.

### Sending real email

Mehfil sends through **Resend** (recommended) or any SMTP server such as Gmail. Each is tested at startup; if neither passes, the app runs in practice mode and nothing leaves your machine.

1. Create a key at https://resend.com/api-keys and put it in `.env` as `RESEND_API_KEY`.
2. On Resend's free test sender, mail can only go to the address you signed up with, so set `TEST_RECIPIENT` to that address. Every email (guests and host) is then delivered there, marked with who it was really for.
3. Each guest email has a personal **Reply** link (`/rsvp/<token>`), so guests can answer in their own words. Set `PUBLIC_URL` if the app isn't on `http://localhost:3000`.

Optional event-sheet column: `followup_delay_seconds`. By default the one follow-up to an unclear reply goes out one reminder gap after the reply; this column overrides that (handy for demos).

### Going live

Copy `.env.example` to `.env`:

| Setting | What it does |
|---|---|
| `GEMINI_API_KEYS` | Comma-separated Gemini keys (used first if set; model `gemini-3.8-flash`). On startup, and every 10 minutes, each key is tested with a free model-lookup call. **Only keys that pass are ever used for a real (paid) call**; a key that returns 401 is dropped for good, a rate-limited key rests for a minute. If no key passes, Gemini isn't called and the rules engine reads the reply. `POST /api/ai/test` re-tests the keys; the header pill shows how many pass. |
| `ANTHROPIC_API_KEY` | Replies are read by Claude (`claude-opus-5-5`, low effort, schema-validated structured output, server-side refusal fallback on). If the call fails, the built-in rules engine is used instead. |
| `SMTP_*`, `MAIL_FROM` | Real outbound email via nodemailer. |
| `IMAP_*` | Polls an inbox for guest replies. Alternatively, point your mail provider's inbound webhook at `POST /api/inbound` with header `x-inbound-token: $INBOUND_TOKEN`. |

## How it works

```
upload ─► validate (all problems at once) ─► reject: email host (or show on screen) ─ nothing to guests
                │
                ▼ ok
   invites ─► reminders at T+gap, T+2·gap (only if before close, only to silent guests)
                │
   replies ─► strip quoted text ─► bounce / out-of-office / host-thread checks
                │
                ▼
          interpret (Claude or rules) — describes the reply only
                │
                ▼
          state machine in code — decides status, party size, who gets emailed
                │
   close  ─► allocate seats (VIP first, then commit time; skip-ahead) ─► escalations ─► waitlist + confirmations ─► Final headcount
```

- **State in SQLite** (`data/rsvp.db`, Node's built-in `node:sqlite`). Every email is written to an outbox in the same transaction as the state change, keyed by a dedupe key (`invite:<guest>`, `reminder:<guest>:<n>`, `report:<event>`…). A restart can't resend an invite or send a third reminder (M9).
- **Seats are only given at close** (W3). Replies get an acknowledgement, not a confirmed seat, so a late VIP never bumps someone already confirmed.
- **Prompt injection (M6)**: the model only returns a fixed schema describing the guest's own reply. Capacity, recipients and other guests' status are not in its output, so a reply can't change them.
- **Matching replies (M3/M4)**: by email thread (`In-Reply-To`), then by the `[EV-01] [G001]` tags in the subject (so an assistant's reply counts), then by sender address. Anything else is flagged to the host, never guessed.

## Files

| Path | |
|---|---|
| `server/validate.js` | Upload checks V1–V23 |
| `server/engine.js` | Scheduler, reply state machine, allocation, report |
| `server/parser/gemini.js` | Gemini reply interpreter, key pool and health check |
| `server/parser/llm.js` | Claude reply interpreter (and the shared prompt) |
| `server/parser/rules.js` | Offline interpreter (English, Hindi, Marathi, Hinglish) |
| `server/email/` | Templates, SMTP delivery, IMAP polling |
| `public/` | The web app |
| `test/` | `node:test` suites for validation, parsing and the engine |

## Decision log

Every ⚠ decision from the case analysis, as implemented:

| Case | Situation | Decision |
|---|---|---|
| V6 | Badly formatted email | Reject, list the IDs |
| V8 | Same email on two guests | Reject |
| V10 | VIP not Yes/No | Accept Yes/No in any case or spacing; reject anything else, blank included |
| V11 | Capacity blank or column missing | Use the default of 60 seats and warn the host. 0, negative, decimal or text capacity is still rejected |
| V12 | Reminder gap or RSVP window blank / column missing | Defaults: reminders every 5 minutes, RSVPs close after 30 minutes, with a warning. 0, negative or text is still rejected |
| V13 | Gap ≥ window | Warn the host, run anyway (no reminders) |
| V14 | Window > 120 min | Warn, run anyway |
| V15 | No event ID | Reject; the host email uses `[NO-EVENT-ID]` |
| V17 | Renamed/reordered headers | Match columns by name, find sheets by their columns; reject if a required column is missing |
| V22 | Blank name | Accept with a warning |
| V23 | Host is also a guest | Allowed; replies on report/escalation threads are never read as RSVPs |
| T3 | Reminders after a clarification | None. One clarification ends the chasing |
| R5 | "Probably", "90% sure" | Unclear → clarify |
| R10 | Question instead of an answer | Clarify, telling them the host will share details; question passed to the host |
| R12 | Jokes | Clarify unless unambiguous |
| C1 | Queue time after clarifying | Time of the clarified yes |
| C3 / C4 | Still unclear / never answered the clarification | `DECLINED \| 0` (they did reply). VIPs are escalated too |
| P4 | "Might bring someone", still unclear | Count the guest only |
| P5 | "Can I bring someone?" | Clarify: how many in total? |
| P6 | Companion is another listed guest | Not a plus-one; counted only through their own reply |
| P9 | Substitute offered | `DECLINED`; substitute not counted; noted for the host |
| D3/D5 | No dietary info | "No requirement" |
| D6 | Several needs for one person | Counted under each |
| O1 | Opt-out | `DECLINED`, never emailed again |
| O2 | Attending but "stop reminders" | No more reminders or confirmation; the waitlist notice is still sent if needed |
| O4 | No, then yes | Accepted, queue position from the new reply; they are not emailed again (T4) |
| O6 | Reply after close | Ignored; the report is final |
| W5 | Party doesn't fit the seats left | Seats are filled strictly in order (VIPs first, then by reply time); the party at the edge gets the seats left and the rest of it is waitlisted. Waitlisted guests are told "we will let you know soon". A VIP is never told they're waitlisted: the host gets an ESCALATION email instead |
| W9 | Confirmations | Sent at close to `ATTENDING` guests |
| E2 | Several unreplied VIPs | One escalation email per VIP |
| E6 (changed) | A VIP says no | Host gets `[EV-01] VIP NOT COMING [Gxxx]` straight away, and the dashboard flags it as the host's call |
| E3/E4/E5 | VIP unclear, bounced, or out-of-office only | Escalated, with the reason |
| M2 | Bounce | Stop emailing; `NO_REPLY`; noted for the host |
| M4 | Unknown sender | Flagged in the host's report, not counted |
