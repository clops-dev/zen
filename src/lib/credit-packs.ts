/** Prices of credits. Kept apart from credits.ts, which needs a database. */

/** How many DT equal 1 USD of AI token usage. $5 USD = 15 DT => 3 DT = $1 USD. */
export const DT_PER_USD = 3

export const CREDIT_PACKAGES = [
  { dt: 15, usd: 5 },
  { dt: 30, usd: 10 },
  { dt: 45, usd: 15 },
  { dt: 60, usd: 20 },
  { dt: 150, usd: 50 },
] as const
