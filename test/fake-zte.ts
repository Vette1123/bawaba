import { createHash } from 'node:crypto'
import http from 'node:http'

export const sha = (s: string) => createHash('sha256').update(s).digest('hex')
export const xml = (objs: Record<string, Record<string, string>[]>, error = 'SUCC') =>
  `<ajax_response_xml_root><IF_ERRORSTR>${error}</IF_ERRORSTR>${Object.entries(objs).map(([id, list]) =>
    `<${id}>${list.map((r) => `<Instance>${Object.entries(r).map(([k, v]) => `<ParaName>${k}</ParaName><ParaValue>${v}</ParaValue>`).join('')}</Instance>`).join('')}</${id}>`,
  ).join('')}</ajax_response_xml_root>`

/** Part of the script this router puts into its pages. It names SessionTimeout and means nothing by it. */
export const LIBRARY = '<script>else if ( ErrorString == "SessionTimeout" ){ if (typeof(pro_SessionTimeout) == "function") pro_SessionTimeout(); else window.location.href = "/"; }</script>'
export const TIMEOUT = '<html><title>404 Not Found</title><ajax_response_xml_root><IF_ERRORSTR>SessionTimeout</IF_ERRORSTR></ajax_response_xml_root></html>'
const PAGES: Record<string, Record<string, string>> = {
  ManagDiag_StatusManag: { ManagReg: xml({ OBJ_DEVINFO_ID: [{ ModelName: 'ZXHN H168N V3.1' }] }) },
  Localnet_LocalnetStatusAd: {
    Localnet_WLAN_AccessDev: xml({ OBJ_ACCESSDEV_ID: [{ MACAddress: 'aa:bb:cc:dd:ee:01', IPAddress: '192.168.1.11', HostName: 'phone', AliasName: 'SSID1' }] }),
    home_lanDevice: xml({ OBJ_ACCESSDEV_ID: [] }),
  },
  Internet_Parent_Ctrl: { ParentCtrl: xml({ OBJ_PARENT_ID: [] }) },
}

/** A ZXHN H168N V3.1, from what a real one answers. It has one seat, and data only for the page opened last. */
export function fakeH168n() {
  const s = { logins: 0, seat: '', away: false, password: 'right-pass', silent: false, extra: '', logoffs: 0, old: false, lacks: '', leaves: false }
  const waiting = new Set<string>(), tokens = new Map<string, string>()
  let count = 0, page = '', message = ''
  const server = http.createServer(async (req, res) => {
    if (s.away) return void req.socket.destroy()
    let body = ''
    for await (const c of req) body += c
    const f = new URLSearchParams(body), url = new URL(req.url!, 'http://router')
    let sid = req.headers.cookie?.match(/SID_HTTPS_=(\w+)/)?.[1] ?? ''
    if (!sid) res.setHeader('Set-Cookie', `SID_HTTPS_=${sid = `s${++count}`}; path=/`)
    const mine = sid === s.seat
    if (url.pathname === '/' && !url.search) {
      if (f.get('IF_LogOff')) { s.logoffs++; if (mine) s.seat = ''; return res.end() }
      if (f.get('action') === 'login') {
        s.logins++
        message = s.silent ? '' : 'Username or password is error, please try again.'
        if (f.get('Password') !== sha(`${s.password}21976442`) || (!s.old && f.get('_sessionTOKEN') !== tokens.get(sid))) return res.end()
        message = ''
        if (s.old && f.has('_sessionTOKEN')) return void waiting.add(sid), res.end()
        if (s.seat || s.extra) waiting.add(sid)
        else s.seat = sid
        return res.end()
      }
      if (mine) return res.end(`${LIBRARY}<div id="class3MenuMainContent"><script>_sessionTmpToken = "\\x37";</script>`)
      if (waiting.has(sid)) return res.end(LIBRARY + (s.extra || '<span id="login_warn_span">Warning! Another user is configuring the device!</span><input type="radio" name="preempt_sessid">'))
      tokens.set(sid, String(++count))
      return res.end(`<title>&#90;&#88;&#72;&#78;&#32;&#72;&#49;&#54;&#56;&#78;&#32;&#86;&#51;&#46;&#49;</title><i>ZTE</i>${LIBRARY}<script>var login_err_msg = "${message}"; var DiaplayLockTime = "0"; var _sessionTmpToken = "\\x39"; ${s.old ? '' : `LoginFormObj.addParameter("_sessionTOKEN", "${count}");`}</script><input id="Frm_Username">`)
    }
    if (s.leaves && url.pathname.endsWith('logintoken_lua.lua')) return void (s.away = true, s.leaves = false, req.socket.destroy())
    if (url.pathname.endsWith('logintoken_lua.lua')) return res.end('<ajax_response_xml_root>21976442</ajax_response_xml_root>')
    if (url.pathname === '/getpage.lua') {
      const name = url.searchParams.get('nextpage')!.replace(/_t\.lp$/, '')
      if (!PAGES[name]) return res.writeHead(404).end(TIMEOUT)
      if (!mine || name === s.lacks) return res.end('<script type="text/javascript">\nwindow.location.href = "/";\n</script>')
      page = name
      if (name === 'ManagDiag_StatusManag') return res.end(LIBRARY) // nothing to change on it, so no token
      return res.end(`${LIBRARY}<script>_sessionTmpToken = "\\x34\\x32";</script>`)
    }
    const data = PAGES[page]?.[url.pathname.match(/^\/common_page\/(\w+)_lua\.lua$/)?.[1] ?? '']
    if (mine && data) return res.end(data)
    res.writeHead(url.pathname.startsWith('/common_page/') ? 200 : 404).end(TIMEOUT)
  })
  return { s, server }
}
