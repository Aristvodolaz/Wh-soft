'use client'

import { useState, type FormEvent } from 'react'
import { History, Loader2, ShieldAlert } from 'lucide-react'
import { SubscriptionStatus, type SubscriptionState } from '@/shared/ui'
import { Button } from '@/shared/ui/button'
import { EmptyState } from '@/shared/ui/empty-state'
import { ErrorState } from '@/shared/ui/error-state'
import { Input } from '@/shared/ui/input'
import { Modal } from '@/shared/ui/modal'
import { Select } from '@/shared/ui/select'
import { formatDate, formatDateTime } from '@/shared/lib/format'
import type { OrganizationRow, Plan, PlanModule } from '../api/platform-api'
import { useOrganizationHistory, useSubscriptionAction } from '../api/use-platform'
import {
  ACTION_OPTIONS,
  browserTimeZone,
  can,
  HISTORY_LABELS,
  MODULE_LABELS,
  newActionKey,
  PLAN_LABELS,
  PLAN_TERMS,
  STARTER_MODULES,
  SUBSCRIPTION_LABELS,
  timeZones,
  toSubscriptionAction,
} from '../lib/labels'
import { errorMessage } from './organizations-screen'

/** Subscription and trial actions of one organisation, with its administrative history. */
export function SubscriptionDialog({
  organization,
  permissions,
  onClose,
}: {
  organization: OrganizationRow | null
  permissions: readonly string[]
  onClose: () => void
}) {
  const history = useOrganizationHistory(organization?.id ?? null)
  const act = useSubscriptionAction()
  const options = ACTION_OPTIONS.filter((o) => can(permissions, o.permission))
  const [choice, setChoice] = useState('')
  const [untilDate, setUntilDate] = useState('')
  const [modules, setModules] = useState<PlanModule[]>([])
  const [zone, setZone] = useState(browserTimeZone)
  const [license, setLicense] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  // One key per attempt: a retry after a timeout cannot apply the action twice. A new attempt gets a new key.
  const [attemptKey, setAttemptKey] = useState(newActionKey)

  const selected = choice || options[0]?.value || ''
  const action = toSubscriptionAction(selected, untilDate, modules, zone, license)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!organization || !action) return
    setError(null)
    setNotice(null)
    try {
      const r = await act.mutateAsync({ id: organization.id, action, reason: reason.trim(), idempotencyKey: attemptKey })
      setNotice(r.overLimit ? 'Лицензия установлена. Пользователей или складов больше, чем в ней указано: работа продолжается, но добавить новых нельзя.' : r.changed ? 'Изменение применено.' : 'Без изменений: организация уже в этом состоянии.')
      setReason('')
      setLicense('')
      setAttemptKey(newActionKey())
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const status = organization?.effectiveSubscriptionStatus ?? ''

  return (
    <Modal open={organization !== null} onClose={onClose} title={organization ? `Подписка: ${organization.name}` : ''}>
      {organization && (
        <div className="p-6 space-y-5">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            {status && <SubscriptionStatus status={status as SubscriptionState} />}
            {organization.subscriptionStatus !== status && (
              <span className="text-neutral-600 dark:text-neutral-400">
                В базе: {SUBSCRIPTION_LABELS[organization.subscriptionStatus] ?? organization.subscriptionStatus}
              </span>
            )}
            <span className="text-neutral-600 dark:text-neutral-400">
              Пробный период до: {organization.trialEndsAt ? formatDate(organization.trialEndsAt) : '—'}
            </span>
            {organization.licenseEndsAt && (
              <span className="text-neutral-600 dark:text-neutral-400">Лицензия до: {formatDate(organization.licenseEndsAt)}</span>
            )}
            <span className="text-neutral-600 dark:text-neutral-400">Тариф: {describePlan(organization.plan, organization.planModules)}</span>
            <span className="text-neutral-600 dark:text-neutral-400">Часовой пояс: {organization.timeZone}</span>
          </div>
          {!organization.isActive && (
            <p className="flex items-center gap-2 text-sm text-warning-700 dark:text-warning-400">
              <ShieldAlert aria-hidden="true" className="h-4 w-4" />
              Доступ организации заблокирован. Сначала снимите блокировку.
            </p>
          )}

          {options.length === 0 ? (
            <p className="text-sm text-neutral-600 dark:text-neutral-400">Нет прав на управление подпиской.</p>
          ) : (
            <form onSubmit={submit} className="space-y-3">
              <Select label="Действие" value={selected} onChange={(e) => setChoice(e.target.value)}>
                {options.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </Select>
              {selected === 'extend:CUSTOM' && (
                <Input label="Продлить до даты" type="date" value={untilDate} onChange={(e) => setUntilDate(e.target.value)} required />
              )}
              {selected === 'timeZone' && (
                <>
                  <Select label="Часовой пояс" value={zone} onChange={(e) => setZone(e.target.value)}>
                    {timeZones(zone, organization.timeZone).map((z) => (
                      <option key={z} value={z}>{z}</option>
                    ))}
                  </Select>
                  <p className="text-sm text-neutral-600 dark:text-neutral-400">
                    По нему считаются сутки в отчётах, прогнозах и на главной панели. Прошлые периоды тоже пересчитаются.
                  </p>
                </>
              )}
              {selected === 'license' && (
                <>
                  <p className="text-sm text-neutral-600 dark:text-neutral-400">
                    Номер организации для запроса лицензии: <code className="select-all break-all font-mono-sku text-xs">{organization.id}</code>
                  </p>
                  <Input label="Текст лицензии" value={license} onChange={(e) => setLicense(e.target.value)} required autoComplete="off" />
                </>
              )}
              {selected.startsWith('plan:') && (
                <p className="text-sm text-neutral-600 dark:text-neutral-400">
                  {PLAN_TERMS[selected.slice(5) as Plan]}. Во время пробного периода открыты все модули.
                </p>
              )}
              {selected === 'plan:STARTER' && (
                <fieldset className="space-y-2 text-sm text-neutral-800 dark:text-neutral-200">
                  <legend className="mb-1 font-medium">Модули тарифа, не больше {STARTER_MODULES}</legend>
                  {(Object.keys(MODULE_LABELS) as PlanModule[]).map((m) => {
                    const on = modules.includes(m)
                    return (
                      <label key={m} className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={!on && modules.length >= STARTER_MODULES}
                          onChange={() => setModules(on ? modules.filter((x) => x !== m) : [...modules, m])}
                        />
                        {MODULE_LABELS[m]}
                      </label>
                    )
                  })}
                </fieldset>
              )}
              <Input label="Причина" value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} maxLength={500} />
              {error && <p role="alert" className="text-sm text-danger-700 dark:text-danger-400">{error}</p>}
              {notice && <p role="status" className="text-sm text-success-700 dark:text-success-400">{notice}</p>}
              <div className="flex justify-end">
                <Button type="submit" disabled={act.isPending || !action || reason.trim().length < 3}>
                  Применить
                </Button>
              </div>
            </form>
          )}

          <div>
            <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-neutral-900 dark:text-neutral-50">
              <History aria-hidden="true" className="h-4 w-4" />
              История действий
            </h3>
            {history.isPending ? (
              <p className="flex items-center gap-2 text-sm text-neutral-600 dark:text-neutral-400">
                <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin motion-reduce:animate-none" />
                Загрузка…
              </p>
            ) : history.isError ? (
              <ErrorState
                title="Не удалось загрузить историю"
                description={errorMessage(history.error)}
                action={<Button size="sm" variant="secondary" onClick={() => history.refetch()}>Повторить</Button>}
                className="py-6"
              />
            ) : history.data.length === 0 ? (
              <EmptyState icon={<History className="h-8 w-8" />} title="Действий пока нет" className="py-6" />
            ) : (
              <ul className="max-h-64 space-y-2 overflow-y-auto text-sm">
                {history.data.map((h) => (
                  <li key={h.id} className="rounded-md border border-neutral-200 px-3 py-2 dark:border-neutral-700">
                    <div className="font-medium text-neutral-900 dark:text-neutral-50">{HISTORY_LABELS[h.operation] ?? h.operation}</div>
                    <div className="text-neutral-600 dark:text-neutral-400">
                      {formatDateTime(h.createdAt)} · {h.actorEmail ?? (/^[0-]+$/.test(h.actorUserId) ? 'система' : h.actorUserId)}
                    </div>
                    {(h.previousValues || h.newValues) && (
                      <div className="text-neutral-600 dark:text-neutral-400">{describeChange(h.previousValues, h.newValues)}</div>
                    )}
                    {h.reason && <div className="text-neutral-700 dark:text-neutral-300">Причина: {h.reason}</div>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Modal>
  )
}

function describePlan(plan: unknown, modules: unknown): string {
  if (typeof plan !== 'string') return 'не назначен'
  const names = Array.isArray(modules) ? modules.map((m) => MODULE_LABELS[m as PlanModule] ?? m).join(', ') || 'без модулей' : ''
  return `${PLAN_LABELS[plan as Plan] ?? plan}${names ? ` (${names})` : ''}`
}

/** "Было → Стало" for the fields an action changes. Other audit fields (keys, presets) are not shown. */
export function describeChange(prev: Record<string, unknown> | null, next: Record<string, unknown> | null): string {
  const show = (v: Record<string, unknown> | null) => {
    const parts: string[] = []
    if (typeof v?.status === 'string') parts.push(SUBSCRIPTION_LABELS[v.status] ?? v.status)
    if (v && 'plan' in v) parts.push(describePlan(v.plan, v.modules))
    if (typeof v?.timeZone === 'string') parts.push(v.timeZone)
    if (typeof v?.trialEndsAt === 'string') parts.push(`до ${formatDate(v.trialEndsAt)}`)
    if (typeof v?.licenseEndsAt === 'string') parts.push(`лицензия до ${formatDate(v.licenseEndsAt)}`)
    return parts.join(', ') || '—'
  }
  return `${show(prev)} → ${show(next)}`
}
