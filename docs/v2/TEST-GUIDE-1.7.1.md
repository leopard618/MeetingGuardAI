# Test guide: 1.7.1 (cross-review)

For: Sven, reviewing Dusko's 1.7.1 work (PR #36) and the WhatsApp languages (PR #35). Write
the result per block: OK, or what you saw (screenshot), on which phone and language.

Setup: an Android phone with Meeting Guard AI from the Play Store (1.7.0 gets 1.7.1 as an
update: open the app, close it fully, open it again), or a test APK built from v2. An iPhone
only after Apple approves 1.7.0. Use a test account with a calendar connected.

## 1. Directions

1. Create a meeting with a street address as the place (for example "Av. Paulista 1000, Sao
   Paulo"). Meeting details: a Directions button. Tap it: the route opens in Google Maps.
2. Settings > Directions: choose Waze (Android) or Apple Maps (iPhone), tap Directions again:
   the route opens in that app. If the app is not installed, Google Maps opens in the browser.
3. A meeting whose place is a link or "Microsoft Teams Meeting", and one with no place: no
   Directions button.
4. Dashboard: the next-meeting card shows Directions when the meeting has an address and no
   join link.
5. On a Medium or Maximum alert for a meeting with an address: Directions opens the route and
   closes the alert.

## 2. Leave-on-time reminder

1. Settings > Alert settings > Leave-on-time reminder: choose 15 min.
2. Create a meeting with an address that starts in 20 minutes. Meeting details: "Reminder to
   leave: 15 minutes before". About 5 minutes later: "Time to leave for (title)".
3. Edit the meeting: Travel time 30 min, or None. The details line follows; with None no leave
   reminder comes.
4. Move the meeting later: the leave reminder moves with it. Delete it: no reminder comes.
5. A meeting with a link only: no leave reminder.

## 3. Stop reminders

1. A meeting in 10 minutes with alerts on. In the notification, tap Stop reminders: no more
   alerts for that meeting, other meetings still ring.
2. On the full-screen (Maximum) alert or the banner (Medium): Stop reminders does the same.
3. Meeting details: "Stop reminders for this meeting", then "Reminders stopped for this
   meeting.". Close and reopen the app: still stopped.
4. With the app closed (swiped away), Stop reminders from the notification also works.

## 4. Good morning

1. Settings > Alert settings > Daily briefing on, time 2 minutes ahead, with a meeting and a task
   today. Tap the briefing notification: the "Your day" screen with the meetings and tasks, and
   "Go to my day" opens the dashboard.
2. Android, "Show full screen" on: the briefing takes over the screen and opens the same
   screen.
3. iPhone: the "Show it as a priority notification" switch is there.
4. With an assistant card waiting (matters flag on): "The AI assistant needs you for 1 thing"
   and "Open the assistant".

## 5. Fixes

1. Settings > Legal: "Last updated" says November 23rd, 2026, and paths read "Settings >
   Account".
2. 12-hour phone setting: the briefing time button shows "7:30 AM", not "07:30".
3. WhatsApp: a proposal that was already confirmed or cancelled, tapped again: "already closed"
   text. "See my day": times with the weekday and date, and the time zone name.

## 6. WhatsApp in Portuguese, French and German (PR #35)

Switch the app language to Portuguese, then French, then German. For each, with a linked
WhatsApp number (Settings > Integrations > WhatsApp assistant):

1. Turn every switch off, then Daily agenda on: the welcome arrives in that language.
2. Briefing time a few minutes ahead: the agenda arrives in that language; "See my day" lists
   the day with dates in that language.
3. Write STOP: the reply in that language, every switch off in the app.

Full steps for these parts: `TEST-GUIDE-STAGE3.md` C2, C3 and C7.
