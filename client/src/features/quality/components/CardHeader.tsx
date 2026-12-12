import type { ReactNode } from 'react';

interface CardHeaderProps { id: string; title: string; description: string; count?: number; action?: ReactNode; level?: 2 | 3 }

/** Section heading: title, one-line explanation, optional action (stacks on narrow screens). */
const CardHeader = ({ id, title, description, count, action, level = 2 }: CardHeaderProps) => {
  const Heading = `h${level}` as 'h2' | 'h3';
  return (
    <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <Heading id={id} className={`flex items-center gap-2 font-semibold tracking-tight text-slate-900 ${level === 2 ? 'text-xl' : 'text-base'}`}>
          {title}
          {count !== undefined && (
            <span className="rounded-md border border-slate-200 bg-slate-50 px-1.5 text-xs font-medium tabular-nums text-slate-600">{count}</span>
          )}
        </Heading>
        <p className="mt-1 max-w-3xl text-sm text-slate-600">{description}</p>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
};

export default CardHeader;
