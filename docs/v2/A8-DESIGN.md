# A8 design: notifications from the server (and the Assistant subscription)

For: Dusko (owner of A8), Sven (the matter events and the booking email are his code), and
Francisco for the questions in section 11. Status: agreed Dec 2 2026 (questions 1 to 4 answered
as recommended); part 1 (addresses) and part 2a (senders) built on dev_dusko.

Scope as agreed (Assistant-Proposal-2026-11-09.md, A8): notifications sent from the server for
approval cards, briefings, the morning digest and failed sends or bookings, each opening the app;
the digest in the Android full-screen morning summary and in the WhatsApp daily agenda; the M14
guest link in the confirmation the assistant sends when it books; the Assistant subscription.
TODO-2026-12-01 item 24 adds guest answers and summaries that reach a closed app.

## 1. Where we start

- Every notification today is scheduled on the phone (alerts, tasks, the daily briefing, the A5
  briefings before booked meetings). There is no push token in the app and no sender on the
  server (docs/v2/LEGAL-CLAIMS-1.6.0.md P79a: "no server push").
- Taps already route by URL: a notification whose `data.url` starts with `meetingguardai://` opens
  that screen (src/navigation/linking.ts urlForNotificationResponse). Server pushes reuse this.
- Android has no Firebase config file in the build (no google-services.json), so it cannot get a
  push token. This is native config: push needs a new store build, 1.8.0, not an OTA update.
- iPhone: EAS already holds the push key ("Push Notifications are set up" in the 1.7.1 build).
- Sven's events (users/{uid}/matters/{id}/events): `approval_requested`, `meeting_booked`,
  `booking_refused`, `email_failed`, `email_bounced`, `status_changed` (detail `goal_reached`,
  `ended`, `cancelled`, `complaint`, `contact_asked`). The A5 digest (functions/src/matters/digest.ts
  buildDigest) is code-written and costs nothing.

## 2. Decisions

1. **Expo push service.** One sender for Android and iPhone, through Expo's HTTPS API
   (https://exp.host/--/api/v2/push/send), batches of up to 100, then the receipts. No new server
   library: a small fetch client with tests. Firebase messaging directly was the alternative; it
   needs extra iPhone setup (Firebase iOS SDK or APNs on the server) and gives this app nothing more.
2. **Expo enhanced push security on**: only a request with our Expo access token can send to our
   tokens. The token is a Secret Manager secret `EXPO_ACCESS_TOKEN`, set by Dusko, never in git.
3. **Tokens through a callable, stored server only.** `registerPushDevice` (callable) writes
   `pushDevices/{uid}/devices/{installationId}`; no client reads or writes it (the rules deny it
   already; an explicit documented block is added). Same pattern as M14 `reportAlertHealth`.
4. **Triggers on Sven's events, not edits in his code.** A new function `matterEventPush`
   (onDocumentCreated on `users/{uid}/matters/{matterId}/events/{eventId}`) decides and sends.
   Sven's handlers stay as they are; a new event kind is a one-line mapping on my side.
5. **Briefings before booked meetings stay local** (A5 `scheduleBriefings`, exact and offline).
   What changes: the push for `meeting_booked` makes the app re-read the digest when it opens, so
   the local briefing for the new meeting is planned even if the app was closed when it was booked.
6. **One morning notification, not two.** The local daily briefing stays the morning notification.
   The server sends the digest push only to users with the assistant on and something in it, at
   their briefing time; the app then leaves the assistant line out of its local briefing when this
   phone has a working push token (no "2 need you" twice).
7. **Pushes never carry email text.** Titles and contact names only, as in the app's own lines
   ("Vicente accepted: today, 6:00 PM"). See question 11.1 for the lock screen.

## 3. What is sent

| Kind | Trigger | Text (en) | Opens |
| --- | --- | --- | --- |
| Needs you | `approval_requested` | "Requests: {contact} needs your answer" / "{title}: needs you" | `meetingguardai://matters?matter={id}` |
| Booked | `meeting_booked` | "{contact} accepted: {day, time}. It is in your calendar." | the request |
| Problem | `email_failed`, `email_bounced`, `booking_refused` | "Requests: the email to {contact} did not go out" / "the meeting could not be booked" | the request |
| Finished | `status_changed` goal_reached | "{title} is done" | the request |
| Morning digest | pushTick at the briefing time | "Requests: {n} need you, {m} moved overnight" | `meetingguardai://good-morning?assistant={n}` |
| Guest answer (M14) | `users/{uid}/guestResponses` created | "{guest} accepted {meeting}" / declined / proposed {time} | the meeting |
| Summary arrived (M10) | `users/{uid}/meetingSummaries` created and matched | "Summary of {meeting} arrived: {k} commitments to review" | the summary |

- Not sent: `ended`, `cancelled` by the owner, `reply_sent`, `times_offered` and everything the
  owner did themselves.
- Texts in en, es, pt, fr, de (the user's app language, as WhatsApp does), names "Requests",
  "Encargos", "Pedidos", "Demandes", "Aufträge". No em dashes, ellipsis or curly quotes.
- Android channel `assistant` ("AI Assistant", default importance, sound). iPhone: `active`
  interruption level; "Needs you" may use `timeSensitive` later if Francisco wants.

## 4. When it is sent

- **Collapse:** one push per request per kind within 10 minutes (a reply that opens 3 cards is one
  push). Key `uid/matterId/kind/10-minute window` in a `pushSent` marker, so a retried trigger never
  sends twice.
- **Quiet hours 21:00 to 7:00** in the user's zone (as the WhatsApp debrief prompts): the push is
  held and sent at 7:00 by `pushTick`, collapsed into one line per request. Question 11.2.
- **Limit:** at most 20 assistant pushes per user per day; past that they wait for the digest.
- **Only signed-in phones of that user:** a token belongs to one installation; signing out on the
  phone removes it (`unregisterPushDevice`); a token Expo reports as `DeviceNotRegistered` is
  deleted on the next receipt check.
- **Switch:** Settings > Alert settings > "AI Assistant notifications" (on by default when the
  assistant is on). Off means no assistant pushes on any phone. Guest answer and summary pushes
  get their own switches (question 11.3, agreed). Quiet hours are a fourth switch, on by default
  (Francisco, Dec 2 2026: the user's choice). The three switches are stored on the server in
  `pushDevices/{uid}` (`settings`) and changed through the `pushSettings` callable, not in the
  preferences document: a new preferences key needs a rules change first, and an app that wrote
  it before that deploy would fail every preferences save.

## 5. The phone

- `src/services/push/` (new, mine): get the Expo push token after the notification permission is
  granted (`Notifications.getExpoPushTokenAsync({ projectId })`), call `registerPushDevice` once per
  session when the token, the language or the app version changed (like the health reporter);
  remove it on sign-out.
- Taps: nothing new to route; the URLs above are existing deep links. The alert engine ignores
  pushes (their identifiers are not `mg:`), the foreground handler shows them as a banner.
- On open after a push: re-read the digest (A5 `rememberDigest` / `scheduleBriefings`).
- Android: the `assistant` channel joins the existing channel list.
- Good morning screen (1.7.1): with the assistant on, it shows the digest itself (matterDigest,
  code-written) under the day: what needs you, what moved, meetings it arranged. This is "the digest
  in the Android full-screen morning summary".

## 6. The server

- `functions/src/push/` (new, mine): `expoPush.ts` (send, receipts, errors), `pushDevices.ts`
  (store), `pushTexts.ts` (5 languages), `decide.ts` (pure: event to push or nothing, collapse,
  quiet hours), `index.ts` (exports).
- Functions: `registerPushDevice`, `unregisterPushDevice`, `pushSettings` (callables),
  `matterEventPush`, `guestAnswerPush`, `summaryPush` (Firestore triggers), `pushTick` (every 15
  minutes: held pushes after 7:00, receipts, clean-up; digests due come with the Good morning step).
- Server-only collections, each row with `uid` (deleteAccount removes them by a single-field
  query): `pushSent` (collapse markers), `pushHeld` (held for the morning or a retry),
  `pushTickets` (waiting for receipts), `pushLog` (kind, category, status, counts, no text; 30 days).
- `email_failed` pushes only when nobody sends it again by itself: the first email failed, or the
  cause is not passing (configuration, rejected, mailbox, unknown). A refused booking that comes
  with a card ("pick another time") is said by the card's push.
- WhatsApp daily agenda: "See my day" (a session message, no template change) gets one more block
  for linked users with the assistant on: "Requests: 2 need you" and the meetings it arranged.
  The templates stay as Meta approved them.
- Shared files, own blocks only: functions `index.ts` (exports), `config.ts` (tuning), both
  `aiContract.ts` copies (the two callables' schemas, kept byte-identical), `deleteAccount.ts`
  (delete `pushDevices/{uid}`, `pushLog/{uid}`), `firestore.rules` (documented deny block, deployed
  from v2 only).

### 6a. Built (step e): the morning digest

- **Push:** `pushTick` looks at accounts whose `pushDevices/{uid}.digestNextAt` is due (set at the
  first registration). At the daily briefing time in the preferences zone (within 30 minutes, once
  per local day, only with the daily briefing on, the assistant switch on and Requests on for the
  account) it sends one Requests push: "Waiting for you: {n}. Updates since yesterday: {m}."
  (counts from Sven's `buildDigest`; a count of 0 is left out; nothing is sent when both are 0).
  It opens `meetingguardai://good-morning?assistant={n}`. The briefing time is read again at least
  every 6 hours, so a changed time counts the same day. A digest is never sent late.
- **One morning line:** `registerPushDevice` and `pushSettings` answer `assistantDigest` (push on,
  pilot list, assistant switch, Requests on). The phone keeps it (`mg:device:push.digest`, trusted
  48 hours, the registration is now sent again every day) and its own daily briefing leaves out the
  assistant line while it is on. Unknown or unreadable = the line stays.
- **Good morning screen:** in builds with Requests it reads `matterDigest` once per visit and shows
  what waits, what moved, follow-ups today and the meetings it arranged (3 lines each, each opens
  its request). While loading or when it cannot be read, the briefing's count shows as before.
- **WhatsApp "See my day":** a "Requests:" part after the tasks: "Waiting for your answer: {n}"
  and up to 3 meetings it arranged in the next 7 days. Read straight from the matter documents
  behind the same Requests gate (`push/mattersGate.ts`): the digest builder loads matter handler
  code the WhatsApp webhook must never load (test/unit/summariesWhatsAppIndex.test.ts).
- Sven's files: only the parameter type of `buildDigest` widens (the stores it reads).

## 7. The M14 guest link in the booking confirmation

When the assistant books, it creates the meeting's guest link (functions/src/guests handleLinkCreate)
and the confirmation email (Sven's `confirmationText`) gets one line: "Answer or propose another
time: {link}". Like the website footer, the link is added by code and the reply guard keeps
flagging links in the model's words. This touches Sven's files (`replies.ts`, `text.ts`), so either
Sven adds it or I do it in one small PR he reviews. Question 11.4.

## 8. The bubble (one assistant)

Not push, but on my list since PR #38: request-type sentences in the AI chat go to Requests with
`navigation.navigate('Matters', { request: text })`. Proposal: the chat's model gets one more tool,
`start_request(text)`, used when the user asks the assistant to contact someone or arrange
something with another person; the app turns the tool call into that navigation. Only with the
matters flag on. Shared: both `aiContract.ts` copies (the tool name).

Built (step d): no contract version bump, additive only. The app sends `requestsEnabled: true` in
chat mode when the build has the matters flag; only then does the server offer `start_request`
and a "# Requests" prompt section. The response carries `startRequest: { text }` (at most 2000
characters, the Requests draft limit), dropped when the text holds an email address or a link the
user did not type. The reply shows an "Open in Requests" button (no automatic jump) that calls
`navigation.navigate('Matters', { request: text })`; Requests drafts it and the user reviews the
draft there. The text is kept in the stored chat, so the button survives a restart. A chat
reply that only hands the request over is not charged, at most two times in a row (Sven proposed
it, Francisco agreed): the request itself counts on the Requests allowance. A reply that also
proposes or answers something else is one AI action as before (quota.ts settleFreeReply, its own
counter `handoffs` in usage/{uid}).

## 9. The Assistant subscription

Waits for Francisco's price (TODO item 22 note first). Built on the four live plans and
RevenueCat: monthly and yearly products in both stores, its allowances (the matter counters Sven
already keeps), top-ups, and a soft stop at the limit (the request waits, nothing is lost). A
separate design note once the price is set.

## 10. Release

1. Server first, dark: the push functions deployed by name with `PUSH_ENABLED=false` (nothing sent).
2. Dusko in consoles (guided with links when we get there):
   - Firebase console: register the Android app `com.meetingguard.ai` if it is not there, download
     google-services.json. It goes to EAS as a file environment variable (not in git, the repo is
     public).
   - EAS: upload the FCM V1 service account key for Android push (`eas credentials`).
   - Expo: turn on enhanced push security, create the access token, set `EXPO_ACCESS_TOKEN`.
3. App 1.8.0: `android.googleServicesFile` from the EAS file variable, the push service, the
   channel, the Good morning digest. Test APK, then store builds. 1.8.0 can also carry Sven's
   Requests when the beta starts.
4. `PUSH_ENABLED=true`, first for the test accounts (`PUSH_PILOT` list, as the summaries pilot).
5. Legal and stores, together with Sven's Requests legal update: privacy text (push token, what a
   push shows), LEGAL-CLAIMS P79a, Play Data safety (Device or other IDs: app functionality),
   Apple App Privacy (Device ID: app functionality, not tracking).
6. Tests: unit tests for decide, collapse, quiet hours, texts in 5 languages, the Expo client and
   receipts; the rules test for the deny block; app tests for registration and sign-out. Demo on a
   real Android phone and iPhone for the A8 recording.

## 11. Questions

1. Lock screen: may a push show the contact's name and the request title ("Vicente accepted:
   today, 6:00 PM")? Recommended yes, as the app's own lines; the alternative is "Requests: 1
   update" with the details only after unlocking. (Francisco)
2. Quiet hours 21:00 to 7:00 for every kind, also "Needs you"? Recommended yes. (Francisco)
3. Guest answers and arrived summaries: push them for every user (not only the assistant), each
   with its own switch in Settings? Recommended yes, they are useful without the assistant. (Francisco)
4. The guest link line in the booking confirmation: Sven adds it, or Dusko in a PR Sven reviews? (Sven)
5. Push in 1.8.0 for everyone at once, or only the test accounts first (`PUSH_PILOT`)?
   Recommended pilot first. (Dusko)
