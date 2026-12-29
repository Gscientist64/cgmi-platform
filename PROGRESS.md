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

## Known gaps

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
- The CGMI page shows all its buttons to everyone. The server still refuses people without the right role.
- **The consent wording is a draft.** Someone who knows Nigerian data protection law must approve it before real members are imported.
- Undo permanently deletes the people it added, with anything recorded about them since. It works for 24 hours.
- An import that ChurchApps refuses stays in the list as "Not finished", with nobody added.
- When someone refuses consent, the page says their details should be deleted. Deleting them is still done by hand in ChurchApps.
- Adding one member or family by hand uses the normal ChurchApps screens, which do not ask for consent. Those people then appear under "Members without consent".
- The import has not been tried with a file saved by Excel itself, or on a real phone.
- Roles are given through the API only. There is no screen for it yet.
- Giving a role in cgmi-core does not give the matching role in ChurchApps. Both must be done, and removed, separately.
- A user with a ChurchApps role but no linked person record sees "No church found for user". Link the person when giving the role.
- The leak test skips 81 routes that call outside services or hold shared content, and does not cover routes that search by POST. 14 routes gave errors for some requests, so they are only partly tested.
- Anyone, without signing in, can read a branch's campus names, service times and fund names if they know its ID. ChurchApps does this for public church websites.
- Any signed-in user can still create a new, empty church in ChurchApps. It gives no access to existing branches.
- B1App does not renew branch tokens in the background.
- Not deployed. Backups are planned for Day 13.

## Next

Day 11: branch report and HQ dashboard. Write a plan and get approval first. Days 9-10 (giving) moved to MVP 2.
