# Progress

## Days 1-2: done

ChurchApps tested and accepted as the base. See `DECISIONS.md`.

## Days 3-4: done (29/12/2026)

- **cgmi-core:** branch tree, seven roles, ChurchApps login, audit log. 29 tests pass, including Branch A cannot read Branch B.
- **CGMI page in B1Admin:** shows only the branches the user may see. Checked in a browser as HQ, as a branch pastor at phone width, and as a user without access.
- **ChurchApps changes:** self-join off, 1-hour branch tokens, background renewal. See `CHANGES_TO_CHURCHAPPS.md`.
- **ChurchApps leak test:** a full admin of one branch tried 512 read routes and could not see another branch's private data, or change or delete 11 kinds of record.

## Known gaps

- Roles are given through the API only. There is no screen for it yet.
- Giving a role in cgmi-core does not give the matching role in ChurchApps. Both must be done, and removed, separately.
- A user with a ChurchApps role but no linked person record sees "No church found for user". Link the person when giving the role.
- The leak test skips 81 routes that call outside services or hold shared content, and does not cover routes that search by POST. 14 routes gave errors for some requests, so they are only partly tested.
- Anyone, without signing in, can read a branch's campus names, service times and fund names if they know its ID. ChurchApps does this for public church websites.
- Any signed-in user can still create a new, empty church in ChurchApps. It gives no access to existing branches.
- B1App does not renew branch tokens in the background.
- Not deployed. Backups are planned for Day 13.

## Next: Day 5

Members, families and CSV import. Done when 200 invented members import, with errors listed by row.
