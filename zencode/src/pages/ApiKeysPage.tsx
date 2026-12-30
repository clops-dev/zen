import { useCallback, useEffect, useState } from 'react';
import { KeyRound, Trash2 } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/form';
import { CopyButton } from '@/components/ui/copy-button';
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
    <div className="space-y-6 max-w-4xl">
      <div>
        <div className="text-[10px] text-fg-subtle uppercase tracking-widest mb-1">~/api-keys</div>
        <h1 className="text-2xl font-bold tracking-tight">API keys</h1>
        <p className="text-sm text-fg-muted mt-1">
          <code>nezcode login</code> creates a key for each device. Revoke the key of a device you no longer use.
        </p>
      </div>

      {error && <div role="alert" className="px-4 py-3 border border-red-500/40 bg-red-500/5 text-red-400 rounded-md text-xs">{error}</div>}

      {created && (
        <Card accent className="p-5 space-y-3">
          <p className="text-sm font-bold">Copy your new key now. It is shown only once.</p>
          <div className="flex items-center gap-3 bg-black/40 border border-border rounded-md p-3">
            <code className="min-w-0 flex-1 break-all text-xs">{created}</code>
            <CopyButton text={created} label="Copy" />
          </div>
          <button onClick={() => setCreated(null)} className="text-xs text-fg-muted hover:text-fg underline">I saved it</button>
        </Card>
      )}

      <Card className="p-5">
        <form
          className="flex flex-col sm:flex-row gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              setCreated((await api.createApiKey(label)).api_key);
              setLabel('');
            });
          }}
        >
          <Input value={label} onChange={setLabel} placeholder="Name, for example: office PC" />
          <button disabled={busy} className="shrink-0 px-4 py-2 bg-brand text-black text-xs font-bold uppercase tracking-wider rounded hover:bg-brand-hover btn-press disabled:opacity-50">
            Create a key
          </button>
        </form>
      </Card>

      <Card className="overflow-hidden">
        {!keys ? (
          <p className="p-8 text-center text-xs text-fg-muted">{error ? 'Your keys could not be loaded.' : 'Loading...'}</p>
        ) : keys.length === 0 ? (
          <p className="p-8 text-center text-xs text-fg-muted">No key yet.</p>
        ) : (
          <ul className="divide-y divide-border">
            {keys.map((key) => (
              <li key={key.id} className="p-4 flex items-center gap-3">
                <KeyRound size={16} className="text-fg-muted shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-bold truncate">{key.label || 'Unnamed key'}</div>
                  <div className="text-[11px] text-fg-subtle">
                    <code>{key.key_prefix}…</code> · created {formatDate(key.created_at)} · {key.last_used_at ? `last used ${formatDate(key.last_used_at)}` : 'never used'}
                  </div>
                </div>
                {key.revoked ? (
                  <Badge variant="error">Revoked</Badge>
                ) : asking === key.id ? (
                  <div className="flex items-center gap-3 text-xs">
                    <button disabled={busy} onClick={() => run(async () => { await api.revokeApiKey(key.id); setAsking(null); })} className="font-bold text-red-400 hover:text-red-300">
                      Revoke now
                    </button>
                    <button onClick={() => setAsking(null)} className="text-fg-muted hover:text-fg">Keep</button>
                  </div>
                ) : (
                  <button onClick={() => setAsking(key.id)} aria-label={`Revoke ${key.label || key.key_prefix}`} className="p-2 text-fg-muted hover:text-red-400">
                    <Trash2 size={14} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
};
