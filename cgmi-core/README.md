# cgmi-core

CGMI's own service beside ChurchApps: branch tree, roles and audit log. Node 24 runs the TypeScript directly, so there is no build step.

## Start it

1. Start Docker Desktop.
2. Copy `.env.example` to `.env` and fill it in. `CHURCHAPPS_JWT_SECRET` must match the ChurchApps signing secret (the `jwt` file in its `keys` folder).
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
| HQ_ADMIN | HQ | See and change the tree, give and remove roles, read the whole audit log |
| REGIONAL_OVERSEER | National or Region | See the units below |
| BRANCH_PASTOR | Branch | See the branch and its audit log |
| BRANCH_ADMIN, FINANCE_OFFICER, FOLLOW_UP_WORKER, MEMBER | Branch | See the branch |

## API

| Request | Purpose |
|---|---|
| `GET /health` | Service and database are up (no login needed) |
| `GET /me` | The signed-in user and their roles |
| `GET /units`, `GET /units/:id` | Units the user may see. Others answer 404 |
| `POST /units`, `PATCH /units/:id` | Add, rename, close or link a unit |
| `GET /role-assignments`, `POST /role-assignments`, `POST /role-assignments/:id/revoke` | List, give and remove roles |
| `GET /audit-log?branchId=&before=&limit=` | Newest first |

## Rules for new code

- Branch-owned tables have `branch_id`. Every query filters with `branch_id IN (SELECT allowed_units(user, roles))`.
- Every change calls `audit()` inside the same transaction.
- Every access rule gets a test that the wrong user is refused.
