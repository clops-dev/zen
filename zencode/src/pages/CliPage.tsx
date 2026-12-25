import { Link } from 'react-router-dom';
import { Card } from '@/components/ui/card';
import { CopyButton } from '@/components/ui/copy-button';
import { STEPS } from '@/lib/steps';

export const CliPage = () => (
  <div className="space-y-6 max-w-4xl">
    <div>
      <div className="text-[10px] text-fg-subtle uppercase tracking-widest mb-1">~/cli</div>
      <h1 className="text-2xl font-bold tracking-tight">Install the CLI</h1>
      <p className="text-sm text-fg-muted mt-1">Zencode runs in your terminal, on Windows x64.</p>
    </div>

    {STEPS.map((step, i) => (
      <Card key={step.title} className="p-5">
        <h2 className="text-sm font-bold mb-1">{i + 1}. {step.title}</h2>
        <p className="text-sm text-fg-muted mb-4">{step.text}</p>
        <div className="flex items-start gap-3 bg-black/40 border border-border rounded-md p-3">
          <pre className="min-w-0 flex-1 overflow-x-auto text-xs leading-relaxed">{step.code}</pre>
          <CopyButton text={step.code} label="Copy" />
        </div>
      </Card>
    ))}

    <p className="text-sm text-fg-muted">
      Each device you log in gets its own key. See them in <Link to="/app/api-keys" className="text-brand hover:underline">API keys</Link>.
    </p>
  </div>
);
