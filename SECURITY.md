# Security review

Reviewed on 29/12/2026, on the full production setup running on one computer with invented data. Not yet on a real server. Repeat it after every ChurchApps update.

## How it is protected

- **One front door.** Only the web server can be reached from outside. The databases cannot, and ours cannot reach the internet either.
- **A gate in front of ChurchApps** (`cgmi-core/src/gate.ts`). About 100 ChurchApps addresses answer people who are not signed in. The web server asks cgmi-core about every request, and only sign-in, password reset, branch logos, pictures and signed file links pass without a login. If cgmi-core is down, nothing passes.
- **Our own data** is checked again by cgmi-core on every request, against roles read from our database.
- **The browser** may contact our own address only.
- **Backups** are encrypted before they are stored. The server holds only the public key, so it cannot open them.

## Found and fixed

| Found | Now |
|---|---|
| Strangers could create accounts and empty churches | Sign-up is closed from outside. Only HQ can add a branch |
| The sign-in page told strangers whether an email has an account | Always "Invalid login" |
| Strangers could read a branch's campus names, service times and funds if they knew its ID | Closed |
| An admin of one branch could read the same details of another branch | Refused |
| Fonts came from Google, and Stripe was contacted | Fonts are ours, and outside contacts are blocked |
| Nothing stopped other websites from framing the app or reading its answers | Security headers added |

## Checked, and working

- 157 cgmi-core tests, including the wrong user being refused for each rule
- Branch leak test through the front door: 512 routes and 8,330 requests as another branch's admin showed nothing private, and 11 kinds of record could not be changed or deleted. 12 routes gave errors for some requests, and 81 that call outside services were skipped
- Password guessing stops after 10 tries, even with faked addresses
- Two-step sign-in: a password alone, a wrong code and a half-finished sign-in are refused
- No secrets in the git history. None of the invented names, emails or phone numbers appeared in 11,600 lines of logs from the test. Logs stay on the server, up to 30 MB for each program
- Known weaknesses in packages: none in cgmi-core or the ChurchApps API. One in B1Admin (`parse5`), in a server-side part that is not sent to the browser
- Backup and restore: see `PROGRESS.md`

## Accepted for now

- **Photos open for anyone who has the exact link.** The links contain random IDs and cannot be listed. Do not upload photos of children until this is solved.
- **A 4-digit PIN is weaker than a password.** Limits on wrong tries make guessing one person's PIN take years, but someone who watches it being typed and has the phone, or knows the number, gets in. Members see only their own branch's news and their own things.
- **Phone numbers are not verified,** because there is no SMS account yet. The leader who approves a request must know the person.
- **Whoever gives a starting PIN could use it first.** It is in the record of changes, and the person then finds that it no longer works.
- **A branch that gives a role to an existing account** can then give that account a PIN. Accounts that ever worked for HQ are left out. Accounts with extra rights given directly in ChurchApps are not detected.
- **A stolen, unlocked phone stays signed in** for people who use email, and while the app is open for people who use a PIN. ChurchApps renews a sign-in for up to 30 days after it ends. Removing the person's role stops access to CGMI data at once, and to ChurchApps data within an hour.
- Passwords need only 6 characters, a ChurchApps rule. HQ admins must use two-step sign-in.
- Two-step sign-in is each person's choice (Profile page). Nothing forces it yet.
- Emails leave through an outside email service, which will see names and addresses.
- Map pictures in the branch finder come from OpenStreetMap, only after someone taps **Show map**. It sees their internet address, our web address and the area on screen, never names. The page says so. Its free service is for light use: change to a paid or own map before every branch uses it.

## Not checked yet

- A real server: firewall, certificate, and whether password limits see each visitor's own address
- Password reset and invitations by email
- The visitor pages and PIN sign-in from outside, on a real server. Limits count each visitor's address, and through a demo link everybody shares one
- An independent review by someone else

## Before any real member data goes in

- [ ] A backup from the real server restored on another computer
- [ ] Consent wording approved by someone who knows Nigerian data protection law
- [ ] The same person confirms hosting, and whether the church must register with the data protection commission
- [ ] Written approval from the pilot branch pastor
- [ ] The main tasks done on a real cheap Android phone
- [ ] Two-step sign-in switched on for every HQ admin
- [ ] The backup key in a password manager, with a printed copy in a safe
