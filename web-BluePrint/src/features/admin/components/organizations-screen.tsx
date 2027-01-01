'use client'

import { useState, type FormEvent } from 'react'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'
import { SubscriptionStatus, type SubscriptionState } from '@/shared/ui'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Modal } from '@/shared/ui/modal'
import { Table } from '@/shared/ui/table'
import { SubscriptionDialog } from './subscription-dialog'
import { Pagination } from '@/shared/ui/pagination'
import { SearchInput } from '@/shared/ui/search-input'
import { formatDate } from '@/shared/lib/format'
import type { PlatformMe, OrganizationRow, CreateOrganizationBody } from '../api/platform-api'
import {
  useOrganizations,
  useCreateOrganization,
  useActivateOrganization,
  useInviteAdministrator,
} from '../api/use-platform'
import {
  PROFILE_LABELS,
  INDUSTRY_LABELS,
  browserTimeZone,
  can,
  newProvisioningKey,
  timeZones,
} from '../lib/labels'

const PAGE_SIZE = 25

/** The server's error message when it sent one (Nest puts it in response.data.message). */
export function errorMessage(err: unknown): string {
  const message = (err as { response?: { data?: { message?: string | string[] } } })?.response?.data?.message
  if (Array.isArray(message)) return message.join(', ')
  return message ?? 'Не удалось выполнить действие. Попробуйте ещё раз.'
}

export function OrganizationsScreen({ me }: { me: PlatformMe }) {
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [creating, setCreating] = useState(false)
  const [inviteFor, setInviteFor] = useState<OrganizationRow | null>(null)
  const [subscriptionFor, setSubscriptionFor] = useState<OrganizationRow | null>(null)
  const [activating, setActivating] = useState<OrganizationRow | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const list = useOrganizations({ page, pageSize: PAGE_SIZE, search })
  const activate = useActivateOrganization()
  const canCreate = can(me.permissions, 'ORGANIZATIONS_CREATE')
  const canActivate = can(me.permissions, 'ORGANIZATIONS_ACTIVATE')
  const canInvite = can(me.permissions, 'INVITATIONS_CREATE')
  const canSubscriptions = can(me.permissions, 'SUBSCRIPTIONS_MANAGE')
  const canTrials = can(me.permissions, 'TRIALS_MANAGE')

  const rows = list.data?.items ?? []

  const [timeZone, setTimeZone] = useState(browserTimeZone)
  const onActivate = async (row: OrganizationRow) => {
    setActionError(null)
    try {
      await activate.mutateAsync({ id: row.id, timeZone })
    } catch (err) {
      setActionError(errorMessage(err))
    }
  }

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-neutral-900 dark:text-neutral-50">Организации</h1>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            {list.data ? `Всего: ${list.data.total}` : 'Загрузка…'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput
            value={search}
            onChange={(value) => {
              setSearch(value)
              setPage(1)
            }}
            placeholder="Название или код"
          />
          {canCreate && <Button onClick={() => setCreating(true)}>Создать организацию</Button>}
        </div>
      </header>

      {actionError && (
        <p role="alert" className="rounded-md bg-danger-50 px-3 py-2 text-sm text-danger-700 dark:bg-danger-950 dark:text-danger-400">
          {actionError}
        </p>
      )}

      <Table<OrganizationRow>
        caption="Организации платформы"
        data={rows}
        keyExtractor={(r) => r.id}
        loading={list.isPending}
        error={list.isError ? errorMessage(list.error) : undefined}
        errorAction={<Button variant="secondary" size="sm" onClick={() => list.refetch()}>Повторить</Button>}
        emptyMessage={search ? 'Ничего не найдено' : 'Организаций пока нет'}
        columns={[
          {
            key: 'name',
            header: 'Название',
            render: (r) => (
              <div>
                <div className="font-medium text-neutral-900 dark:text-neutral-50">{r.name}</div>
                <div className="font-mono text-xs text-neutral-500">{r.slug}</div>
              </div>
            ),
          },
          {
            key: 'operationalProfile',
            header: 'Профиль',
            render: (r) => `${PROFILE_LABELS[r.operationalProfile] ?? r.operationalProfile} · ${INDUSTRY_LABELS[r.industryProfile] ?? r.industryProfile}`,
          },
          {
            key: 'subscriptionStatus',
            header: 'Подписка',
            // Shared status chip: icon + text, same as the client sees in MICRO.
            render: (r) => <SubscriptionStatus status={r.effectiveSubscriptionStatus as SubscriptionState} />,
          },
          {
            key: 'isActive',
            header: 'Доступ',
            render: (r) => (r.isActive ? 'Включён' : 'Приостановлен'),
          },
          { key: 'userCount', header: 'Пользователи', render: (r) => r.userCount },
          {
            key: 'trialEndsAt',
            header: 'Пробный период до',
            render: (r) => (r.trialEndsAt ? formatDate(r.trialEndsAt) : '—'),
          },
          {
            key: 'actions',
            header: 'Действия',
            render: (r) => (
              <div className="flex gap-2">
                {!r.activatedAt && canActivate && r.isActive && (
                  <Button size="sm" variant="secondary" onClick={() => { setTimeZone(browserTimeZone()); setActivating(r) }} disabled={activate.isPending}>
                    Активировать
                  </Button>
                )}
                {r.activatedAt && (canSubscriptions || canTrials) && (
                  <Button size="sm" variant="secondary" onClick={() => setSubscriptionFor(r)}>
                    Подписка
                  </Button>
                )}
                {r.activatedAt && canInvite && (
                  <Button size="sm" variant="secondary" className="whitespace-nowrap" onClick={() => setInviteFor(r)}>
                    Пригласить администратора
                  </Button>
                )}
              </div>
            ),
          },
        ]}
      />

      {list.data && (
        <Pagination page={page} total={list.data.total} pageSize={PAGE_SIZE} onPageChange={setPage} />
      )}

      <CreateOrganizationDialog open={creating} onClose={() => setCreating(false)} />
      <InviteDialog organization={inviteFor} onClose={() => setInviteFor(null)} />
      {/* Fresh row from the refetched list, so the dialog shows the state after an action, not the snapshot from opening. */}
      <ConfirmDialog
        open={activating !== null}
        onClose={() => setActivating(null)}
        onConfirm={() => activating && onActivate(activating)}
        title={`Активировать «${activating?.name ?? ''}»?`}
        confirmLabel="Активировать"
      >
        <p>Пробный период начнётся сразу и больше не перезапустится. Он закончится через три календарных месяца по времени клиента.</p>
        <div className="mt-3">
          <Select label="Часовой пояс клиента" value={timeZone} onChange={(e) => setTimeZone(e.target.value)}>
            {timeZones(timeZone).map((z) => (
              <option key={z} value={z}>{z}</option>
            ))}
          </Select>
        </div>
      </ConfirmDialog>
      <SubscriptionDialog organization={subscriptionFor && (rows.find((r) => r.id === subscriptionFor.id) ?? subscriptionFor)} permissions={me.permissions} onClose={() => setSubscriptionFor(null)} />
    </section>
  )
}

function CreateOrganizationDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const create = useCreateOrganization()
  const [form, setForm] = useState<Omit<CreateOrganizationBody, 'provisioningKey'>>({
    name: '',
    slug: '',
    operationalProfile: 'MICRO',
    industryProfile: 'RETAIL',
  })
  // One key per attempt: a retry after a timeout reuses it, so the server cannot create two organisations.
  const [attemptKey, setAttemptKey] = useState(newProvisioningKey)
  const [error, setError] = useState<string | null>(null)

  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }))

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    try {
      await create.mutateAsync({ ...form, provisioningKey: attemptKey })
      setForm({ name: '', slug: '', operationalProfile: 'MICRO', industryProfile: 'RETAIL' })
      setAttemptKey(newProvisioningKey())
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Новая организация">
      <form onSubmit={submit} className="p-6 space-y-4">
        <Input label="Название" value={form.name} onChange={set('name')} required minLength={2} maxLength={255} />
        <Input
          label="Код (латиница, цифры и дефисы)"
          value={form.slug}
          onChange={set('slug')}
          required
          pattern="[a-z0-9]+(-[a-z0-9]+)*"
          minLength={2}
          maxLength={100}
        />
        <Select label="Профиль" value={form.operationalProfile} onChange={set('operationalProfile')}>
          {Object.entries(PROFILE_LABELS).map(([v, l]) => (
            <option key={v} value={v}>{l}</option>
          ))}
        </Select>
        <Select label="Отрасль" value={form.industryProfile} onChange={set('industryProfile')}>
          {Object.entries(INDUSTRY_LABELS).map(([v, l]) => (
            <option key={v} value={v}>{l}</option>
          ))}
        </Select>
        {error && <p role="alert" className="text-sm text-danger-700 dark:text-danger-400">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Отмена</Button>
          <Button type="submit" disabled={create.isPending}>Создать</Button>
        </div>
      </form>
    </Modal>
  )
}

function InviteDialog({ organization, onClose }: { organization: OrganizationRow | null; onClose: () => void }) {
  const invite = useInviteAdministrator()
  const [email, setEmail] = useState('')
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [token, setToken] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const close = () => {
    // The token lives only in this dialog's state. Drop it when the dialog closes.
    setToken(null)
    setEmail('')
    setFirstName('')
    setLastName('')
    setError(null)
    setCopied(false)
    onClose()
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!organization) return
    setError(null)
    try {
      const issued = await invite.mutateAsync({ id: organization.id, email, firstName, lastName })
      setToken(issued.token)
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const copy = async () => {
    if (!token) return
    await navigator.clipboard.writeText(token)
    setCopied(true)
  }

  return (
    <Modal open={organization !== null} onClose={close} title={organization ? `Администратор: ${organization.name}` : ''}>
      {token ? (
        <div className="p-6 space-y-4">
          <p className="text-sm text-warning-700 dark:text-warning-400">
            Токен показан один раз. Передайте его администратору организации по безопасному каналу. Повторно его увидеть нельзя.
          </p>
          <Input label="Токен приглашения" value={token} readOnly onFocus={(e) => e.currentTarget.select()} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={copy}>{copied ? 'Скопировано' : 'Скопировать'}</Button>
            <Button onClick={close}>Готово</Button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="p-6 space-y-4">
          <Input label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          <Input label="Имя" value={firstName} onChange={(e) => setFirstName(e.target.value)} required maxLength={100} />
          <Input label="Фамилия" value={lastName} onChange={(e) => setLastName(e.target.value)} required maxLength={100} />
          {error && <p role="alert" className="text-sm text-danger-700 dark:text-danger-400">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={close}>Отмена</Button>
            <Button type="submit" disabled={invite.isPending}>Создать приглашение</Button>
          </div>
        </form>
      )}
    </Modal>
  )
}
