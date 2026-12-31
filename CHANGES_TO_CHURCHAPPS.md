# Changes to ChurchApps

Our changes live as patches in `churchapps/patches/`. `churchapps/setup.sh` downloads the exact versions below and applies them.

| Repository | Pinned commit | Patch |
|---|---|---|
| Api | `d336b1a10719508b67fbba93028c30a3add2190d` | `Api.patch` |
| B1Admin | `5fa37cefc59961a4012b8f8115329348dac55a8c` | `B1Admin.patch` |
| B1App | `61e25fe956eb033784ac5949d3525afa91081688` | none |

## Api

**1. People cannot add themselves to a branch.** Before this, any signed-in user could join any branch as a guest and see its campuses, groups, services and funds. Now `/membership/churches/select` and `/membership/people/claim/:churchId` answer 403 unless the branch has already given the person a role or linked their login to a person record.
- Files: new `src/modules/membership/helpers/selfJoin.ts` and its test; `ChurchController.ts`; `PersonController.ts`
- `ALLOW_SELF_JOIN=true` restores the original behaviour.
- Effect: a new member who signs up must be linked by the branch before they can enter it.

**2. Tokens that carry permissions last 1 hour, not 2 days.** Removed access in ChurchApps now ends within an hour.
- Files: `src/shared/helpers/Environment.ts`, `src/modules/membership/auth/AuthenticatedUser.ts`
- `CHURCH_JWT_EXPIRATION` changes the length.
- The main sign-in token still lasts 2 days. It carries no permissions, and ChurchApps refuses to renew sign-ins shorter than 24 hours.

## B1Admin

**3. Background renewal.** `src/cgmi/useSessionRenewal.ts` gets fresh branch tokens about 20 minutes before they expire, without reloading the page. One line in `src/Authenticated.tsx` starts it.

**4. CGMI page.** New files in `src/cgmi/`, a route in `src/Authenticated.tsx` and a menu line in `src/components/Header.tsx`. Set `VITE_CGMI_CORE_URL` when building. It defaults to `http://localhost:4000`.

**5. Members and consent page.** `/cgmi/members`, opened from the CGMI page: import members from CSV, undo an import, and record consent. New files `MembersPage.tsx`, `ImportMembers.tsx` and `MissingConsent.tsx` in `src/cgmi/`, and one more route in `src/Authenticated.tsx`.

**6. Headcount and first-timers pages.** `/cgmi/headcount` and `/cgmi/first-timers`, opened from the CGMI page. New files in `src/cgmi/`: `HeadcountPage.tsx`, `FirstTimersPage.tsx`, `FirstTimerForm.tsx`, `BranchPage.tsx`, `UnsentList.tsx`, `unsent.ts` and `dates.ts`. Two more routes in `src/Authenticated.tsx`.

**7. Messages page.** `/cgmi/messages`, opened from the CGMI page. New file `src/cgmi/MessagesPage.tsx`, one more route in `src/Authenticated.tsx`, and a WhatsApp link in `FirstTimersPage.tsx`.

**8. Weekly report and all-branches pages.** `/cgmi/report` and `/cgmi/all-branches`. New files `ReportPage.tsx` and `DashboardPage.tsx` in `src/cgmi/`, and two more routes in `src/Authenticated.tsx`. The CGMI page now shows only the buttons a person's role allows.

**9. First screen on a slow phone.** `index.html` shows "Loading…" straight away and no longer waits for fonts. Fonts come from our own `deploy/fonts`, not from Google.

**10. Half-typed forms.** New files `draft.ts` and `DraftNotice.tsx` in `src/cgmi/`, used by the headcount and first-timer forms.

**11. CGMI look.** The CGMI pages have their own frame, colours and menus, and people land on them after signing in.
- New files in `src/cgmi/`: `Shell.tsx` (frame and menus), `ui.tsx` (cards, tiles, charts), `colors.ts`, `Brand.tsx`, `SignInPanel.tsx`. To change the app's colours, edit `colors.ts`.
- `src/Authenticated.tsx`: the CGMI routes use the new frame, and `/` opens `/cgmi`. The ChurchApps dashboard is at `/dashboard`.
- `src/Login.tsx`: CGMI panel instead of the ChurchApps one. Hides Register (our server refuses it), the ChurchApps footer links and its support button.
- `src/components/Header.tsx`: the Dashboard link. `src/helpers/Themes.ts`: the header colour of the ChurchApps screens.
- `index.html` and `public/`: name, app icons and logo pictures, made from `CGMI Logo.jpg`.

**12. Church life, money and team pages (30/12/2026)**

- `package.json` and `yarn.lock`: one new package, Leaflet 1.9.4 (BSD-2-Clause), for the map in the branch finder. It is downloaded only when the map is opened.
- New files in `src/cgmi/`: `FeedPage`, `SermonsPage`, `CarePages` (prayer and testimonies), `FinderPage` (with `position` and `MapView`), `NoticesPage`, `TeamPage`, `ExpensesPage`, `AccountsPage`, `RecordMoney`, and shared parts `Publish`, `forms`, `MoneyBits`, `money`, `push`. Wording is in `textLife.ts` and `textMoney.ts`.
- `src/Authenticated.tsx`: nine more CGMI routes. `Shell.tsx` groups the menu and shows a bell.
- Pop-ups use ChurchApps' own `public/sw.js`, unchanged. A browser holds one subscription, so turning ours on replaces any made from the ChurchApps profile page.

**13. Messages choices (31/12/2026)**

- `src/cgmi/MessagesPage.tsx` now opens on Bulk SMS, WhatsApp Broadcast, In-App Notifications and Phonebooks. New files in `src/cgmi/`: `Phonebooks`, `AppMessages`, `PushInvite` (the offer on Home to turn on pop-ups) and `textMessages.ts`.
- `push.ts` asks the Android app, from version 5, to show pop-ups. Browsers work as before.
- `ChatPage.tsx` and `textChat.ts`: the chat pages, one route in `src/Authenticated.tsx`, and a chat button in `Shell.tsx`.

**14. Opening screen, visitors and recordings (31/12/2026)**

- `src/Login.tsx` shows our opening screen (`src/cgmi/SignIn.tsx`) first. The ChurchApps form appears for HQ, and finishes the sign-in after a PIN. `src/Logout.tsx` also clears a PIN sign-in.
- `src/ControlPanel.tsx`: one public route, `/welcome`. `src/Authenticated.tsx`: one route, `/cgmi/joining`.
- New files in `src/cgmi/`: `ColourCard`, `PinField`, `pass`, `Welcome`, `VisitorForms`, `BranchPick`, `JoiningPage`, `SermonCard`, `Recording`, `sendFile`, and wording in `textSignIn.ts`, `textJoining.ts` and `textSermons.ts`.
- `TeamPage` gives starting PINs and a second role.

**Closed without changing ChurchApps:** sign-up, public pages and adding branches are controlled by the gate in `cgmi-core/src/gate.ts`. After an update, check that its short list of open addresses still fits, and run the leak test through the front door.

**Building:** always use `deploy/build-admin.sh`. Without its `selfhost` setting, the app reports to ChurchApps' own Sentry account.

## Known gap

B1App (the member app) has no background renewal yet. It renews when opened, but a member who keeps it open for more than an hour may need to reopen it. Fix this before members use it.

## Updating ChurchApps

1. Put the new commits in `churchapps/setup.sh` and in the table above, then run it into a new folder.
2. If a patch no longer applies, redo that change by hand and export the patch again.
3. In `Api`, run `ALLOW_SELF_JOIN=true yarn test src/modules/membership`, then `yarn test src/modules/membership/helpers/__tests__/selfJoin.test.ts`. Some upstream tests expect self-join, so they need it switched on.
4. Start the stack and run `node churchapps/leak-test.mjs <path to Api>`. Every line must say PASS.
