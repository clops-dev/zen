import { useCallback, useEffect, useState } from 'react';
import { Input } from '@/components/ui/form';
import { Code } from '@/components/ui/copy-button';
import { Alert, PageTitle, Section, Status } from '@/components/ui/page';
import { api, errorMessage, type ApiKeyRow } from '@/lib/api';
import { formatDate } from '@/lib/utils';

export const ApiKeysPage = () => {
  const [keys, setKeys] = useState<ApiKeyRow[] | null>(null);
  const [label, setLabel] = useState('');
  const [created, setCreated] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => setKeys(await api.getApiKeys()), []);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    load().catch((err) => setError(errorMessage(err)));
  }, [load]);

  return (
    <>
      <PageTitle title="Devices">Each computer you connect has its own key. Remove the ones you no longer use.</PageTitle>
      {error && <Alert>{error}</Alert>}

      {!keys && <p className="text-fg-muted">{error ? 'Your devices could not be loaded.' : 'Loading'}</p>}
      {keys?.length === 0 && <p className="text-fg-muted">No device yet. Sign in from VS Code or your terminal and it appears here.</p>}
      {keys && keys.length > 0 && (
        <ul className="border-t border-line">
          {keys.map((key) => (
            <li key={key.id} className="py-4 border-b border-line flex flex-wrap items-center gap-x-6 gap-y-2">
              <div className="min-w-0 flex-1 basis-64">
                <div className={`font-semibold break-words ${key.revoked ? 'text-fg-muted' : ''}`}>{key.label || 'Unnamed key'}</div>
                <div className="text-[15px] text-fg-muted">
                  {key.last_used_at ? `Used ${formatDate(key.last_used_at)}` : 'Never used'}, added {formatDate(key.created_at)}, <code className="text-sm">{key.key_prefix}…</code>
                </div>
              </div>
              {key.revoked && <Status tone="none">Removed</Status>}
              {!key.revoked && asking !== key.id && (
                <button type="button" onClick={() => setAsking(key.id)} aria-label={`Remove ${key.label || key.key_prefix}`} className="btn-line">Remove</button>
              )}
              {!key.revoked && asking === key.id && (
                <div className="flex items-center gap-2">
                  <button type="button" disabled={busy} onClick={() => run(async () => { await api.revokeApiKey(key.id); setAsking(null); })} className="btn-main">Remove now</button>
                  <button type="button" onClick={() => setAsking(null)} className="btn-line">Keep</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <Section title="Create a key by hand">
        <p className="text-fg-muted mb-4 max-w-[62ch]">You rarely need this: signing in creates the key for you. Never share a key, it spends your credits.</p>
        {created && (
          <div className="mb-6 space-y-3">
            <p className="font-semibold">Copy your key now. It is shown only once.</p>
            <Code text={created} />
            <button type="button" onClick={() => setCreated(null)} className="btn-line">I saved it</button>
          </div>
        )}
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              setCreated((await api.createApiKey(label)).api_key);
              setLabel('');
            });
          }}
        >
          <div className="w-full sm:w-80"><Input value={label} onChange={setLabel} label="Name" placeholder="Office PC" /></div>
          <button disabled={busy} className="btn-line">Create a key</button>
        </form>
      </Section>
    </>
  );
};
