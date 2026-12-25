import { ChevronDown } from 'lucide-react'
import { Page } from '@/components/bits'
import { useI18n } from '@/lib/i18n'

const TOPICS = ['slow', 'dns', 'place', 'back', 'busy', 'ai', 'away'] as const

export function Guide() {
  const { t } = useI18n()
  return (
    <Page title={t('nav.guide')}>
      <div className="max-w-3xl divide-y border-y">
        {TOPICS.map((k) => (
          <details key={k} className="group py-4" open={k === 'slow'}>
            <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-sm font-medium [&::-webkit-details-marker]:hidden">{t(`guide.${k}.q`)}<ChevronDown className="size-4 shrink-0 text-brass transition-transform duration-150 group-open:rotate-180" /></summary>
            <p className="mt-2 max-w-[65ch] text-muted-foreground">{t(`guide.${k}.a`)}</p>
            {k === 'away' && <pre dir="ltr" className="mt-3 overflow-x-auto rounded-md border bg-card p-3 font-mono text-xs leading-relaxed">{'BAWABA_HOST=my-mac.my-tailnet.ts.net pnpm start\ntailscale serve 4455'}</pre>}
          </details>
        ))}
      </div>
    </Page>
  )
}
