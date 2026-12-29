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

## Known gaps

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

The next item in `MVP_PLAN.md`. Write a plan and get approval first.
