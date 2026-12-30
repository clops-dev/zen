import type { ReactNode } from 'react';

export const PageTitle = ({ title, children }: { title: string; children?: ReactNode }) => (
  <header className="mb-8">
    <h1 className="text-3xl sm:text-4xl leading-tight">{title}</h1>
    {children && <p className="mt-2 text-fg-muted max-w-[62ch]">{children}</p>}
  </header>
);

export const Section = ({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) => (
  <section className="border-t border-line pt-6 mt-10">
    <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
      <h2 className="text-xl">{title}</h2>
      {aside}
    </div>
    {children}
  </section>
);

export const Alert = ({ children }: { children: ReactNode }) => (
  <div role="alert" className="mb-6 px-4 py-3 rounded-lg border border-brand text-brand-text">{children}</div>
);

type Tone = 'ok' | 'warn' | 'bad' | 'none';
const TONES: Record<Tone, string> = { ok: 'text-ok', warn: 'text-warn', bad: 'text-brand-text', none: 'text-fg-muted' };

export const Status = ({ tone, children }: { tone: Tone; children: ReactNode }) => (
  <span className={`font-medium ${TONES[tone]}`}>{children}</span>
);
