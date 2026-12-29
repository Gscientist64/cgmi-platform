#!/bin/bash
# Makes the first account, which becomes HQ admin. Works once: later accounts are made in the app.
. "$(dirname "$0")/common.sh"
read -rp "First name: " first; read -rp "Last name: " last; read -rp "Email: " email
answer=$(FIRST="$first" LAST="$last" EMAIL="$email" dc exec -T -e FIRST -e LAST -e EMAIL api node -e '
  const { FIRST: firstName, LAST: lastName, EMAIL: email } = process.env;
  const r = await fetch("http://127.0.0.1:8084/membership/users/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, firstName, lastName, appName: "B1Admin", appUrl: process.env.B1ADMIN_ROOT }) });
  const b = await r.json();
  if (!b.id) { console.error("Could not make the account:", JSON.stringify(b.errors ?? r.status)); process.exit(1); }
  console.log(b.id + " " + (b.authGuid ?? ""));' --input-type=module)
read -r id link <<< "$answer"
dc run --rm -T --no-deps migrate node scripts/bootstrap-admin.ts "$id" "$first $last" < /dev/null
if [ -n "$link" ]; then echo "Open this once, within a day, to choose a password:"; echo "$(get PUBLIC_URL)/admin/login?auth=$link"
else echo "Check your email for a code, then use 'Forgot password' to choose a password."; fi
