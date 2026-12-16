const NUMBER_FMT = new Intl.NumberFormat('en-US');
const COMPACT_FMT = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

export function formatNumber(value: number): string {
  return NUMBER_FMT.format(value);
}

export function formatCompact(value: number): string {
  if (Math.abs(value) < 10_000) {
    return NUMBER_FMT.format(value);
  }
  return COMPACT_FMT.format(value);
}

export function formatPercent(part: number, total: number): string {
  if (total <= 0) return '0%';
  const pct = (part / total) * 100;
  return pct >= 10 || pct === 0 ? `${Math.round(pct)}%` : `${pct.toFixed(1)}%`;
}

export function formatTimestamp(ms: number | null, timeZone = 'Asia/Shanghai'): string {
  if (ms === null || !Number.isFinite(ms)) {
    return '从未';
  }
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
  }
}

export function formatRelativeTime(ms: number | null, nowMs = Date.now()): string {
  if (ms === null || !Number.isFinite(ms)) {
    return '从未';
  }
  const diffSec = Math.round((nowMs - ms) / 1000);
  if (diffSec < 0) return '刚刚';
  if (diffSec < 60) return `${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay} 天前`;
  return formatTimestamp(ms);
}

export function formatShortDate(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length === 3) {
    return `${parts[1]}/${parts[2]}`;
  }
  return isoDate;
}
