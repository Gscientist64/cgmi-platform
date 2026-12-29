# cgmi-core

CGMI's own service beside ChurchApps: branch tree, roles and audit log. Node 24 runs the TypeScript directly, so there is no build step.

## Start it

1. Start Docker Desktop.
2. Copy `.env.example` to `.env` and fill it in. `CHURCHAPPS_JWT_SECRET` must match the ChurchApps signing secret (the `jwt` file in its `keys` folder). `CHURCHAPPS_API_URL` is the address of the ChurchApps API.
3. Run:

```sh
npm install
docker compose up -d --wait
npm run migrate
npm run bootstrap-admin -- <ChurchApps user id> "<name>"   # first time only
npm start
```

`npm test` needs steps 1-3 up to `migrate`. Each test file makes its own temporary database.

## Who can do what

A role applies where it is held and to everything below it. Every request checks the database again, so removed access stops at once.

| Role | Held at | Can |
|---|---|---|
| HQ_ADMIN | HQ | See and change the tree, give and remove roles, read the whole audit log, and do everything a branch admin can in any branch |
| REGIONAL_OVERSEER | National or Region | See the units below and their headcounts |
| BRANCH_PASTOR | Branch | See the branch and its audit log, and everything a branch admin can |
| BRANCH_ADMIN | Branch | Import members, record consent, enter headcounts, manage first-timers |
| FOLLOW_UP_WORKER | Branch | Enter headcounts, add first-timers, follow up those they added or were given |
| FINANCE_OFFICER, MEMBER | Branch | See the branch |

## API

| Request | Purpose |
|---|---|
| `GET /health` | Service and database are up (no login needed) |
| `GET /me` | The signed-in user and their roles |
| `GET /units`, `GET /units/:id` | Units the user may see. Others answer 404 |
| `POST /units`, `PATCH /units/:id` | Add, rename, close or link a unit |
| `GET /role-assignments`, `POST /role-assignments`, `POST /role-assignments/:id/revoke` | List, give and remove roles |
| `GET /audit-log?branchId=&before=&limit=` | Newest first |
| `GET /member-import-template`, `GET /consent-wording` | Blank CSV, and the wording people agree to |
| `POST /branches/:id/member-imports/check` | List the problems in a file by row. Saves nothing |
| `GET /branches/:id/member-imports`, `POST` | List imports, or import a file |
| `POST /branches/:id/member-imports/:importId/undo` | Remove the people that import added, within 24 hours |
| `GET /branches/:id/consents/missing` | Members with no consent for storage |
| `GET /branches/:id/consents?personId=`, `POST /branches/:id/consents` | One person's consent history, or a new answer |
| `GET`, `POST /branches/:id/headcounts`, `PATCH .../:headcountId` | List, record and correct headcounts |
| `GET`, `POST /branches/:id/first-timers` | List and add first-timers |
| `GET .../:firstTimerId/history`, `POST .../status`, `/assign`, `/remove-details` | Follow-up |

## Headcount and first-timers

- The phone makes each entry's id, so an entry sent twice is saved once.
- A correction must name the version it is correcting. This stops two people overwriting each other.
- First-timers live here, not in ChurchApps. Their names and phones are only in `first_timers`. Never copy them into the audit log or `consents`, which cannot be erased.
- "Remove details" erases the person and keeps the visit as a number.
- When the consent wording changes, add the new version to `FIRST_TIMER_VERSIONS` and keep the old one while phones may still hold unsent entries.

## Members and consent

- People and families live in ChurchApps. For members, cgmi-core stores only consent records and import totals, never names or phones, except a guardian's name on a child's consent.
- Imports use the signed-in person's own ChurchApps login. They need a cgmi-core role above **and** permission to edit people in ChurchApps, and must be signed in to that branch.
- A file may hold 1,000 rows. If one row in a family has a problem, the whole family waits.
- If an import stops halfway, import the same file again. It continues without adding anyone twice.
- Consent answers are never changed. The newest answer counts.
- The consent wording is in `src/members/wording.ts`. Change its version whenever the words change.

## Rules for new code

- Branch-owned tables have `branch_id`. Every query filters with `branch_id IN (SELECT allowed_units(user, roles))`.
- Every change calls `audit()` inside the same transaction.
- Every access rule gets a test that the wrong user is refused.
