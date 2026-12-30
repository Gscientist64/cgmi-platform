# Demo on this laptop

A complete copy of the system with an invented church. **Never enter real people's details:** it has no backups, and the link can be reached from the internet.

Needs Docker Desktop running. In PowerShell:

```powershell
cd C:\cgmi_3\deploy\demo
.\demo start     # on this laptop: http://localhost:8095/admin/cgmi
.\demo link      # also opens a temporary internet address and prints it
.\demo unlink    # closes that address
.\demo stop      # stops everything and keeps the data
.\demo reset     # throws the demo data away and makes a new set, with new passwords
```

Sign-ins are in `run\SIGN-INS.txt`. The first time, tap **CGMI Benin Central (demo)** after signing in.

- The address is different every time, and works only while the laptop is on and connected.
- **On 30/12/2026 `link` did not work:** the tunnel connected, but Cloudflare never published the address, in five tries. So nobody has used the demo through a link yet.
- Cloudflare offers these free addresses for testing and does not promise that they stay up. **Present from the laptop itself.** Treat phones as an extra.
- Ten wrong passwords lock that sign-in for 15 minutes, for everyone using the link.
- SMS is in practice mode. Nothing is sent.
- **WhatsApp buttons open WhatsApp with an invented number. Do not send anything.**
- Do `.\demo reset` the day before a presentation, so that the dates are fresh.

First-time setup: `.\demo setup <release file made by deploy/release.sh>`

## Before a presentation

1. Close Power BI, spare Chrome tabs and anything else heavy. The laptop runs short of memory.
2. Run `.\demo start`, then sign in once as each person, so the pages are already loaded.
3. For the phone view on the laptop: in Edge or Chrome press F12, then Ctrl+Shift+M, and choose a phone.

## Ten-minute script

1. **Usher, on a phone:** open Headcount and enter today's special service. Save.
2. **Usher:** open First-timers and add an invented visitor. Point out the consent questions.
3. **Usher, optional:** turn off the phone's connection, enter a headcount, and show that it waits. Turn the connection on again and it is sent.
4. **Pastor:** open First-timers, give the new visitor to the usher, and show who has not been contacted yet.
5. **Pastor:** open Weekly report. Compare with the week before.
6. **Pastor:** open Home. Only Benin Central is there.
7. **HQ:** open Home. Every branch is compared there. Open All branches for the totals side by side.
8. **HQ:** open Messages. Show the number of people and the cost before anything is sent.
