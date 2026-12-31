# Progress

## Days 1-2: done

ChurchApps tested and accepted as the base. See `DECISIONS.md`.

## Days 3-4: done (29/12/2026)

- **cgmi-core:** branch tree, seven roles, ChurchApps login, audit log. 29 tests pass, including Branch A cannot read Branch B.
- **CGMI page in B1Admin:** shows only the branches the user may see. Checked in a browser as HQ, as a branch pastor at phone width, and as a user without access.
- **ChurchApps changes:** self-join off, 1-hour branch tokens, background renewal. See `CHANGES_TO_CHURCHAPPS.md`.
- **ChurchApps leak test:** a full admin of one branch tried 512 read routes and could not see another branch's private data, or change or delete 11 kinds of record.

## Day 5: done (29/12/2026)

- **CSV import:** 200 invented members in 50 families imported into one branch through the real ChurchApps in about 4 seconds, then undone. Problems are listed by row and column.
- **Consent:** storage, SMS and WhatsApp are recorded separately, with date and wording version. Nobody is imported without storage consent, and children need a guardian's.
- **Members and consent page** in B1Admin, checked in a browser at phone width.
- 62 tests pass, including the wrong roles and the wrong branch being refused.

## Day 6: done (29/12/2026)

- **Headcount:** men, women and children per service, with corrections kept in the audit log.
- **First-timers:** details, consent, assignment, status history, and removing details.
- **Lost connection:** entries wait on the phone and are sent once. Checked in a browser at phone width by cutting the connection, with and without a reload.
- 88 tests pass, including wrong roles, the wrong branch, and a worker opening someone else's first-timer.

## Days 7-8: built, real send not done (29/12/2026)

- **SMS:** people and cost shown first, confirmation, history, opt-outs, birthday and first-timer messages. WhatsApp links for first-timers.
- 128 tests pass, including a crash midway, double confirmation, and wrong roles and branches.
- Checked in a browser at phone width through the real ChurchApps, with the practice sender.
- **Still to do:** a send to test numbers, or the provider's sandbox. Needs the owner's BulkSMSNigeria account.

## Day 11: done (29/12/2026)

- **Weekly branch report and all-branches page,** built from what branches enter. Nobody submits a report.
- HQ totals equal the sum of the branch reports: tested for every figure over four weeks, and checked in a browser.
- 147 tests pass. The service answered for 200 invented branches in 24 ms on this computer.
- A regional overseer can sign in and sees only their own area. They need an account in at least one ChurchApps branch to sign in.
- The CGMI page now shows only the buttons a person's role allows.

## Day 12: built, real phone test not done (29/12/2026)

Measured in a phone-sized browser with a slowed processor, at 400 kbps:

| | Target | 0.4 s delay per request | 2 s delay per request |
|---|---|---|---|
| First visit, until sign-in shows | 30 s | 18 s (60 s without compression) | 25 s |
| Later visit, headcount ready | 10 s | 8 s | **19 s, missed** |
| Saving a headcount | 5 s | 1 s | 3 s |

- First words show within 1 to 2 seconds instead of a blank page.
- Half-typed headcounts and first-timers survive a reload. They are kept per person and dropped after a day.
- All CGMI pages fit at 320 pixels wide with large text.
- After an update, an open page reloads itself once and gets the new version.
- **Still to do:** the main tasks on a real cheap Android phone. Steps are in `deploy/README.md`.

## Day 13, Part A: done. Part B, the real server: not started (29/12/2026)

- **Backup restored successfully:** a backup of the full system with invented data was restored into a separate, empty one. All 347 tables matched (891 in a second run with the final release), and sign-in, photos and branch separation worked. ChurchApps was stopped for 4 seconds.
- **Refused as they should be:** restoring over existing data, a wrong key, a damaged backup file, and backing up a damaged database.
- **Power cut, simulated** by killing every program at once: working again 10 seconds after starting.
- **Security review:** see `SECURITY.md`. A gate now closes ChurchApps to anyone not signed in, except the sign-in addresses.
- **Update and going back** to the previous version both work.
- **Production setup** in `deploy/server`, with a guide. `/cgmi-api/status` reports a missing backup.
- 157 tests pass. The leak test passes through the front door.
- **Not tested:** a real server, HTTPS with a real domain, the nightly timer, start-up after a real restart, email, and backups with a real amount of data.

## Demo for the church: works on the laptop and through a Pinggy link (30/12/2026)

- `deploy/demo`: an invented church with three branches, start, stop and reset commands, and a ten-minute script. HQ admin, pastor and usher sign-ins were checked in a browser at phone width.
- **Internet link:** works through Pinggy. The spare, localhost.run, connects but was too slow to open the app. Sign-in, home and headcount were checked through it in a browser at phone width. Cloudflare's free link never worked here.
- **Android test app** (`deploy/demo/android`), asked for by the owner and outside MVP_PLAN.md. A window around the web app, for the demo only. It finds the current link by itself. `start-demo.cmd` starts everything with one double-click and renews the link; tested, except starting Docker Desktop from closed. Built and signed.
- **Phone stuck on "Your connection is slow":** version 2 got Pinggy's caution page in place of the app's script files. Fixed in version 3. Checked through a real Pinggy link in a phone-sized browser using the new app's name: signed in after 15 seconds, while the old behaviour got stuck again. Version 3 has **not yet been run on a real phone**.
- **The main demo now runs the nine additions** (release 20261230-c3384fb) with new data and passwords. All six sign-ins were checked on the laptop. The old release's settings are in `deploy/demo/run/old-version`.
- The owner chose to rent no server until the church agrees.

## New look: done (30/12/2026)

Church leaders who saw the screens said they looked poor and unfriendly.

- New design in the colours of the church's logo: icons, cards, simple charts, a bottom menu on phones and a side menu on computers.
- The home page greets the person and shows their own figures. Headcounts can be tapped in with plus and minus. First-timers are cards, and adding one opens its own form.
- Rules did not change: permissions, consent questions, unsent entries and the cost check before sending work as before. They were checked in a browser at phone width as usher, pastor and HQ.
- No new dependency.
- **Still to do:** a real phone. The other ChurchApps screens (People, Plans) only got the new header colour and logo.

## Known gaps

- When a build and the demo run together on this laptop, memory runs out and pages become slow. Do not build during a presentation.

- With very long delays, opening a page takes about 19 seconds, because ChurchApps makes many small requests one after another when it starts.
- Half-typed entries are not encrypted on the phone.
- The sign-in page shows "Email me a code", which does not work here. Nobody can choose a new password until email is set up.
- The browser may contact only our address, so ChurchApps screens that use YouTube, Stripe, lessons or stock photos do not work.
- B1App also contains ChurchApps' error reporting. Turn it off before members use it.
- Reports have no member totals. cgmi-core can read a branch's members only while someone is signed in to that branch.
- Giving is in MVP 2. ChurchApps still has its own donation screens. Do not use them for real gifts: they let recorded gifts be edited and deleted.
- The provider code was written from public documentation and tested against a stand-in, never against BulkSMSNigeria itself.
- Under-18s get no SMS, so a guardian who agreed for a child first-timer is not messaged either.
- The daily limit counts the estimate, even for messages that stopped early.
- Members have no WhatsApp link yet, only first-timers.
- A first-timer's name or phone cannot be corrected. Remove the details and add them again.
- Entries waiting on a phone are not encrypted. They stay there until that person signs in again with a connection.
- The CGMI pages do not open from scratch without a connection.
- The first-timers list shows the newest 200.
- A headcount's date or service cannot be changed after saving, only its numbers.
- **The consent wording is a draft.** Someone who knows Nigerian data protection law must approve it before real members are imported.
- Undo permanently deletes the people it added, with anything recorded about them since. It works for 24 hours.
- An import that ChurchApps refuses stays in the list as "Not finished", with nobody added.
- When someone refuses consent, the page says their details should be deleted. Deleting them is still done by hand in ChurchApps.
- Adding one member or family by hand uses the normal ChurchApps screens, which do not ask for consent. Those people then appear under "Members without consent".
- The import has not been tried with a file saved by Excel itself, or on a real phone.
- Giving a role in cgmi-core does not give the matching role in ChurchApps. Both must be done, and removed, separately.
- A user with a ChurchApps role but no linked person record sees "No church found for user". Link the person when giving the role.
- The leak test skips 81 routes that call outside services or hold shared content, and does not cover routes that search by POST. 14 routes gave errors for some requests, so they are only partly tested.
- B1App does not renew branch tokens in the background.
- Not deployed. B1App is not in the production setup yet, and the gate must open what it needs.

## Next

1. Day 13 Part B, once there is a server in Lagos, a domain name and an email sending account. Ask before touching the server.
2. Finish Day 12 on a real phone.
3. Day 14. Write a plan and get approval first. Days 9-10 (giving) moved to MVP 2.

Still open from Days 7-8: a real send to test numbers, which needs the owner's BulkSMSNigeria account.

## Owner's nine additions: built (30/12/2026)

Church admin account and team page, expenses, news and events, sermons, prayer requests, branch finder, email and pop-up notices, testimonies, accounts and budgets.

- 203 tests pass, including the wrong role and the wrong branch for each new part.
- Checked in a phone-sized browser through the real ChurchApps as church admin, pastor, finance officer and member, including an expense entered without a connection.
- **Not checked:** a real email, a real pop-up on a phone, the new pages in the Android test app, and very slow connections.
- **Known gaps:** the Android test app cannot show pop-ups. A person new to the system needs an email invitation, so email must be set up before the team page can add them. Sermons link to audio and video, but do not hold the files. HQ has no books of its own. No receipt photos. Consent wording for email, pop-ups and testimonies is a draft.
- **Next:** a Brevo account and sender address, keys for pop-ups, then giving by named people, receipts and Paystack in test mode.

## Branch finder made accurate (31/12/2026)

- **Near me** now asks for the phone's precise position, keeps the best answer from up to 15 seconds, and says how sure it is. Above 1 km it warns. Above 20 km it shows no distances.
- **A branch's position** can be pasted from Google Maps and checked on the map. A position taken at the church is refused unless it is good to 100 metres.
- The Android test app (version 4) can now ask for location. Before, Near me could never work in it.
- Checked in a phone-sized browser with invented positions: good, improving, rough, useless and refused, and changing a branch's position.
- **Not checked:** a real phone's GPS, and version 4 on a real phone. Distances are straight lines, not by road. The demo branches are still invented places at city centres.
- **Live map** from OpenStreetMap, free and without an account, using Leaflet (approved by the owner). Pins for branches, the person's own position after Near me, and tapping the map to place a church. About 44 KB plus map pictures, only when opened. The list works without it. Checked with real map pictures, with the map service blocked, and without a connection.
- **Real churches:** the finder now lists 128 real CGMI churches in Nigeria from open public map data (Overture Maps, OpenStreetMap), made by `tools/churches`. 28 positions are good, 69 approximate, and 31 have only an address because the public pin was wrong or vague. The page says they are not confirmed by CGMI. A branch that lists itself replaces its public entry. The three invented branches are no longer listed. 205 tests pass.
- **Known gaps:** the church says it has over a thousand branches, so most are missing. HQ cannot yet correct or hide a public entry in the app. An official list from HQ would be better.

## Messages: SMS, WhatsApp, app notifications, phonebooks (31/12/2026)

- **Messages opens on four choices:** Bulk SMS, WhatsApp Broadcast, In-App Notifications and Phonebooks.
- **Phonebooks** for departments, church workers, pastors or anything else, by ticking members. "All church members" is always there. Consent, stop requests and age are still checked at every send.
- **WhatsApp broadcast** to a phonebook, with people and cost shown first. Practice mode only.
- **App notifications** to everyone, workers or pastors of one branch. A real pop-up reached Edge on the laptop 6 seconds after sending, with the app closed. Chrome received one too, but Windows has Chrome's notifications turned off on this laptop, so it was not shown.
- 216 tests pass, including wrong roles and wrong branches. Pages checked in a phone-sized browser as church admin, member and finance officer.
- **Not checked:** a pop-up on a real phone, and any real SMS or WhatsApp message.
- **Known gaps:** the Android test app cannot show pop-ups. A pop-up belongs to the web address where it was turned on, so each new demo link needs it turned on again. App notifications reach people with a role at the branch, not every name on the member list. WhatsApp has no delivery reports yet.
- **Needed from the owner:** a verified Meta business account, a dedicated WhatsApp number and approved wording; a BulkSMSNigeria account.
- **Next:** how branches operate.

## Pop-ups in the Android app (31/12/2026)

- **Built:** the server sends pop-ups through the owner's Firebase project to phones with the Android app, next to browsers. In the app, **Turn on** on Home asks Android's permission and registers the phone. A new demo link does not need it turned on again.
- 223 tests pass, including another branch's phone, another person's phone, and Firebase being down.
- Google accepted our key and the form of our message, in check-only mode. The app's code compiles. The pages were checked in a phone-sized browser that imitates the app's answers.
- **Not checked:** the app itself on a phone, and a real pop-up through Firebase. Version 5 of the APK is built only when the owner agrees.
- "Phonebook saved" now appears where it can be seen.

## Chat (31/12/2026)

- **Built:** members chat with the church admin directly, and with the pastor after a request. The pastor approves, declines and closes. Admins write to the pastor or any member directly.
- Messages show ticks: sent, delivered and read.
- 237 tests pass, including other branches, HQ, members writing to each other, children, and people who lost their role. One test found that a leader could write to someone outside the branch by using their id. Fixed before release.
- **Known gaps:** no pictures or voice notes, no blocking or reporting of a person, and no group chat. Members need a sign-in with a role at the branch. The wording people agree to is a draft.
- **Not checked:** on a real phone.

## PIN sign-in, visitors and uploaded sermons (31/12/2026)

- **Built:** an opening screen with cards for Member, Church Admin, Pastor, HQ Admin and "I'm new here". Phone number and PIN the first time on a phone, then only the PIN.
- **Visitors, without an account:** branch finder, asking to join a branch, sermons that any branch shares with everyone, prayer requests and testimonies.
- **Leaders:** Requests to join, starting PINs and a second role in Team and roles, audio and video upload for sermons.
- 278 cgmi-core tests pass, including lockout, guessing at the same moment, wrong roles and branches, and links that have ended. Checked in a browser at phone width on a test copy, including an upload that lost its connection.
- **Found by the checks and fixed:** choosing an easy new PIN five times locked the person out, recordings under 1 MB failed, and the browser labelled every upload wrongly.
- **Known gaps:** phone numbers are not verified. Recordings are not in the nightly backup. People who signed in with email keep that until they get a starting PIN. All new wording that people agree to is a draft.
- **Not checked:** on a real phone, a real MP3 or MP4 file, and a large upload through the Pinggy link.
- **Live demo switched on 31/12/2026** and emptied, after a full backup in `deploy/demo/run/backups`. It has only the HQ sign-in and three branches without people. Three testers will enter their own invented data. `demo reset empty` does this again.
- **Android app version 5 built on 31/12/2026:** pop-ups through Firebase, and full screen for sermon videos. Not yet tried on a phone.
- **Next:** the testers' findings, then "how branches operate".
