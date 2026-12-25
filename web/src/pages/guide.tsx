import { ChevronDown } from 'lucide-react'
import { Page } from '@/components/bits'
import { Button } from '@/components/ui/button'
import { APP } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { href } from '@/lib/route'

// The app has no Claude connection of its own, and is already on the phone.
const TOPICS = (['slow', 'dns', 'place', 'back', 'busy', 'ai', 'phone', 'away'] as const).filter((k) => !APP || !['ai', 'phone'].includes(k))

export function Guide() {
  const { t } = useI18n()
  return (
    <Page title={t('nav.guide')}>
      <div className="max-w-3xl divide-y border-y">
        {TOPICS.map((k) => (
          <details key={k} className="group py-4" open={k === 'slow'}>
            <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-sm font-medium [&::-webkit-details-marker]:hidden">{t(`guide.${k}.q`)}<ChevronDown className="size-4 shrink-0 text-brass transition-transform duration-150 group-open:rotate-180" /></summary>
            <p className="mt-2 max-w-[65ch] text-muted-foreground">{t(`guide.${k}.a`)}</p>
            {k === 'phone' && <Button variant="secondary" className="mt-3" asChild><a href={href('settings')}>{t('nav.settings')}</a></Button>}
          </details>
        ))}
      </div>
    </Page>
  )
}
