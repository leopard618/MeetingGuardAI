# Changelog

All notable changes to Meeting Guard AI. Versions follow `version` in `app.config.js`. That value is
also the OTA runtime version.

## [1.7.1] - Unreleased (app update, branch `dev_dusko`)

Shipped first as an OTA update onto the 1.7.0 runtime (production channel, update group
4bc7f314, December 2), then as the 1.7.1 store builds (`version` 1.7.1 in `app.config.js`).

### Added

- **Directions** (December 1): a Directions button on the meeting details, on the dashboard's
  next-meeting card (meetings without a join link) and on the Medium and Maximum alerts. It opens
  the route preview to the meeting address in Apple Maps, Google Maps or Waze (Settings >
  Directions, per device; Apple Maps only on iPhone, the default there, Google Maps the default on
  Android), so the maps app shows the travel time with live traffic. No location permission. It
  is hidden for a meeting without an address, a virtual meeting, a link, or a conference label
  such as "Microsoft Teams Meeting" (the calendar import keeps those as addresses). From an
  alert it stops the alarm, like Join. Texts in en, es, pt, fr and de.
- **Leave-on-time reminder** (December 1): for a meeting at a real address (the Directions
  rule), one more alert at start minus the travel time, titled "Time to leave for ..." with the
  lead, start time and address; the in-app Medium and Maximum alerts and the voice say "Time to
  leave". The travel time is the meeting's own (meeting form, Alerts section, shown only for a
  real address: Default, None, 10 to 120 minutes), else the default in Settings > Alerts
  (Off by default). It is an ordinary alert offset of the existing engine, so it moves with the
  meeting and goes away when the meeting is cancelled, deleted or loses its address; an alert
  time equal to the travel time becomes that one reminder. New fields `travelMinutes` on the
  meeting (stored sparsely: absent while it uses the default) and `defaultTravelMinutes` on the
  preferences, both 0 to 240, allowed and validated by firestore.rules (deploy the rules from v2
  BEFORE the 1.7.1 store release; until then a chosen travel time waits in the outbox).
- **Stop reminders** (December 1): silences the remaining reminders of one meeting occurrence
  (the post-meeting follow-up stays). On the Maximum alert, the Medium banner, the notification
  (a "Stop reminders" action, which takes the place of "Open": Android shows three actions and
  the tap already opens the meeting) and the meeting details (for the next occurrence that has not
  started). The mark is saved on the device in the alert registry, keyed by meeting and start
  time, so it survives a restart and also works from the Android background task with the app
  closed; it expires when the meeting ends, and a meeting moved to another time rings again. The
  occurrence's pending notifications, its snooze and its full-screen alarms are cancelled. No
  server or rules change. Texts in en, es, pt, fr and de.
- **Good morning screen** (December 1): the daily briefing now opens a live summary of the day
  (route GoodMorning, link meetingguardai://good-morning), from the notification tap on both
  platforms and from the Android full-screen briefing (which used to open the app's home). It
  greets by first name with today's date, says how many meetings there are and when the first
  starts, lists today's timeline (the dashboard's rows) and the tasks due or overdue (the
  dashboard's tasks card), shows the executive assistant's row when the briefing had its line
  (the count travels in the link; this replaces the A5 jump straight to the assistant), and "Go to
  my day" opens the dashboard. Computed now, so it is right even when the scheduled briefing
  text has gone stale.
- **Priority briefing on iPhone** (December 1): the Settings > Alerts switch that shows the
  briefing full-screen on Android now also appears on iPhone as "Show it as a priority
  notification": the briefing is then time-sensitive (it can come through a Focus that allows
  time-sensitive notifications). Same preference (briefingFullScreen), so no rules change.

### Fixed

- **Legal pages** (December 1): "Last updated" now says November 23, 2026, the last change to the
  texts (it still said November 18), and the menu paths read "Settings > Account > Delete
  account" like the rest of the app, instead of with arrow characters. All five languages.
- **Briefing time in 12-hour format** (December 1): the Settings > Alerts briefing time button
  showed the raw 24-hour value ("Daily at 16:30"); it now follows the time format setting.
- **WhatsApp, a tap on a closed proposal** (December 1): tapping Confirm or Cancel on a proposal
  that was already applied, cancelled or replaced said "That proposal expired"; it now says
  "That proposal is already closed" (five languages). A proposal that really timed out still
  says expired. Server (whatsappWebhook).
- **WhatsApp "See my day" times** (December 1): each meeting showed "2026-11-26 16:40
  (Etc/UTC)"; it now shows "Thu, Nov 26, 16:40" in the user's zone. A shared meeting block keeps
  its zone, as a city ("Tue, Oct 6, 16:00 (Madrid)"). Server (whatsappWebhook, where the taps are handled).
- **TEST-GUIDE-STAGE3 C2.3** described a second opt-in as sending no welcome; it now matches the
  design (all switches off, then one on, is a new opt-in and welcomes again).

## [Unreleased] - WhatsApp messages in Portuguese, French and German (server, deployed December 1, 2026)

### Added

- **WhatsApp templates in pt_BR, fr and de** (December 1): the 7 templates (agenda, debrief,
  meeting confirmation, commitments, task and follow-up reminders, welcome) now have Brazilian
  Portuguese, French and German versions, submitted to Meta as Utility. Users whose app language
  is pt, fr or de get them; the values (times, dates, due moments, meeting and task counts, the
  welcome list) are written in the same language. The admin WhatsApp panel lists all 35 rows.
  Submission texts: docs/v2/WhatsApp-Templates-PT-FR-DE-2026-12-01.md.

### Changed

- **English fallback**: a template language Meta has not approved (or moved to Marketing) now
  gets the English template with English values, instead of no message. Before, Spanish users
  got nothing in that case.

### Fixed

- **Commitments without a meeting date** read "on today"; they now show today's date.
- **"See my day" header date** was always in English for pt, fr and de users.

## [Unreleased] - Executive assistant (A1 to A5, switched off)

The AI executive assistant of the November 10, 2026 plan, built in steps. Nothing here is visible
to users: the assistant stays switched off in every release until its beta (A10).

### Added

- **A1: the email identity and the mandate** (November 12): hand the assistant a matter in your
  own words; it drafts the mandate (whom it may email, what it may ask, which times it may
  offer, follow-ups, end date, how you are copied) and the first email, asks for anything
  missing (never guesses an email address), and reads the mandate back in EN or ES, written by
  code. Nothing is sent before you confirm the exact draft you saw (its hash); then the first
  email goes out from the assistant's own address (assistant@assistant.meetingguard.ai, named
  "<you>'s AI assistant", with an AI footer and a per-matter reply address) through a send
  check in code that allows only the contacts of the mandate and your own copy. Replies are
  attached to their matter by the reply address or the thread headers. Postmark for sending
  and receiving. Functions matterDraft, matterRevise, matterConfirm, matterCancel and
  assistantInboundEmail, all deployed only while MATTERS_ENABLED is true (their params and
  secrets are not even declared otherwise, so no other deploy asks for them) and usable only by
  MATTERS_ALLOWED_UIDS; data under users/{uid}/matters (owner read, server write), lookups
  server only, removed with the account. App: Settings > AI executive assistant (route
  Matters), only with EXPO_PUBLIC_MATTERS_ENABLED. ARCHITECTURE section 36, SETUP section 15.

### Fixed

- **A1 review fixes** (November 13): the first email goes out at most once (the confirm
  transaction claims the send, so overlapping confirms cannot both send; a timeout, lost
  connection or server error is "unknown" and never resent automatically, while a clear
  refusal can still be retried); an email address counts as the user's only when they wrote that
  exact whole address; the Message-ID index holds only our own outgoing ids, written with
  create(), so an inbound email cannot re-point another user's thread.
- **A1 test on a device** (November 13): no repeated question for an email address or the end
  date; "más" in the Spanish read-back; the email is signed with the assistant's name; a day
  without a time ends at 23:59; whole-day meeting windows show dates instead of 0:00; the stored
  email keeps the sender name; the matter can be cancelled after sending.
- **A1 before the real Postmark token** (November 13): an apostrophe stays inside an address
  (`o'brien@acme.com` is no longer read as `brien@acme.com`), and quotes or punctuation around an
  address (`¿ana@acme.com?`, smart quotes, a trailing ellipsis) are not part of it; a Postmark 406
  "inactive recipient" is "unknown" (the other recipients may have it), so Retry never sends a
  second copy; only a send that clearly failed is claimed again; replies follow the thread only
  through our own Message-IDs that name the same matter.
- **A1 follow-ups from the review** (November 13): no recipient and no contact on our own mail
  domain, and inbound mail from it is ignored; the owner can cancel a matter even off the tester
  list; meeting times that are all past or after the end date become a question instead of "any
  time"; a name the model wrote under the closing is removed; the read-back limit fits the longest
  possible mandate; an inbound email over 5 MiB is logged; the "unknown" message mentions the
  owner's copy only when there is one; the shared deleteAccount header line is restored (own
  step 2a); SETUP and CONTRIBUTING say that a replaced secret needs a by-name redeploy and that
  the MATTERS_* lines stay in one developer's `.env`.
- **A2.0, the groundwork for replies** (November 14), no new behaviour for the contacts:
  - addresses: `o'brien@acme.com` typed with the iPhone curly apostrophe matches (only the three
    apostrophe characters are folded, never dashes, so `ana--lopez` cannot become `ana-lopez`), and
    `ana@acme.com's office` reads as `ana@acme.com`;
  - dates: the model writes local wall-clock times and code resolves them in the user's zone, so
    an end date or a meeting window after a daylight saving change is right; an unreadable one is
    asked again;
  - questions: each model question has a topic (email, end date, other), so a repeated question is
    dropped by topic, not by wording; the own-domain question names the contact once and stays
    within the 200-character limit;
  - the first email: a second confirm during a live send answers "sending" (the app offers "Check
    again", which never sends twice); after a Postmark 406 the app no longer says the copy shows
    whether it arrived; a send with Postmark's test token is recorded as a test (no firstSentAt, so
    nothing later builds on an email nobody got);
  - the sender name: "AI assistant for Ana Lopez" in English like the Spanish form, without
    invisible or bidi characters, at most 40 characters, and the generic name when the account name
    contains "Meeting Guard" or our mail domain; copies go only to an email the token says is
    verified;
  - robustness: inbound mail is kept only for active or paused matters (and a week after the end),
    stored once through a dedupe marker written in the same batch, with at most five reply-address
    lookups per email; a matter with a field this version does not know still reads, and a broken
    one is logged as unreadable instead of "not found"; a revise that lost a race answers
    stale_draft; no matter is created while the account is being deleted; an emulator test covers
    the store's create()-once writes;
  - setup: the five functions run as the dedicated `matters-functions` service account (the
    `MATTERS_SERVICE_ACCOUNT` line in `functions/.env.<projectId>`), and the Postmark secret is
    renamed to MATTERS_POSTMARK_TOKEN (the old POSTMARK_SERVER_TOKEN is deleted only after this is
    in `v2`).
- **A2, replies, follow-ups and safety** (November 16), switched off like A1 (MATTERS_ENABLED, the
  tester list) and with automatic replies off for the pilot (MATTERS_AUTO_REPLY false):
  - replies: the webhook checks the sender from the raw email (DKIM aligned with From, with the
    shared `functions/src/mail` code) and stores the new part of the reply only (never a quote or
    hidden HTML text); a new trigger, matterInboundRead, has the model read it against the mandate
    and this matter's thread only, and code decides: a reply draft card, proposed tasks from the
    contact's own words (dates read by code), a stop when the contact asks, cards for money,
    contracts, new people, time proposals, a reached goal or anything unclear;
  - who may move a matter: the owner's own address never acts (a forged "it's me" does nothing),
    anyone outside the mandate gets a card and no answer, automatic replies are never answered;
  - matterDecide: approve a reply draft (exactly the hashed version shown, sent once), decline,
    mark a matter done, add a proposed task to the user's tasks (an ordinary task with its
    reminder) or skip it;
  - follow-ups: matterTick (every 15 minutes) sends a fixed EN/ES follow-up with the earlier email
    quoted, only in working hours in the mandate's zone, claimed once, and closes matters at their
    end date; it also retries replies whose read failed (3 attempts, then a card);
  - safety: a content guard (money, contracts, links, other addresses) keeps a draft from going
    out on its own; caps per matter (3 automatic replies, 10 reads a day, a loop guard) and per
    user (MATTERS_USER_DAILY_SENDS); the matter model calls count against the global AI budget and
    the admin stats; bounces and spam complaints (matterDeliveryEvents, and a 406 at send time)
    stop emails to that address or stop the matter;
  - the app (test build): an "Open matters" list and a matter page with the cards and the
    proposed tasks, both from a new matterView callable that reads them for the owner (no new
    Firestore rule needed by the app);
  - tests: replies, decisions, timing across DST, the sender check with real DKIM signatures, and
    a hostile suite of 16 emails in EN and ES that assumes the model is fooled.
- **A3, scheduling, voice and history** (November 17), switched off like A1 and A2, with
  automatic scheduling only for testers (MATTERS_AUTO_SCHEDULE):
  - scheduling: when a contact asks for times, code finds two or three free times in the owner's
    calendar in Meeting Guard AI (imported Google, Outlook and phone events included, recurring
    meetings expanded, a 15 minute buffer, working hours or the mandate's windows, never after the
    end date) and offers them in a fixed EN/ES email with the time zone; when the contact picks or
    proposes a time, code reads it from their own words (one date and one clock time, or the
    number of an offered time), checks the mandate and the calendar, and books it: automatically
    for a trusted sender when the matter was confirmed with automatic booking (the read-back says
    so and it is part of the confirmed hash), otherwise as a card the owner books with one tap;
  - booking: the calendar is checked again right before booking; one meeting per matter (its id
    comes from the matter and it is created once, in the same transaction as the matter), pushed
    to Google Calendar and Outlook by the app (pushPending), with the matter's accepted tasks
    linked to it; one confirmation email, claimed once; no follow-ups after the booking;
  - pause, resume and change (carried over from A1): matterSetStatus pauses (nothing is read or
    sent) and resumes (the follow-up interval counts from the resume); matterChange drafts a
    change from the owner's words, reads it back and applies it only with its hash (the contacts
    stay the same);
  - questions by voice or text: matterAsk answers "what is happening with Carlos?" from that
    matter's own records, and for pause, resume, cancel, change or a new matter only names the
    action, which the app asks the owner to confirm (a tap or a spoken "yes");
  - voice in the app (EN and ES): dictate a matter, hear its questions or read-back and confirm
    with "yes"; spoken answers stop with a tap or when the owner talks over them; matterSpeak, a
    natural voice behind MATTERS_NATURAL_VOICE, measures its cost per minute for the demo;
  - history and cost: the matter page shows the timeline, the booked meeting and the estimated
    cost so far (AI calls, emails, voice);
  - tests: free times across DST and recurring meetings, reading times in EN and ES, booking once,
    the calendar re-check, busy or out-of-window times, pause, resume, change, matterAsk and the
    app screens;
  - after the first device test: an offer keeps to when the contact would like to meet ("next
    week", "Tuesday afternoon", in EN and ES), or says the times are the nearest ones; a named
    day without a clock time gets a choice of times that day; a time proposed for the meeting is
    read by code even when the model labels it outside the mandate (a weekend time is a card with
    "Book this time"); saying when they are free is never a proposed task; information-only cards
    have one "Mark as read" button and say when nothing was sent.
- **A3 feedback, from the client's test of A3** (November 19), switched off like A1 to A3:
  - move the meeting: on a matter with a booked meeting, "Move the meeting" takes the new day and
    time in the owner's words ("Friday at 4 pm", "a las 10 de la noche"); the server reads it
    (one model call that only points at a date and a time, with a code reading as fallback) and
    shows it, free or not, before anything changes; "Move it" moves the meeting in the calendar
    (the same length, pushed to Google Calendar and Outlook) and prepares the email that tells the
    contact the new time (new callable matterMove);
  - write to them: the owner says what to tell the contact ("tell him I am running late") and the
    assistant writes the email under the matter's thread (new callable matterMessage);
  - let them know: after a change that touches what the contact was told (the goal, what is asked,
    the end date or the meeting), the app asks "Let them know?" and, on yes, writes that email;
  - every one of these emails is a card, "Email ready to send", that goes out only when the owner
    taps "Send this email" (the same hash, send check and daily cap as every reply); nothing is
    sent on its own. "Ask or change something" recognises moving the meeting and writing to the
    contact too;
  - voice: the microphone is off while the assistant speaks, so the phone's speaker can no longer
    write the assistant's own words into the box; tapping Speak stops the voice and listens.
- **A4, security, limits and metering** (first part; the Microsoft mailbox follows), switched off
  like A1 to A3:
  - a written threat model, for Dusko's review and signature (docs/v2/A4-THREAT-MODEL.md), with
    every limit in one table and each control tied to its code and test;
  - a spending cap per user per day (MATTERS_USER_DAILY_SPEND_CENTS, USD 1.00 by default): every
    model call and the natural voice are priced (OPENAI_PRICE_* or high fallback prices) and
    counted on matterSpend; at the cap no model call is made, and a reply that arrives meanwhile
    becomes one card and stays unread;
  - the monthly allowance of the plan (10 matters, 100 emails, 30 natural-voice minutes;
    MATTERS_MONTHLY_*), counted on usage/{uid}/months; at most 20 running matters per user;
    every "limit reached" message says which limit;
  - retention: the emails of a closed matter are deleted MATTERS_RETENTION_DAYS later (90 by
    default), the timeline stays; the owner can delete a matter at any time ("Delete this matter",
    new callable matterDelete); account deletion removes the new collections too;
  - an on/off switch without a deploy (matterSettings/global), set from the admin dashboard
    (matterAdminSwitch); off, nothing is sent, read or booked, and replies wait unread;
  - each user's cost per day for the admin dashboard (matterAdminUsage), and the usage meter for
    the app (matterUsage), shown on the matters screen;
  - the content guard knows more EN and ES money and contract terms (bank details, payment apps,
    crypto, quotations, taxes; e-signatures, liability, licences, purchase orders) and flags
    promises made for the owner;
  - the Gmail application prepared for the later phase (docs/v2/A4-GMAIL-APPLICATION.md).
- **A4 part 2, the owner's Microsoft mailbox** (sending, and "Watch this thread"), switched off
  like the rest:
  - "Connect your mailbox" on the matters screen: the server runs the Microsoft sign-in as a
    confidential client (its own app registration, Mail.Send, User.Read and offline_access only,
    PKCE, a single-use state, the answer as a form POST) and keeps the refresh token encrypted
    with AES-256-GCM (MATTERS_MAILBOX_KEY); "Disconnect" deletes it at once;
  - a new draft sends from the connected mailbox ("Send from my mailbox" on the draft; the
    read-back says so and the mailbox is part of the confirmed hash); the emails go out through
    Graph with Reply-To the matter address, so replies still come to the assistant with the same
    sender check; nothing in the mailbox is ever read;
  - a mailbox that is disconnected, or whose access Microsoft refuses, stops every send from it:
    the timeline says so, the access is deleted, and nothing goes out from another address;
  - new callable matterMailbox and the sign-in callback matterMailboxCallback; account deletion
    removes the mailbox access too; the threat model's T9 lists each control with its test;
  - "Watch this thread": the owner forwards an email from the connected mailbox to the
    assistant's address. Only a forward that our own check proves comes from that mailbox (DKIM
    aligned) is kept, as a card under "Watch a thread"; anything else starts nothing. Tapping the
    card drafts the reply (one model call; the forwarded email is data only, and the only address
    it adds is the sender the forward names); the draft shows their email above it, answers with
    "Re:" their subject and runs two weeks unless the owner says otherwise; nothing is sent until
    the owner confirms. The card stays as "Draft ready" (it opens that draft again) until the
    draft is confirmed or cancelled; cards nobody opens are deleted after a week; new callable
    matterWatch.
- **A5, the assistant complete in the app**, switched off like the rest:
  - a consent screen before first use (what is processed by OpenAI through our server); the server
    refuses model calls until the current version is agreed;
  - "Today" on the matters screen: the morning digest written by code (what needs you, what moved,
    follow-ups due, meetings it arranged), read aloud on request; its count is a line in the daily
    briefing notification;
  - briefings: "Brief me" on a matter, "brief me on my 3 pm" for any meeting, and a notification
    before each meeting the assistant booked that opens the matter and starts the briefing;
  - spoken answers that start at once: answers and briefings stream from the server (matterStream)
    and the voice says each sentence as soon as it is written; an app that cannot stream gets the
    whole answer as before;
  - Assistant settings: the assistant's address, the Outlook mailbox (moved here), follow-ups,
    working hours and days (also when follow-ups go out), the language of the emails, a signature
    line, a copy or a daily summary, how long a matter runs, the meeting length, briefings before
    meetings, and the usage meter; "Also change my running matters" applies the follow-ups and the
    copy rule to the running matters too (asked once more); times are picked with the phone's time
    picker and Save stays at the bottom while something changed;
  - the daily summary email for matters set to "a daily summary instead of copies" (one that cannot
    be sent is tried again for an hour, then waits for the next day);
  - the digest is fetched when the app opens, so the daily briefing line and the briefings before
    booked meetings are current without opening the matters screen; with the assistant's line, the
    daily briefing (and the Android full-screen summary) opens "Today";
  - a clearer design of the assistant's screens: a header with what is running and what needs you,
    "Today" as tappable rows with counts, the consent as three short points, cards on the matter
    page shown as cards, the timeline as a line of dots, and "Manage this matter";
  - on the matter page: "Try again" or cancel for a first email that did not go out, and "Add an
    email to this matter" (forward one from your Outlook to the matter's address);
  - new callables matterSettings and matterDigest, the HTTP function matterStream;
  - after the full check: a meeting stays in "Today" and gets its briefing after its matter is done;
    a new "briefing before" time or a renamed matter moves the notification already scheduled;
    follow-ups in "Today" show when they really go out (working hours); the consent shows whenever
    the server asks for it and nothing shows before the first load; the Android back button and
    the iOS swipe on the settings page ask before losing changes; sign-out removes the last
    account's briefings and count; only the app's own notification starts a briefing; one voice
    at a time; the owner's own reply from Outlook to a matter is not read as a forward; a change
    to "a daily summary" schedules it; the summary is never sent twice and never stops the tick;
    "brief me" counts both model calls on the daily cap; an unreadable settings record keeps the
    owner's settings;
  - from the client's test: the first email's subject always says what it is about (one that only
    names a day, like "Today", becomes the matter's title); the matter's reply address carries the
    assistant's name ("AI assistant for <owner>"), and the From name never carries the signature
    line; the settings explain the assistant's address and each matter's own reply address.
  - simpler, from the client's second test: what the owner says is added to what they typed
    (never in its place), and an email address said out loud ("emilio arroba gmail punto com",
    "ana at acme dot com") is written as the address, in the app and on the server, so it is not
    asked again; a matter's own address is shown only after "Add an email to this matter", with a
    Copy button; when the owner confirms a meeting time from their own address, one model read
    makes a "Book this meeting?" card ('owner_confirmed') that books with one tap (such an email
    still never books or sends anything by itself); a briefing is three or four short sentences
    in plain words, and the voice plays with the iPhone's silent switch on.

## [1.6.0] - Unreleased (V2 Stage 2, branch `v2`)

Stage 2 of the V2 agreement: the calendar and task integrations (Outlook, Microsoft To Do, Google
Tasks), the spoken debrief and the running-late message. Includes a native change (full-screen
alarm module), so it ships as a store/APK build, never as an OTA update onto 1.5.x.

### Added

- **AI allowances replace the daily quota** (November 5, agreed with the client): the Free plan
  is an introductory allowance of 10 AI actions during the 7 days after the first one, at most 3
  a day; afterwards the assistant needs a subscription while creating by hand, viewing, export
  and reminders stay free. Pro has 100 and Premium 400 AI actions per subscription month,
  renewing on the monthly anniversary of the subscription start (yearly subscribers too), with
  counters shared across devices. A reply that only asks for missing details is not counted, up
  to two in a row. The server refunds its own failures as before. Plan, onboarding, usage and
  legal texts updated in English and Spanish; store wording and console steps in
  docs/v2/ALLOWANCES-2026-11-05.md. ARCHITECTURE section 35, TESTING T29.
- **Running late (M9)** (November 4): "Running late" on the dashboard card, in meeting details
  and on the MAX alarm and MEDIUM banner. Pick 5, 10, 15 or 30 minutes and get a ready message
  in your language with the meeting title and the new time, edit it and send it from your phone
  through the share sheet, or email the participants. The app reports only what the phone
  reports: confirmed on iOS when the chosen app finished, handed over on Android and after the
  mail composer, nothing sent when the sheet was dismissed. Moving the meeting to the new time is
  a separate question afterwards (one occurrence only for a repeating meeting; Google and
  Outlook get the change when sync is on). ARCHITECTURE section 33, TESTING T27.
- **End meeting now** (November 4, client request): a running meeting offers "End now" on the
  dashboard card and "End meeting now" in its details; after a confirmation the meeting is
  shortened to end now, so "Happening now" clears and its alarms stop.
- **microsoftSignIn signInOnly** (November 5, for the website): an optional request flag that
  signs in existing users only; an unknown Microsoft account answers not-found with reason
  microsoft_user_not_found and nothing is written. The app does not send it. ARCHITECTURE 31,
  SETUP 10.6 step 6.
- **Teams links through Outlook, honestly** (November 5, client test on a personal account):
  the push now asks the account's calendar which online-meeting provider it allows and requests
  that one; a meeting already in Outlook gets the fields on its update (PATCH), so editing and
  saving asks again; a create that came back as a plain event is retried once with a PATCH.
  An account whose calendar allows no provider is told "does not offer Teams links" in the form
  and on the details card instead of a promise; a meeting in Outlook without a link says Outlook
  did not attach one and offers paste. ARCHITECTURE 17 and 22, TESTING T15 rows 4 and 4b.
- **Outlook as a source filter** (November 5, client feedback): the All meetings chips and the
  calendar legend and day dots have an Outlook category next to Google Calendar and the device
  calendars. Also: a repeating meeting with Teams is no longer told "paste a link" in the form;
  its Teams link is requested on the series push like on a one-off (series push since M6).
- **Outlook in the onboarding calendars step** (November 5, client feedback): on builds with
  Outlook registered, step 2 offers "Connect Outlook" next to Google Calendar, first and with a
  hint after "Continue with Microsoft". TESTING T2 row 2b.
- **Setup recommendation on the dashboard** (November 5): one card with the next step that
  still applies, ranked: verify the email (email accounts only), connect a calendar (Google or
  Outlook), sync the tasks (To Do after Outlook, Google Tasks where the build has it). Above the
  empty meetings card, below the next meeting otherwise. "Not now" hides it for a week, twice
  for good; the empty meetings card then offers "Connect a calendar" instead. ARCHITECTURE
  section 34, TESTING T28.
- **Tasks written by the website reach To Do and Google Tasks through the app** (November 5):
  the same `pushPending` flag on task documents; the app pushes a flagged create or edit to the
  task providers like its own change, and a task deleted on the website is removed from the
  providers too. Rules accept the flag on tasks. ARCHITECTURE section 32 (tasks), TESTING T26
  rows 8 to 10.
- **Meetings written by the website reach Google Calendar and Outlook through the app**
  (November 3): the website cannot talk to the calendar providers (the Google token stays on the
  phone), so it flags every meeting it creates, edits or cancels with `pushPending: true`. The app
  treats such a document like a change made in the app: it pushes it, creates the Google Meet
  link when one was requested, sends the invitations and its write-back drops the flag. A Zoom
  meeting from the website is pushed only once the server has written its link, so the single
  invitation carries the link (same hold as the app's own Zoom meetings). Firestore rules accept
  the flag (deploy with `npm run deploy:rules` in `functions`).
  ARCHITECTURE section 32, TESTING T26.
- **The app bridges Microsoft To Do and Google Tasks** (November 2): with both syncs on, a task
  created, edited, completed or deleted in To Do now reaches Google Tasks through the app, and the
  other way round. Before, only tasks created in the app went to both.
- **Tasks screen sync triggers** (November 2): pull down on the Tasks screen to sync Microsoft To Do
  and Google Tasks right away (the dashboard already had this), and opening the Tasks screen runs
  the same sync quietly. The automatic one-minute pull and the immediate push of local edits are
  unchanged.
- **Continue with Microsoft** (November 2): a third sign-in button on the Landing screen, between
  Google and email, for personal and work Microsoft accounts. The app runs the Microsoft sign-in it
  already has for Outlook with the identity scopes only, and the new `microsoftSignIn` function
  verifies the token and signs the user in to Firebase. A Microsoft account with the same verified
  email as an existing Google account joins that account; the Outlook calendar connection stays a
  separate step in Settings. Account deletion and the email verification banner cover the new
  sign-in. Needs `MICROSOFT_CLIENT_ID` on the functions (SETUP §10.6).
- **Google Tasks two-way sync (M8)**: a "Google Tasks" card on the Calendar sync screen for the
  Google account signed in on the phone (the Tasks permission is asked once, when the sync is
  turned on). Pick a list; title, notes, due date and done state go both ways, deletions too; a
  task can be moved to another list from the editor; the assistant's confirm card names the list.
  The due time, the reminder, people and the linked meeting stay in Meeting Guard (Google Tasks
  has no reminders). Build switch `EXPO_PUBLIC_GOOGLE_TASKS_SYNC=off` hides it until Google
  verifies the scope. Firestore rules accept the new task and preference fields.
- **Spoken debrief (M8)**: an ended meeting's details offer "Debrief this meeting", and the
  post-meeting follow-up banner a "Debrief" button. The user says (up to 60 seconds) or types what
  was agreed; the transcript stays editable, and "Create tasks" sends it in the assistant's new
  debrief mode (contract v7). The reply proposes one task per commitment, linked to the meeting,
  with the owner as a task person and the deadline resolved from the words ("by Friday"); each
  task is an ordinary confirmation card and nothing is saved until confirmed. The server accepts
  only new tasks (and an explicitly requested follow-up meeting) in that mode. English and Spanish.
- **Dashboard after the client's mockup** (November 1): a deep-blue hero with the screen's own
  header (menu, wordmark, language pill with the flag) and the greeting in display size; a white
  next-meeting card pulled over the hero with a countdown column and one button; the tasks card
  beside the 2 x 2 quick actions (no captions); a one-row empty card for Today; a "Weekly summary"
  card comparing this week with last week (meetings and time, with change pills). The hero carries
  a picture slot (a subtle glass-panel overlay ships until the client's building picture
  arrives), the meeting and tasks cards have picture slots for the mockup's illustrations, and the
  quick actions use rounded Ionicons. The palette moves to the mockup's blue; light is the default
  appearance again.
- **Flat dark UI** (client decision): the app opens in dark mode on a fresh install (a saved
  choice still wins) with charcoal neutrals; no gradients, no light or spark effects and no
  decorative motion anywhere; the accent is a solid indigo. The header is a menu button, the
  title and a language pill with the country flag. The bottom bar is gone: the AI assistant is a
  floating button that opens the chat with a tap and can be long-pressed and dragged anywhere
  (the spot is remembered). The dashboard is, in order: a short greeting, the next-meeting card
  (clock line, countdown in accent, Details and Join), the tasks card beside a 2 x 2 grid of
  quick actions (new meeting, new with AI, WhatsApp, notes), today's schedule, and a "Your week"
  card with a static seven-day meeting-time chart. The overview tiles, the ask bar and the
  alerts card are gone (alert settings stay in the menu and in Settings).
- **New welcome image**: the sign-in screen opens on the brand image (the mark, the app name and
  "Never Miss What Matters." over a night office) with only the sign-in buttons and the Terms and
  Privacy links below it; the old photo, logo, headline, feature list, quota note and white card
  are gone.
- **Bottom navigation bar with the AI assistant in the middle**: Home, Meetings, AI, Calendar and
  Tasks are one tap away from every main screen; the assistant is a raised gradient orb that
  breathes until the chat is open (it replaces the floating assistant button). The menu keeps the
  remaining destinations (new meeting, notes, plans, settings). The bar owns the bottom safe-area
  inset, so list paddings and the floating buttons sit right above it; modal sheets and editors
  keep their window insets.
- **Light and spark**: an ambient aurora (three drifting color blooms) behind the dashboard
  greeting and glass stat tiles, a soft glow and twinkling sparks around the assistant orb, a
  light sweep across the next-meeting card and the sign-in button, a glass tab bar, fade-and-rise
  screen transitions, and vivid indigo-to-violet gradients in dark mode instead of the pale ones.
  Cards now cast their shadow on Android (they no longer clip their own box). All effects are
  decorative, ignore touches and stay still under "reduce motion".
- **New typeface and icons**: the whole app is set in Plus Jakarta Sans (heavy, tight headlines,
  relaxed body text) and the shell, dashboard, menu and meeting rows use one thin line-icon family
  (Feather) through the kit's Icon component. The header is no longer an app bar: it sits on the
  screen background with the title, the EN/ES pill and a gradient avatar with your initial that
  opens the menu (the theme switch lives in the menu and in Settings). The bottom bar is a floating
  pill. The dashboard opens with a big greeting, three stat tiles (today, tasks due, this week) and
  the next meeting on a gradient card with a white Join button.
- **Visual refresh**: indigo gradients on the primary buttons, the floating "new" buttons, the
  header hairline and the active tab; a gradient hero card on the dashboard with the greeting and
  today's numbers (meetings today, tasks due); the next-meeting card and every resting card are
  lifted with a soft indigo shadow (tonal step in dark mode) and rounder corners; the landing
  photo sits under an indigo-to-night gradient and the sign-in button is a gradient pill; empty
  states get a gradient icon circle. Motion: cards, tiles, tabs and buttons spring to 97 percent
  while pressed, dashboard blocks and today's rows fade in with a short stagger, the active tab
  pill springs in. Everything is static under the system "reduce motion" setting. Needs
  `expo-linear-gradient` (native module), so it ships with the next APK and store build.
- **Outlook calendar sync, activated** (milestone M6): the Microsoft Graph two-way sync built in
  v1 is switched on by setting `EXPO_PUBLIC_MSAL_CLIENT_ID` (Azure app registration, SETUP §10).
  Connect a Microsoft account on the Calendar sync screen; meetings flow both ways with the
  existing conflict rules, and alerts re-reconcile after every pull.
- **Repeating meetings reach Outlook**: a Meeting Guard AI series is pushed as a Graph series master
  (daily, weekly, monthly rules; until and count; the anchor moved to the first generated
  occurrence when the rule skips it). Cancelled occurrences delete their Outlook instance,
  modified ones (time, duration, title) patch it; the shape change one-off <-> series is handled
  by delete and re-create. Instances of our own series coming back through calendarView are
  skipped, and a full sync never tombstones a series master. Occurrence edits made in Outlook on a
  Meeting Guard AI series stay in Outlook (same one-way rule as Google).

- **Microsoft To Do, two-way task sync** (milestone M7): on the Microsoft account the Outlook card
  connects (one consent, now with `Tasks.ReadWrite`), tasks sync both ways with a chosen To Do
  list: title, notes, due date, reminder, done state and deletion. The list is chosen when the
  sync is turned on (Calendar sync screen, Microsoft To Do card), can be changed for new tasks,
  and a task can be moved to another list from its editor; the editor and the assistant's confirm
  sheet name the list before anything is saved, and the editor says what To Do does not keep (a
  due time without a reminder, people, the meeting link). Tasks completed in To Do silence their
  reminder here within a minute while the app is open (a one-minute To Do pull on top of the
  calendar sync). Tasks finished in To Do before the sync never saw them are not imported.
  Task documents gain `source` and the To Do link (`external`), preferences the default list;
  Firestore rules updated.
- **Home screen, client feedback (Oct 28)**: the Next meeting card also shows the next all-day item
  (a birthday or holiday from a phone calendar) when it comes no later than the next timed meeting,
  with its own Details button; the "Tasks today" card moved up, right under that card, so it is seen
  without scrolling. All-day items were already in today's timeline and in the lists.
- **Alert intensity for events from other calendars** (Settings > Alerts > "Events from other
  calendars"): one intensity for meetings imported from a phone, Google or Outlook calendar, or
  "same as above". A meeting's own intensity still wins; all-day events never ring. The Default
  chip in the meeting form and the details line name the intensity that really applies.

### Changed

- **Privacy policy and terms of service for 1.6.0** (November 6, dated November 6, 2026): the
  in-app texts now describe the Pro and Premium subscriptions sold in the App Store and Google
  Play (renewal, cancellation, refunds, and that deleting the account does not cancel a
  subscription), Continue with Microsoft, Outlook, Microsoft To Do, Google Tasks and the copies between the two task
  services, Zoom links, the WhatsApp assistant, the tasks and meeting descriptions the AI
  assistant receives, voice input through the phone's recognizer, RevenueCat, and what stays
  after an account deletion (purchase records, Zoom meetings on our Zoom account). Every claim
  was checked against the code (docs/v2/LEGAL-CLAIMS-1.6.0.md); the website gets the same text
  (docs/v2/TERMS-UPDATE-FOR-WEBSITE-2026-11-06.md), and the Firebase-hosted delete-account page
  says the same.
- App texts brought in line with the policy: the delete-account warning lists tasks and says
  that a store subscription is not cancelled; the Calendar sync row in Settings names Outlook
  and the task lists; the Google Tasks and To Do cards say that tasks are copied to the other
  service when both syncs are on; the hint under the participants names the calendar that
  emails the invitations (Google Calendar, Outlook or both) and says that meetings from the
  phone's calendar send none.

### Fixed

- **TestFlight 1.6.0 (11) findings** (November 9, client test on an iPhone in dark mode):
  the iOS time and date wheels drew white text on the app's light sheet and only the grey bar
  showed; every picker now follows the app's theme (ThemedDateTimePicker). The dashboard's
  "Sync tasks" button showed "?" instead of its icon. The assistant's top bar squeezed its
  subtitle to "Ma n..."; the subtitle has its own line and the allowance pill wraps before the
  buttons are pushed off-screen. Spanish sentences ending on a time no longer show "p.m..". The
  Free card's $0 follows the store's own price format when the paid cards show store prices,
  instead of "0 US$" beside peso prices.
- **App Store plan changes** (server): a PRODUCT_CHANGE webhook from the App Store is recorded
  but no longer writes the plan. RevenueCat documents it as informative; the RENEWAL sent when
  the change takes effect carries the new product, and PRODUCT_CHANGE carries the old product's
  expiry, so landing after that RENEWAL could put an upgraded subscriber back on the old plan.
  Google Play events are unchanged.
- **Tasks stopped reaching Google Tasks and Microsoft To Do** (November 6, client report): an
  iPhone on the App Store 1.5.0 build saves the settings as a whole document and erased the task
  list chosen on the Android, which then dropped every new task without a word while the card
  still said On. Each phone now remembers its list and puts it back, a task with no list waits
  in the queue instead of being dropped, the card says "List needed" with a "Choose list"
  button, and choosing a list sends the waiting tasks. A task edited on the older iPhone build
  keeps its Google Tasks and To Do links (the server copy is repaired) and its change is pushed.
  Coming back to the app pulls task changes at once, and a task saved just before leaving the
  app is sent right away (Android pauses app timers in the background). ARCHITECTURE sections 28
  and 30, TESTING T30.
- **"View all tasks" on the dashboard** (November 4, client request): a soft primary-tinted pill
  instead of plain primary text, quieter next to the task rows.
- **Task confirmation sheet did not name the meeting** (November 3): a task card proposed from a
  debrief (or any task the assistant links to a meeting) now shows a "Meeting" row with the
  meeting's title on the confirmation sheet. The preview already loaded the meeting; the sheet
  never rendered it.
- **Alert intensity preview went blank** (November 2): on Alert settings and onboarding, choosing
  Medium or Light and then Maximum again left the Maximum preview as an empty dark red card. The
  three mockups now each get their own native view instead of restyling one shared view.
- **Tasks from before the Google Tasks build vanished from the app but not from the assistant**
  (November 2): the M8 reader required the three Google Tasks keys inside a task's `external`
  map, so every task last written by the previous build (To Do keys only) was skipped as invalid
  and disappeared from the Tasks screen, while WhatsApp and the in-app assistant, which read the
  server copy, kept listing them. The reader now fills missing external keys with null, as the
  meeting reader already did; the tasks come back and can be deleted normally.
- **Assistant called a finished meeting "tonight"** (November 2): on WhatsApp the assistant
  announced Sunday night's meetings as today's and insisted they had not happened yet. One-off
  meetings that are already over now carry an explicit `ended` flag in the assistant data, with
  a rule that such a meeting is never today's, tonight's or upcoming.
- **Microsoft To Do first sync failed with "Some of the information isn't valid"** (November 2):
  personal Microsoft accounts answer HTTP 400 to the `$select` parameter on the To Do task
  endpoints, so the first pull never finished. The app no longer sends it; Microsoft Graph's own
  error text is now kept in the logs for the next report.
- **Google Tasks could not be turned on** (November 2): the list chooser demanded the Tasks
  permission before anything had asked for it, so a fresh account always saw "Meeting Guard needs
  permission to access your Google Tasks". Loading the lists now asks for the permission; declining
  shows the card's "access was not granted" text.

Code audit of October 30, 2026 (docs/v2/AUDIT-2026-10-30.md has the full list and the
countermeasures that need a device run):

- **Dashboard and list jank with daily series**: recurring meetings were re-expanded over a year
  on every 30 s clock tick, and every time-zone check built a new Intl formatter. Expansions are
  now keyed on the local day, the zone validity and the device zone are cached, and daily/weekly
  rules start iterating near the window instead of at the anchor.
- **Outlook, fresh install or second device**: the first pull could import this user's own pushed
  events as foreign meetings (duplicates whose deletion deleted the real event). Own events are
  recognised by their transactionId and the session-start pull waits for the server's meetings.
- **Outlook all-day events east of UTC** arrived one day early (Graph converts all-day midnights
  to UTC); the calendar date is now taken correctly.
- **Outlook invitations for hybrid meetings** (address plus video link) carried no join link; the
  link now travels in the body like it does for Google, and is stripped again on import.
- **Google and Outlook connect** wiped the queued pushes, so edits and deletes made while the
  connection was lost never reached the calendar; the queue now survives a reconnect.
- **Edits pulled from one calendar reach the other** for meetings linked to both (a meeting moved
  in Google Calendar is moved in Outlook too).
- **Google 412 on an attendee RSVP** dropped the local edit; an invisible remote change now
  retries the write, and "this and following" masters Google derives from ours are recognised.
- **Microsoft To Do**: the public tasks repository dropped the write options, so imports lost
  their deterministic id and source (Stop sync left them behind, duplicates on restart); links are
  learned on import so Change list leaves one copy; a reminder after the due date keeps its instant;
  date-only values at UTC+13 no longer shift; a 403 on one task no longer blocks the whole sync;
  disconnecting Outlook turns the To Do sync off.
- **Microsoft sign-in**: a token refresh still in flight at sign-out could re-store the token or
  hand it to the next user; a keystore write failure while rotating the token no longer counts as
  a revoked consent.
- **Assistant**: a typed "si" (no accent) never executed while the reply said it was confirming;
  a plain "yes" now resolves the newest proposal only, not every card in the thread; a bulk move
  that fails on one meeting reports the rest as done; assistant tasks get a deterministic id (no
  twins on retry); an exhausted OpenAI quota is logged as configuration, not as traffic; a task
  linked to a meeting created in the same reply runs after the meeting.
- **Data layer**: preferences written by an older build no longer reset keys it does not know;
  transaction contention is retried instead of dropped; one stuck document no longer blocks every
  other write for up to an hour; an unreadable outbox row no longer blocks the session; the
  Android AsyncStorage limit is raised to 50 MB (plugins/withAsyncStorageDbSize.js).
- **Alerts**: the iOS pending budget now accounts for task reminders and briefings (64 cap); the
  native alarm no longer re-fires when a reconcile races the fire instant (native change); the
  exact-alarm card stops asking once the permission is granted.
- **Meeting details**: no "Meeting not found" flash while deleting; next occurrences follow the
  clock; task due times show in the device zone like their reminders.
- **Server**: WhatsApp sessions of unlinked phones are purged on schedule; a message that fails
  after its dedupe claim gets an error reply instead of silence; account deletion removes the
  Zoom ownership registry and the restore replay removes WhatsApp links; google-auth-library is
  a declared dependency.
- **One invitation email for Zoom meetings**: a meeting saved with an automatic Zoom link was
  pushed to Google/Outlook at once and again seconds later when the link landed, so attendees got
  an invitation without the link followed by an "updated invitation" with it. The calendar pushes
  now wait for the link (held at most 30 s, released on success or failure), so one invitation goes
  out with the join link in it.
- **Alarm voice readout on Android**: a MAX alert fired by the native full-screen alarm while the
  app was closed opened the app on the meeting page only, without the in-app alarm (sound loop,
  spoken readout, snooze). The native module now records fired alarms with their payload and the
  alert engine re-shows them in-app when the app opens (within 20 minutes), through the same rules
  as a tray notification. Native change: ships with the next store/APK build.

## [1.5.0] - Unreleased (V2 Stage 1, branch `v2`)

The conversational agent: two-way voice, tasks as a first-class item, combined requests and the
agenda. Adds the native speech-recognition module and the microphone permission, so this version
ships only as a store/APK build, never as an OTA update onto 1.4.x.

### Added

- **Two-way voice conversation** (week 1): on-device speech recognition in English and Spanish,
  the recognized text on screen and correctable by typing, spoken replies with a toggle, and
  context carried across turns. Every action still ends in a confirmation card.
- **Tasks as a first-class item** (week 2): create, edit, postpone, complete, reopen and delete,
  with description, optional due date and time, a reminder through the alarm engine, status and
  links to meetings and people. Tasks appear on the dashboard and the calendar, and can be
  created over WhatsApp.
- **Voice confirmation of actions**: an explicit spoken "yes, confirm" or "cancel" executes or
  dismisses the pending proposals through exactly the same path as the card buttons. An unclear
  or contradictory reply never executes anything; it is sent to the assistant as a normal
  message instead.
- **Combined requests that link** (week 3, AI contract v6): "book the call with Ana and add a
  task the day before to prepare the proposal" proposes both in one response, and the task is
  linked to the meeting that does not exist yet (`meetingActionId`, resolved on the device once
  the meeting is created). A missing link never costs the user the task.
- **Meeting-move prompts**: moving a meeting that has linked tasks asks once, by name, whether
  the task should move too, and keeps the gap the user set up. The question is guaranteed by the
  server: when the model moves a meeting and says nothing about a linked, dated, open task, the
  question is appended to the reply.
- **Server-side consent guard**: a spoken or typed answer to a confirmation card is honoured as
  confirm or cancel only when it is short and carries no qualifier ("yes but make it earlier"
  leaves the cards on screen), whatever the model decided. Logged as resolutionBlocked so it can
  be checked without a device.
- **Full-screen morning summary** (week 5, Android; Francisco request): the daily briefing can
  take over the screen like a meeting alarm at the time you set, instead of a quiet notification.
  Settings > Alerts > Daily briefing > Show full screen (Android only, off by default, needs the
  full-screen permission). It reuses the meeting-alarm module; a new scoped setAlarms keeps the
  briefing and meeting alarms from cancelling each other. On iPhone and where the permission is
  off it stays a notification.
- **"Alerts are on" status notification** (week 5): an optional, silent, ongoing notification
  that says alerts are armed and names the next meeting, kept current while the app is closed.
- **Admin: read-only role and audit log** (milestone M2): a `viewer` claim (granted with
  `set-admin-claim.mjs --role viewer`) opens every dashboard view without any write action,
  enforced server-side; every administrative write (plan change, disable, key rotation,
  reconcile) records who, what, before, after and outcome in `adminAudit`.
- **Admin: Revenue tab** (milestone M1): paying users by plan and store, estimated MRR, trials
  started, new paid, cancellations, refunds and expirations per day from the store webhook
  events (`adminGetRevenue`). The billing webhook now keeps the billing facts (store, product,
  period, price) on each event marker and next to the entitlement; it never uses them for
  entitlement decisions.
  Settings > Alerts > Status notification, off by default. Its own low-importance channel on
  Android.
- **Apple sign-in errors tell the truth**: a refused Apple credential is reported as such (EN/ES)
  instead of "the email or password is incorrect", and the refusal reason reaches the crash
  reporter.
- **Plans screen subscription terms** (App Store rule 3.1.2): the renewal terms in one line and
  links to the privacy policy and the terms of use on the Plans screen itself, in English and
  Spanish. Apple rejected 1.4.0 on 2026-10-20 partly for their absence.
- **Composed agenda answers** skip cancelled meetings and read a repeating meeting as a time of
  day, since its stored start is the first occurrence of the series.
- **Daily briefing** (week 4): an optional once-a-day notification summarizing that day, at a
  time the user controls (Settings > Alerts). Its own `mgbrief:*` scheduler and Android channel,
  so it can never collide with meeting alerts or task reminders, and its own switch.
- **Agenda answers** (week 4): "what do I have today", "what is overdue" and "what should I
  prepare for tomorrow". The server now composes the answer text from the resolved rows when the
  model writes none, so a voice-only user hears the items instead of a caption, and hears
  "nothing" when the answer is nothing. Series exceptions (`skipped`, `moved`) and the agenda
  text of near-term meetings reach the model, so a cancelled standup is never announced and
  preparation advice is never invented.

### Fixed


- **The assistant sometimes printed raw JSON instead of a confirmation card**: for some
  phrasings (seen with "rename the call ... and add the Zoom link later") the model wrote a
  tool's arguments into its reply text and made no tool call, so the user saw a JSON blob and
  no card. The server now recovers such a tool call, validates it like any other, and never
  shows raw JSON in a reply. Prompt rule 15 tells the model not to do it, and rule 14 now also
  treats "remind me ..." as a linked task.
- **Calendar showed six columns** on some phones: the seventh weekday and every Saturday wrapped
  onto the next line because seven cells of exactly one seventh of the width overflowed by a
  fraction of a pixel. The grid is now rows of seven flexible cells, which cannot wrap. The
  calendar header also moved to a left-aligned month title with grouped arrows, the grid sits on
  a rounded surface, today is a ring and the selected day a filled circle.
- A read-only answer is no longer captioned "review and confirm", which asked the user to
  confirm something that did not exist.
- A repeating meeting in an agenda list showed the series master's date (often months past)
  instead of the occurrence the answer was about.
- The assistant voice hook updated a ref during render.

## [1.4.0] - Released October 6, 2026 (Google Play, production, 100 percent). iOS submitted October 8, 2026 and still in App Store review.

iOS pass: Sign in with Apple and App Store readiness. New native module + entitlement, so this
version ships only as a store/APK build - never as an OTA update onto 1.3.x.

### Added

- **Sign in with Apple** (iOS only; docs/v1/ARCHITECTURE.md §26): official Apple button above
  "Continue with Google" on the landing screen (App Review 4.8, equal prominence), nonce-checked
  `signInAsync` -> Firebase `signInWithCredential`, silent cancel, first-sign-in name capture.
  New runtime dependency `expo-apple-authentication`; new i18n keys (EN+ES) for the button,
  the two Apple error messages and the revoke notice.
- **Trusted-provider verification gate**: `TRUSTED_SIGN_IN_PROVIDERS` (google.com, apple.com) +
  `isTrustedSignInProvider` in the shared AI contract (app and functions copies, drift-checked).
  The assistant and Zoom callables and the client verify-email banner all accept Apple accounts
  as verified - including "Hide My Email" private-relay addresses, which can report
  `email_verified: false` although Apple itself verified the Apple ID. Password accounts are
  gated exactly as before.
- **Apple token revocation on account deletion** (App Review 5.1.1(v)): deleting an Apple
  account reauthenticates via the Apple sheet, then revokes the Apple token BEFORE the delete
  callable runs - a direct Identity Toolkit `accounts:revokeToken` request with
  `tokenType: AUTHORIZATION_CODE`, the same call the native iOS SDK makes (the JS SDK's
  `revokeAccessToken` mislabels the code as an access token and Apple then revokes nothing
  while reporting success). The authorization code is stashed only after Firebase validated
  the credential, so a wrong-identity code (auth/user-mismatch) is never revocable. Revocation
  is best effort: on failure a notice toast explains the manual detach path and the deletion
  still proceeds. Deploy order: the 1.4.0 functions (trusted-provider gate) go live BEFORE any
  iOS build reaches testers (docs/v1/DEPLOYMENT.md section 4).
- **iOS build/store runway** (docs/v1/SETUP.md §8): `ios.usesAppleSignIn`, time-sensitive
  notifications entitlement, `ITSAppUsesNonExemptEncryption: false`, EN+ES locales, iPhone-only
  first release (`supportsTablet: false`), `ios-simulator` EAS build profile (Appetize browser
  testing), and the full owner checklist from Apple Developer enrollment to TestFlight,
  privacy labels and review notes. On-device test plan: docs/v1/TESTING.md T20.

### Changed

- `assets/icon.png` is now the final 1024x1024 App Store icon (Android adaptive icon unchanged).
- Version 1.4.0 in `app.config.js` / `package.json` (OTA runtime version separation from 1.3.x).

## [1.3.1] - Released inside 1.4.0 on October 6, 2026 (branch `stabilization`)

UI modernization ("MG Indigo"): a visual-only restyle of every screen. No business logic,
navigation, i18n keys (beyond two added alert-status strings) or alert behavior changed.

### Added

- **Zoom auto links, server-created** (docs/v1/ARCHITECTURE.md §24; owner setup docs/v1/SETUP.md §12):
  picking Video call = Zoom and saving without a link now creates a real Zoom meeting on the
  owner's Server-to-Server OAuth app and writes the join url/passcode into the meeting
  (`zoomCreateMeeting`/`zoomSyncMeeting`/`zoomDeleteMeeting` callables + `zoomStatus`); edits
  sync topic/time to Zoom, deletes remove the Zoom meeting (manual and assistant paths alike).
  Off by default: without the `ZOOM_ENABLED` param and the three Zoom secrets the app keeps the
  paste-a-link behavior, and the default functions deploy never references the secrets. New
  Firestore rules key `external.zoomMeetingId` ships with this (deploy rules with the
  functions); per-user daily caps guard abuse.
- **Email/password sign-in + verification gate** (docs/v1/ARCHITECTURE.md §25; owner console
  switch docs/v1/SETUP.md §13): a second landing button opens sign-in / create-account with
  show/hide password, autofill hints and an inline no-enumeration password reset; unverified
  email accounts get a verify banner (resend with cooldown + "I verified") on the AI assistant
  surfaces, which stay gated until verified - everything else works unverified. Graceful
  "email sign-in is not enabled" message while the Firebase provider is off.
- **Admin dashboard v2** (`/admin`; docs/v1/ADMIN.md): modern dark UI on the app design tokens,
  four hash-routed tabs (Overview, Users, AI usage, Settings) with hand-rolled SVG charts
  (requests/day, signups/day, input/output tokens/day; 7/30/90-day ranges) and an estimated-cost
  tile driven by the `OPENAI_PRICE_IN_PER_M` / `OPENAI_PRICE_OUT_PER_M` params. New callables
  `adminGetStats`, `adminGetHealth` (runtime health + optional real OpenAI ping) and
  `adminRotateOpenAiKey` (validate against OpenAI, store via Secret Manager, disable prior
  versions - the key value never appears in logs, errors, Firestore or the browser). The
  assistant now aggregates per-UTC-day request/token stats into `adminStats/ai/days/*` and reads
  its OpenAI key from Secret Manager at runtime (5-minute cache, 401-retry, env fallback), so a
  dashboard rotation needs no redeploy.

### Changed

- **One design language across the app.** A single brand hue (MG Indigo `#4646D3` light /
  `#AFB4FF` dark) replaces Paper's stock purple plus the assistant's emerald and the calendar
  sync screen's blue/slate; cool-slate neutrals, hairline-bordered flat cards, sentence-case
  section headers, and one focal element per screen. All colors, typography, spacing, radii and
  component metrics come from `src/theme/tokens.ts`; the ~93 distinct hard-coded hex colors that
  screens used before are down to zero outside the theme (a WCAG-AA contrast guard test covers
  every documented pairing in light AND dark mode).
- **Shared component kit** (`src/components/ui/`): MGButton, Card, SectionHeader, ListGroup/
  ListRow (incl. destructive rows), Badge, Banner (titled), EmptyState/ErrorState (retry with
  spinner)/LoadingState/Skeleton, SheetHandle - now used by every screen for consistent cards,
  rows, buttons, badges, banners and empty/error/loading states.
- **Restyled screens:** landing, onboarding (incl. pixel-accurate alert previews), legal,
  pricing, settings, alert preferences; dashboard (focal next-meeting card, quick actions,
  timeline) and AI insights (stat tiles, load-by-day bars); meetings list/form/details,
  calendar + month grid, create flow, attachments, confirmation modal; assistant chat,
  calendar sync, notes, and the MAX/MEDIUM/LIGHT alert overlays (now token-driven,
  mode-invariant always-dark, with AA-fixed join/ack buttons) plus AppToast and the error
  fallback.
- Meeting sources and note categories share one categorical palette (accent bars, dots,
  legends) with ≥3:1 contrast in both modes; the hard-coded Google blue and Tailwind note hexes
  are gone.
- Accessibility: 44dp touch targets, font-scaling-safe layouts at 360dp (no fixed text
  heights), kept/extended accessibility roles, labels and states throughout.

## [1.3.0] - Released inside 1.4.0 on October 6, 2026 (branch `stabilization`)

The version jumped because this release ships **new native code** (the widget module and the
purchases SDK): it needs a store/APK build and must never reach a 1.2.0 binary as an OTA update.

### Added

- **Home-screen widget (Android)** (new native module `mg-next-meeting-widget`): shows the next
  meeting (title, time, date) in the app's language, flips to "Happening now" at start time,
  updates when meetings change (background sync included), survives a reboot, and opens the
  meeting when tapped. Signed out or without upcoming meetings it shows an empty state.
- **Recurring meetings: "This and following"** as a third scope next to "This meeting only" and
  "The whole series", in the list and details dialogs, the occurrence edit sheet and the AI
  assistant ("move the standup to 10 from next week on"). The series is split: earlier
  occurrences keep the old rule, the edited part becomes its own series. Google Calendar shows
  the original series shortened plus a new series event.
- **Subscriptions (Google Play + RevenueCat), behind a build flag:** with
  `EXPO_PUBLIC_REVENUECAT_ANDROID_KEY` set, the Pricing screen sells Pro/Premium
  (monthly/yearly, 3-day free trials, prices straight from Google Play), with purchase,
  restore and "Manage subscription". Plans are activated by the server (RevenueCat webhook
  `revenuecatWebhook`); the app never writes its own plan. Without the key the screen keeps
  saying "Subscriptions coming soon" exactly as before. Setup: `docs/v1/SETUP.md` §11.
- **Admin dashboard** (`/admin` on Firebase Hosting, admins only via a custom claim): user list
  with plan and today's AI usage, disable/enable accounts, set a plan manually, and usage
  metrics. Guide: `docs/v1/ADMIN.md`.
- **Video-call links:** the meeting form and details now derive their link text from the chosen
  provider AND the live calendar connections. Teams links are created automatically when a
  meeting is first pushed to a connected Outlook account; Google Meet keeps working on every
  sync. Where a link can never be auto-created (Teams + repeat, meetings imported from another
  calendar, an event already in Outlook without a link) the app says so instead of promising
  one.

### Fixed

- The helper text under the video-call options did not change when switching the provider, and
  claimed a link would be generated even when it never would (the auto-link text was
  Google-only and partly static). It now updates immediately per provider and connection
  state, with a "Connect" button when connecting a calendar would enable the link.
- The AI delete-confirmation card showed the whole-meeting warning for a "this and following"
  delete; it now says only the occurrences from that date on are removed.
- **"This and following" with a date change kept the old weekly/monthly pattern**, so the moved
  occurrence silently vanished (a Tuesday series moved to Wednesday still met on Tuesdays). The
  rule now follows the new day, and a move past the series' end date is rejected instead of
  producing an empty series.
- Saving an unrelated edit in the meeting form could wipe a Meet/Teams link the calendar sync
  had just created (the form diffed against a stale snapshot). An untouched link field now
  keeps the live link.
- The recurring-meeting dialogs' question named only two of the three buttons; it now describes
  "this and all following occurrences" too (EN + ES).
- **Upgrading Pro -> Premium now replaces the Play subscription** (with credit for unused time)
  instead of opening a second, parallel subscription that billed twice.
- The "Current plan" badge follows the actually purchased billing cycle; the other cycle's card
  and the blocked downgrade card explain that the switch happens in Google Play instead of
  showing an untrue badge or dead space. "Manage subscription" deep-links to the purchased
  product.
- The "Activating your plan..." wait now ends honestly after ~2 minutes ("Still processing")
  instead of spinning forever with Retry/Restore disabled; the plan still activates by itself.
- The RevenueCat webhook ignores out-of-order stale events (a delayed expiration can no longer
  downgrade a resubscribed user) and ignores SANDBOX test events unless explicitly enabled for
  the test phase (`REVENUECAT_ALLOW_SANDBOX`).
- The widget degrades from "Happening now" to the empty state on its own 5 minutes after the
  start (it no longer shows a past meeting overnight) and re-renders on timezone/clock changes;
  the app re-feeds it after a zone change.
- Admin hardening: callable uids are restricted to the safe document-id charset, and the
  `/admin` CSP is pinned to this project's hosts instead of multi-tenant wildcards.

### Changed

- Version 1.3.0 (new native modules; store build only, never OTA - §15 of the architecture).
- `react-native-purchases` 10.10.2 added; the entitlement document gained the sources
  `revenuecat` and `admin` (server-written, as before).

## [1.2.0] - Released inside 1.4.0 on October 6, 2026 (branch `stabilization`)

This version is a rebuild. It is compared here with **v1.0.9**, the version on Google Play
(versionCode 20, built in September 2025 from commit `ef4963f`). None of the later v1.0.x work on
`main` (up to `3308b9d`) was ever released. The developer handoff is in `docs/v1/HANDOFF.md`.

The version number jumped from 1.1.0 (test builds only, never published) to 1.2.0 when the
full-screen alarm native module was added: a new native module changes the runtime version, so it
needs a new store/APK build and must never ship as an OTA update onto a 1.1.0 binary.

### Draft store release notes

- **EN:** New MeetingGuard AI: alerts that work even when the app is closed - including full-screen
  alarms over the lock screen on Android - recurring meetings, two-way Google Calendar sync, phone
  calendars, a smarter AI assistant that always asks before changing anything, notes, and instant
  English/Spanish switching. Please sign in again with Google. Your meetings from the previous
  version are imported automatically.
- **ES:** Nuevo MeetingGuard AI: alertas que funcionan incluso con la app cerrada - incluidas
  alarmas a pantalla completa sobre la pantalla de bloqueo en Android - reuniones recurrentes,
  sincronización en ambos sentidos con Google Calendar, calendarios del teléfono, un asistente de IA
  más inteligente que siempre pide confirmación antes de cambiar algo, notas y cambio instantáneo
  entre inglés y español. Vuelve a iniciar sesión con Google. Tus reuniones de la versión anterior se
  importan automáticamente.

### Added

- **Sign-in and account:**
  - Google sign-in with the native Google SDK and Firebase Auth.
  - Account deletion in the app (Settings -> Account) and a web page for Google Play
    (`public/delete-account.html`).
- **Onboarding:** 5 steps: language, calendars, alerts (including the notification and exact-alarm
  permissions), AI intro, and a guided first meeting.
- **Sync:** meetings, notes and settings are stored per user in Firestore and sync across devices. The
  app works offline: changes wait in a local queue and are sent when the connection returns.
- **Import of v1.0.9 data:** the meetings, notes and preferences that v1.0.9 kept on the phone are
  imported once, into the account with the same email.
- **Alerts:**
  - OS notifications that fire when the app is in the background or closed, and after a reboot.
  - An Android notification channel per intensity (with and without vibration).
  - Exact alarms (after the user allows them) and an option to ring during Do Not Disturb (MAX).
  - In the app:
    - **MAX:** a full-screen alert with a looping alarm that gets louder, a spoken readout in English
      or Spanish, vibration and a 60-second auto-snooze.
    - **MEDIUM:** a banner that stays until you act.
    - **LIGHT:** a toast.
  - "Snooze" buttons on the notification, and a post-meeting follow-up notification.
  - **Full-screen MAX alarms on Android** (new native module `mg-fullscreen-alarm`): a MAX alert
    shows over the lock screen even when the app is closed, on the meeting's alert channel, and
    pending alarms are restored after a reboot. When the module or the permission is missing
    (revocable on Android 14+) the alert falls back to a normal notification, never lost and never
    doubled. Alert settings and onboarding show the real full-screen and exact-alarm permission
    state on devices with the module.
  - Settings for alert times, intensity per meeting, sound type, volume, vibration and snooze length.
    The 12/24-hour time format is in Settings, next to the language.
- **Calendars:**
  - Two-way Google Calendar sync: create, update and delete in both directions, with invitations for
    participants and real Google Meet links.
  - **Outlook / Microsoft 365 sync (phase 1):** connect a Microsoft account (PKCE sign-in, no
    server); two-way sync with the account's default calendar over Microsoft Graph delta queries,
    with Teams links for online meetings. Needs an Azure app registration
    (`EXPO_PUBLIC_MSAL_CLIENT_ID`, `docs/v1/SETUP.md` §10); the Outlook card is hidden when it is not
    configured. In this version recurring series, and meetings that came from Google or the phone
    calendars, are not pushed to Outlook.
  - Import from and export to the calendars on the phone (Apple / Android).
- **Recurring meetings (phase 1):**
  - A "Repeat" section in the meeting form: daily / weekly (with weekday chips) / monthly, an
    interval ("every 2 weeks"), and an end (never, on a date, or after N times). English and Spanish.
  - The dashboard, list and calendar show one row per occurrence; details show the rule in words and
    the next occurrences.
  - Editing or deleting an occurrence asks the scope: "This meeting only" (that occurrence) or
    "The whole series". One occurrence can be moved, resized, renamed or removed without touching the
    rest of the series.
  - The assistant understands repeat requests ("every Monday at 9", "cada lunes a las 9") and scoped
    changes ("delete only tomorrow's standup"); confirmation cards state the rule and the scope.
  - Google Calendar sync pushes the series as a real recurring event (cancelled occurrences
    included). Time changes of a single occurrence stay in MeetingGuard in this version.
- **AI assistant:**
  - It runs on our server (Cloud Function) and understands English and Spanish.
  - It can create, update, delete, share, bulk-update and list meetings.
  - It shows a confirmation card for every action, and nothing changes without your confirmation.
  - It knows the current date and your time zone, and gives follow-up suggestions after meetings.
  - Daily request limit per plan: 5 on the free plan.
- **Screens:**
  - Edit meeting (it was "coming soon").
  - Meeting details with attachments. The files stay on the phone.
  - Meetings list with search and filters.
  - A month calendar.
  - Notes that are saved and synced (they were sample data).
  - Insights computed on the phone.
  - Forms keep the field you type in above the keyboard, and ask before discarding unsaved changes.
- **Look and language:**
  - Instant English/Spanish switching without a restart, with local date and time formats.
  - Light, dark and system themes.
- **Legal:** complete privacy policy and terms in English and Spanish. The company details are still
  placeholders.
- **Operations:**
  - Crash reporting with Sentry (optional).
  - A daily Cloud Function (`dailyMaintenance`) erases deleted-meeting records after 60 days on the
    server, as the privacy policy says, and account deletions are recorded for 30 days so that a
    backup restore cannot bring a deleted account back (`functions/scripts/replay-account-deletions.mjs`).
  - Over-the-air JavaScript updates with EAS Update (channels development / preview / production).
  - GitHub Actions CI and about 1,000 automated tests (app, Cloud Functions, Firestore rules).
  - Local test APKs for emulator testing without EAS: `npm run apk:test` builds a release APK signed
    with a local test key (EAS Update off) and `npm run apk:sha1` prints that key's SHA-1
    (`docs/v1/TESTING.md` B.2).

### Changed

- **Platform:** Expo SDK 52 -> **57**, React Native 0.76.9 -> **0.86.3**, React 18.3 -> **19.2.3**,
  New Architecture, Android target API 36.
- **Code:** all app code under `src/` is now strict **TypeScript** (it was JavaScript).
- **Backend:** the Render (Express + Supabase) backend is replaced by **Firebase**: Auth, Firestore
  with security rules, and Cloud Functions (`assistant`, `deleteAccount`).
- **Languages:** i18next with namespaced EN/ES files replaces the custom dictionary. The language is
  detected from the phone and saved.
- **Pricing:** the Pricing screen shows the contract prices (Pro $7.99, Premium $14.99, 25% off
  yearly) and "Subscriptions coming soon". There are no purchase buttons and no payment links.
- **App name:** the launcher name is now "MeetingGuard AI" (it was `meeting-guard-ai`).
- **Android:**
  - Backup of app data is off (`allowBackup: false`), and data extraction rules also exclude it from
    device-to-device transfers (Android 12+).
  - `RECORD_AUDIO`, `READ_CONTACTS` and `SYSTEM_ALERT_WINDOW` are blocked.
  - `SCHEDULE_EXACT_ALARM` was added.
- **App size:** icons are imported per family (Ionicons, MaterialCommunityIcons, MaterialIcons), so
  the bundle carries 3 icon fonts instead of all 19 (about 2 MB less). ESLint blocks the
  `@expo/vector-icons` barrel import.
- **Sign-in:** users must sign in again (with Google). The v1.0.9 backend session is not carried over.

### Removed

- **Stripe Payment Links** for subscriptions. They broke Google Play payment rules, and the only
  link compiled into v1.0.9 was a test-mode link.
- **Secrets in the app:** the OpenAI key and the Google OAuth client secret. OpenAI is called only
  from the server.
- **Debug and fake features:**
  - the debug and test screens
  - the fake "API Keys" screen
  - the "Delete the ADSF meeting" chat chip, which deleted the newest meeting without asking
  - fake conference links
  - "invitations sent" messages that sent nothing
- **WhatsApp:** the placeholder WhatsApp screen and route. The creation chooser shows WhatsApp as "not
  available yet".
- **Old code (for developers):**
  - All JavaScript screens and components: `src/pages/*` and the JS versions of the header, sidebar,
    theme toggle, error boundary, confirmation modal and badges.
  - `translations.jsx`, `AlertScheduler`, `NotificationSystem`, `contexts/{Theme,Auth}Context.jsx`.
  - `config/imageSliderConfig.js`, `hooks/{useGoogleAuth,usePersistentNotification}.js`.
  - `utils/{responsive,meetingHelpers,storage}.js`, `utils/index.ts`.
  - `api/{entities,localStorage,googleCalendar,googleTokenManager,calendarSyncManager,manualLoginGoogleCalendarService,emailService,fileUpload}.js`.
  - `services/{firebaseAuth,firestoreService}.js`.
  - The stage-2 compatibility shims.
  - `react-native-iap`, `expo-av`, `expo-background-fetch`, `react-native-dotenv` and about 35 unused
    packages.
  - Code that is still needed to read old data now lives in `src/services/data/legacyInput.ts`.

### Fixed (problems in v1.0.9)

- Alerts only fired while the app was open on the Dashboard; v1.0.9 had no OS notifications. They are
  now scheduled with the OS.
- A chat suggestion chip deleted a meeting without confirmation.
- The AI chat used an OpenAI key inside the app.
- The Google sign-in flow depended on a backend route that returned other users' Google tokens. The
  app now uses native Google Sign-In and stores no tokens.

### Security

- No secrets in the app bundle; CI scans the bundle on every push (and fails if it cannot scan it).
- Firestore security rules, with emulator tests:
  - Users read and write only their own data.
  - Plans (`entitlements`) and usage counters are server-only.
- Google access tokens come from the native SDK when needed and are never stored. The old plaintext
  token keys are deleted at start.
- Sentry drops personal data (emails, query strings, console arguments). The logs never contain
  tokens, emails, meeting text or chat text.
- The assistant treats meeting data as untrusted input (prompt-injection defences). It accepts only
  email addresses that the user typed or that already belong to the meeting.

### Known issues

See `docs/v1/HANDOFF.md` §4. The main ones:

- Full-screen alarms over the lock screen are Android-only and need the `mg-fullscreen-alarm`
  native module in the build (revocable by the user on Android 14+; the app then falls back to a
  high-priority notification).
- Exact alarms and the Do Not Disturb override need the user's permission.
- Outlook sync needs an Azure app registration and pushes neither recurring series nor meetings
  that came from Google or the phone calendars. Deleting or editing our own series occurrence by
  occurrence in Google/Outlook web does not import back.
- WhatsApp and subscriptions are not built.
- Recurring meetings: "this and following" edits do not exist, and moving a single occurrence is not
  pushed to Google Calendar (the change is only in MeetingGuard).
- Attachments stay on the phone.
- iOS has not been built.
- **Nothing was tested on a device.**

## [1.0.9] - September 2025 (Google Play, versionCode 20)

The version on Google Play when this work started. It was built from commit `ef4963f`:

- Login through the Render backend.
- Meetings stored only on the phone.
- Alerts only while the app was open.
- Subscriptions through Stripe Payment Links.
