import { useQualityT } from '../lib/useQualityT';
import { CheckCircle2, CircleDashed, CircleHelp, XCircle } from 'lucide-react';
import { Tag } from '@/components/ds';
import type { Verdict } from '../lib/types';

const META = {
  pass: { tone: 'success', Icon: CheckCircle2 },
  partial: { tone: 'warning', Icon: CircleDashed },
  fail: { tone: 'danger', Icon: XCircle },
  notMeasured: { tone: 'neutral', Icon: CircleHelp },
} as const;

/** Verdict as text plus icon, so colour is never the only signal. */
const VerdictBadge = ({ verdict }: { verdict: Verdict }) => {
  const t = useQualityT();
  const { tone, Icon } = META[verdict];
  return (
    <Tag tone={tone}>
      <Icon className="size-3.5" aria-hidden />
      {t(`verdict.${verdict}`)}
    </Tag>
  );
};

export default VerdictBadge;
