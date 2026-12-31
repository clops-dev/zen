import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Input } from '@/components/ui/form';
import { Code } from '@/components/ui/copy-button';
import { PageTitle, Section, Status } from '@/components/ui/page';
import { api, errorMessage, type MfaSetup } from '@/lib/api';
import { useAuth } from '@/hooks/useAuth';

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
  return { busy, run, note: error && <p role="alert" className="text-brand-text">{error}</p> };
}

const Password = () => {
  const { user, forget } = useAuth();
  const [form, setForm] = useState({ current: '', next: '', again: '' });
  const [mismatch, setMismatch] = useState(false);
  const { busy, run, note } = useAction();

  if (user?.has_password === false) {
    return (
      <p className="text-fg-muted">
        You sign in with Google and have no password here. <a href="/forgot-password" className="link">Choose one by email</a>.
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
    <form onSubmit={submit} className="space-y-4 max-w-md">
      <Input type="password" value={form.current} onChange={(current) => setForm({ ...form, current })} label="Current password" />
      <Input type="password" value={form.next} onChange={(next) => setForm({ ...form, next })} label="New password, 10 characters or more" />
      <Input type="password" value={form.again} onChange={(again) => setForm({ ...form, again })} label="New password again" />
      {mismatch && <p role="alert" className="text-brand-text">The two new passwords are different.</p>}
      {note}
      <button disabled={busy || !form.current || !form.next} className="btn-main">Change the password</button>
      <p className="text-[15px] text-fg-muted">You will have to log in again in every browser.</p>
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
      <div className="space-y-4">
        <p className="text-fg-muted">Ask for a code from an authenticator app when you log in with your password.</p>
        {note}
        <button disabled={busy} onClick={() => run(async () => setSetup(await api.setupMfa()))} className="btn-line">Set up</button>
      </div>
    );
  }
  return (
    <form
      className="space-y-4 max-w-md"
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
          <p className="text-fg-muted">1. Add this secret to your authenticator app.</p>
          <Code text={setup.secret} />
          <p className="text-fg-muted">2. Save these recovery codes. Each one replaces a code once if you lose your phone.</p>
          <Code text={setup.recovery_codes.join('\n')} />
          <p className="text-fg-muted">3. Enter the code shown by the app.</p>
        </>
      )}
      {!setup && <p className="text-fg-muted">To turn it off, enter a code from your app.</p>}
      <Input value={code} onChange={setCode} label="6-digit code" />
      {note}
      <div className="flex items-center gap-4">
        <button disabled={busy || !code} className="btn-main">{setup ? 'Turn on' : 'Turn off'}</button>
        {setup && <button type="button" onClick={() => setSetup(null)} className="btn-line">Cancel</button>}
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
    <>
      <PageTitle title="Settings">
        {user?.email} <Status tone={user?.email_verified ? 'ok' : 'warn'}>{user?.email_verified ? 'confirmed' : 'not confirmed'}</Status>
      </PageTitle>

      <Section title="Password"><Password /></Section>

      <Section title="Second factor" aside={mfa !== null && <Status tone={mfa ? 'ok' : 'none'}>{mfa ? 'On' : 'Off'}</Status>}>
        {factor.note}
        {mfa !== null && <SecondFactor enabled={mfa} onChange={loadMfa} />}
      </Section>

      <Section title="Sessions">
        <p className="text-fg-muted mb-4">Log out of every browser, this one included. Your <Link to="/app/api-keys" className="link">devices</Link> stay connected.</p>
        {sessions.note}
        <button
          type="button"
          disabled={sessions.busy}
          onClick={() => sessions.run(async () => { await api.logoutAll(); forget(); window.location.href = '/login'; })}
          className="btn-line"
        >
          Log out everywhere
        </button>
      </Section>
    </>
  );
};
