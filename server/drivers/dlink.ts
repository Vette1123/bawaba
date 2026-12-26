import { createHmac } from 'node:crypto'
import { SignInAgain } from './again.ts'
import type { Family } from './registry.ts'
import type { RouterHttp } from './http.ts'
import {
  normMac, RouterError, type Credentials, type Device, type Driver, type RouterInfo, type WifiNetwork, type WifiPatch,
} from './types.ts'

/**
 * D-Link HNAP1 (SOAP on /HNAP1/) with the HMAC-MD5 challenge sign-in. D-Link's other firmwares are not covered.
 * Action fields come from the router's own /etc/templates/hnap handlers; the sign-in maths from pyW215.
 */
const NS = 'http://purenetworks.com/HNAP1/'
const RADIOS = [['RADIO_2.4GHz', '2.4'], ['RADIO_5GHz', '5']] as const
const WIFI_FIELDS = ['Enabled', 'Mode', 'SSID', 'SSIDBroadcast', 'ChannelWidth', 'Channel', 'SecondaryChannel', 'QoS', 'TXPower', 'Schedule']

const hmac = (key: string, data: string) => createHmac('md5', key).update(data).digest('hex').toUpperCase()
const escape = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)
const unescape = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e as 'amp']!)
const tag = (xml: string, name: string) => unescape(xml.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1]?.trim() ?? '')
const blocks = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'g'))].map((m) => m[1]!)
const node = (name: string, value: string) => `<${name}>${escape(value)}</${name}>`
const mac = (v: string) => (/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(v) ? normMac(v) : undefined)
const envelope = (action: string, body: string) =>
  `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><${action} xmlns="${NS}">${body}</${action}></soap:Body></soap:Envelope>`

interface Filter { enabled: boolean; allow: boolean; entries: { mac: string; name: string; schedule: string; status: string }[] }

export class Dlink implements Driver {
  readonly family = 'dlink'
  http: RouterHttp
  #creds: Credentials | null = null
  #again = new SignInAgain()
  #key = ''

  constructor(http: RouterHttp) {
    this.http = http
  }

  #post(action: string, body: string, key: string) {
    const uri = `"${NS}${action}"`
    const time = String(Date.now() % 2_000_000_000_000)
    return this.http.request('/HNAP1/', {
      body: envelope(action, body),
      headers: {
        'Content-Type': 'text/xml; charset=utf-8', SOAPAction: uri,
        ...(key ? { HNAP_AUTH: `${hmac(key, time + uri)} ${time}` } : {}),
      },
      timeoutMs: 30_000,
    })
  }

  async login(c: Credentials) {
    this.#creds = null
    this.#key = ''
    this.http.cookies.clear()
    const user = node('Username', c.username || 'Admin')
    const first = (await this.#post('Login', `<Action>request</Action>${user}<LoginPassword></LoginPassword><Captcha></Captcha>`, '')).text
    const challenge = tag(first, 'Challenge'), cookie = tag(first, 'Cookie'), publicKey = tag(first, 'PublicKey')
    if (!challenge || !cookie || !publicKey) throw new RouterError('unsupported', 'The router did not offer a sign-in challenge.')
    this.http.cookies.set('uid', cookie)
    const key = hmac(publicKey + c.password, challenge)
    const second = (await this.#post('Login', `<Action>login</Action>${user}${node('LoginPassword', hmac(key, challenge))}<Captcha></Captcha>`, key)).text
    const result = tag(second, 'LoginResult').toLowerCase()
    if (!result) throw new RouterError('unsupported', 'The router did not answer the sign-in as expected.')
    if (result !== 'success') {
      if (result.includes('lock')) throw new RouterError('locked', 'The router locked sign-in for a while.')
      throw new RouterError('bad_credentials', 'Wrong password.')
    }
    this.#key = key
    this.#creds = c
  }

  async logout() {
    if (this.#creds) await this.#post('Logout', '', this.#key).catch(() => {})
    this.#creds = null
    this.http.cookies.clear()
  }

  async #call(action: string, body = ''): Promise<string> {
    if (!this.#creds) throw new RouterError('expired', 'Not signed in.')
    for (let again = false; ; again = true) {
      const r = await this.#post(action, body, this.#key)
      const result = tag(r.text, `${action}Result`)
      if (r.status === 200 && /^(OK|REBOOT)$/i.test(result)) return r.text
      // An ended session shows as 401/403, a page that is not SOAP, or an authentication fault.
      // For a change, a reply we cannot read may follow a change that landed, so it is not sent again.
      const change = /^(Set|Reboot)/.test(action)
      const expired = r.status === 401 || r.status === 403 || (!result && !change) || /UNAUTH/i.test(result)
      if (!expired) throw new RouterError('rejected', 'The router refused the request.', { result })
      if (again) throw new RouterError('expired', 'The router ended the session.')
      await this.#again.run(this.#creds, (c) => this.login(c), (c) => { this.#creds = c })
    }
  }

  async info(): Promise<RouterInfo> {
    const x = await this.#call('GetDeviceSettings')
    return {
      vendor: 'D-Link', model: tag(x, 'ModelName') || 'D-Link router',
      firmware: tag(x, 'FirmwareVersion') || undefined, hardware: tag(x, 'HardwareVersion') || undefined,
    }
  }

  async #filter(): Promise<Filter> {
    const x = await this.#call('GetMACFilters2')
    if (!/^(true|false)$/.test(tag(x, 'IsAllowList'))) throw new RouterError('rejected', 'The router did not say how its MAC filter works.')
    return {
      enabled: tag(x, 'Enabled') === 'true', allow: tag(x, 'IsAllowList') === 'true',
      entries: blocks(x, 'MACInfo').flatMap((e) => {
        const m = mac(tag(e, 'MacAddress'))
        return m ? [{ mac: m, name: tag(e, 'DeviceName'), schedule: tag(e, 'ScheduleName'), status: tag(e, 'Status') || 'true' }] : []
      }),
    }
  }

  async devices(): Promise<Device[]> {
    const x = await this.#call('GetClientInfo')
    const f = await this.#filter()
    const blocked = new Map((f.enabled && !f.allow ? f.entries : []).map((e) => [e.mac, e]))
    const out = new Map<string, Device>()
    for (const c of blocks(x, 'ClientInfo')) {
      const m = mac(tag(c, 'MacAddress'))
      if (!m) continue
      const type = tag(c, 'Type')
      out.set(m, {
        mac: m, ip: tag(c, 'IPv4Address'), hostname: tag(c, 'NickName') || tag(c, 'DeviceName'), online: true,
        blocked: blocked.has(m), band: type.startsWith('WiFi_2.4G') ? '2.4' : type.startsWith('WiFi_5G') ? '5' : type === 'LAN' ? 'lan' : 'unknown',
      })
    }
    for (const [m, e] of blocked) {
      if (!out.has(m)) out.set(m, { mac: m, ip: '', hostname: e.name, online: false, blocked: true, band: 'unknown' })
    }
    return [...out.values()]
  }

  async setBlocked(target: string, blocked: boolean, name: string) {
    const want = normMac(target)
    const f = await this.#filter()
    if (f.enabled && f.allow) throw new RouterError('unsupported', 'The router filters by an allow list, so it cannot block single devices.')
    // Under a switched-off filter the saved list would either start blocking again or have to be thrown away.
    if (!f.enabled && blocked && f.entries.some((e) => e.mac !== want)) throw new RouterError('unsupported', 'The MAC filter is off but its list has other devices. Check it on the router page first.')
    const current = f.enabled ? f.entries : []
    if (current.some((e) => e.mac === want) === blocked) return
    const next = blocked ? [...current, { mac: want, name, schedule: '', status: 'true' }] : current.filter((e) => e.mac !== want)
    const rows = next.map((e) => `<MACInfo>${node('MacAddress', e.mac)}${node('DeviceName', e.name)}${node('ScheduleName', e.schedule)}${node('Status', e.status)}</MACInfo>`)
    await this.#call('SetMACFilters2', `<Enabled>${next.length > 0}</Enabled><IsAllowList>false</IsAllowList><MACList>${rows.join('')}</MACList>`)
    const after = await this.#filter()
    if ((after.enabled && after.entries.some((e) => e.mac === want)) !== blocked) throw new RouterError('rejected', 'The router did not keep the change.')
  }

  #radio(id: string) {
    return this.#call('GetWLanRadioSettings', node('RadioID', id))
  }

  async wifi(): Promise<WifiNetwork[]> {
    const out: WifiNetwork[] = []
    for (const [id, band] of RADIOS) {
      let x: string
      try {
        x = await this.#radio(id)
      } catch (e) {
        if (band === '5' && e instanceof RouterError && e.code === 'rejected') continue // single-band model
        throw e
      }
      out.push({
        id, band, ssid: tag(x, 'SSID'), enabled: tag(x, 'Enabled') === 'true', hidden: tag(x, 'SSIDBroadcast') === 'false',
        channel: Number(tag(x, 'Channel')) || 0, width: tag(x, 'ChannelWidth') || undefined,
      })
    }
    return out
  }

  /** The password travels AES-encrypted in a separate action with no checked source, so it stays untouched. */
  async setWifi(id: string, patch: WifiPatch) {
    if (!RADIOS.some(([r]) => r === id)) throw new RouterError('invalid', 'No such network.')
    if (patch.password !== undefined || patch.security !== undefined || patch.width !== undefined
      || patch.powerPct !== undefined || patch.maxClients !== undefined || patch.wps !== undefined) {
      throw new RouterError('unsupported', 'Change this on the router page.')
    }
    const changes: Record<string, string> = {}
    if (patch.ssid !== undefined) changes.SSID = patch.ssid
    if (patch.enabled !== undefined) changes.Enabled = String(patch.enabled)
    if (patch.hidden !== undefined) changes.SSIDBroadcast = String(!patch.hidden)
    if (patch.channel !== undefined) changes.Channel = String(patch.channel)
    const x = await this.#radio(id)
    // Every field is posted back, so one the router left out would be saved blank.
    if (WIFI_FIELDS.some((k) => !new RegExp(`<${k}[ />]`).test(x))) throw new RouterError('unsupported', 'The router did not report all of this network, so changing it here could erase settings.')
    const body = WIFI_FIELDS.map((k) => node(k, changes[k] ?? tag(x, k))).join('')
    await this.#call('SetWLanRadioSettings', node('RadioID', id) + body)
    const after = await this.#radio(id)
    if (Object.entries(changes).some(([k, v]) => tag(after, k) !== v)) throw new RouterError('rejected', 'The router did not keep the change.')
  }

  async reboot() {
    await this.#call('Reboot')
  }
}

export const dlink: Family = {
  id: 'dlink',
  models: ['DIR-842'],
  async detect(_landing, probe) {
    const x = (await probe('/HNAP1/'))?.text ?? ''
    // GetClientInfo marks the generation that signs in with HMAC; older HNAP uses Basic auth.
    if (!/D-?Link/i.test(tag(x, 'VendorName')) || !x.includes(`${NS}GetClientInfo`)) return null
    return tag(x, 'ModelName') || 'D-Link router'
  },
  create: (http) => new Dlink(http),
}
