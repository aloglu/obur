# First start and inviting people

## The first account

On its first start obur prints a one-time link in its log (valid for 24 hours, works once):

```
obur: no account exists yet. Open this link on the device you will use first …
https://obur.example.com/setup#…
```

Open it on your phone, choose your name and create a passkey. You are the admin. If the link expired
or got lost, make a new one: `docker exec obur obur setup-link` (on Unraid or TrueNAS,
`obur setup-link` in the container's console or shell). Until you use it, anyone with the link can
become the admin, so don't share or post the log before then. Afterwards the log says "the setup
link in this log no longer works".

Then save the **recovery codes** obur shows you somewhere safe: they let you back in if you lose
your phone.

## Installing it as an app

- **iPhone:** open the address in Safari → Share → **Add to Home Screen**.
- **Android:** open it in Chrome → menu → **Install app**.

## Inviting people

Members → **Invite someone** gives a link for one person. They open it on their phone and create
their own passkey; nobody needs a password.

## Someone lost every passkey and recovery code

Make a recovery link for them (valid for an hour, works once):

```bash
docker exec obur obur recovery-link "Their name"
```

## Check the backups

Server → **Backups** shows when the last backup ran and whether the last restore check passed. obur
makes that check every week and after a restore. The page also warns while there is no off-site
copy; see the off-site lines in `.env`.

If the backups have a problem, admins see a dot on **More** and "Backup problem" beside **Server**.
The Server page says what is wrong.
