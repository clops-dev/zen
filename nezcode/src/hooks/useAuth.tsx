import { createContext, useContext, useEffect, useState, useCallback, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError, type UserProfile } from '@/lib/api';

// ---------------------------------------------------------------------------
// Context shape
// ---------------------------------------------------------------------------

interface AuthContextValue {
  user: UserProfile | null;
  loading: boolean;
  /** Call after Google login completes to refresh user data without a full page reload. */
  refresh: () => Promise<void>;
  /** Logs the user out server-side and redirects to /login. */
  logout: () => Promise<void>;
  /** Drops what this browser remembers, after the server ended the session. */
  forget: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

const STORAGE_KEY = 'zencode_user_session';

function getStoredUser(): UserProfile | null {
  try {
    const cached = localStorage.getItem(STORAGE_KEY);
    return cached ? JSON.parse(cached) : null;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(getStoredUser);
  const [loading, setLoading] = useState(!user);
  const navigate = useNavigate();

  const fetchMe = useCallback(async () => {
    try {
      const profile = await api.me();
      setUser(profile);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
      } catch {
        // ignore quota errors
      }
    } catch (err) {
      if (err instanceof ApiError && err.isUnauthorized) {
        // No valid session — will be redirected by the route guard in App.tsx.
        setUser(null);
        localStorage.removeItem(STORAGE_KEY);
      } else {
        // Network / server error — keep whatever we had (avoids flicker on
        // transient errors) but log for debugging.
        console.error('[useAuth] failed to fetch /user-api/me:', err);
      }
    }
  }, []);

  useEffect(() => {
    fetchMe().finally(() => setLoading(false));
  }, [fetchMe]);

  const refresh = useCallback(async () => {
    await fetchMe();
  }, [fetchMe]);

  const forget = useCallback(() => {
    setUser(null);
    localStorage.removeItem(STORAGE_KEY);
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // Best-effort — proceed to login page regardless.
    }
    forget();
    navigate('/login', { replace: true });
  }, [navigate, forget]);

  return (
    <AuthContext.Provider value={{ user, loading, refresh, logout, forget }}>
      {children}
    </AuthContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside <AuthProvider>');
  }
  return ctx;
}
