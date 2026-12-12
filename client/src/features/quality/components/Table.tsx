import type { ReactNode } from 'react';

/** Horizontally scrollable, keyboard focusable table frame (narrow screens, RTL safe). */
export const TableFrame = ({ label, children }: { label: string; children: ReactNode }) => (
  // A labelled <section> is a native region landmark; tabIndex lets keyboard users scroll it on narrow screens
  <section
    aria-label={label}
    tabIndex={0} /* NOSONAR S6845 focusable scroll region, WCAG 2.1.1 */
    className="overflow-x-auto rounded-lg border border-slate-200 focus-visible:outline-2 focus-visible:outline-primary"
  >
    <table className="w-full min-w-[36rem] border-collapse text-start text-sm">
      <caption className="sr-only">{label}</caption>
      {children}
    </table>
  </section>
);

export const Th = ({ children, numeric }: { children: ReactNode; numeric?: boolean }) => (
  <th scope="col" className={`bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 ${numeric ? 'text-end' : 'text-start'}`}>
    {children}
  </th>
);

export const Td = ({ children, numeric, header }: { children: ReactNode; numeric?: boolean; header?: boolean }) => {
  const className = `border-t border-slate-100 px-3 py-3 align-top text-slate-700 ${numeric ? 'text-end tabular-nums' : 'text-start'}`;
  return header
    ? <th scope="row" className={`${className} font-medium text-slate-900`}>{children}</th>
    : <td className={className}>{children}</td>;
};
