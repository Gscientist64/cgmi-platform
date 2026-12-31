# Decisions

## 001: Base platform (Days 1-2 test)

- **Tested:** 29/12/2026, with invented data only
- **Status:** accepted by the owner on 29/12/2026
- **Decision:** build on ChurchApps, with one ChurchApps church per branch (option B) and cgmi-core beside it. The conditions below are part of the decision.

### Result against the rule in MVP_PLAN.md

The rule is: question 1 or 2 is yes, and 3 and 4 are yes.

| # | Question | Answer |
|---|---|---|
| 1 | In A, can a user be limited to one campus, enforced by the API? | **No** |
| 2 | In B, can one HQ account read every branch? | **Yes**, once it is given a role in each branch |
| 3 | Can cgmi-core read people, attendance and donations through the API? | **Yes** |
| 4 | Can cgmi-core reuse the ChurchApps login? | **Yes**, but removed access lasts up to 48 hours |
| 5 | Can cash donations be recorded in naira? | **Yes**, but not in a way that meets our money rules |
| 6 | Can our screens be added without rewriting B1Admin? | **Yes** |

The rule is met by question 2, not question 1. Option A (campuses) is ruled out.

### What was tested

| Repository | Commit |
|---|---|
| ChurchApps/Api | `d336b1a10719508b67fbba93028c30a3add2190d` |
| ChurchApps/B1Admin | `5fa37cefc59961a4012b8f8115329348dac55a8c` |
| ChurchApps/B1App (installed and read, not run) | `61e25fe956eb033784ac5949d3525afa91081688` |

The API and B1Admin ran in Ubuntu (WSL2) with Node 24.24.0, using ChurchApps' own developer launcher. Docker and the production installer were not used.

Everything is in `~/cgmi-eval` in Ubuntu. Test scripts, the main probe's output and screenshots are in `~/cgmi-eval/probes`. Source paths below are relative to the `Api` repository unless stated.

Test data: "Test Branch A" with campuses Ikeja and Lekki, and "Test Branch B" with campus Enugu. Each is a separate ChurchApps church.

## Evidence

### 1. Limit a user to one campus: no

- **Test:** a role whose People, Attendance and Donations permissions carried the Ikeja campus ID got **401 on all three**. It does not narrow access, it removes it.
- **Test:** an ordinary viewer in the same church saw both campuses' people, headcounts and donations, and could open a Lekki person directly (200).
- **Source:** `checkAccess` in `node_modules/@churchapps/apihelper/dist/auth/AuthenticatedUser.js` only matches permissions with an empty ID.
- **Source:** list requests load the whole church: `PersonController.ts:499`, `HeadcountController.ts:26`, `DonationController.ts:148`. `campusId` is only an optional filter that the caller chooses.

### 2. One HQ account reads every branch: yes

- **Test:** one login returned both branches, each with its own token. With those, HQ read people, headcounts and donations in both. Headcounts were A = 203, B = 101, total 304.
- **Test:** isolation held. A Branch A viewer did not get Branch B at login. Using their Branch A token on Branch B records returned an empty result for the person and 404 for the headcount and donation.
- **Source:** each church has its own SQLite file, for example `churches/<church id>.sqlite`.

Limits:

- There is no single "all branches" token. HQ and regional users need a role in every branch, so cgmi-core must grant and remove these when branches or postings change.
- HQ reports must read each branch and add up the results.
- **Any signed-in user can add themselves to any branch as a Guest** (`ChurchController.ts:424`, `/membership/churches/select`). In the test the guest got 401 for people, households, donations, giving totals and the audit log. They could read the branch's campuses, groups, services and funds, and they appeared in its people list.

### 3. cgmi-core reads people, attendance and donations: yes

- **Test:** an API key with only `people:read`, `attendance:read` and `donations:read` read all three (200).
- **Test:** the same key was refused when writing a person (401), got nothing for a Branch B person, and stopped working once deleted (401). A request with no token got 401.
- **Limit:** a key covers one branch, so cgmi-core needs one key per branch, stored as secrets.

### 4. Reuse the ChurchApps login: yes

A small stand-in for cgmi-core checked the ChurchApps token itself, using the shared signing secret (HS256).

| Token | cgmi-core's own check | ChurchApps `/membership/churches/current` |
|---|---|---|
| Genuine | accepted | 200 |
| Branch ID edited | rejected | 404 |
| Wrong secret | rejected | 404 |
| `alg: none` | rejected | 404 |
| Expired | rejected | 404 |

Risks:

- **Removed access is not immediate.** After a user's role was deleted, their old token still read donations (200). Tokens last 48 hours, fixed in `src/shared/helpers/Environment.ts:258`.
- Whoever holds the signing secret can also create logins. If cgmi-core holds it, protect it like a database password. Asking ChurchApps to check each token avoids sharing it.

### 5. Cash donations in naira: yes, but not safe as our ledger

- **Test:** a church created with country Nigeria got currency `ngn` automatically. A cash gift of 5000.50 NGN was saved and read back correctly.
- **Fails our rules:**
  - Amounts are stored as decimals (`"amount" REAL`), not whole kobo.
  - A recorded gift was overwritten from 5000.50 to 1 (200).
  - A recorded gift was deleted (200).
  - A gift in a **closed** batch was changed from 200 to 50 by a user with Edit Donations.
- The audit log recorded who, when and the new values of an edit, but not the old values. A deletion did record the old values.

### 6. Add our screens to B1Admin: yes

- **Test:** a trial page needed one new 20-line file and **3 added lines** in two existing files (`src/Authenticated.tsx`, `src/components/Header.tsx`). The type check passed.
- **Test:** in a real browser, the page opened inside B1Admin, called the stand-in cgmi-core with the user's ChurchApps login, and showed the correct branch total. CGMI appeared in the menu palette.
- **Source:** B1Admin also has a built-in customization system for custom fields, blocks and links on existing screens, set up without code changes. This was read, not tested.

## Conditions of the decision

| Job | Owner |
|---|---|
| Login, people, families, basic roles, admin screens, member app | ChurchApps |
| Branch tree, regional and HQ access, HQ dashboard | cgmi-core |
| **All giving and finance records** (kobo, reversals, full audit) | cgmi-core |
| Headcount by men, women and children | cgmi-core |
| First-timer assignment and follow-up status | cgmi-core |
| SMS through a Nigerian provider | cgmi-core |

1. Do not give branch staff ChurchApps donation permissions, or there will be two sets of money records.
2. cgmi-core keeps its own list of who may see which branch and checks it on every request, so removed access takes effect there at once.
3. Decide how to handle the 48-hour delay and the guest self-join before real member data goes in. Both need a small ChurchApps change or a gateway in front of it.
4. Pin ChurchApps to a fixed version. Its main branches changed on the day of this test.
5. Back up both the ChurchApps SQLite folder, including its `keys`, and the cgmi-core database.

**Main cost of this choice:** most of the MVP still gets built in cgmi-core, and one person must run two systems. What ChurchApps saves is login, people, families, the admin interface and a member app. If keeping two systems running looks like too much, building fresh is the reasonable alternative.

## Corrections to CLAUDE.md

| CLAUDE.md says | Found |
|---|---|
| SQLite, one file per church; older pages mention MySQL | Confirmed: SQLite with one file per church plus a shared one |
| Unknown whether permissions can be limited to one campus | They cannot |
| Docs disagree on the member app | B1App ships a web app manifest and service worker. The old app's repository is now named `DEPRECATED_B1Mobile` |
| Paystack is not listed | **A Paystack provider is in the code**, on by default, supporting NGN and checking webhook signatures. Its 22 tests pass, but they use a simulated Paystack. It lists refunds as unsupported |

Also found:

- Headcount is a single number. A men/women label sent with it was silently dropped.
- Text messaging code covers Clearstream, Text In Church, Twilio and WhatsApp. No Nigerian SMS provider was found.

## Not verified

- The production installer, Docker setup, upgrades, and backup and restore.
- Speed or memory use with many branches or large member lists. The test had two small ones.
- B1App on a real phone or a slow connection.
- Paystack against its real test service (no keys were used).
- Any real SMS or WhatsApp sending.
- CSV import of members, and family records.
- Every API route for leaks between branches. Only the routes named above were tested, so Days 3-4 still need the full Branch A / Branch B test.
- Whether the 3-line B1Admin change stays easy to carry through upstream updates.

## 002: Login and access between ChurchApps and cgmi-core

- **Decided:** 29/12/2026, as part of the approved Days 3-4 plan
- cgmi-core checks the ChurchApps token itself with the shared signing secret, and uses it only to learn who the person is. What they may see comes from cgmi-core tables, read on every request.
- Permissions inside the ChurchApps token, and its church ID, are ignored.
- Only branch tokens were shortened to 1 hour. ChurchApps refuses to renew main sign-ins that last under 24 hours, so shortening everything would have kept signing people out.
- The service connects with a limited database role that cannot delete rows or change the audit log.
- This settles condition 3 of decision 001. B1App renewal is still open (see `CHANGES_TO_CHURCHAPPS.md`).

## 003: First-timers and headcounts live in cgmi-core

- **Decided:** 29/12/2026, as part of the approved Day 6 plan
- ChurchApps keeps one number per session, so the men, women and children split needs our own table.
- ChurchApps can hold guests as people, but anyone who may view people there sees all of them. A follow-up worker could not be limited to their own list.
- Cost: cgmi-core now holds first-timers' names and phone numbers. They can be erased, and are kept out of the audit log.
- A first-timer who joins must be added to ChurchApps as a member separately.

## 004: SMS through BulkSMSNigeria, sent only after a person confirms

- **Decided:** 29/12/2026, as part of the approved Days 7-8 plan
- **Provider:** published price of ₦6.49 a part before 7.5% VAT, a free sandbox, and delivery reports that can be asked for without a public web address. Read from its public pages; not yet tried with an account. Termii is the backup.
- **Weak points found:** no protection against a repeated send after one minute, and its delivery callbacks are not signed. So we never retry an unclear send, and we ask for reports instead of accepting callbacks.
- **Birthday and first-timer messages need a person to confirm them.** Cost: if nobody opens the page that day, no birthday message goes. Benefit: no stored ChurchApps key, and the rule on confirming bulk sends holds.
- **Opt-out by phone call for now**, because a named sender cannot receive replies.
- **Not settled:** which church messages may use the Do Not Disturb route, and whether 8am to 8pm is a written rule. Ask the provider.

## 005: Giving and payments move to MVP 2

- **Decided:** 29/12/2026, by the owner
- Cash offerings, Paystack and receipts are not built in the MVP. No giving code exists yet, so nothing was removed.
- The weekly report and HQ dashboard will show no money received.
- The money rules in `CLAUDE.md` stay, and apply when this work starts.

## 006: Caddy in front, and the "selfhost" build

- **Decided:** 29/12/2026, as part of the approved Day 12 plan
- **Caddy** serves the app and passes requests to ChurchApps and cgmi-core on one address.
- **Found:** B1Admin includes Sentry, an error-reporting service, set to ChurchApps' own account in the USA with personal details on and some screen recording (`src/index.tsx`). It stays off on localhost, but would switch on at a real address. `REACT_APP_STAGE=selfhost` turns it off (`src/helpers/sentryEnabled.ts`). Checked on an address other than localhost: Sentry was not contacted.
- **B1App has Sentry too.** Check it before members use the member app.
- **Still contacted:** Google for fonts, and Stripe during a visit that included the People page.
- **Not changed:** ChurchApps' `sw.js`. Ordinary browser storage met the targets, so there was no need. Only code is stored. Answers holding people's details are marked "do not store".

## 007: Lagos hosting, a gate in front of ChurchApps, and encrypted backups

- **Decided:** 29/12/2026, as part of the approved Day 13 plan
- **Hosting:** a server in Lagos. Law-firm guides say storing personal data abroad counts as a cross-border transfer, with extra legal steps such as a formal risk assessment. This is not legal advice. No provider is chosen or paid for yet.
- **The gate:** about 100 ChurchApps addresses answer people who are not signed in. Instead of changing ChurchApps, Caddy asks cgmi-core about every request (`cgmi-core/src/gate.ts`). Closed unless listed, so new addresses in an update start closed. Cost: one more local request each time, and ChurchApps is unreachable when cgmi-core is down.
- **Found by running it:** ChurchApps' main 2-day sign-in carries no type label, unlike its branch tokens. The gate accepts it, but cgmi-core's own data still needs a 1-hour branch token.
- **Backups:** ChurchApps' guide says to stop it and copy all its storage together, so it stops for a few seconds each night. `age` encrypts with a public key. The private key never goes on the server.
- **One release file** holds every program, built on the owner's computer. The server builds and downloads nothing, and going back means starting the previous version.
- **Google fonts** are now ours, and the browser may contact only our address. This replaces the "still contacted" line in 006.

## 008: Accounts, approvals and notices in cgmi-core (30/12/2026)

- **Double entry, one list of accounts for every branch,** so HQ can add branches together. PostgreSQL itself refuses an entry whose sides differ, and any change to a posted one.
- **Money leaves the books only with two people.** Expenses need someone else's approval. Journals cannot take money out of cash or bank, and nobody takes back money they recorded themselves. Without the last two rules, one person could get round approval.
- **HQ reads branch money but does not record or approve it.**
- **The church admin runs the branch,** but only HQ appoints pastors and church admins, and the record of changes stays with the pastor and HQ. That record watches the church admin too.
- **Prayer requests are hidden from HQ and overseers.** Only the roles named on the request, held at that branch, can read it. The words are not in the audit log or in notices.
- **Email through Brevo's web API and pop-ups by the Web Push standard,** both without a new dependency. The encryption matches the worked example in RFC 8291. Neither has been sent for real yet.
- **Real sending needs `MESSAGING_LIVE=true` and the channel named in `MESSAGING_CHANNELS`.** Our server sends pop-ups only to Google, Mozilla, Apple and Microsoft addresses.

## 009: Phonebooks, WhatsApp broadcasts and in-app notifications (31/12/2026)

- **A phonebook holds only member ids.** Names and numbers are read from ChurchApps at each send, so they are never out of date and there is no second copy. "All church members" is always there and is not stored.
- **Being on a phonebook is not consent.** SMS and WhatsApp each still need that person's own recorded consent. People under 18 are left out.
- **A WhatsApp broadcast is one message to each person** through Meta's official Cloud API, with wording Meta has approved in advance (`cgmi-core/src/messages/whatsapp.ts`). Real sending needs a verified Meta business account and a dedicated number.
- **No delivery reports for WhatsApp yet.** Meta sends them to a public address, which needs the real server. Until then the history shows only that a message was sent.
- **SMS and WhatsApp are switched on separately** in `MESSAGING_CHANNELS`, each with its own test numbers, price and daily limit.
- **In-app notifications go to people with a role at the branch.** Pop-ups use the Web Push standard, so they work in a browser or the installed web app, not inside the Android test app.

## 010: Firebase for pop-ups in the Android app (31/12/2026)

- **Why:** a web page inside an Android app cannot receive Web Push. Google's Firebase Cloud Messaging is the usual way, free, and approved by the owner. The Firebase project belongs to the owner.
- **Google can read these pop-ups.** Web Push is encrypted for the phone, Firebase messages are not. Prayer requests were already kept out of notices, and must stay out.
- **Nothing is registered with Google until the person taps Turn on.** Analytics is not included.
- **The server uses Firebase's HTTP v1 API directly,** without Google's server library (`cgmi-core/src/notices/firebase.ts`). The private key is `FIREBASE_KEY` in `.env`.
- **The page asks the app through a prompt that starts with `cgmi-app:`,** answered only for the demo's own address. No Java object is opened to web pages.
- **The app is now built with Google's own tools** (Gradle, Android SDK) inside Docker. Debian's older tools cannot read the Firebase library.

## 011: Chat (31/12/2026)

- **Who may write is worked out from today's roles, on every request.** Members and the church admin write directly, and so do the church admin and the pastor. Finance officers and follow-up workers count as members. Anyone else needs the pastor's approval, and a new request after the pastor closes the chat.
- **The pastor writing first opens the chat.** Our choice, since the request is there to protect the pastor's time.
- **Each chat belongs to two people, not to a role.** A new church admin does not see the old one's chats. HQ and overseers take no part.
- **Adults only.** Everyone confirms once that they are 18 or older. Their own ChurchApps record is checked then, and a child is refused and cannot be found by leaders. A record without a birth date rests on the person's word.
- **Notices never hold names or words,** and only one is sent until the chat is read. The audit log holds that a chat was opened, declined or closed, not what was said.
- **Messages cannot be edited or deleted.** Whoever runs the server can still read the database, so the wording says "in the app". How long to keep chats is a question for the lawyer.
- **Ticks:** one is sent, two are delivered, two in blue are read. Delivered means the other person's app has fetched the news of it, which it does within 30 seconds while open. A pop-up on a closed app does not count, because Firebase does not tell us.
- **New messages are fetched every 4 seconds** while a chat is open. No new service to run.

## 012: PIN sign-in, visitors and uploaded sermons (31/12/2026)

- **Phone number and PIN the first time on a phone, only the PIN after that.** Members use 4 digits. Pastors, church admins, finance officers and follow-up workers use 6. HQ and overseers keep email and password, because they reach many branches. All chosen by the owner, except that finance and follow-up also use 6.
- **A PIN alone was refused as an idea:** with 10,000 possible PINs, a stranger would soon hit somebody's.
- **ChurchApps is not changed for this.** cgmi-core checks the PIN, then signs a five-minute pass that ChurchApps accepts in exchange for its own sign-in (`cgmi-core/src/signin/routes.ts`).
- **Wrong PINs:** 5 tries, then a wait of 15 minutes, then 1 hour, then a day each time. A remembered phone has its own count, so a stranger cannot lock the owner out of their own phone.
- **PINs are stored with a slow hash,** mixed with ChurchApps' signing key, which is outside the database. If that key is ever replaced, everyone needs a new PIN.
- **Nobody else learns a person's PIN.** Whoever resets it gets a starting PIN that works for 7 days and only lets the person choose their own. Church admins and pastors reset members and workers. Only HQ resets pastors and church admins.
- **Closing the app ends a PIN sign-in.** Only the remembered phone stays, in a cookie that page scripts cannot read.
- **Asking to join:** the person chooses a PIN when asking, and it works only after a leader of that branch approves. Phone numbers are not verified, so leaders are told to call people they do not know. The account gets an address that cannot receive email, because ChurchApps needs one.
- **Every open branch's name is public,** so visitors can choose one. Until now only branches that chose to be listed were.
- **Visitors' prayer requests are read only by the pastor of that branch,** and erased when the pastor is done. Testimonies show to the branch after a leader approves.
- **Recordings are kept on our own server,** up to 100 MB for audio and 500 MB for video, sent in pieces of 1 MB. The server does not convert them: that needs a new program and a strong computer.
- **Links to recordings end after 6 hours, and there is no download button.** This stops ordinary saving, not a determined person.
- **Recordings are not in the nightly backup.** They are too large for it. The church must keep its originals.
