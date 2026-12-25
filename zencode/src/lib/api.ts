/**
 * Typed fetch wrapper for the /user-api/* backend.
 *
 * - Automatically includes credentials (session cookie) on every request.
 * - Throws ApiError on non-2xx responses so callers can handle them uniformly.
 * - Exposes typed helpers for every endpoint the zencode SPA needs.
 */

// ---------------------------------------------------------------------------
// Types matching the /user-api/* JSON shapes
// ---------------------------------------------------------------------------

export interface UserProfile {
  id: string;
  email: string;
  avatar_url: string | null;
  email_verified: boolean;
  has_password: boolean;
  state: 'trial_active' | 'trial_finished' | 'active' | 'out_of_credits';
  created_at: string;
  status: 'active';
  active_key_count: number;
  total_key_count: number;
  total_requests: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  has_purchased_credits?: boolean;
  balance_visible?: boolean;
  total_credits_purchased?: number;
  total_credits_purchased_dt?: number;
  total_usage_cost?: number;
  remaining_credits?: number;
  remaining_credits_dt?: number;
  credit_balance_dt?: number;
  credit_balance_usd_value?: number;
  has_credits?: boolean;
  trial_status?: string;
  trial_cta?: string;
}

export interface MonthlyUsage {
  month: string;
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
  cost_usd?: number;
  request_count: number;
}

export interface TrialStatus {
  trial_status: string;
  trial_cta: string;
}

export type CreditBalance = { balance_dt: number; balance_usd_value: number; updated_at: string } | TrialStatus;
export type CreditTransactionResponse = CreditTransaction[] | (TrialStatus & { transactions: CreditTransaction[] });

export interface DailyUsage {
  day: string;
  request_count: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd?: number;
}

export interface CreditTransaction {
  id: string;
  amount_dt: number;
  type: 'purchase' | 'admin_grant' | 'usage' | 'refund' | 'adjustment';
  status: 'pending' | 'completed' | 'failed' | 'reversed';
  payment_ref: string | null;
  /** Why a purchase was rejected. */
  reason: string | null;
  created_at: string;
}

export interface CreditPackage {
  dt: number;
  usd: number;
}

export interface CreditOptions {
  packages: CreditPackage[];
  dt_per_usd: number;
  /** How to pay. Empty while sales are closed. */
  instructions: string;
}

export interface ApiKeyRow {
  id: string;
  key_prefix: string;
  label: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked: boolean;
}

export interface MfaSetup {
  secret: string;
  otpauth_uri: string;
  recovery_codes: string[];
}

// ---------------------------------------------------------------------------
// Error class
// ---------------------------------------------------------------------------

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  get isUnauthorized() {
    return this.status === 401 || this.status === 403;
  }
}

/** What to show for any failure, a lost connection included. */
export const errorMessage = (err: unknown): string =>
  err instanceof ApiError && !err.message.startsWith('HTTP ') ? err.message : 'The server cannot be reached. Try again in a moment.';

// ---------------------------------------------------------------------------
// Core fetch helper
// ---------------------------------------------------------------------------

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: 'include', // send session cookie on every request
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    let code = 'unknown_error';
    let message = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      code = body.error ?? code;
      message = body.message ?? message;
    } catch {
      // non-JSON error body — keep defaults
    }
    throw new ApiError(res.status, code, message);
  }

  // 204 No Content
  if (res.status === 204) return undefined as unknown as T;

  return res.json() as Promise<T>;
}

const post = <T,>(path: string, body: unknown = {}): Promise<T> =>
  apiFetch<T>(path, { method: 'POST', body: JSON.stringify(body) });

// ---------------------------------------------------------------------------
// Typed API methods
// ---------------------------------------------------------------------------

export const api = {
  /** Fetch the current user's profile + credit balance & single source of truth billing metrics. */
  me(): Promise<UserProfile> {
    return apiFetch<UserProfile>('/user-api/me');
  },

  /** Monthly aggregate usage for the last 6 months. */
  getMonthlyUsage(): Promise<MonthlyUsage[]> {
    return apiFetch<MonthlyUsage[]>('/user-api/usage');
  },

  /** Per-day usage for the last N days (7–90, default 30). */
  getDailyUsage(days = 30): Promise<DailyUsage[]> {
    return apiFetch<DailyUsage[]>(`/user-api/usage/daily?days=${days}`);
  },

  /** Current credit balance from the server. */
  getCredits(): Promise<CreditBalance> {
    return apiFetch<CreditBalance>('/user-api/credits');
  },

  /** Last N credit transactions (default 50). */
  async getCreditHistory(limit = 50): Promise<CreditTransaction[]> {
    const response = await apiFetch<CreditTransactionResponse>(`/user-api/credits/history?limit=${limit}`);
    return Array.isArray(response) ? response : response.transactions;
  },

  /** Packs on sale and how to pay for them. */
  getCreditOptions(): Promise<CreditOptions> {
    return apiFetch('/user-api/credits/options');
  },

  /** Say that a pack was paid. An admin checks it before the credits arrive. */
  purchaseCredits(amount_dt: number, reference: string): Promise<{ transaction_id: string }> {
    return post('/user-api/credits/purchase', { amount_dt, reference });
  },

  getApiKeys(): Promise<ApiKeyRow[]> {
    return apiFetch('/user-api/api-keys');
  },

  /** The key itself is in this answer only. */
  createApiKey(label: string): Promise<{ api_key: string }> {
    return post('/user-api/api-keys', { label });
  },

  revokeApiKey(id: string): Promise<{ ok: boolean }> {
    return post(`/user-api/api-keys/${id}/revoke`);
  },

  resendVerification(): Promise<{ message: string }> {
    return post('/v1/auth/verify-email/resend');
  },

  changePassword(current_password: string, new_password: string): Promise<{ ok: boolean }> {
    return post('/user-api/change-password', { current_password, new_password });
  },

  getMfa(): Promise<{ enabled: boolean }> {
    return apiFetch('/user-api/mfa');
  },

  setupMfa(): Promise<MfaSetup> {
    return post('/user-api/mfa/setup');
  },

  enableMfa(code: string): Promise<{ ok: boolean }> {
    return post('/user-api/mfa/enable', { code });
  },

  disableMfa(code: string): Promise<{ ok: boolean }> {
    return post('/user-api/mfa/disable', { code });
  },

  logoutAll(): Promise<{ ok: boolean }> {
    return post('/user-api/logout-all');
  },

  /** Clear the session cookie server-side. */
  logout(): Promise<{ ok: boolean }> {
    return apiFetch<{ ok: boolean }>('/user-api/logout', { method: 'POST', body: '{}' });
  },
};
