import { describe, expect, it } from 'vitest';
import {
  formatCompact,
  formatNumber,
  formatPercent,
  formatRelativeTime,
  formatShortDate,
} from './format';

describe('console format helpers', () => {
  it('formats numbers, compact counts, and percentages cleanly', () => {
    expect(formatNumber(12345)).toBe('12,345');
    expect(formatCompact(9999)).toBe('9,999');
    expect(formatCompact(12500)).toBe('12.5K');
    expect(formatPercent(3, 10)).toBe('30%');
    expect(formatPercent(1, 200)).toBe('0.5%');
    expect(formatPercent(0, 0)).toBe('0%');
  });

  it('formats relative times and short calendar dates', () => {
    const now = 1_700_000_000_000;
    expect(formatRelativeTime(null, now)).toBe('从未');
    expect(formatRelativeTime(now - 30_000, now)).toBe('30 秒前');
    expect(formatRelativeTime(now - 10 * 60_000, now)).toBe('10 分钟前');
    expect(formatRelativeTime(now - 5 * 3_600_000, now)).toBe('5 小时前');
    expect(formatShortDate('2026-12-17')).toBe('12/17');
  });
});
