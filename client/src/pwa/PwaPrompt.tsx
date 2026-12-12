import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { Banner } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { shouldAutoUpdate } from './autoUpdate';

const OFFLINE_READY_HIDE_MS = 4000;

/** Service worker lifecycle: an info Banner when an update is available, a small toast when ready offline. */
export default function PwaPrompt() {
  const { t } = useTranslation('nav');
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW();

  // Public read-only pages take a new version at once; inside the app the banner asks first (unsaved work)
  useEffect(() => {
    if (needRefresh && shouldAutoUpdate(window.location.pathname)) void updateServiceWorker(true);
  }, [needRefresh, updateServiceWorker]);

  useEffect(() => {
    if (!offlineReady) return;
    const timer = window.setTimeout(() => setOfflineReady(false), OFFLINE_READY_HIDE_MS);
    return () => window.clearTimeout(timer);
  }, [offlineReady, setOfflineReady]);

  if (needRefresh) {
    return (
      <Banner
        tone="info"
        rounded={false}
        title={t('pwa.updateTitle')}
        action={<Button size="sm" onClick={() => void updateServiceWorker(true)}>{t('pwa.reload')}</Button>}
        onDismiss={() => setNeedRefresh(false)}
        dismissLabel={t('pwa.later')}
        className="pointer-events-auto pt-[max(0.625rem,env(safe-area-inset-top))]"
      >
        {t('pwa.updateDescription')}
      </Banner>
    );
  }

  if (!offlineReady) return null;

  return (
    <div className="pointer-events-none fixed inset-x-4 bottom-4 z-50 pb-[env(safe-area-inset-bottom)] sm:start-auto sm:end-4 sm:w-96">
      <div
        role="status"
        className="pointer-events-auto rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700 shadow-lg"
      >
        <p className="font-medium text-slate-900">{t('pwa.offlineReady')}</p>
      </div>
    </div>
  );
}
