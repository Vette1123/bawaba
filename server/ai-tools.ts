import * as z from 'zod/v4'

/** The tools an AI app gets. `read` changes nothing; `full` needs "Look and change" in Bawaba's settings. */
export interface AiTool { name: string; title: string; description: string; access: 'read' | 'full'; destructive?: boolean; input: z.ZodObject }
const mac = z.string().describe('Device MAC address, from list_devices')
const none = z.object({})

export const AI_TOOLS = [
  { name: 'network_status', title: 'Network status', access: 'read', input: none, description: 'Start here. Router model and load, line sync speed and noise margin, WAN state, live speed, devices online, outages and typical response over the last 24 hours, and what this router supports.' },
  { name: 'list_devices', title: 'List devices', access: 'read', input: none, description: 'Every known device: name, IP, MAC, band, signal, time connected, speed limit and whether its internet is blocked and why.' },
  { name: 'run_checkup', title: 'Run a full checkup', access: 'read', input: none, description: 'Takes about 30 seconds. Measures the line, scans nearby Wi-Fi, reads settings and races DNS servers, then returns findings ranked by urgency. A finding with canApply can be fixed with apply_recommendation using its key. Changes nothing by itself.' },
  { name: 'diagnose', title: 'Run one network test', access: 'read', input: z.object({
    test: z.enum(['where_is_the_problem', 'ping', 'traceroute', 'dns_lookup', 'dns_benchmark', 'wifi_signal', 'wifi_scan', 'largest_packet', 'public_ip', 'speed']).describe('speed uses up to 75 MB of a metered plan, so ask first'),
    host: z.string().optional().describe('Site or IP for ping, traceroute and dns_lookup'),
  }), description: 'One measurement from this Mac: where_is_the_problem compares the way to the router with the way to the internet and says if Wi-Fi or the line is slow.' },
  { name: 'get_settings', title: 'Read router settings', access: 'read', input: z.object({ what: z.enum(['wifi', 'lan', 'toggles', 'forwards', 'blockedSites']) }), description: 'Current router settings. lan holds DHCP and DNS, toggles holds UPnP, remote access and similar, forwards holds open ports. Passwords are hidden.' },
  { name: 'get_history', title: 'Read history', access: 'read', input: z.object({ what: z.enum(['events', 'line_quality', 'speed_tests', 'changes', 'usage']), days: z.number().int().min(1).max(60).default(1) }), description: 'events: joins, blocks, outages and changes. line_quality: response time and loss through the day with every outage. changes: what the assistant changed and whether it can be undone.' },
  { name: 'apply_recommendation', title: 'Apply a recommendation', access: 'full', input: z.object({ key: z.string().describe('key of a finding from the latest run_checkup') }), description: 'The safest way to change something: applies one checkup finding, measures again, and undoes it if things got worse. Tell the user first when impact is wifi or offline.' },
  { name: 'undo_change', title: 'Undo a change', access: 'full', input: z.object({ id: z.number().int().describe('id from get_history changes') }), description: 'Puts back what one applied recommendation changed.' },
  { name: 'set_dns', title: 'Set DNS', access: 'full', input: z.object({ servers: z.array(z.string()).max(2).describe('One or two DNS server IPs. Empty goes back to automatic.') }), description: 'DNS the router hands to every device. Test it first with diagnose dns_benchmark. Refused if the server does not answer.' },
  { name: 'set_wifi', title: 'Change Wi-Fi', access: 'full', destructive: true, input: z.object({ id: z.string().describe('Network id from get_settings wifi'), channel: z.number().int().optional(), width: z.string().optional(), enabled: z.boolean().optional(), hidden: z.boolean().optional(), wps: z.boolean().optional(), powerPct: z.number().int().optional(), ssid: z.string().optional() }), description: 'Changes one Wi-Fi network. Everyone on it disconnects for a few seconds, so ask the user first. Wi-Fi passwords can only be changed by the user in Bawaba.' },
  { name: 'set_device_internet', title: 'Block, pause or allow a device', access: 'full', input: z.object({ mac, state: z.enum(['allow', 'block', 'pause']), minutes: z.number().int().min(1).max(1440).optional().describe('For pause; internet returns by itself') }), description: 'Turns internet on or off for one device. The Mac running Bawaba can never be blocked.' },
  { name: 'set_device_limit', title: 'Limit a device', access: 'full', input: z.object({ mac, downMbps: z.number().min(0).max(1000).describe('0 removes the limit') }), description: 'Caps the download speed of one device.' },
  { name: 'change_setting', title: 'Change another router setting', access: 'full', destructive: true, input: z.object({
    method: z.enum(['setToggle', 'setSiteBlocked', 'addForward', 'removeForward', 'reconnect']),
    args: z.record(z.string(), z.unknown()).describe('setToggle {id, value}; setSiteBlocked {site, blocked}; addForward {name, protocol: TCP|UDP|TCP/UDP, externalStart, internalIp, internalPort}; removeForward {id}; reconnect {}'),
  }), description: 'Router switches, blocked sites, open ports, or reconnecting the line. Opening ports or turning on remote access weakens security: ask the user first.' },
  { name: 'restart_router', title: 'Restart the router', access: 'full', destructive: true, input: z.object({ confirmed_by_user: z.literal(true).describe('Only after the user agreed: everyone is offline for about 3 minutes') }), description: 'Restarts the router. Try the other tools first.' },
  { name: 'read_router_page', title: 'Read a page of the router itself', access: 'full', input: z.object({ path: z.string().describe('Path on the router, such as html/bbsp/waninfo/waninfo_tedata.asp') }), description: 'Raw text of one of the router’s own pages, for debugging what Bawaba does not cover. Read only. Secrets are masked, and pages with unnamed fields are masked heavily.' },
] as const satisfies AiTool[]
export type AiToolName = (typeof AI_TOOLS)[number]['name']
