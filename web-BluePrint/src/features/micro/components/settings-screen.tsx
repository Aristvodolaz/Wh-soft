'use client'

import { TwoFactorCard } from '@/features/auth/components/two-factor-card'
import { QueryError, Skeleton } from '@/shared/ui'
import { ThemeToggle } from '@/shared/ui/theme-toggle'
import { useCapabilities, useSummary } from '../api/use-micro'
import { formatDateTime } from '../lib/format'
import { PageHeader } from './page-header'

const PROFILE_LABEL = { MICRO: 'MICRO (малый учёт)', BUSINESS: 'BUSINESS', WMS: 'WMS' } as const
const SUBSCRIPTION_LABEL: Record<string, string> = {
  TRIAL: 'Пробный период',
  ACTIVE: 'Активна',
  READ_ONLY: 'Только просмотр',
  EXPIRED: 'Истекла',
  SUSPENDED: 'Приостановлена',
  CANCELLED: 'Отменена',
}

export function SettingsScreen() {
  const org = useSummary()
  const caps = useCapabilities()
  const failed = [org, caps].find((q) => q.isError)

  return (
    <>
      <PageHeader title="Настройки" />
      {failed ? (
        <QueryError query={failed} />
      ) : org.isLoading || caps.isLoading || !caps.data ? (
        <Skeleton className="h-32 max-w-lg" />
      ) : (
        <dl className="grid max-w-lg grid-cols-[auto_1fr] gap-x-6 gap-y-3 text-sm">
          <dt className="text-[color:var(--ds-color-text-secondary)]">Организация</dt>
          <dd>{org.data?.organizationName ?? '—'}</dd>
          <dt className="text-[color:var(--ds-color-text-secondary)]">Профиль</dt>
          <dd>{PROFILE_LABEL[caps.data.operationalProfile]}</dd>
          {caps.data.trialEndsAt && (
            <>
              <dt className="text-[color:var(--ds-color-text-secondary)]">Подписка</dt>
              <dd>
                {SUBSCRIPTION_LABEL[caps.data.subscriptionStatus] ?? caps.data.subscriptionStatus}
                {caps.data.subscriptionStatus === 'TRIAL' && ` до ${formatDateTime(caps.data.trialEndsAt)}`}
                {caps.data.readOnly && '. Изменение остатков недоступно.'}
              </dd>
            </>
          )}
          <dt className="text-[color:var(--ds-color-text-secondary)]">Тема</dt>
          <dd className="flex items-center gap-2"><ThemeToggle /> Переключить светлую и тёмную тему</dd>
        </dl>
      )}
      <div className="mt-6 max-w-2xl"><TwoFactorCard /></div>
    </>
  )
}
