import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Logo, ThemeButton } from '@/components/ui/logo';
import { Code } from '@/components/ui/copy-button';
import { useAuth } from '@/hooks/useAuth';
import { CLI, EXTENSION, type Step } from '@/lib/steps';
import { FILES, NAME, OPEN_IN_VSCODE, PAGES } from '@/lib/brand';

interface Pricing {
  packages: { dt: number; usd: number }[];
  dt_per_usd: number;
}

const WAY = [
  { title: 'Ask', text: 'Describe the change in plain words. Point to a file with @, or select code and right-click it.' },
  { title: 'Check', text: 'See every edited line. Choose “Review first” and it asks before it edits a file or runs a command.' },
  { title: 'Keep or undo', text: 'Keep the change, or undo it with one click, for one file or for all of them.' },
];

const FACTS = [
  { title: 'Free trial', text: 'Create an account, confirm your email and try it. No card.' },
  { title: 'Prepaid, no subscription', text: 'Buy a pack when you need one. An answer uses credits according to its size.' },
  { title: 'One account, two tools', text: 'The extension and the command line share your sign-in and your balance.' },
  { title: 'No model to choose', text: 'The service picks an AI model for each request.' },
  { title: 'Several tasks at once', text: 'The Agent Manager runs each task in its own copy of your project.' },
  { title: 'You control your devices', text: 'Each one gets its own key. Remove it from your account at any time.' },
];

/** The three red squares of the logo, going down behind the editor. */
const Stairs = () => (
  <div aria-hidden="true" className="absolute right-0 top-0 lg:top-[calc(var(--s)*-2.45)]">
    {[0, 1, 2].map((i) => (
      <div key={i} className="absolute size-[var(--s)] bg-brand" style={{ right: `calc(var(--s) * ${2 - i})`, top: `calc(var(--s) * ${i})` }} />
    ))}
  </div>
);

const Steps = ({ title, intro, items, page }: { title: string; intro: string; items: Step[]; page: string }) => (
  <div className="min-w-0">
    <h3 className="text-2xl">{title}</h3>
    <p className="mt-1 text-white/65">{intro}</p>
    <ol className="mt-6 space-y-6">
      {items.map((step) => (
        <li key={step.title} className="border-t border-white/15 pt-4">
          <strong className="font-semibold">{step.title}</strong>
          <p className="text-white/65">{step.text}</p>
          {step.code && <div className="mt-3 rounded-lg ring-1 ring-white/15"><Code text={step.code} /></div>}
        </li>
      ))}
    </ol>
    <a href={page} className="inline-block mt-6 underline underline-offset-4 hover:decoration-2">Full instructions</a>
  </div>
);

export const LandingPage = () => {
  const { user } = useAuth();
  const [pricing, setPricing] = useState<Pricing | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    fetch('/public-api/credit-packages')
      .then((res) => (res.ok ? (res.json() as Promise<Pricing>) : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then(setPricing)
      .catch(() => setFailed(true));
  }, []);

  const start = (className: string, label = 'Start free') =>
    user ? <Link to="/app/dashboard" className={className}>My account</Link> : <a href="/signup" className={className}>{label}</a>;

  return (
    <>
      <header className="band sticky top-0 z-40 bg-bg border-b border-line">
        <div className="flex items-center gap-7 h-[68px]">
          <Link to="/" aria-label={`${NAME}, start page`}><Logo /></Link>
          <nav aria-label="Site" className="hidden md:flex gap-6 text-fg-muted font-medium">
            <a href="#extension" className="hover:text-fg">VS Code extension</a>
            <a href="#install" className="hover:text-fg">Install</a>
            <a href="#pricing" className="hover:text-fg">Pricing</a>
            <a href={PAGES.docs} className="hover:text-fg">Docs</a>
          </nav>
          <div className="ml-auto flex items-center gap-1 sm:gap-3">
            <ThemeButton />
            {!user && <Link to="/login" className="hidden sm:block font-medium px-2 py-2 hover:underline underline-offset-4">Sign in</Link>}
            {start('btn-main !px-4')}
          </div>
        </div>
      </header>

      <main>
        <section className="band pt-14 sm:pt-20 pb-20 sm:pb-28 overflow-clip" style={{ ['--s' as string]: 'clamp(64px, 13.5vw, 184px)' }}>
          <div>
            <h1 className="text-[clamp(40px,6vw,72px)] leading-[1.02] max-w-[10.5em] lg:max-w-[8.6em]">The coding assistant inside VS Code</h1>
            <p className="mt-6 text-lg sm:text-xl text-fg-muted max-w-[34em] lg:max-w-[27em]">
              Describe a change. {NAME} reads your project, edits the files and runs your commands, with your permission.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              {start('btn-main text-lg !min-h-[52px] !px-7')}
              <a href={OPEN_IN_VSCODE} className="btn-line text-lg !min-h-[52px] !px-7 bg-bg">Open in VS Code</a>
            </div>
            <p className="mt-4 text-fg-muted">For Windows x64. It also works <a href="#install" className="underline underline-offset-4 hover:text-fg">in your terminal</a>.</p>

            <div className="relative mt-10 sm:mt-14 pt-[calc(var(--s)*1.7)] lg:pt-0">
              <Stairs />
              <img src={FILES.code} width={1805} height={1023} alt={`${NAME} in the side bar of VS Code, next to the file it has just corrected`} className="relative w-full max-sm:aspect-[3/4] max-sm:object-cover max-sm:object-left sm:h-auto rounded-xl shadow-[0_0_0_1px_rgb(255_255_255/0.14),0_24px_60px_-20px_rgb(0_0_0/0.55)]" />
            </div>
          </div>
        </section>

        <section id="extension" className="band bg-soft py-20 sm:py-28">
          <div className="grid lg:grid-cols-[1fr_1.15fr] gap-12 lg:gap-20 items-center">
            <div>
              <h2 className="text-4xl sm:text-5xl leading-[1.05]">You stay in charge of your code</h2>
              <dl className="mt-10 space-y-6">
                {WAY.map((item) => (
                  <div key={item.title} className="border-t border-line-strong pt-4">
                    <dt className="text-xl font-semibold">{item.title}</dt>
                    <dd className="mt-1 text-fg-muted">{item.text}</dd>
                  </div>
                ))}
              </dl>
            </div>
            <img src={FILES.diff} width={1805} height={1023} loading="lazy" alt="The list of changed files, with removed lines in red and added lines in green" className="w-full aspect-square object-cover object-right rounded-xl ring-1 ring-white/15" />
          </div>
        </section>

        <section id="install" className="band bg-ink text-white py-20 sm:py-28">
          <div>
            <h2 className="text-4xl sm:text-5xl leading-[1.05]">Ready in three steps</h2>
            <div className="mt-12 grid lg:grid-cols-2 gap-14 lg:gap-20">
              <Steps title="VS Code extension" intro="Everything is included. Nothing else to install." items={EXTENSION} page={PAGES.extension} />
              <Steps title="Command line" intro="The same assistant, in your terminal." items={CLI} page={PAGES.cli} />
            </div>
          </div>
        </section>

        <section className="band py-20 sm:py-28">
          <dl className="grid sm:grid-cols-2 lg:grid-cols-3 gap-x-10 gap-y-10">
            {FACTS.map((item) => (
              <div key={item.title}>
                <dt className="text-xl font-semibold">{item.title}</dt>
                <dd className="mt-1.5 text-fg-muted max-w-[34ch]">{item.text}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section id="pricing" className="band bg-soft py-20 sm:py-28">
          <div>
            <h2 className="text-4xl sm:text-5xl leading-[1.05]">Pay for what you use</h2>
            <p className="mt-4 text-lg text-fg-muted">
              Choose a pack. {pricing && <>1 USD of AI usage costs {pricing.dt_per_usd} DT.</>}
            </p>
            {failed && <p className="mt-10">The packs cannot be shown right now. They are also in your account.</p>}
            {pricing && (
              <ul className="mt-10 grid grid-cols-2 lg:grid-cols-5 border-t border-l border-line-strong">
                {pricing.packages.map((pack) => (
                  <li key={pack.dt} className="p-5 sm:p-7 border-b border-r border-line-strong last:max-lg:col-span-2">
                    <div className="text-4xl sm:text-5xl font-semibold tracking-tight">{pack.dt}<span className="text-xl ml-1.5">DT</span></div>
                    <div className="mt-2 text-fg-muted">${pack.usd} of AI usage</div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section className="band bg-brand text-white py-16 sm:py-24">
          <div className="flex flex-wrap items-center justify-between gap-8">
            <h2 className="text-4xl sm:text-6xl leading-[1.02] max-w-[11em]">Try it on your own project</h2>
            {start('btn text-lg !min-h-[56px] !px-8 bg-white text-ink hover:bg-white/90', 'Create a free account')}
          </div>
        </section>
      </main>

      <footer className="band py-12">
        <div className="flex flex-wrap justify-between gap-x-16 gap-y-8">
          <div className="max-w-sm">
            <Logo />
            <p className="mt-4 text-fg-muted">Based on the open-source projects Kilo Code and OpenCode, not affiliated.</p>
          </div>
          <nav aria-label="More" className="grid grid-cols-2 sm:grid-cols-3 gap-x-10 gap-y-2.5">
            {[['VS Code extension', PAGES.extension], ['Command line', PAGES.cli], ['Documentation', PAGES.docs], ['Support', PAGES.support], ['Privacy', PAGES.privacy], ['Terms', PAGES.terms]].map(([label, href]) => (
              <a key={href} href={href} className="hover:underline underline-offset-4">{label}</a>
            ))}
          </nav>
        </div>
      </footer>
    </>
  );
};
