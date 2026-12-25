import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/form';
import { CopyButton } from '@/components/ui/copy-button';
import { api, errorMessage, type MfaSetup } from '@/lib/api';
import { useAuth } from '@/hooks/useAuth';

const button = 'px-4 py-2 bg-brand text-black text-xs font-bold uppercase tracking-wider rounded hover:bg-brand-hover btn-press disabled:opacity-50';

const Section = ({ title, badge, children }: { title: string; badge?: ReactNode; children: ReactNode }) => (
  <Card className="p-5">
    <div className="flex items-center justify-between gap-3 mb-4">
      <h2 className="text-xs font-bold uppercase tracking-wider">{title}</h2>
      {badge}
    </div>
    {children}
  </Card>
);

/** Runs a request and keeps its error next to the form it belongs to. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return { busy, run, note: error && <p role="alert" className="text-xs text-red-400">{error}</p> };
}

const Password = () => {
  const { user, forget } = useAuth();
  const [form, setForm] = useState({ current: '', next: '', again: '' });
  const [mismatch, setMismatch] = useState(false);
  const { busy, run, note } = useAction();

  if (user?.has_password === false) {
    return (
      <p className="text-sm text-fg-muted">
        You sign in with Google and have no password here. <a href="/forgot-password" className="text-brand hover:underline">Choose one by email</a>.
      </p>
    );
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setMismatch(form.next !== form.again);
    if (form.next !== form.again) return;
    run(async () => {
      await api.changePassword(form.current, form.next);
      // The server ended every session, this one included.
      forget();
      window.location.href = '/login';
    });
  };
  return (
    <form onSubmit={submit} className="space-y-3 max-w-md">
      <Input type="password" value={form.current} onChange={(current) => setForm({ ...form, current })} placeholder="Current password" />
      <Input type="password" value={form.next} onChange={(next) => setForm({ ...form, next })} placeholder="New password (10 characters or more)" />
      <Input type="password" value={form.again} onChange={(again) => setForm({ ...form, again })} placeholder="New password again" />
      {mismatch && <p role="alert" className="text-xs text-red-400">The two new passwords are different.</p>}
      {note}
      <button disabled={busy || !form.current || !form.next} className={button}>Change the password</button>
      <p className="text-[11px] text-fg-subtle">You will have to log in again in every browser.</p>
    </form>
  );
};

const SecondFactor = ({ enabled, onChange }: { enabled: boolean; onChange: () => Promise<void> }) => {
  const [setup, setSetup] = useState<MfaSetup | null>(null);
  const [code, setCode] = useState('');
  const { busy, run, note } = useAction();

  const finish = async () => {
    setSetup(null);
    setCode('');
    await onChange();
  };

  if (!enabled && !setup) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-fg-muted">Ask for a code from an authenticator app when you log in with your password.</p>
        {note}
        <button disabled={busy} onClick={() => run(async () => setSetup(await api.setupMfa()))} className={button}>Set up</button>
      </div>
    );
  }
  return (
    <form
      className="space-y-3 max-w-md"
      onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          await (setup ? api.enableMfa(code) : api.disableMfa(code));
          await finish();
        });
      }}
    >
      {setup && (
        <>
          <p className="text-sm text-fg-muted">1. Add this secret to your authenticator app.</p>
          <div className="flex items-center gap-3 bg-black/40 border border-border rounded-md p-3">
            <code className="min-w-0 flex-1 break-all text-xs">{setup.secret}</code>
            <CopyButton text={setup.secret} label="Copy" />
          </div>
          <p className="text-sm text-fg-muted">2. Save these recovery codes. Each one replaces a code once if you lose your phone.</p>
          <div className="flex items-start gap-3 bg-black/40 border border-border rounded-md p-3">
            <pre className="flex-1 text-xs">{setup.recovery_codes.join('\n')}</pre>
            <CopyButton text={setup.recovery_codes.join('\n')} label="Copy" />
          </div>
          <p className="text-sm text-fg-muted">3. Enter the code shown by the app.</p>
        </>
      )}
      {!setup && <p className="text-sm text-fg-muted">To turn it off, enter a code from your app.</p>}
      <Input value={code} onChange={setCode} placeholder="6-digit code" />
      {note}
      <div className="flex items-center gap-4">
        <button disabled={busy || !code} className={button}>{setup ? 'Turn on' : 'Turn off'}</button>
        {setup && <button type="button" onClick={() => setSetup(null)} className="text-xs text-fg-muted hover:text-fg">Cancel</button>}
      </div>
    </form>
  );
};

export const SettingsPage = () => {
  const { user, forget } = useAuth();
  const [mfa, setMfa] = useState<boolean | null>(null);
  const factor = useAction();
  const sessions = useAction();
  const loadMfa = async () => setMfa((await api.getMfa()).enabled);

  useEffect(() => {
    factor.run(loadMfa);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <div className="text-[10px] text-fg-subtle uppercase tracking-widest mb-1">~/settings</div>
        <h1 className="text-2xl font-bold tracking-tight">Settings</h1>
      </div>

      <Section title="Account" badge={<Badge variant={user?.email_verified ? 'success' : 'warning'} dot>{user?.email_verified ? 'Verified' : 'Not verified'}</Badge>}>
        <p className="text-sm">{user?.email}</p>
        <p className="text-[11px] text-fg-subtle mt-2">
          Keys of your devices are in <Link to="/app/api-keys" className="text-brand hover:underline">API keys</Link>.
        </p>
      </Section>

      <Section title="Password"><Password /></Section>

      <Section title="Second factor" badge={mfa !== null && <Badge variant={mfa ? 'success' : 'outline'} dot={mfa}>{mfa ? 'On' : 'Off'}</Badge>}>
        {factor.note}
        {mfa !== null && <SecondFactor enabled={mfa} onChange={loadMfa} />}
      </Section>

      <Section title="Sessions">
        <p className="text-sm text-fg-muted mb-3">Log out of every browser, this one included. API keys keep working.</p>
        {sessions.note}
        <button
          disabled={sessions.busy}
          onClick={() => sessions.run(async () => { await api.logoutAll(); forget(); window.location.href = '/login'; })}
          className={button}
        >
          Log out everywhere
        </button>
      </Section>
    </div>
  );
};
