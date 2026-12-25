# Bawaba (بوابة): a control panel for WE home routers

[Live demo](https://vette1123.github.io/bawaba/) · [اقرأها بالعربي](README.ar.md) · [Supported routers](#supported-routers) · [Install](#install)

[![Bawaba film: the last 24 hours of a line, a DNS race, blocking devices, the assistant, Claude and the phone app](docs/film.webp)](https://vette1123.github.io/bawaba/film.mp4)

Bawaba runs on your Mac and takes over the router that WE (Telecom Egypt) gave you. You see who is online, block or slow down a device, find the DNS that answers fastest from your home, and fix slow Wi-Fi. It works in English and Arabic, installs on your phone, and lets Claude look at the network with you.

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

### Everything else

- 24 hours of line quality, 60 days of usage and events, and outages with their times.
- Wi-Fi names, passwords and channels, port forwards, router restart, and the router's original page inside the app.
- Touch ID lock, light and dark themes, a floating mini window, and a guide.

![The devices page](docs/devices.webp)

## Supported routers

| Router | See status | Block, pause, schedule | Speed limit | Wi-Fi | DNS and DHCP | Port forwards |
|---|---|---|---|---|---|---|
| Huawei DN8245V-56, DN8245V-70, HG8245H, HG8245Q2, HG8245H5, EG8145V5 | Yes | Yes | Yes | Yes | Yes | |
| ZTE H188A, H168N V3.5 and V3.1, H288A, F680 | Yes | Yes | | Yes | Yes | Yes |
| Huawei HG630 V2, DG8045, HG633 | Yes | Yes (1) | | Yes | | |
| Fiberhome HG6145D2 | Yes | | | Yes | | |
| TP-Link Archer VR400 | Yes | | | | | |

All of them can restart the router and open its original page. The app hides what your router can't do.

(1) These routers block by time of day, so a blocked device gets one minute online at 04:00.

This is a first release. Signing in and reading everything is confirmed on a real DN8245V-56. Changes, and every other model, have only passed tests against sample pages, and Fiberhome is the least certain. If yours works, or doesn't, please [open an issue](https://github.com/Vette1123/bawaba/issues) with the model name.

## Install

You need a Mac and [Node.js 24](https://nodejs.org) or newer.

```sh
git clone https://github.com/Vette1123/bawaba.git
cd bawaba
corepack enable
pnpm install
pnpm build
pnpm start
```

Open http://localhost:4455 and sign in with the user name and password printed on the router. The password is saved in the macOS Keychain, and from then on Bawaba signs in by itself to whichever saved router your Mac is on.

These routers lock you out after a few wrong passwords, so Bawaba never retries one that was refused. They also let in one person at a time: sign out of the router's own page first.

## On your phone

![Bawaba on a phone: the overview, devices in Arabic, and the controls for one device](docs/phones.webp)

1. In Bawaba settings on the Mac, turn on "Let my phone connect".
2. Scan the code with the phone's camera. The phone warns about the certificate once, because your Mac made it.
3. On iPhone choose Share, then Add to Home Screen. On Android choose Install.

Only phones you pair can get in, and only from your home network. To use it away from home, put [Tailscale](https://tailscale.com) on both; the settings page shows the one command to run. Your Mac has to be awake.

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

- Everything stays on your Mac, in a local database and the Keychain. There is no account, server or tracking.
- It goes online for line checks (pings, DNS lookups, and the speed test, up to 75 MB) and for phone alerts, which travel encrypted through Apple's or Google's push service.
- The app answers only to your Mac and to phones you paired.
- It remembers the router's certificate and stops if a different one shows up.
- It never cuts off the Mac it runs on.
- Signing in, checkups and live readings only read. Bawaba writes to the router when you press something, or if you let the assistant fix things by itself. A test signs in to a stand-in router, leaves the app running, and fails on a single write.
- On the DN8245V and its siblings, Bawaba reads the router's own filter before it blocks or limits a device, and refuses when the change would cut off or slow anyone else.
- Pauses, daily limits, schedules and approval of new devices need Bawaba to be running and the Mac awake. Quitting ends any pause that is still running; a schedule already in force stays until you open Bawaba again.

## Development

```sh
pnpm dev         # server and web app with reload
pnpm test
pnpm typecheck
```

Add `?demo` to the address for made-up data, or `?demo=worst` for the ugliest data a home could have. Each router family is one file in `server/drivers`, and the app shows whatever methods that file has. The film is a [Remotion](https://www.remotion.dev) project in `video/`.

## Credits

Some request formats for the Huawei HG family come from [we-ip-changer](https://github.com/wewe00220033/we-ip-changer) (MIT). The interface uses [shadcn/ui](https://ui.shadcn.com) (MIT) and the [Alexandria](https://github.com/Gue3bara/Alexandria) typeface (OFL).

Bawaba is an independent project. It is not made or endorsed by WE, Telecom Egypt, Huawei, ZTE, Fiberhome or TP-Link.

[MIT](LICENSE) © 2026 [Mohamed Gado](https://www.mohamedgado.com)
