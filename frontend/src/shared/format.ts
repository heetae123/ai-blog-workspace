const dayParts = new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', timeZone: 'Asia/Seoul' })
const timeFormat = new Intl.DateTimeFormat('ko-KR', { timeStyle: 'short', timeZone: 'Asia/Seoul' })
const dateFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Seoul' })

/** Korean date-time (KST); "기록 없음" for null or an unparsable value. */
export function formatDateTime(value: string | null): string {
  if (!value) return '기록 없음'
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? '기록 없음' : dateFormat.format(d)
}

/** Short form for lists (KST): "오늘 오후 3:20", "어제 오후 9:05", "12월 20일", and with the year when it is not this one. */
export function formatShortDate(value: string | null, now: Date = new Date()): string {
  if (!value) return '기록 없음'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '기록 없음'
  const day = dayParts.format(d)
  if (day === dayParts.format(now)) return `오늘 ${timeFormat.format(d)}`
  if (day === dayParts.format(new Date(now.getTime() - 86_400_000))) return `어제 ${timeFormat.format(d)}`
  const [y, m, dd] = day.split('-').map(Number)
  const text = `${m}월 ${dd}일`
  return day.slice(0, 4) === dayParts.format(now).slice(0, 4) ? text : `${y}년 ${text}`
}
