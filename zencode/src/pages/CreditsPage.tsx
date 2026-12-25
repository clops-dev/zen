import { useCallback, useEffect, useState } from 'react';
import { Coins } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/form';
import { Modal } from '@/components/ui/modal';
import { useAuth } from '@/hooks/useAuth';
import { api, errorMessage, type CreditOptions, type CreditPackage, type CreditTransaction } from '@/lib/api';

const formatDate = (value: string) =>
  new Date(value).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });

const TYPES: Record<CreditTransaction['type'], string> = {
  purchase: 'Purchase',
  admin_grant: 'Credit from support',
  usage: 'AI usage',
  refund: 'Refund',
  adjustment: 'Adjustment',
};

const STATUS: Record<CreditTransaction['status'], { label: string; variant: 'success' | 'warning' | 'error' }> = {
  pending: { label: 'Waiting for confirmation', variant: 'warning' },
  completed: { label: 'Done', variant: 'success' },
  failed: { label: 'Rejected', variant: 'error' },
  reversed: { label: 'Reversed', variant: 'error' },
};

export const CreditsPage = () => {
  const { user, refresh } = useAuth();
  const [options, setOptions] = useState<CreditOptions | null>(null);
  const [transactions, setTransactions] = useState<CreditTransaction[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pack, setPack] = useState<CreditPackage | null>(null);
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const paid = user?.balance_visible === true || user?.has_purchased_credits === true;
  const active = user?.state === 'active' || user?.state === 'trial_active';

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [offer, history] = await Promise.all([api.getCreditOptions(), api.getCreditHistory(50), refresh()]);
      setOptions(offer);
      setTransactions(history);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, [refresh]);

  useEffect(() => {
    load();
  }, [load]);

  const open = (choice: CreditPackage) => {
    setPack(choice);
    setReference('');
    setError(null);
    setSent(false);
  };

  const submit = async () => {
    if (!pack) return;
    setBusy(true);
    setError(null);
    try {
      await api.purchaseCredits(pack.dt, reference);
      setSent(true);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6 max-w-6xl">
      <div>
        <div className="text-[10px] text-fg-subtle uppercase tracking-widest mb-1">~/credits</div>
        <h1 className="text-2xl font-bold tracking-tight">Credits</h1>
        <p className="text-sm text-fg-muted mt-1">Buy a pack and pay only for what you use. No subscription.</p>
      </div>

      {loadError && (
        <div role="alert" className="px-4 py-3 border border-red-500/40 bg-red-500/5 text-red-400 rounded-md text-xs">
          {loadError} <button onClick={load} className="underline ml-2">Try again</button>
        </div>
      )}

      <Card accent className="p-6 scanlines flex items-center justify-between gap-4">
        <div>
          <div className="text-[10px] font-bold uppercase tracking-widest text-fg-muted mb-1">{paid ? 'Balance' : 'Free trial'}</div>
          {paid ? (
            <div className="flex items-baseline gap-3">
              <span className="text-4xl font-bold font-mono">{(user?.remaining_credits_dt ?? 0).toFixed(2)} DT</span>
              <span className="text-fg-muted">${(user?.remaining_credits ?? 0).toFixed(2)}</span>
            </div>
          ) : (
            <div className="text-2xl font-bold">{user?.trial_status}</div>
          )}
        </div>
        <Badge variant={active ? 'success' : 'error'} dot>{active ? 'Active' : 'Buy credits to continue'}</Badge>
      </Card>

      {options && (
        <div>
          <h2 className="text-xs font-bold tracking-wider uppercase mb-1">Packs</h2>
          <p className="text-xs text-fg-muted mb-4">1 USD of AI usage = {options.dt_per_usd} DT</p>
          {!options.instructions && (
            <p className="mb-4 px-4 py-3 border border-border rounded-md text-xs text-fg-muted">Purchases are not open yet.</p>
          )}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
            {options.packages.map((item) => (
              <Card key={item.dt} hover className="p-5 text-center">
                <div className="text-3xl font-bold font-mono">{item.dt} DT</div>
                <div className="text-xs text-fg-muted mt-1 mb-4">${item.usd} of AI usage</div>
                <button
                  onClick={() => open(item)}
                  disabled={!options.instructions}
                  className="w-full py-2.5 bg-brand text-black text-xs font-bold uppercase tracking-wider rounded hover:bg-brand-hover btn-press disabled:opacity-40"
                >
                  Buy
                </button>
              </Card>
            ))}
          </div>
        </div>
      )}

      <div>
        <h2 className="text-xs font-bold tracking-wider uppercase mb-4">History</h2>
        <Card className="overflow-x-auto">
          {!transactions ? (
            <p className="p-8 text-center text-xs text-fg-muted">{loadError ? 'Not available' : 'Loading...'}</p>
          ) : transactions.length === 0 ? (
            <div className="p-8 text-center text-sm text-fg-muted">
              <Coins size={32} className="mx-auto opacity-40 mb-3" />No purchase yet.
            </div>
          ) : (
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border bg-bg-subtle text-[10px] text-fg-muted uppercase">
                  <th className="text-left px-4 py-3">Date</th>
                  <th className="text-left px-4 py-3">Type</th>
                  <th className="text-left px-4 py-3">Status</th>
                  <th className="text-right px-4 py-3">Amount</th>
                </tr>
              </thead>
              <tbody>
                {transactions.map((tx) => (
                  <tr key={tx.id} className="border-b border-border/50">
                    <td className="px-4 py-3 text-fg-subtle whitespace-nowrap">{formatDate(tx.created_at)}</td>
                    <td className="px-4 py-3">
                      {TYPES[tx.type]}
                      {tx.type === 'purchase' && tx.payment_ref && <div className="text-fg-subtle">Reference: {tx.payment_ref}</div>}
                      {tx.reason && <div className="text-red-400">{tx.reason}</div>}
                    </td>
                    <td className="px-4 py-3"><Badge variant={STATUS[tx.status].variant}>{STATUS[tx.status].label}</Badge></td>
                    <td className="px-4 py-3 text-right font-bold font-mono whitespace-nowrap">
                      {tx.amount_dt > 0 ? '+' : ''}{Number(tx.amount_dt.toFixed(4))} DT
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>

      <Modal open={pack !== null} onClose={() => setPack(null)} title={sent ? 'Purchase sent' : `Buy ${pack?.dt} DT`}>
        {sent ? (
          <div className="space-y-4 text-sm">
            <p>We will check your payment and add {pack?.dt} DT to your account. You will get an email either way.</p>
            <button onClick={() => setPack(null)} className="w-full py-2.5 bg-brand text-black text-xs font-bold uppercase tracking-wider rounded hover:bg-brand-hover">Close</button>
          </div>
        ) : (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
            <p className="text-sm font-bold">1. Pay {pack?.dt} DT</p>
            <p className="text-sm text-fg-muted whitespace-pre-wrap break-words bg-bg-subtle border border-border rounded p-3">{options?.instructions}</p>
            <p className="text-sm font-bold">2. Enter the reference of your payment</p>
            <Input value={reference} onChange={setReference} placeholder="Transfer or receipt number" />
            {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
            <button disabled={busy || reference.trim().length < 3} className="w-full py-2.5 bg-brand text-black text-xs font-bold uppercase tracking-wider rounded hover:bg-brand-hover disabled:opacity-50">
              I have paid
            </button>
          </form>
        )}
      </Modal>
    </div>
  );
};
