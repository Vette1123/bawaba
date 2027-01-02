import { CircleAlert, CircleCheck, Lightbulb, LoaderCircle, TriangleAlert } from 'lucide-react'
import { cn } from 'cn'
import { Confirm, useAct } from './bits.tsx'
import { Button } from '@/components/ui/button'
import { post, refresh, type Finding } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import type { Key } from '@/lib/dict'
import { href, type Page } from '@/lib/route'

const ICON = { urgent: TriangleAlert, fix: CircleAlert, tip: Lightbulb, good: CircleCheck }
const TONE = { urgent: 'text-bad', fix: 'text-warn', tip: 'text-jade', good: 'text-good' }
/** Where the owner fixes what the assistant can't change by itself. */
const PLACE: Record<string, Page> = {
  dns_faster: 'dns', dns_goal: 'dns', dns_failing: 'dns', wifi_channel: 'wifi', wps_on: 'wifi', wifi_open: 'wifi', wifi_old_security: 'wifi', wifi_weak_password: 'wifi', signal_weak: 'wifi',
  bufferbloat: 'devices', new_devices: 'devices', outages: 'tools', speed_low: 'tools', check_line: 'tools', check_offline: 'tools', mtu_low: 'router', restart_due: 'router', firewall_off: 'router', upnp_on: 'router', remote_access_on: 'router',
}

export const useFindingText = () => {
  const { t, has } = useI18n()
  return (id: string, raw: Record<string, string | number | boolean | null>) => {
    const data = { ...raw, ...(raw.to === 'Router automatic' ? { to: t('dns.router') } : {}) }
    return { title: has(`f.${id}`) ? t(`f.${id}` as Key, data) : id, body: has(`f.${id}.body`) ? t(`f.${id}.body` as Key, data) : '' }
  }
}

export function FindingRow({ finding: f, compact }: { finding: Finding; compact?: boolean }) {
  const { t } = useI18n()
  const { title, body } = useFindingText()(f.id, f.data)
  const Icon = ICON[f.level]
  const apply = useAct(() => post<{ result: string }>('/assistant/apply', { key: f.key }).finally(() => void refresh('/assistant', 'call:')), (_, r) => t(r.result === 'applied' ? 'as.done' : 'as.rolledback'))
  const dismiss = useAct(async () => { await post('/assistant/dismiss', { key: f.key }); await refresh('/assistant') })
  const page = PLACE[f.id]
  const offline = f.action?.impact === 'offline'
  const fix = <Button disabled={apply.isPending} onClick={offline ? undefined : () => apply.mutate()}>{apply.isPending && <LoaderCircle className="animate-spin" />}{t(apply.isPending ? 'as.applying' : 'as.apply')}</Button>
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-3 py-4 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
      <Icon className={cn('mt-0.5 size-5 shrink-0', TONE[f.level])} aria-hidden />
      <div className="min-w-0">
        <h3 className="break-words">{title}</h3>
        <p className="mt-0.5 max-w-[62ch] text-muted-foreground">{body}</p>
        {f.action && f.action.impact !== 'none' && <p className="mt-1 text-sm text-warn">{t(`as.impact.${f.action.impact}`)}</p>}
      </div>
      {f.level !== 'good' && (
        <div className="col-start-2 flex flex-wrap items-center gap-1.5 self-start sm:col-start-auto">
          {f.action
            ? offline ? <Confirm destructive title={title} body={t('as.impact.offline')} action={t('as.apply')} onConfirm={() => apply.mutate()}>{fix}</Confirm> : fix
            : page && <Button variant="secondary" asChild><a href={href(page)}>{t('as.open', { page: t(`nav.${page}`) })}</a></Button>}
          {!compact && f.level !== 'urgent' && <Button variant="ghost" className="text-muted-foreground" disabled={dismiss.isPending || apply.isPending} onClick={() => dismiss.mutate()}>{t('as.dismiss')}</Button>}
        </div>
      )}
    </li>
  )
}
