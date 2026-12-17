/** Russian labels for platform administration. Statuses always carry text, never colour alone. */

export const PROFILE_LABELS: Record<string, string> = {
  MICRO: 'Микро',
  BUSINESS: 'Бизнес',
  WMS: 'Склад (WMS)',
}

export const INDUSTRY_LABELS: Record<string, string> = {
  GENERAL: 'Общая',
  RETAIL: 'Розничная торговля',
  AUTOMOTIVE_SERVICES: 'Автосервис',
  REPAIR_SERVICES: 'Ремонт',
  ECOMMERCE: 'Интернет-торговля',
  MANUFACTURING: 'Производство',
  WHOLESALE: 'Опт',
  WAREHOUSE_LOGISTICS: 'Складская логистика',
}

export const SUBSCRIPTION_LABELS: Record<string, string> = {
  PENDING: 'Ожидает активации',
  TRIAL: 'Пробный период',
  ACTIVE: 'Оплачена',
  EXPIRED: 'Срок истёк',
  READ_ONLY: 'Только чтение',
  SUSPENDED: 'Приостановлена',
  CANCELLED: 'Отменена',
}

/** Badge variant per subscription status, from the existing Badge component. */
export const SUBSCRIPTION_BADGE: Record<string, 'default' | 'pending' | 'in-progress' | 'active' | 'cancelled'> = {
  PENDING: 'pending',
  TRIAL: 'in-progress',
  ACTIVE: 'active',
  EXPIRED: 'cancelled',
  READ_ONLY: 'default',
  SUSPENDED: 'cancelled',
  CANCELLED: 'cancelled',
}

/** Whether a permission list (from GET /platform/me) includes the given permission. */
export function can(permissions: readonly string[] | undefined, permission: string): boolean {
  return permissions?.includes(permission) ?? false
}

/** A fresh idempotency key for one creation attempt. Reuse it on retry of the same attempt. */
export function newProvisioningKey(): string {
  return `prov-${crypto.randomUUID()}`
}
