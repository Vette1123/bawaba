import { useMutation } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Check, Copy, RefreshCw } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { cn } from 'cn'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { remedy, type ApiError } from '@/lib/api'
import { useI18n, type I18n } from '@/lib/i18n'
import { inArabic } from '@/lib/said'
import type { Params } from '@/lib/say'
import { AWAY } from '@/lib/pwa'

export const errorText = (e: unknown, { t, has, lang }: Pick<I18n, 't' | 'has' | 'lang'>) => {
  const { code, message, detail } = e as ApiError
  if (code === 'app_down') return t(AWAY ? 'app.unreachable' : 'app.offline')
  const why = `error.${code}.${detail?.why}`, key = `error.${code}`
  return has(why) ? t(why, detail as Params) : has(key) ? t(key, detail as Params) : lang === 'ar' ? inArabic(code, message) : message
}

const LOST = { session_busy: 'home.router_busy', unsure: 'connect.unsure', bad_credentials: 'home.router_signin', expired: 'home.router_signin', locked: 'home.router_signin' } as const
/** What the lost contact really means: someone else's turn, a sign-in that ended, or a router that is not there. */
export const contact = (e: { code: string }) => LOST[e.code as keyof typeof LOST] ?? 'home.router_error'

/** Runs one change, tells the user how it went, and keeps the button busy meanwhile. */
export function useAct<A = void, R = unknown>(fn: (a: A) => Promise<R>, done?: string | ((a: A, r: R) => string | undefined)) {
  const i = useI18n()
  return useMutation<R, Error, A>({
    mutationFn: fn,
    onSuccess: (r, a) => { const m = typeof done === 'function' ? done(a, r) : done; if (m) toast.success(m) },
    // A refusal explains itself in a sentence or three, so it stays long enough to read.
    onError: (e) => { const m = errorText(e, i); const clear = remedy((e as ApiError).code); toast.error(m, { duration: Math.max(4000, m.length * 70), ...(clear ? { action: { label: i.t('app.allow'), onClick: () => void clear() } } : {}) }) },
  })
}

/** A quiet button has no edge of its own, so its words line up with the column instead of its padding. */
const ACTIONS = 'flex flex-wrap items-center gap-2 [&>[data-variant=ghost]:only-child]:-mx-2.5 [&>[data-variant=ghost]:last-child]:-me-2.5'

/** Something that waits for the owner: what it is, why, and the button for it. */
export function Notice({ title, children, action, className }: { title?: string; children: ReactNode; action: ReactNode; className?: string }) {
  return (
    <div role="status" className={cn('flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-lg border border-brass/50 bg-brass-soft px-4 py-3', className)}>
      <div className="min-w-0 max-w-[62ch] flex-1 basis-56">{title && <p className="font-medium">{title}</p>}<div className={cn('[overflow-wrap:anywhere]', title && 'mt-0.5 text-sm text-muted-foreground')}>{children}</div></div>
      {action}
    </div>
  )
}

export function Page({ title, intro, actions, children }: { title: string; intro?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-8">
      <div>
        <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 pb-5">
          <div className="min-w-0 max-w-[62ch]">
            <h1>{title}</h1>
            {intro && <p className="mt-1.5 text-muted-foreground">{intro}</p>}
          </div>
          {actions && <div className={ACTIONS}>{actions}</div>}
        </header>
        <div className="inlay" />
      </div>
      {children}
    </div>
  )
}

export function Section({ title, hint, actions, children, className }: { title: string; hint?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('flex min-w-0 flex-col gap-3', className)}>
      <div>
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h2 className="min-w-0">{title}</h2>
          {actions && <div className={ACTIONS}>{actions}</div>}
        </div>
        {hint && <p className="mt-1 max-w-[62ch] text-sm text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  )
}

/** A ledger: name on one side, reading on the other. Empty readings are left out. */
export function Facts({ rows, className }: { rows: [label: string, value: ReactNode, tone?: 'good' | 'warn' | 'bad'][]; className?: string }) {
  return (
    <dl className={cn('divide-y', className)}>
      {rows.filter(([, v]) => v || v === 0).map(([label, value, tone]) => (
        <div key={label} className="flex items-baseline justify-between gap-6 py-2.5">
          <dt className="shrink-0 text-muted-foreground">{label}</dt>
          <dd className={cn('min-w-0 text-end font-medium break-words', tone === 'good' && 'text-good', tone === 'warn' && 'text-warn', tone === 'bad' && 'text-bad')}>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

export function Confirm({ title, body, action, destructive, onConfirm, children, open, onOpenChange }: {
  title: string; body: ReactNode; action: string; destructive?: boolean; onConfirm: () => void; children?: ReactNode; open?: boolean; onOpenChange?: (o: boolean) => void
}) {
  const { t } = useI18n()
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      {children && <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{body}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
          <AlertDialogAction variant={destructive ? 'destructive' : 'default'} onClick={onConfirm}>{action}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function CopyButton({ text, label, variant = 'outline', className }: { text: string | (() => string | Promise<string>); label?: string; variant?: 'outline' | 'ghost' | 'secondary' | 'default'; className?: string }) {
  const { t } = useI18n()
  const [done, setDone] = useState(false)
  const act = useAct(async () => {
    await navigator.clipboard.writeText(typeof text === 'string' ? text : await text())
    setDone(true)
    setTimeout(() => setDone(false), 1600)
  })
  return (
    <Button type="button" variant={variant} size={label ? 'default' : 'icon-sm'} aria-label={label ? undefined : t('copy')} disabled={act.isPending} onClick={() => act.mutate()} className={className}>
      {done ? <Check /> : <Copy />}
      {label && (done ? t('copied') : label)}
    </Button>
  )
}

export function Failure({ error, retry }: { error: unknown; retry?: () => void }) {
  const i = useI18n()
  const clear = remedy((error as ApiError).code)
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/8 px-4 py-3">
      <p className="max-w-[62ch]">{errorText(error, i)}</p>
      {clear && <Button size="sm" onClick={() => void clear().then(retry)}>{i.t('app.allow')}</Button>}
      {retry && <Button variant="outline" size="sm" onClick={retry}><RefreshCw />{i.t('retry')}</Button>}
    </div>
  )
}

export function Loading({ rows = 3 }: { rows?: number }) {
  const { t } = useI18n()
  return (
    <div className="flex flex-col gap-3" role="status" aria-label={t('loading')}>
      {Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-11" />)}
    </div>
  )
}

export const signalLevel = (rssi: number) => (rssi >= -60 ? 'excellent' : rssi >= -72 ? 'good' : 'weak')

export function SignalBars({ rssi }: { rssi: number }) {
  const { t } = useI18n()
  const level = signalLevel(rssi)
  const on = rssi >= -55 ? 4 : rssi >= -65 ? 3 : rssi >= -75 ? 2 : 1
  return (
    <span className="inline-flex items-center gap-2">
      <span className="flex h-3.5 items-end gap-0.5" role="img" aria-label={t(`wifi.q.${level}`)}>
        {[5, 8, 11, 14].map((h, i) => (
          <span key={h} style={{ height: h }} className={cn('w-[3px]', i < on ? (level === 'weak' ? 'bg-warn' : 'bg-good') : 'bg-input')} />
        ))}
      </span>
      <span className="ltr text-muted-foreground">{rssi} dBm</span>
    </span>
  )
}

export function Legend({ items, className }: { items: [mark: string, label: string][]; className?: string }) {
  return <p className={cn('flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted-foreground', className)}>{items.map(([mark, label]) => <span key={label} className="flex items-center gap-2"><span className={cn('size-3', mark)} aria-hidden />{label}</span>)}</p>
}

/** Download and upload side by side. Icons, because the typeface has no arrows. */
export function Rates({ down, up }: { down: string; up: string }) {
  const { t } = useI18n()
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-x-3">
      <span className="inline-flex items-center gap-1"><ArrowDown className="size-3.5 text-brass" aria-label={t('download')} />{down}</span>
      <span className="inline-flex items-center gap-1"><ArrowUp className="size-3.5 text-jade" aria-label={t('upload')} />{up}</span>
    </span>
  )
}
