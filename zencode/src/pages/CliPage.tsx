import { Link } from 'react-router-dom';
import { Card } from '@/components/ui/card';
import { CopyButton } from '@/components/ui/copy-button';
import { CLI, EXTENSION, type Step } from '@/lib/steps';
import { PAGES } from '@/lib/brand';

const Steps = ({ title, items }: { title: string; items: Step[] }) => (
  <section className="space-y-4">
    <h2 className="text-lg font-bold">{title}</h2>
    {items.map((step, i) => (
      <Card key={step.title} className="p-5">
        <h3 className="text-sm font-bold mb-1">{i + 1}. {step.title}</h3>
        <p className="text-sm text-fg-muted">{step.text}</p>
        {step.code && (
          <div className="mt-4 flex items-start gap-3 bg-black/40 border border-border rounded-md p-3">
            <pre className="min-w-0 flex-1 overflow-x-auto text-xs leading-relaxed">{step.code}</pre>
            <CopyButton text={step.code} label="Copy" />
          </div>
        )}
      </Card>
    ))}
  </section>
);

export const CliPage = () => (
  <div className="space-y-8 max-w-4xl">
    <div>
      <div className="text-[10px] text-fg-subtle uppercase tracking-widest mb-1">~/install</div>
      <h1 className="text-2xl font-bold tracking-tight">Install NezCode</h1>
      <p className="text-sm text-fg-muted mt-1">In VS Code or in your terminal, on Windows x64. Both use the same account.</p>
    </div>

    <Steps title="VS Code extension" items={EXTENSION} />
    <Steps title="Command line" items={CLI} />

    <p className="text-sm text-fg-muted">
      Each device you sign in gets its own key. See them in <Link to="/app/api-keys" className="text-brand hover:underline">API keys</Link>.
      More help in the <a href={PAGES.docs} className="text-brand hover:underline">documentation</a>.
    </p>
  </div>
);
