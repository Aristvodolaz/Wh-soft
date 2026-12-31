import type { MicroMovement, StockStatus } from '../api/micro-api'

/** Inventory quantities are whole numbers in the backend. Fractional units are not supported yet. */
export const MAX_QUANTITY = 1_000_000
export const FRACTIONAL_NOTICE =
  'Количество указывается целым числом. Дробные количества (например, 0,5 кг) пока не поддерживаются.'

export const STATUS_LABEL: Record<StockStatus, string> = {
  IN_STOCK: 'В наличии',
  LOW: 'Мало',
  OUT_OF_STOCK: 'Нет в наличии',
}

export const UNIT_LABEL: Record<string, string> = { PIECE: 'шт', BOX: 'кор', PALLET: 'пал', KG: 'кг', LITER: 'л', METER: 'м' }

export const ISSUE_REASONS = ['Продажа', 'Использование', 'Потеря или порча', 'Другое'] as const

export function newIdempotencyKey(): string {
  return crypto.randomUUID()
}

/** Whole number in [min, MAX_QUANTITY], else null. Rejects 1.5, 1e3, empty and text. */
export function parseWholeNumber(raw: string, min = 0): number | null {
  const text = raw.trim()
  if (!/^\d+$/.test(text)) return null
  const value = Number(text)
  return value >= min && value <= MAX_QUANTITY ? value : null
}

export function operationLabel(m: Pick<MicroMovement, 'type' | 'isOpeningBalance'>): string {
  if (m.isOpeningBalance) return 'Начальный остаток'
  const labels: Record<string, string> = {
    INBOUND: 'Приход',
    OUTBOUND: 'Расход',
    ADJUSTMENT: 'Корректировка',
    RETURN: 'Возврат',
    DAMAGED: 'Списание',
    TRANSFER: 'Перемещение',
  }
  return labels[m.type] ?? m.type
}

/** Signed text so direction is never carried by colour alone. */
export function signedQuantity(m: Pick<MicroMovement, 'type' | 'quantity'>): string {
  return m.type === 'OUTBOUND' || m.type === 'DAMAGED' ? `−${m.quantity}` : m.type === 'ADJUSTMENT' ? `${m.quantity}` : `+${m.quantity}`
}

export function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso))
}

/** Subscription refusals (SubscriptionGuard codes) get a plain Russian explanation instead of the server's English text. */
export function subscriptionErrorText(code: string, status?: string): string {
  if (code !== 'SUBSCRIPTION_READ_ONLY') return 'Доступ компании ограничен администратором платформы. Обратитесь в поддержку.'
  return status === 'EXPIRED'
    ? 'Срок подписки или пробного периода истёк: изменения недоступны. Просмотр и экспорт работают.'
    : 'Включён режим «Только чтение»: изменения недоступны. Просмотр и экспорт работают.'
}

export function errorMessage(error: unknown): string {
  const data = (error as {
    response?: { data?: { message?: string | string[]; code?: string; details?: { subscriptionStatus?: string } } }
  })?.response?.data
  if (data?.code?.startsWith('SUBSCRIPTION_')) return subscriptionErrorText(data.code, data.details?.subscriptionStatus)
  const message = Array.isArray(data?.message) ? data?.message.join('; ') : data?.message
  if (message) return message
  // axios describes its failures in English and for developers.
  if ((error as { isAxiosError?: boolean })?.isAxiosError) {
    return (error as { response?: unknown }).response
      ? 'Не удалось выполнить операцию'
      : 'Нет связи с сервером. Проверьте сеть и повторите'
  }
  return error instanceof Error ? error.message : 'Не удалось выполнить операцию'
}
