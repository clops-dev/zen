import type { DailyUsage } from './api';

export interface Day {
  /** YYYY-MM-DD, in UTC like the server. */
  date: string;
  requests: number;
  tokens: number;
  cost: number;
}

/** One entry for each of the last days, the quiet ones included, oldest first. */
export function dailySeries(rows: DailyUsage[], days: number, now = new Date()): Day[] {
  const known = new Map(rows.map((row) => [new Date(row.day).toISOString().slice(0, 10), row]));
  return Array.from({ length: days }, (_, i) => {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (days - 1 - i))).toISOString().slice(0, 10);
    const row = known.get(date);
    return { date, requests: row?.request_count ?? 0, tokens: (row?.input_tokens ?? 0) + (row?.output_tokens ?? 0), cost: row?.cost_usd ?? 0 };
  });
}
