import { Routes, Route, Navigate } from 'react-router-dom';
import { DashboardLayout } from '@/layouts/DashboardLayout';
import { DashboardPage } from '@/pages/DashboardPage';
import { InstallPage } from '@/pages/InstallPage';
import { ApiKeysPage } from '@/pages/ApiKeysPage';
import { CreditsPage } from '@/pages/CreditsPage';
import { SettingsPage } from '@/pages/SettingsPage';
import { LoginPage } from '@/pages/LoginPage';
import { LandingPage } from '@/pages/LandingPage';
import { useAuth } from '@/hooks/useAuth';

export const App = () => {
  const { user, loading } = useAuth();
  const isAuthenticated = !!user;

  // The start page does not wait for the session. The others do, rather than
  // flickering to /login and back.
  if (loading) return (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="*" element={<p className="min-h-screen grid place-items-center text-fg-muted" role="status">Loading</p>} />
    </Routes>
  );

  return (
    <Routes>
      {/* Public landing page */}
      <Route path="/" element={<LandingPage />} />

      {/* Auth pages — redirect to /app/dashboard if already logged in */}
      <Route
        path="/login"
        element={isAuthenticated ? <Navigate to="/app/dashboard" replace /> : <LoginPage />}
      />

      {/* Protected dashboard routes — require authenticated session */}
      <Route
        path="/app"
        element={isAuthenticated ? <DashboardLayout /> : <Navigate to="/login" replace />}
      >
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route path="dashboard" element={<DashboardPage />} />
        <Route path="api-keys" element={<ApiKeysPage />} />
        <Route path="install" element={<InstallPage />} />
        {/* Addresses of earlier versions. */}
        <Route path="usage" element={<Navigate to="/app/dashboard" replace />} />
        <Route path="cli" element={<Navigate to="/app/install" replace />} />
        <Route path="models" element={<Navigate to="/app/install" replace />} />
        <Route path="docs/*" element={<Navigate to="/app/install" replace />} />
        {/* Credits replaces the old billing page */}
        <Route path="credits" element={<CreditsPage />} />
        {/* Keep /billing working as a redirect for any old bookmarks */}
        <Route path="billing" element={<Navigate to="/app/credits" replace />} />
        <Route path="settings" element={<SettingsPage />} />
      </Route>

      {/* Catch-all redirects to landing */}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
};
