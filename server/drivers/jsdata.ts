/** Huawei pages carry data as `new Ctor("a","b",…)` and `var x = '…'` with \xNN escapes. Parsed as text, never evaluated. */

function unescape(s: string): string {
  const out = s.replace(/\\(x[0-9a-f]{2}|u[0-9a-f]{4}|.)/gi, (_, e: string) =>
    /^[xu]./i.test(e) && e.length > 1 ? String.fromCharCode(parseInt(e.slice(1), 16)) : ({ n: '\n', t: '\t', r: '\r' })[e] ?? e)
  // Names arrive as one \xNN per UTF-8 byte; re-decode when that is what happened.
  if (/[\x80-\xff]/.test(out) && !/[^\x00-\xff]/.test(out)) {
    const utf8 = Buffer.from(out, 'latin1').toString('utf8')
    if (!utf8.includes('\uFFFD')) return utf8
  }
  return out
}

function readArgs(s: string, start: number): string[] | null {
  const args: string[] = []
  let i = start
  while (i < s.length) {
    const c = s[i]!
    if (/[\s,]/.test(c)) { i++; continue }
    if (c === ')') return args
    if (c === '"' || c === "'") {
      let j = i + 1
      while (j < s.length && s[j] !== c) j += s[j] === '\\' ? 2 : 1
      args.push(unescape(s.slice(i + 1, j)))
      i = j + 1
      continue
    }
    let j = i
    while (j < s.length && s[j] !== ',' && s[j] !== ')') j++
    args.push(s.slice(i, j).trim())
    i = j
  }
  return null
}

export function objects(text: string, ...ctors: string[]): string[][] {
  const out: string[][] = []
  for (const m of text.matchAll(/new\s+(\w+)\s*\(/g)) {
    if (!ctors.includes(m[1]!)) continue
    const args = readArgs(text, m.index + m[0].length)
    if (args) out.push(args)
  }
  return out
}

/** `var name = 'value';` pairs, first non-empty value wins. */
export function vars(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of text.matchAll(/var\s+(\w+)\s*=\s*(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|(-?\d+))\s*;/g)) {
    const v = m[4] ?? unescape(m[2] ?? m[3] ?? '')
    if (!out[m[1]!]) out[m[1]!] = v
  }
  return out
}

/** Constructor parameter names from the page's own `function Ctor(a,b,c)`; column order differs per firmware. */
export function ctorFields(text: string, ctor: string): string[] {
  const m = text.match(new RegExp(`function\\s+${ctor}\\s*\\(([^)]*)\\)`))
  return m ? m[1]!.split(',').map((s) => s.trim()).filter(Boolean) : []
}

/** Rows keyed by the page's own field names, or by `fallback` when the page does not define the constructor. */
export function records(text: string, ctor: string, fallback: string[] = []): Record<string, string>[] {
  const declared = ctorFields(text, ctor)
  const fields = declared.length ? declared : fallback
  return objects(text, ctor).map((args) => Object.fromEntries(fields.map((f, i) => [f, args[i] ?? ''])))
}
