import { CheckCircle2, CircleDashed, CircleHelp, XCircle } from 'lucide-react';
import type { Verdict } from '../lib/types';

/** Colour classes and icon per verdict. Used with a text label, so colour is never the only signal. */
export const VERDICT_TONE: Record<Verdict, { box: string; text: string; bar: string; Icon: typeof CheckCircle2 }> = {
  pass: { box: 'border-success-border bg-success-bg', text: 'text-success-fg', bar: 'bg-success-solid', Icon: CheckCircle2 },
  partial: { box: 'border-warning-border bg-warning-bg', text: 'text-warning-fg', bar: 'bg-warning-solid', Icon: CircleDashed },
  fail: { box: 'border-danger-border bg-danger-bg', text: 'text-danger-fg', bar: 'bg-danger-solid', Icon: XCircle },
  notMeasured: { box: 'border-slate-200 bg-slate-50', text: 'text-slate-600', bar: 'bg-slate-400', Icon: CircleHelp },
};
