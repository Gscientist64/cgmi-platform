# Running CGMI on a server

For the person who looks after the server. Use invented data only until the checklist in `SECURITY.md` is complete.

## What you need

- A server with Ubuntu 24.04, 4 GB memory, 80 GB disk, and Docker
- A domain name whose A record points to the server
- Ports 80 and 443 open. Port 22 open for you to sign in. Nothing else

## 1. Make the backup key, on your own computer

Not on the server. In the unpacked release folder:

```sh
docker load -i images.tar.gz
docker run --rm cgmi-tools:$(cat VERSION) newkey > cgmi-backup-key.txt
```

The file holds a **private key** (`AGE-SECRET-KEY-...`) and a public key (`age1...`).

- Keep the file in a password manager, and a printed copy in a safe.
- Never put it on the server, in a chat or in an email.
- **Without the private key, no backup can be opened. Nobody can recover it.**

## 2. Install

```sh
sudo mkdir -p /opt/cgmi && sudo tar -xzf cgmi-VERSION.tar.gz -C /opt/cgmi && cd /opt/cgmi
sudo ./install.sh        # asks for the domain name and the PUBLIC backup key
sudo ./first-admin.sh    # makes the first HQ admin, once
```

Then put the email settings in `.env` and run `sudo docker compose -f production.yaml up -d`. Password resets and invitations need email.

## 3. Know when something is wrong

`https://your-domain/cgmi-api/status` answers 200 when all is well. It answers 503 when a part is down or the last good backup is over 26 hours old. Give this address to a free monitoring service that emails you.

## Backups

- Every night at 01:30 Lagos time. If the server was off, the backup runs when it is back on.
- Kept on the server: 7 daily and 4 weekly, in `/opt/cgmi/backups`.
- **Uploaded sermons are not in the backup,** because they are too large. After a restore, sermons keep their words but not their recordings. Keep the originals.
- **Copy them to your computer as well.** If the server is lost, its copies are lost too. The files are encrypted:

```sh
scp "you@server:/opt/cgmi/backups/daily/*" ./cgmi-backups/
```

- To make one now: `sudo ./backup.sh`
- Not in the backup: `.env`. Keep the email and SMS settings in your password manager.

## Restore

On a new server, or on your own computer for a test. It never overwrites an existing installation.

```sh
sudo ./install.sh --prepare
sudo ./restore.sh /full/path/cgmi-....tar.gz.age /full/path/cgmi-backup-key.txt
```

It compares every table with the counts taken at backup time and stops if one differs. Then sign in, open a branch and look at a few people. On a server, delete the key file afterwards. **Practise this every three months.**

## Update

```sh
sudo tar -xzf cgmi-NEWVERSION.tar.gz -C /opt/cgmi
sudo ./update.sh         # makes a backup first
sudo ./update.sh --back  # returns to the previous version
```

Going back changes the programs, not the data. If the older version will not start, restore the backup made just before the update.

## Never

- `docker compose down -v`: it deletes all data.
- Two servers using the same data.
