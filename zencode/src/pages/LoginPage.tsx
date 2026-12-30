import { Link, useSearchParams } from 'react-router-dom';
import { Logo } from '@/components/ui/logo';
import { Alert } from '@/components/ui/page';
import { NAME, PAGES } from '@/lib/brand';

const ERROR_MESSAGES: Record<string, string> = {
  auth_failed: 'Authentication failed. Please try again.',
  google_not_configured: 'Google login is not configured on this server.',
  token_exchange_failed: 'Google authentication failed. Please try again.',
  profile_fetch_failed: 'Could not retrieve your Google profile. Please try again.',
  db_error: 'A database error occurred. Please try again later.',
  invalid_state: 'Authentication session expired. Please try again.',
  device_code_expired: 'The request to connect a device expired. Start again from VS Code or your terminal.',
  access_denied: 'You denied access. Sign in with Google to continue.',
};

// Google "G" SVG icon
const GoogleIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
    <path d="M17.64 9.205c0-.639-.057-1.252-.164-1.841H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615Z" fill="#4285F4"/>
    <path d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18Z" fill="#34A853"/>
    <path d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332Z" fill="#FBBC05"/>
    <path d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 6.29C4.672 4.163 6.656 3.58 9 3.58Z" fill="#EA4335"/>
  </svg>
);

export const LoginPage = () => {
  const [searchParams] = useSearchParams();

  const errorKey = searchParams.get('error');
  const errorMessage = errorKey ? (ERROR_MESSAGES[errorKey] ?? 'Sign-in failed. Please try again.') : null;

  return (
    <main className="min-h-screen grid place-items-center px-4 py-8">
      <div className="w-full max-w-[400px]">
        <Link to="/" className="inline-block mb-9" aria-label={`${NAME}, start page`}><Logo className="h-[26px]" /></Link>
        <h1 className="text-3xl">Sign in</h1>
        <p className="mt-2 mb-6 text-fg-muted">One account for VS Code and your terminal.</p>
        {errorMessage && <Alert>{errorMessage}</Alert>}

        <a href="/auth/google" className="btn-line w-full"><GoogleIcon />Continue with Google</a>
        <a href="/login" className="btn-line w-full mt-3">Continue with email</a>

        <p className="mt-6">New here? <a href="/signup" className="link">Create a free account</a></p>
        <p className="mt-4 text-[15px] text-fg-muted">
          Signing in with Google for the first time means you accept the <a href={PAGES.terms} className="link">terms</a>. Read <a href={PAGES.privacy} className="link">how we use your data</a>.
        </p>
      </div>
    </main>
  );
};
