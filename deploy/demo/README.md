# Demo on this laptop

A complete copy of the system with an invented church. **Never enter real people's details:** it has no backups, and the link can be reached from the internet.

## The easy way

Double-click **CGMI Demo** on the desktop (it runs `start-demo.cmd`). It starts Docker Desktop if needed, then the demo and its internet link, and gets a new link whenever one ends. Keep the window open. Press Enter in it to finish. The Android app finds the address by itself.

## Commands

Needs Docker Desktop running. In PowerShell:

```powershell
cd C:\cgmi_3\deploy\demo
.\demo start     # on this laptop: http://localhost:8095/admin/cgmi
.\demo link      # also opens a temporary internet address and prints it
.\demo unlink    # closes that address
.\demo stop      # stops everything and keeps the data
.\demo reset     # throws the demo data away and makes a new set, with new passwords
.\demo reset empty   # the same, but leaves only the HQ sign-in and three branches without people
```

Sign-ins are in `run\SIGN-INS.txt`. Choose a card on the opening screen: HQ uses email and password, everyone else a phone number and PIN. After that, the same phone or browser asks only for the PIN. For HQ, tap **CGMI Benin Central (demo)** after signing in the first time.

- The address is different every time, and works only while the laptop is on and connected.
- The link comes from **Pinggy**, or from localhost.run if Pinggy fails. To choose the second one: `.\demo link localhost.run`. Both are free and need no account. localhost.run was too slow to open the app on 30/12/2026, so count on Pinggy only. Cloudflare's free links did not work here on 30/12/2026.
- A free Pinggy link **closes after 60 minutes**. Its first page is a caution that also shows this laptop's internet address: tap **Enter site**. Send the link only to people trying the demo.
- These services promise nothing for free links, and can see what passes through. **Present from the laptop itself.** Treat phones as an extra.
- The link is a new web address each time, so phones forget who they are and ask for the phone number again.
- Five wrong PINs lock that number for 15 minutes. To unlock it, open Team and roles and make a new starting PIN.
- Ten wrong passwords lock that sign-in for 15 minutes, for everyone using the link.
- SMS, WhatsApp broadcasts and email are in practice mode. Nothing is sent.
- **Pop-up notifications can be real.** They are on when `run\.env` has `MESSAGING_LIVE=true`, `MESSAGING_CHANNELS=push` and the two `VAPID` keys. They work in Chrome on a phone, and in the Android test app from version 5 when `FIREBASE_KEY` is set too.
- In Chrome, pop-ups belong to one web address. After a new link, turn them on again. The Android app keeps them.
- **WhatsApp buttons open WhatsApp with an invented number. Do not send anything.**
- Do `.\demo reset` the day before a presentation, so that the dates are fresh.

## Android test app

`run\CGMI-demo.apk` is a small window around the same screens, for trying the demo on a phone. It is not in the Play Store and is not the final member app.

1. Send yourself the APK, for example by WhatsApp. On the phone, open it and allow the installation.
2. Start **CGMI Demo** on the laptop, then open the app. After a new link, sign in again.

How it finds the address: the laptop leaves it on ntfy.sh, a free notice service, under a long random name kept in `run\app-topic.txt` and inside the APK. Only the address is sent. The app accepts only Pinggy and localhost.run addresses from there. `demo link` does not leave a notice: paste that address by hand.

**Version 3 or later is needed.** In version 2, Pinggy sent its caution page in place of the app's own files, so the phone stayed on "Your connection is slow". Version 3 gives its own name with every request and gets the real files. A phone browser works too, after tapping **Enter site**. **Version 4 is needed for "Near me"** in the branch finder: allow **Precise** location when Android asks.

Downloads do not work in it. Over a USB cable with port forwarding, use `localhost:8095` as the address.

To build it again, in Git Bash in this folder, raising the number at the end each time:

```bash
export MSYS_NO_PATHCONV=1
docker build -t cgmi-android-build android
docker run --rm --network none -v "$(cygpath -m android):/app:ro" -v "$(cygpath -m run):/out" cgmi-android-build sh /app/build.sh 5
```

`run\google-services.json` tells the app which Firebase project to use, and `run\firebase-key.json` is the server's secret key. Both come from the Firebase website and stay out of git.

`run\android-key.jks` signs the app. If it is lost, uninstall the old app before installing a new one.

First-time setup: `.\demo setup <release file made by deploy/release.sh>`

## Before a presentation

1. Close Power BI, spare Chrome tabs and anything else heavy. The laptop runs short of memory.
2. Run `.\demo start`, then sign in once as each person, so the pages are already loaded.
3. For the phone view on the laptop: in Edge or Chrome press F12, then Ctrl+Shift+M, and choose a phone.

## Letting other people test

1. Close the CGMI Demo window, run `.\demo reset empty`, then start **CGMI Demo** again.
2. Sign in as HQ. In **Team and roles**, choose the branch and add a pastor and a church admin. An invented email address will do. Then give each one a starting PIN for their phone number.
3. Send each of them the link, their phone number and their starting PIN. They choose their own PIN when they first sign in.
4. Everyone else taps **I'm new here**, then **Become a member**. The church admin approves them in Requests to join.

They can be anywhere with internet. This laptop must stay on, awake and connected, with the window open. Ask them to type invented names and details only.

## Ten-minute script

1. **Usher, on a phone:** open Headcount and enter today's special service. Save.
2. **Usher:** open First-timers and add an invented visitor. Point out the consent questions.
3. **Usher, optional:** turn off the phone's connection, enter a headcount, and show that it waits. Turn the connection on again and it is sent.
4. **Pastor:** open First-timers, give the new visitor to the usher, and show who has not been contacted yet.
5. **Pastor:** open Weekly report. Compare with the week before.
6. **Pastor:** open Home. Only Benin Central is there.
7. **HQ:** open Home. Every branch is compared there. Open All branches for the totals side by side.
8. **Church admin:** open Messages, then Bulk SMS. Choose the Choir phonebook. Show the number of people and the cost before anything is sent.
9. **Chat:** as Pastor, open Chat and approve the usher's request. As Member, write to the church admin. Then close a chat as Pastor and show that the member must ask again.
10. **Pop-up on a phone:** beforehand, open the link in Chrome on the phone, sign in as Member and tap **Turn on** on Home. Close Chrome. As church admin, open Messages, then In-App Notifications, and send one.

## Five more minutes: church life and money

1. **Church admin:** open News and events. Add a post, tick the notice, and show the number of people before publishing.
2. **Member, on a phone:** tap the bell, open the post, then tap "I will come" on an event.
3. **Member:** open Prayer requests. Show the choice of who may read it.
4. **Finance:** open Expenses and ask for one. **Church admin:** approve it. Point out that nobody can approve their own.
5. **Finance:** open Accounts, then Statements and Budget.
6. **HQ:** open Accounts. Every branch is side by side.

## Five minutes: a newcomer

1. **On a phone:** open the app and tap **I'm new here**. Show the branch finder, then **Sermons**: search for "hope" and press Listen.
2. **Become a member:** choose CGMI Benin Central, fill in an invented name and number, and choose a PIN.
3. **Church admin:** open Requests to join and approve it.
4. **On the phone:** tap Check again, then sign in with the new PIN.
5. **Church admin:** open Sermons, add one and choose a short MP3. Publish it with the notice ticked.
