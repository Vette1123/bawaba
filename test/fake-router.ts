/**
 * A stand-in router on this computer's own address, to try the Android app without a real router or its password.
 *   pnpm fake:router [the phone's IP]      then sign in at this computer's IP with admin / right-pass
 *   pnpm fake:router zte                   a ZXHN H168N V3.1 instead: its one seat, and what it answers when a session ends
 * Prints everything the app changes. Port 80, because routers live there. Stops by itself after an hour.
 */
import { networkInterfaces } from 'node:os'
import { fakeHuawei, PHONE, RIGHT, TV } from './fake-huawei.ts'
import { fakeH168n } from './fake-zte.ts'

const zte = process.argv[2] === 'zte' ? fakeH168n() : undefined
const phoneIp = process.argv[2] ?? '192.168.1.2'
const { state, server: huawei } = fakeHuawei()
const server = zte?.server ?? huawei
state.extras = true
state.devices = [
  { mac: PHONE, ip: phoneIp, port: 'SSID5', online: true, name: 'my-phone' },
  { mac: TV, ip: '192.168.1.203', port: 'LAN1', online: true, name: 'Living room TV' },
  { mac: 'AA:BB:CC:DD:EE:03', ip: '192.168.1.204', port: 'SSID1', online: true, name: 'Kids iPad' },
  { mac: 'AA:BB:CC:DD:EE:04', ip: '192.168.1.205', port: 'SSID5', online: true, name: 'PlayStation 5' },
  { mac: 'AA:BB:CC:DD:EE:05', ip: '192.168.1.206', port: 'SSID1', online: false, name: '--' },
]

let told = 0
setInterval(() => {
  for (; told < state.writes.length; told++) {
    const w = state.writes[told]!
    console.log(new Date().toTimeString().slice(0, 8), w.verb, w.url.pathname + w.url.search, String(w.form).replace(/x\.X_HW_Token=[^&]*/, '').slice(0, 300))
  }
}, 500).unref()
let logins = 0
if (zte) setInterval(() => { if (zte.s.logins !== logins) console.log(new Date().toTimeString().slice(0, 8), 'sign-ins:', logins = zte.s.logins) }, 500).unref()
// `n` + Enter puts a new device on the network, `off` and `on` play an outage of the router. On the ZTE, `end` ends the
// session, `taken` gives its one seat to someone else and `free` takes it back.
process.stdin.on('data', (d) => {
  const say = String(d).trim(), n = state.devices.length + 1
  if (say === 'n') state.devices.push({ mac: `AA:BB:CC:DD:EE:${String(n).padStart(2, '0')}`, ip: `192.168.1.${210 + n}`, port: 'SSID1', online: true, name: `New phone ${n}` })
  if (say === 'off' || say === 'on') state.hangUp = say === 'off'
  if (zte && (say === 'off' || say === 'on')) zte.s.away = say === 'off'
  if (zte && (say === 'end' || say === 'free')) zte.s.seat = ''
  if (zte && say === 'taken') zte.s.seat = 'someone else'
  console.log('>', say)
})

// The home network only: a computer can have a public address too, on a VPN or straight on the line.
const home = Object.values(networkInterfaces()).flat().find((a) => a?.family === 'IPv4' && /^(192\.168|10|172\.(1[6-9]|2\d|3[01]))\./.test(a.address))?.address
if (!home) throw new Error('This computer is on no home network.')
server.on('error', (e) => { console.error(`Port 80 on ${home} is taken or not allowed: ${e.message}`); process.exit(1) })
server.listen(80, home, () => console.log(`A ${zte ? 'ZXHN H168N' : 'DN8245V-56'} that isn't there. On the phone, sign in at ${home} with ${RIGHT.username} / ${RIGHT.password}`))
setTimeout(() => process.exit(0), 3_600_000).unref()
