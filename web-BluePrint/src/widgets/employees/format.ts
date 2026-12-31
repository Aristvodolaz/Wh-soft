export const percent = (value: number | null) => (value === null ? '—' : `${value}%`)

export function duration(value: number): string {
  const minutes = Math.round(value)
  if (minutes < 60) return `${minutes} мин`
  return minutes % 60 ? `${Math.floor(minutes / 60)} ч ${minutes % 60} мин` : `${minutes / 60} ч`
}

/** YYYY-MM-DD is already a day of the organization, so no zone may move it. */
export const dayLabel = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('ru-RU', {
    timeZone: 'UTC', weekday: 'short', day: '2-digit', month: '2-digit',
  })
