# Installing obur

Every guide goes step by step and says what you should see. What obur is, and what leaves your
server, is in the [README](../../README.md). Before you invite people, give them
[Who can see what](../privacy.md): it explains what you, as the person who runs the server, can see.

## 1. Choose where obur runs

| Your situation                                       | Follow                |
| ---------------------------------------------------- | --------------------- |
| A rented server (VPS) or a Linux machine with Docker | [Docker](docker.md)   |
| A home server running **Unraid**                     | [Unraid](unraid.md)   |
| A NAS running **TrueNAS SCALE**                      | [TrueNAS](truenas.md) |

**What it needs:** a 64-bit Intel or AMD processor (x86-64; the images are not built for ARM, such
as a Raspberry Pi or an Apple-silicon Mac), Docker, about 1 GB of memory for obur itself, and 1.5 GB
more for Speak and Scan (optional). Two processor cores are enough; Speak answers faster with more.

**What you get:** three containers. `obur` is the app with its database and automatic, encrypted
backups; it is all you need. `obur-speech` (speaking an entry) and `obur-labels` (photographing a
nutrition label) are optional add-ons. They never reach the internet: audio and photos stay on your
server, in memory only.

**Without the add-ons**, each person can still use Speak and Scan with their own OpenAI or
OpenRouter key (More → Settings → Speak and Scan), after allowing that company to receive their
recordings or photos. They pay that company for what they use. An admin can switch this off for
everyone on Server.

## 2. Give it an https address

Passkeys, the way everyone signs in, work only over https. [Remote access](remote-access.md) shows
three ways: Cloudflare Tunnel, Tailscale, or a reverse proxy such as Caddy on a VPS. Decide on the
address before the first start: it becomes the passkeys' home, and moving it later means everyone
enrols their passkeys again.

## 3. Use and look after it

- [First start and inviting people](first-start.md)
- [Backups and restoring](../restore.md)
- [Updating](updating.md)
- [Troubleshooting](troubleshooting.md)
- [For an AI assistant installing or maintaining obur](for-ai-agents.md)
