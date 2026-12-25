# Who can see what

For everyone who uses an obur server. It explains who can see your data, what leaves the server, and
how long deleted data stays in backups. The person who runs your server may have changed some
settings; ask them if you are not sure.

## Other members

Other members cannot see your diary, weight, water, notes, goals, foods or recipes. The database
itself keeps each person's records apart, not only the app's screens. The built-in foods (from USDA)
are the same for everyone, and nobody can change them.

## Admins

An admin is a member with extra duties: inviting people, helping them back in, and removing
accounts. In the app, an admin sees:

- each member's display name, role and the date they joined;
- invites, and the list of deleted accounts (an account code and a date, never a name or diary
  content);
- totals for the whole server, such as how many scanned labels needed corrections. These are counts
  only.

The app gives an admin no way to open your diary or to download your data.

## The person who runs the server

The server operator controls the computer that obur runs on. This is often the same person as an
admin, but not always. **The operator can read everything in the database**, because obur's data is
not end-to-end encrypted. The operator can also make a sign-in link for any account (for when
someone loses every passkey). Use a server only when you trust the person who runs it.

Things the operator also cannot see:

- your passkeys: the server keeps only a public key, and the private part stays on your device;
- your recovery codes: the server keeps only a hash of each one;
- your own OpenAI or OpenRouter key, if you add one: it is encrypted, and no screen shows it. An
  operator with full access to the server and its secrets file could still decrypt it.

## What leaves the server

Nothing about your diary leaves the server, except in these cases:

- **Speak and Scan with your own key.** These are off unless you turn them on. If you choose your
  own OpenAI or OpenRouter key, obur first asks you to confirm. After that, Speak sends each
  recording, and the names of foods and brands you log often (to help it spell them). Scan sends
  each label photo. The provider's own terms then apply to that data. Your choice affects only you.
  Without your own key, Speak and Scan run on the server, and nothing goes out.
- **Reminders**, if you turn them on. They go through your phone's push service (for example Apple,
  Google, Microsoft or Mozilla) with a short, general message.
- **The off-site backup**, if the operator set one up. It is encrypted before it leaves the server.

obur sends no usage data (telemetry), and it does not look up foods on the internet. If an admin
turns on the check for new versions, obur reads GitHub's public list of releases once a day. That
check carries nothing about you or the server.

Photos and recordings are read in memory for one request, then they are gone. obur does not keep
them.

## Your phone

obur needs a connection. It keeps no copy of your diary on the phone, so a lost phone does not hold
your data. From another device, open More → Settings → Security: choose **Sign out everywhere
else**, and remove the lost phone's passkey.

## Deleting your account, and backups

More → Settings → Your data deletes your account and everything in it from the live database at
once. Download an export first if you want to keep a copy.

Encrypted backups made before the deletion still hold your data until they expire: about five weeks
by default. The operator can set a different time. After an update that moves the database to a new
PostgreSQL version, the server also keeps the database from before it for about a week. If the
server is ever restored from one of those backups, the operator must delete your account again as
part of the restore. The [restore guide](restore.md) tells them how. An export you downloaded is
yours, and obur cannot recall it.
