import { QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from 'next-themes'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Toaster } from '@/components/ui/sonner'
import { App } from './app.tsx'
import './index.css'
import { APP, DEMO, push, queryClient } from './lib/api.ts'
import { I18nProvider } from './lib/i18n.tsx'
import { startPwa } from './lib/pwa.ts'
import { inApp } from './lib/say.ts'

// Before the first paint, so a dark theme never flashes light. An inline script would break the page's security policy.
const theme = new URLSearchParams(location.search).get('theme') ?? localStorage.getItem('theme') ?? 'system'
document.documentElement.classList.add(theme === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : theme)

if (APP) {
  inApp()
  if (DEMO) void import('./lib/demo.ts').then((d) => d.demoPhone(push))
  else void import('./lib/phone.ts').then((p) => p.start())
} else startPwa()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider attribute="class" defaultTheme={theme} enableSystem disableTransitionOnChange scriptProps={{ type: 'application/json' }}>
      <I18nProvider>
        <QueryClientProvider client={queryClient}>
          <TooltipProvider delayDuration={300}>
            <App />
            <Toaster position="bottom-center" mobileOffset={{ bottom: 'calc(env(safe-area-inset-bottom) + 5rem)' }} />
          </TooltipProvider>
        </QueryClientProvider>
      </I18nProvider>
    </ThemeProvider>
  </StrictMode>,
)
