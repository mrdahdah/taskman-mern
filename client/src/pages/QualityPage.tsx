import { useMemo } from 'react';
import { API_URL } from '@/config';
import Defects from '@/features/quality/components/Defects';
import Hero from '@/features/quality/components/Hero';
import LiveSection from '@/features/quality/components/LiveSection';
import Practices from '@/features/quality/components/Practices';
import SectionNav from '@/features/quality/components/SectionNav';
import SecuritySection from '@/features/quality/components/SecuritySection';
import SummaryBand from '@/features/quality/components/SummaryBand';
import TestsSection from '@/features/quality/components/TestsSection';
import VerdictGrid from '@/features/quality/components/VerdictGrid';
import { useLiveStatus } from '@/features/quality/hooks/useLiveStatus';
import { evidence } from '@/features/quality/lib/evidence';
import { useQualityT } from '@/features/quality/lib/useQualityT';
import { deriveCharacteristics } from '@/features/quality/lib/verdict';

/** Public quality report: live API measurements plus the generated evidence file, rendered outside the auth guard. */
const QualityPage = () => {
  const t = useQualityT();
  const live = useLiveStatus(API_URL);
  const results = useMemo(() => deriveCharacteristics(evidence, live.status), [live.status]);

  return (
    <div className="min-h-screen bg-background" lang="en" dir="ltr">
      <a
        href="#verdicts"
        className="sr-only focus:not-sr-only focus:absolute focus:start-2 focus:top-2 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2"
      >
        {t('skip')}
      </a>
      <div className="mx-auto max-w-6xl px-4 pt-6 sm:px-6 lg:pt-8">
        <Hero />
      </div>
      <div className="mt-4">
        <SectionNav />
      </div>
      <main className="mx-auto max-w-6xl space-y-12 px-4 py-8 sm:px-6 lg:py-10">
        <SummaryBand results={results} evidence={evidence} />
        <VerdictGrid results={results} />
        <LiveSection live={live} />
        <SecuritySection evidence={evidence} status={live.status} />
        <TestsSection evidence={evidence} />
        <Practices />
        <Defects />
      </main>
    </div>
  );
};

export default QualityPage;
