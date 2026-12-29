# Web server

Caddy puts everything on one address: the admin app at `/admin/`, ChurchApps at `/api/` and cgmi-core at `/cgmi-api/`. cgmi-core decides which ChurchApps requests may pass.

- **For a real server:** `bash deploy/release.sh <ChurchApps folder> <output folder>` builds one file with everything. Then follow `deploy/server/README.md`.
- **Below:** a test setup for one computer.

## Run it

1. In Linux (WSL), build the app: `bash deploy/build-admin.sh <path to B1Admin> <output folder>`, then copy the output into `deploy/dist`.
2. Start ChurchApps on port 18084 and cgmi-core on port 4000.
3. In `deploy`, run `docker compose up -d`, then open <http://localhost:8090/admin/>. After changing the Caddyfile or `dist`, run `docker compose restart`.

**Always build with `build-admin.sh`.** It sets `REACT_APP_STAGE=selfhost`. Any other setting makes the app send errors, personal details and some screen recordings to ChurchApps' own Sentry account once it runs on a real address.

## Test on a phone by USB cable

Nothing goes on the internet. Saving needs `localhost` or a secure address, so use the cable, not the computer's Wi-Fi address.

1. **Phone:** open Settings > About phone and tap "Build number" seven times. Then in Developer options turn on **USB debugging**.
2. Connect the cable. On the phone, allow debugging for this computer.
3. **Computer:** in Chrome open `chrome://inspect/#devices` (or `edge://inspect` in Edge). Choose **Port forwarding**, add port `8090` with address `localhost:8090`, and turn on forwarding.
4. **Phone:** in Chrome open `localhost:8090/admin/`.
5. To slow it down, choose **inspect** under the phone's page on the computer. In the Network tab, pick a slow 3G setting.
6. Afterwards, turn USB debugging off again.
