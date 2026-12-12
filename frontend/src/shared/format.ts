const dateFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Seoul' })

/** Korean date-time (KST); "기록 없음" for null or an unparsable value. */
export function formatDateTime(value: string | null): string {
  if (!value) return '기록 없음'
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? '기록 없음' : dateFormat.format(d)
}
