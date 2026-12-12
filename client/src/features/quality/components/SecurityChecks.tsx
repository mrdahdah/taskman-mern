import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Spinner } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { API_URL } from '@/config';
import { runSecurityChecks, type CheckResult } from '../lib/securityChecks';
import type { LiveStatus } from '../lib/types';
import { useQualityT } from '../lib/useQualityT';
import CardHeader from './CardHeader';
import { TableFrame, Td, Th } from './Table';
import VerdictBadge from './VerdictBadge';

/** Safe probes sent from the visitor's browser to the live API, with the configured lockout and rate limits. */
const SecurityChecks = ({ status }: { status: LiveStatus | null }) => {
  const t = useQualityT();
  const [results, setResults] = useState<CheckResult[] | null>(null);
  const [running, setRunning] = useState(false);

  const run = async () => {
    setRunning(true);
    try {
      setResults(await runSecurityChecks(API_URL, status));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div>
      <CardHeader
        id="sec-title"
        level={3}
        title={t('sec.title')}
        description={t('sec.intro')}
        action={
          <Button onClick={() => { void run(); }} disabled={running}>
            {running ? <Spinner /> : <ShieldCheck className="size-4" aria-hidden />}
            {running ? t('sec.running') : t('sec.run')}
          </Button>
        }
      />

      <div aria-live="polite">
        {results ? (
          <TableFrame label={t('sec.caption')}>
            <thead>
              <tr>
                <Th>{t('sec.columns.request')}</Th>
                <Th>{t('sec.columns.expected')}</Th>
                <Th>{t('sec.columns.actual')}</Th>
                <Th>{t('sec.columns.result')}</Th>
              </tr>
            </thead>
            <tbody>
              {results.map(result => (
                <tr key={result.id}>
                  <Td header>
                    <span className="block">{t(`sec.check.${result.id}`)}</span>
                    <code className="text-xs font-normal text-slate-600 [direction:ltr]">{result.request}</code>
                  </Td>
                  <Td><span className="[direction:ltr]">{result.expected}</span></Td>
                  <Td><span className="break-words [direction:ltr]">{result.actual}</span></Td>
                  <Td><VerdictBadge verdict={result.verdict} /></Td>
                </tr>
              ))}
            </tbody>
          </TableFrame>
        ) : (
          <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-600">{t('sec.idle')}</p>
        )}
      </div>

      {status && (
        <ul className="mt-4 list-disc space-y-1 ps-5 text-sm text-slate-700">
          <li>{t('sec.lockout', { max: status.security.loginLockout.maxFailures, minutes: status.security.loginLockout.windowMinutes })}</li>
          <li>
            {t('sec.rateLimits', {
              minutes: status.security.rateLimits.windowMinutes,
              api: status.security.rateLimits.api,
              auth: status.security.rateLimits.auth,
              sensitive: status.security.rateLimits.sensitive,
            })}
          </li>
        </ul>
      )}
    </div>
  );
};

export default SecurityChecks;
