import type { Plan, PlanModule, SubscriptionAction, TrialPreset } from '../api/platform-api'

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

/** Terms of the price list. The server enforces them; this text only explains the choice. */
export const PLAN_LABELS: Record<Plan, string> = { STARTER: 'Базовый', BUSINESS: 'Расширенный', ENTERPRISE: 'Корпоративный' }
export const PLAN_TERMS: Record<Plan, string> = {
  STARTER: '1 склад, до 10 активных пользователей, до 2 модулей',
  BUSINESS: '1 склад, до 50 активных пользователей, все модули',
  ENTERPRISE: 'Склады и пользователи без ограничений, все модули',
}
export const MODULE_LABELS: Record<PlanModule, string> = {
  REPLENISHMENT: 'Прогноз и пополнение',
  SLOTTING: 'Размещение товаров',
  WORKFORCE: 'Загрузка персонала',
  LOADING: '3D-погрузка',
}
export const STARTER_MODULES = 2

export const HISTORY_LABELS: Record<string, string> = {
  ORGANIZATION_ACTIVATED: 'Организация активирована',
  SUBSCRIPTION_STATUS_CHANGED: 'Статус подписки изменён',
  SUBSCRIPTION_RESUMED: 'Подписка возобновлена',
  TRIAL_EXTENDED: 'Пробный период продлён',
  PLAN_ASSIGNED: 'Тариф назначен',
  LICENSE_ACTIVATED: 'Лицензия установлена',
  LICENSE_RENEWED: 'Лицензия продлена',
  LICENSE_EXPIRED: 'Срок лицензии истёк',
  LICENSE_INVALID: 'Лицензия повреждена',
  LICENSE_RESTORED: 'Условия лицензии восстановлены',
  TIME_ZONE_CHANGED: 'Часовой пояс изменён',
}

/** What the platform admin can pick. `permission` is the platform permission the server demands. */
export const ACTION_OPTIONS: ReadonlyArray<{ value: string; label: string; permission: string }> = [
  { value: 'extend:DAYS_7', label: 'Продлить триал на 7 дней', permission: 'TRIALS_MANAGE' },
  { value: 'extend:DAYS_14', label: 'Продлить триал на 14 дней', permission: 'TRIALS_MANAGE' },
  { value: 'extend:DAYS_30', label: 'Продлить триал на 30 дней', permission: 'TRIALS_MANAGE' },
  { value: 'extend:MONTH_1', label: 'Продлить триал на 1 календарный месяц', permission: 'TRIALS_MANAGE' },
  { value: 'extend:MONTH_3', label: 'Продлить триал на 3 календарных месяца', permission: 'TRIALS_MANAGE' },
  { value: 'extend:CUSTOM', label: 'Продлить триал до выбранной даты', permission: 'TRIALS_MANAGE' },
  { value: 'license', label: 'Установить или продлить лицензию', permission: 'SUBSCRIPTIONS_MANAGE' },
  { value: 'plan:STARTER', label: 'Назначить тариф «Базовый»', permission: 'SUBSCRIPTIONS_MANAGE' },
  { value: 'plan:BUSINESS', label: 'Назначить тариф «Расширенный»', permission: 'SUBSCRIPTIONS_MANAGE' },
  { value: 'plan:ENTERPRISE', label: 'Назначить тариф «Корпоративный»', permission: 'SUBSCRIPTIONS_MANAGE' },
  { value: 'status:ACTIVE', label: 'Перевести на коммерческую подписку', permission: 'SUBSCRIPTIONS_MANAGE' },
  { value: 'status:READ_ONLY', label: 'Только чтение', permission: 'SUBSCRIPTIONS_MANAGE' },
  { value: 'status:SUSPENDED', label: 'Приостановить', permission: 'SUBSCRIPTIONS_MANAGE' },
  { value: 'resume', label: 'Возобновить', permission: 'SUBSCRIPTIONS_MANAGE' },
  { value: 'timeZone', label: 'Изменить часовой пояс', permission: 'ORGANIZATIONS_EDIT' },
]

/** Zone of this browser: the default for a new organisation. */
export const browserTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

/** Every zone to choose from. UTC and the given ones are added: the browser's list may lack them. */
export function timeZones(...extra: string[]): string[] {
  return [...new Set(['UTC', ...extra, ...Intl.supportedValuesOf('timeZone')])].sort()
}

/** Turns the selected option (with the date for CUSTOM, the modules for STARTER or the zone) into an API action. Null when input is incomplete. */
export function toSubscriptionAction(value: string, untilDate: string, modules: PlanModule[] = [], timeZone = '', license = ''): SubscriptionAction | null {
  if (value === 'timeZone') return timeZone ? { kind: 'timeZone', timeZone } : null
  if (value === 'license') return license.trim() ? { kind: 'license', license: license.trim() } : null
  if (value === 'resume') return { kind: 'resume' }
  const [kind, arg] = value.split(':')
  if (kind === 'status' && (arg === 'ACTIVE' || arg === 'READ_ONLY' || arg === 'SUSPENDED')) return { kind: 'status', status: arg }
  if (kind === 'plan' && arg && arg in PLAN_LABELS) {
    return arg === 'STARTER' ? { kind, plan: arg, modules } : { kind, plan: arg as Plan }
  }
  if (kind === 'extend' && arg === 'CUSTOM') {
    // End of the chosen day in the browser's zone: a date-only input must not end the trial hours early.
    const until = untilDate ? new Date(`${untilDate}T23:59:59`) : null
    return until && !Number.isNaN(until.getTime()) ? { kind: 'extend', until: until.toISOString() } : null
  }
  if (kind === 'extend' && arg) return { kind: 'extend', preset: arg as TrialPreset }
  return null
}

export function newActionKey(): string {
  return `sub-${crypto.randomUUID()}`
}
