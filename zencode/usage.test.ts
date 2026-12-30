import { expect, test } from 'bun:test';
import { dailySeries } from './src/lib/usage';

const row = (day: string, count: number) => ({ day, request_count: count, input_tokens: 10, output_tokens: 5, cost_usd: 0.5 });

test('fills the quiet days and ends today', () => {
  const now = new Date('2026-03-02T23:30:00Z');
  const days = dailySeries([row('2026-03-02', 4), row('2026-02-28T00:00:00.000Z', 2)], 7, now);
  expect(days.map((d) => d.date)).toEqual(['2026-02-24', '2026-02-25', '2026-02-26', '2026-02-27', '2026-02-28', '2026-03-01', '2026-03-02']);
  expect(days.map((d) => d.requests)).toEqual([0, 0, 0, 0, 2, 0, 4]);
  expect(days[6]).toEqual({ date: '2026-03-02', requests: 4, tokens: 15, cost: 0.5 });
});
