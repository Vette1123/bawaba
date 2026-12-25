# Bawaba (بوابة): a control panel for home routers in Egypt

[Website](https://bawaba.mohamedgado.com/) · [Live demo](https://bawaba.mohamedgado.com/demo/) · [اقرأها بالعربي](README.ar.md) · [Supported routers](#supported-routers) · [Install](#install)

[![Bawaba film: the last 24 hours of a line, a DNS race, blocking devices, the assistant, Claude and the phone app](docs/film.webp)](https://bawaba.mohamedgado.com/film.mp4)

Control your home router from your Android phone or your Mac. See who is online, block or slow down a device, find the DNS that answers fastest from your home, and fix slow Wi-Fi.

It works with WE, Vodafone, Orange and e&, on a phone line, fiber or a SIM card, in English and Arabic. On the Mac it also lets Claude look at the network with you.

The demo and the film use made-up devices. Click anything in the demo, it isn't connected to a router.

## What you can do

### Devices

- Block or allow a device with one tap, or cut everyone off except yourself.
- Pause it for 15 minutes to 4 hours. It comes back by itself.
- Set minutes per day, or hours when it is always offline.
- Cap its download and upload speed, or put one device first while you play or join a call.
- Kick it off for a minute, rename it, and group the kids' devices under one switch.
- Hold new devices until you approve them, with an alert on your phone.

### Speed and DNS

- Race 16 DNS servers from your own line, including WE, Cloudflare, Google, Quad9 and AdGuard. Tick what to block (malware, adult sites, ads, or any mix) and Bawaba recommends the fastest one that does it all.
- Run a speed test that also shows how much the line slows down when it is busy.
- Get a plain answer to "is it the Wi-Fi or the line?"
- Walk around the house with the coverage meter, and see how crowded your Wi-Fi channel is.

### The assistant

- Checks the line, DNS, Wi-Fi and security, then lists what to fix and why.
- Applies a fix, measures again, and undoes the change if things got worse.
- Can do this every day on its own. This is off until you turn it on.

### Any router

- Save each router with its own name and password: home, work, your parents' place. Bawaba signs in to whichever one you are connected to, and never sends a password to a different router.
- See a saved login again with your fingerprint, copy it, and open the router's own admin page.
- No password, or a model Bawaba can't sign in to? It still lists the devices, watches the line, and runs the DNS and speed tests. On a Mac it can also change the DNS of that Mac alone.

### Routers with a SIM card

- See how strong and how clear the signal is, in words and in numbers.
- Carry the router around the house and Bawaba keeps the score of each spot, so you know where to leave it.
- Read the messages the company sent to the SIM, see this month's data, and pick 4G or 3G.

### Everything else

- 24 hours of line quality, 60 days of usage and events, and outages with their times.
- Wi-Fi names, passwords, channels and hours when it turns off, port forwards, DMZ, dynamic DNS, firewall and attack protection, router restart, and the router's original page inside the app.
- Fingerprint lock, light and dark themes, and a guide. On the Mac, also a floating mini window and opening by itself when you sign in.

![The devices page: who is online, a group for the kids, and a new device waiting for approval](docs/devices.webp)

## Install

### On an Android phone

1. On the phone, tap **[Download for Android](https://github.com/Vette1123/bawaba/releases/latest/download/bawaba.apk)**.
2. Open the file. The first time, Android asks whether your browser may install apps: tap **Settings**, turn it on, go back and tap **Install**.
3. On your home Wi-Fi, open Bawaba and type the password printed on the router's sticker.

It needs Android 8 or newer. There is no account to make and no computer involved. If a Samsung phone says Auto Blocker stopped the install, turn Auto Blocker off in Settings, under Security and privacy, install Bawaba, and turn it on again. When a new version is out, the app tells you.

On Google Play, Bawaba is in a closed test. To join, send the Google account your phone uses to [hello@mohamedgado.com](mailto:hello@mohamedgado.com?subject=Bawaba%20on%20Google%20Play).

Pauses, schedules and alerts keep working with the app closed, while the phone is at home on the Wi-Fi. If you force stop Bawaba in Android's settings, they wait until you open it.

![Bawaba on a phone: the overview, devices in Arabic, and the controls for one device](docs/phones.webp)

### On a Mac

You need [Node.js 24](https://nodejs.org) or newer.

```sh
git clone https://github.com/Vette1123/bawaba.git
cd bawaba
corepack enable
pnpm install
pnpm build
pnpm start
```

Open http://localhost:4455 and sign in with the user name and password printed on the router. No password at hand? Choose "Go on without the password". The password is saved in the macOS Keychain, and from then on Bawaba signs in by itself to whichever saved router your Mac is on.

These routers lock you out after a few wrong passwords, so Bawaba never retries one that was refused. They also let in one person at a time: sign out of the router's own page first.

## On an iPhone, through your Mac

Any phone can use the Bawaba on your Mac, an iPhone included. There is no iPhone app yet.

1. In Bawaba settings on the Mac, turn on "Let my phone connect".
2. Scan the code with the phone's camera. The phone warns about the certificate once, because your Mac made it.
3. On iPhone choose Share, then Add to Home Screen. On Android choose Install.

Only phones you pair can get in, and only from your home network. To use it away from home, put [Tailscale](https://tailscale.com) on both; the settings page shows the one command to run. Your Mac has to be awake.

## Supported routers

| Router | Block, pause, schedule | Speed limit | Wi-Fi | DNS and DHCP | Port forwards | Also |
|---|---|---|---|---|---|---|
| Huawei DN8245V-56, DN8245V-70, HG8245H, HG8245Q2, HG8245H5, EG8145V5 | Yes | Yes | Yes | Yes | Yes | Firewall, DMZ, dynamic DNS, Wi-Fi hours, lights |
| ZTE H188A, H168N V3.5 and V3.1, H288A, F680 | Yes | | Yes | Yes | Yes | |
| Huawei HG630 V2, DG8045, HG633 | Yes (1) | | Yes | | | New public address |
| Huawei 4G and 5G: B310 to B320, B525 to B628, B818, H112, H122, H138, H155, E5573, E5577, E5783 | Yes | | Yes | Yes | Yes | Signal, SIM messages, 4G or 3G |
| ZTE 4G and 5G: MF283, MF286, MF293N, MF296R, MF253, MF920U, MF927U, MC801A, MC888, MC889 | | | Yes | Yes | Yes | Signal, SIM messages, 4G or 3G |
| TP-Link DSL: Archer VR400 to VR2800, TD-W9960, Archer C5 v4 | | | Yes | Yes | Yes | |
| TP-Link Archer C6, C7, AX10, AX20 | Yes | | Yes | Yes | | |
| Tenda AC5 to AC10, AC15, F3, F6, N301 | Yes | | Yes | Yes | Yes | |
| Fiberhome HG6145D2 | | | Yes | | | |
| D-Link DIR-842 | Yes | | Yes | | | |
| Any other router, such as Huawei HG531 and HG532 or newer TP-Link models | | | | This Mac only | | Devices, line quality, DNS and speed tests |

The app shows status for all of them, restarts all but the last row, and hides what your router can't do.

(1) These routers block by time of day, so a blocked device gets one minute online at 04:00.

Signing in and reading everything is confirmed on a real DN8245V-56. Changes, and every other model, have only passed tests against stand-in routers built from published pages and open-source clients. The least certain are Fiberhome, Tenda, D-Link, and changes on the TP-Link DSL models. If yours works, or doesn't, please [open an issue](https://github.com/Vette1123/bawaba/issues) with the model name.

## Claude and other AI apps

Bawaba is also an [MCP](https://modelcontextprotocol.io) server. Turn on AI access in settings, choose "Look only" or "Look and change", then:

```sh
claude mcp add bawaba -- node "$PWD/server/cli.ts" mcp
```

Claude Desktop, Cursor and others take the JSON shown on the same settings page. Then ask something like "Why is my internet slow tonight?"

Passwords are always hidden from the AI. The access level stops an app that uses these tools; an AI app that can run any command on your Mac could change that setting itself, so give shell access with care.

The same file works as a command line tool:

```sh
node server/cli.ts status
node server/cli.ts dns
node server/cli.ts pause "Kids iPad" 60
node server/cli.ts limit "PlayStation 5" 10
node server/cli.ts report
```

`report` prints a summary without names, addresses or passwords, ready to paste into any chat. Run it with no command to see the full list.

## Privacy and safety

- Everything stays on your phone or your Mac, in a local database. Passwords are encrypted, in Android's keystore or the macOS Keychain. There is no account, server or tracking ([privacy policy](https://bawaba.mohamedgado.com/privacy/)).
- It goes online for line checks (pings, DNS lookups, and the speed test, up to 75 MB) and, once a day in the Android app, to see whether a new version is out. Alerts in the Android app are made on the phone. Alerts from the Mac to a phone travel encrypted through Apple's or Google's push service.
- On the Mac, Bawaba answers only to that Mac and to phones you paired.
- To name your provider in its advice, it asks a public directory ([Team Cymru](https://www.team-cymru.com/ip-asn-mapping)) which company owns the first three parts of your public address. The last part, which points at your home, is never sent.
- It remembers the router's certificate and stops if a different one shows up.
- It never cuts off the phone or Mac it runs on.
- Signing in, checkups and live readings only read. Bawaba writes to the router when you press something, or if you let the assistant fix things by itself. A test signs in to a stand-in router, leaves the app running, and fails on a single write.
- On the DN8245V and its siblings, Bawaba reads the router's own filter before it blocks or limits a device, and refuses when the change would cut off or slow anyone else.
- Pauses, daily limits, schedules and approval of new devices need Bawaba to be running: on Android, the phone at home on the Wi-Fi; on a Mac, the Mac awake. Quitting on the Mac ends any pause that is still running; a schedule already in force stays until you open Bawaba again.

## Common questions

### How do I block someone on my router?

Open Devices, tap the device, and choose to block it, pause it for a while, or cap its speed. You can also hold every new device until you approve it.

### Where is the router password?

On the sticker under the router, unless someone changed it. Without it, choose "Go on without the password": Bawaba still lists the devices, watches the line, and runs the DNS and speed tests. You can type it later from any page with "Enter the password".

### Can the website control my router without installing anything?

No. Browsers don't let a website read your router's pages, so that part needs the app. The demo on the website uses made-up devices.

### Does it work away from home?

The Android app works while the phone is on the router's Wi-Fi. From outside, use the Bawaba on your Mac with Tailscale.

### Why does Android warn me about the file?

Because it comes from this website and not from Google Play. Every version is on [GitHub](https://github.com/Vette1123/bawaba/releases).

## Development

```sh
pnpm dev         # server and web app with reload
pnpm test
pnpm typecheck
pnpm fake:router # a stand-in router on your own network, to try changes on
```

The Android app shows these same screens and runs this same router code. Its Android part isn't in this repository.

Add `?demo` to the address for made-up data, `?demo=sim` for a 4G router, `?demo=watch` for a router without its password, or `?demo=worst` for the ugliest data a home could have. Each router family is one file in `server/drivers`, and the app shows whatever methods that file has. The film is a [Remotion](https://www.remotion.dev) project in `video/`.

## Credits

Some request formats for the Huawei HG family come from [we-ip-changer](https://github.com/wewe00220033/we-ip-changer) (MIT). The interface uses [shadcn/ui](https://ui.shadcn.com) (MIT) and the [Alexandria](https://github.com/Gue3bara/Alexandria) typeface (OFL).

Bawaba is an independent project. It is not made or endorsed by WE, Vodafone, Orange, e&, Huawei, ZTE, Fiberhome, TP-Link, Tenda or D-Link.

The code in this repository is under the [MIT license](LICENSE). © 2026 [Mohamed Gado](https://www.mohamedgado.com)
