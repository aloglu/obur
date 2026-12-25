# obur

A calorie, weight and water tracker that you run yourself, for a small circle of people such as
family and friends.

![Three obur screens on a phone: today's calories, typing a meal in a sentence, and weight progress](assets/readme/screens.png)

- **On your phone:** open it in the browser and add it to the Home Screen as an app. It works on a
  computer too.
- **Quick to log:** search your foods, or type what you ate in a sentence. Optional add-ons let you
  say it, or scan a nutrition label.
- **Private:** each person sees only their own diary. People join by invitation and sign in with a
  passkey, not a password.
- **Safe:** encrypted backups every night, tested every week, with an optional copy off the server.
- **In your units:** kilograms or pounds, centimetres or feet, millilitres or fluid ounces, chosen
  by each person.

## Install

You need a machine with Docker and a 64-bit Intel or AMD processor: a rented server, Unraid, TrueNAS
or any Linux machine. **Start with the [install guide](docs/install/README.md).** If an AI assistant
installs it for you, give it [the guide for AI agents](docs/install/for-ai-agents.md).

To look after it: [updating](docs/install/updating.md), [restoring from a backup](docs/restore.md)
and [troubleshooting](docs/install/troubleshooting.md).

## What leaves your server

Nobody's diary, unless a person chooses to use their own OpenAI or OpenRouter key for Speak and
Scan. obur has no telemetry. It contacts outside services only for what you turn on:

- the off-site copy of the backups, encrypted before it leaves;
- reminders, through each phone's push service, with a general message;
- a daily check for new versions, which reads GitHub's public release list.

The https address in front of obur (for example a Cloudflare Tunnel) carries everyone's traffic.
[Who can see what](docs/privacy.md) explains all of this for the people who use your server.

## Security

Please report a security problem privately: [SECURITY.md](SECURITY.md).

## For developers

- [Product and technical design](docs/design.md)
- [Interface direction](docs/ui.md)
- [Current status](docs/progress.md)
- [Working rules and commands](CLAUDE.md)

## Licence

obur is under the [MIT licence](LICENSE). It includes work by others:

- **Food icons and achievement pictures:** [OpenMoji](https://openmoji.org), CC BY-SA 4.0
  ([food icons](static/icons/food/LICENSE.txt),
  [achievements](static/icons/achievements/LICENSE.txt)).
- **Fonts:** Inter and Bricolage Grotesque, SIL Open Font License 1.1.
- **Bundled packages:** every licence is listed at `/third-party-notices.txt` on a running obur.
- **Optional images:** [`obur-labels`](labels/THIRD-PARTY-NOTICES.md) includes LGPL libraries in
  OpenCV and Shapely. [`obur-speech`](speech/THIRD-PARTY-NOTICES.md) includes Intel's oneMKL under
  the Intel Simplified Software License; it has no FFmpeg and no GPL code.
