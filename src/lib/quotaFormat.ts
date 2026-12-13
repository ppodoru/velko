const WEEKDAYS_KO = ['일', '월', '화', '수', '목', '금', '토'];

/**
 * 절대 시각 포맷: `YYYY-MM-DD (요일) 오전/오후 H:MM`
 */
export function formatResetAbsolute(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const wd = WEEKDAYS_KO[d.getDay()];
  const h24 = d.getHours();
  const ampm = h24 < 12 ? '오전' : '오후';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} (${wd}) ${ampm} ${h12}:${min}`;
}

/**
 * 배지용 짧은 상대 남은 시간: `1m` / `59m` / `1.2h` / `2.2d`
 */
export function formatResetShort(iso: string | null | undefined, nowMs: number = Date.now()): string {
  if (!iso) return '';
  const target = new Date(iso).getTime();
  if (Number.isNaN(target)) return '';
  const diffMs = target - nowMs;
  if (diffMs <= 0) return '';

  const totalMin = Math.max(1, Math.ceil(diffMs / 60_000));
  if (totalMin < 60) {
    return `${totalMin}m`;
  }
  const hours = diffMs / 3_600_000;
  if (hours < 24) {
    const rounded = Math.round(hours * 10) / 10;
    return `${rounded}h`;
  }
  const days = diffMs / 86_400_000;
  const rounded = Math.round(days * 10) / 10;
  return `${rounded}d`;
}

/**
 * 툴팁·모달용 상세 남은 시간: `18분 남음` / `2시간 18분 남음` / `1일 12시간 남음` / `이미 리셋됨`
 */
export function formatResetLong(iso: string | null | undefined, nowMs: number = Date.now()): string {
  if (!iso) return '';
  const target = new Date(iso).getTime();
  if (Number.isNaN(target)) return '';
  const diffMs = target - nowMs;
  if (diffMs <= 0) return '이미 리셋됨';

  const totalMin = Math.max(1, Math.ceil(diffMs / 60_000));
  if (totalMin < 60) {
    return `${totalMin}분 남음`;
  }
  const totalHours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  if (totalHours < 24) {
    return remMin > 0 ? `${totalHours}시간 ${remMin}분 남음` : `${totalHours}시간 남음`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `${days}일 ${remHours}시간 남음` : `${days}일 남음`;
}

export function shortLimitLabel(limitName: string): string {
  const lower = limitName.toLowerCase();
  if (lower.includes('five hour') || lower.includes('5h') || lower.includes('5시간')) return '5h';
  if (lower.includes('weekly') || lower.includes('7d') || lower.includes('7일') || lower.includes('주간')) return '7d';
  return limitName;
}
