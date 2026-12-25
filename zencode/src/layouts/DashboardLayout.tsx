import { useState } from 'react';
import { Outlet } from 'react-router-dom';
import { Sidebar } from '@/components/layout/Sidebar';
import { Header } from '@/components/layout/Header';
import { useAuth } from '@/hooks/useAuth';
import { api, errorMessage } from '@/lib/api';

const VerifyBanner = () => {
  const { user } = useAuth();
  const [message, setMessage] = useState<string | null>(null);
  if (!user || user.email_verified !== false) return null;
  return (
    <div className="mb-6 px-4 py-3 border border-yellow-500/40 bg-yellow-500/5 rounded-md text-xs">
      Open the link sent to {user.email} to start your free trial.{' '}
      {message ?? (
        <button className="underline" onClick={() => api.resendVerification().then(() => setMessage('A new link was sent.')).catch((err) => setMessage(errorMessage(err)))}>
          Send it again
        </button>
      )}
    </div>
  );
};

export const DashboardLayout = () => {
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <div className="flex min-h-screen bg-bg">
      <Sidebar open={mobileOpen} onClose={() => setMobileOpen(false)} />
      <div className="flex-1 flex flex-col min-w-0">
        <Header onMenuClick={() => setMobileOpen(true)} />
        <main className="flex-1 p-4 lg:p-6 max-w-full overflow-x-hidden">
          <VerifyBanner />
          <Outlet />
        </main>
      </div>
    </div>
  );
};
