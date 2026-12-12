import { createRoot } from 'react-dom/client'
// Self-hosted fonts (no third-party request, nothing to pin with SRI); Arabic files load only for Arabic text
import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import '@fontsource/inter/600.css'
import '@fontsource/inter/700.css'
import '@fontsource/noto-sans-arabic/400.css'
import '@fontsource/noto-sans-arabic/500.css'
import '@fontsource/noto-sans-arabic/600.css'
import '@fontsource/noto-sans-arabic/700.css'
import './index.css'
import './i18n'
import App from './App.tsx'
import { initTheme } from './lib/theme'
import { initSentry } from './lib/observability/sentry'

// Apply the saved light/dark/system preference before the first render (no inline script: the CSP forbids it)
initTheme()

// Error tracking loads after the first paint and only when a DSN was configured at build time
window.addEventListener('load', initSentry, { once: true })

createRoot(document.getElementById('root')!).render(
  <App />,
)
