import { useState } from 'react';
import { Outlet } from 'react-router-dom';
import { Header } from '@/components/layout/Header';
import { useAuth } from '@/hooks/useAuth';
import { api, errorMessage } from '@/lib/api';

const VerifyBanner = () => {
  const { user } = useAuth();
  const [message, setMessage] = useState<string | null>(null);
  if (!user || user.email_verified !== false) return null;
  return (
    <div className="mb-8 px-4 py-3 rounded-lg border border-warn">
      Open the link sent to {user.email} to start your free trial.{' '}
      {message ?? (
        <button className="link" onClick={() => api.resendVerification().then(() => setMessage('A new link was sent.')).catch((err) => setMessage(errorMessage(err)))}>
          Send it again
        </button>
      )}
    </div>
  );
};

export const DashboardLayout = () => (
  <div className="min-h-screen">
    <Header />
    <main className="mx-auto max-w-[1000px] px-4 sm:px-6 pt-10 pb-24">
      <VerifyBanner />
      <Outlet />
    </main>
  </div>
);
