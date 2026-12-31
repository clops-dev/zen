import { Link } from 'react-router-dom';
import { Code } from '@/components/ui/copy-button';
import { PageTitle } from '@/components/ui/page';
import { CLI, EXTENSION, type Step } from '@/lib/steps';
import { OPEN_IN_VSCODE, PAGES } from '@/lib/brand';

const Steps = ({ items }: { items: Step[] }) => (
  <ol className="mt-5 space-y-5">
    {items.map((step) => (
      <li key={step.title} className="border-t border-line pt-4">
        <h3 className="text-lg">{step.title}</h3>
        <p className="text-fg-muted">{step.text}</p>
        {step.code && <div className="mt-3"><Code text={step.code} /></div>}
      </li>
    ))}
  </ol>
);

export const InstallPage = () => (
  <>
    <PageTitle title="Install NezCode">In VS Code, in your terminal, or both. They share your account and your credits. For Windows x64.</PageTitle>
    <div className="grid lg:grid-cols-2 gap-12">
      <section className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-3 min-h-11">
          <h2 className="text-2xl">VS Code extension</h2>
          <a href={OPEN_IN_VSCODE} className="btn-main">Open in VS Code</a>
        </div>
        <Steps items={EXTENSION} />
      </section>
      <section className="min-w-0">
        <h2 className="text-2xl min-h-11 flex items-center">Command line</h2>
        <Steps items={CLI} />
      </section>
    </div>
    <p className="mt-10 text-fg-muted">
      Each computer you connect appears in <Link to="/app/api-keys" className="link">Devices</Link>. More help in the <a href={PAGES.docs} className="link">documentation</a>.
    </p>
  </>
);
