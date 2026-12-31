# MVP plan

**Goal:** one real CGMI branch uses the system for a Sunday service and the week after it, and an HQ user sees that branch's report.

The plan assumes 14 working days. If there are fewer, use the cut list at the end. Do not squeeze everything in.

## In the MVP

1. Branch structure: HQ > National > Region > Branch
2. Roles: HQ admin, regional overseer, branch pastor, branch admin, finance officer, follow-up worker, member
3. Members and families, with import from Excel/CSV
4. Attendance by headcount (men, women, children)
5. First-timer capture, assignment and follow-up status
6. Bulk SMS, with cost shown before sending
7. WhatsApp click-to-chat links (official API sending comes later)
8. Weekly branch report and an HQ dashboard, without giving figures
9. Projection: FreeShow installed as it is

## Moved to MVP 2 (29/12/2026)

All giving and payments: cash offerings and tithes, Paystack, and receipts. The finance officer role stays, but has nothing to do until then.

## Added by the owner (30/12/2026)

Church admin account and team page, expenses with approval, news and events, sermons, prayer requests, branch finder, email and pop-up notices, moderated testimonies, double-entry accounts and budgets. Income is recorded as totals only. Giving by named people, Paystack and receipts are still to come.

On 31/12/2026: phonebooks, WhatsApp broadcasts through the official API, and in-app notifications from the Messages page. Then pop-ups in the Android app, and one-to-one chat with the church admin and the pastor.

Also on 31/12/2026: sign-in with a phone number and PIN, a welcome page for people without an account (branch finder, asking to join, sermons, prayer requests, testimonies), and uploaded sermons. Donations from visitors stay in MVP 2.

## Not in the MVP

Livestream, Bible reader, payroll, store, courses, children's check-in, rosters, app store release, multi-currency, a custom projection app.

## Days 1-2: test the base, then decide

Run ChurchApps locally. The README's installer is a bash script needing Docker Compose 2.24.4 or newer, so on Windows use WSL2. Read the script before running it.

Test two ways of modelling branches:

- **A: one church, with branches as campuses.** Reports are simple because the data is together.
- **B: one church per branch.** Isolation is strong, but HQ reports must combine many databases.

Answer these with evidence from the running system or its source:

| # | Question |
|---|---|
| 1 | In A, can a user be limited to one campus, enforced by the API? |
| 2 | In B, can one HQ account read every branch? |
| 3 | Can cgmi-core read people, attendance and donations through the API? |
| 4 | Can cgmi-core reuse the ChurchApps login? |
| 5 | Can cash donations be recorded in naira? |
| 6 | Can our screens be added without rewriting B1Admin? |

**Decision at the end of day 2. Write it in `DECISIONS.md`:**

- Question 1 or 2 is yes, and 3 and 4 are yes: **build on ChurchApps** with cgmi-core beside it.
- Otherwise: **build the MVP fresh** in cgmi-core with React and PostgreSQL, using ChurchApps as a reference. FreeShow stays either way.

Do not extend this test past day 2.

## Days 3-14

| Days | Build | Done when |
|---|---|---|
| 3-4 | Branch tree, roles, login, audit log | A test proves Branch A cannot read Branch B |
| 5 | Members, families, CSV import | 200 invented members import, with errors listed by row |
| 6 | Headcount and first-timers | Both can be entered on a phone |
| 7-8 | Bulk SMS, opt-out, history, birthday and first-timer messages | A send to test numbers shows cost first and status after |
| 9-10 | Moved to MVP 2: cash giving, Paystack, receipts | |
| 11 | Branch report and HQ dashboard | HQ totals equal the sum of the branches |
| 12 | Mobile pass on a cheap Android phone | Main tasks work on slow 3G |
| 13 | Security review, deploy, backup | A backup has been restored successfully |
| 14 | Branch rehearsal, fixes | A non-technical worker finishes each task unaided |

## Owner's tasks, started on day 1

These depend on other people and cannot be sped up by code.

- [ ] Written approval from the pilot branch pastor; then CGMI's approval for its name and logo
- [ ] SMS provider account and sender ID application (3-11 characters, for example `CGMI`)
- [ ] Ask the SMS provider to enable its route for numbers on Do Not Disturb, and ask which church messages may use it
- [ ] Meta business verification and a dedicated WhatsApp number
- [ ] For MVP 2: Paystack account in the church's name, not a personal one
- [ ] FreeShow on the media computer: import songs, try it at rehearsal
- [ ] Domain name and hosting; legal advice on hosting member data outside Nigeria

## If time runs short, cut in this order

1. Birthday messages
2. Regional and national levels (keep Branch and HQ)
3. Families

**Never cut:** branch isolation, audit log, consent, backups.
