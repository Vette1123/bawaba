import { ctorFields } from './drivers/jsdata.ts'

/** What an AI app may never see: any password, Wi-Fi key or WPS PIN, the PPPoE account and the serial number. */
const SECRET = /pass|pwd|psk|preshared|secret|wepkey|wpakey|pin(code)?$|token|cookie/i
const PRIVATE = /user_?name|^user$|account|loid|serial|^sn$/i
/** On a router page a field called just “key” is a Wi-Fi key; in our own data it names a finding. */
const onPage = (field: string) => SECRET.test(field) || PRIVATE.test(field) || /(^|_)key|key$/i.test(field)
const MASK = '[hidden]'

export function redact<T>(v: T): T {
  if (Array.isArray(v)) return v.map(redact) as T
  if (!v || typeof v !== 'object') return v
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, (SECRET.test(k) || PRIVATE.test(k)) && typeof x === 'string' && x ? MASK : redact(x)])) as T
}

/** Values that are clearly settings, not secrets: paths, small numbers, addresses. */
const PLAIN = /^(|-?\d{1,6}(\.\d+)?|InternetGatewayDevice[\w.]*|\d{1,3}(\.\d{1,3}){3}|([0-9a-f]{2}[:-]){5}[0-9a-f]{2}|true|false|null|up|down|auto|enable|disable|connected|disconnected|online|offline|dhcp|static|pppoe|ip_routed|tcp|udp|11\w{1,3})$/i

/**
 * A raw router page. Pages pass data by position (`new stWlan("..","secret")`), so a value is masked by the page's own
 * field name for it; when the page does not name its fields, everything that is not clearly harmless is masked.
 */
export function redactPage(text: string, known: string[] = []): string {
  let out = ''
  const open: { fields: string[]; n: number }[] = []
  for (let i = 0; i < text.length; ) {
    const ctor = /new\s+(\w+)\s*\(/y
    ctor.lastIndex = i
    const m = text[i] === 'n' && ctor.exec(text)
    if (m) { open.push({ fields: ctorFields(text, m[1]!), n: 0 }); out += m[0]; i += m[0].length; continue }
    const c = text[i]!
    const at = open.at(-1)
    if (at && (c === '"' || c === "'")) {
      let end = i + 1
      for (; end < text.length && text[end] !== c; ) end += text[end] === '\\' ? 2 : 1
      const raw = text.slice(i + 1, end).replace(/\\x([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
      const field = at.fields[at.n]
      const hide = raw !== '' && (field ? onPage(field) : !PLAIN.test(raw))
      out += hide ? `${c}${MASK}${c}` : text.slice(i, end + 1)
      i = end + 1
      continue
    }
    if (at && c === ',') at.n++
    if (at && c === ')') open.pop()
    out += c
    i++
  }
  out = out
    .replace(/((?:["']?)([\w.]+)(?:["']?)\s*[:=]\s*)(["'])((?:(?!\3)[^\\\n]|\\.)+)\3/g, (all, head: string, name: string, q: string) => (onPage(name) ? `${head}${q}${MASK}${q}` : all))
    .replace(/<input\b[^>]*>/gi, (tag) => (/type=["']?password|(?:id|name)=["']?[^"' >]*(?:pass|pwd|key|psk|user)/i.test(tag) ? tag.replace(/value=(["']).*?\1/i, `value=$1${MASK}$1`) : tag))
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, MASK)
  for (const s of known) {
    if (s.length < 4) continue
    const hex = [...Buffer.from(s)].map((b) => `\\x${b.toString(16).padStart(2, '0')}`).join('')
    for (const form of [s, hex, encodeURIComponent(s), s.replace(/[^\w]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`)]) out = out.replaceAll(form, MASK)
  }
  return out
}
