import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SubscriptionDialog, describeChange } from '../components/subscription-dialog'
import { toSubscriptionAction, ACTION_OPTIONS } from '../lib/labels'
import type { OrganizationRow } from '../api/platform-api'

const mutateAsync = jest.fn()
let historyState: Record<string, unknown> = { isPending: false, isError: false, data: [] }

jest.mock('../api/use-platform', () => ({
  useOrganizationHistory: () => historyState,
  useSubscriptionAction: () => ({ mutateAsync, isPending: false }),
}))

const org: OrganizationRow = {
  id: 'o1', name: 'Демо', slug: 'demo', operationalProfile: 'MICRO', industryProfile: 'RETAIL',
  subscriptionStatus: 'TRIAL', effectiveSubscriptionStatus: 'EXPIRED', isActive: true,
  activatedAt: '2027-01-01T00:00:00Z', trialEndsAt: '2027-04-01T00:00:00Z', userCount: 1, timeZone: 'UTC',
}
const all = ['TRIALS_MANAGE', 'SUBSCRIPTIONS_MANAGE']

describe('toSubscriptionAction', () => {
  it('maps options to API actions', () => {
    expect(toSubscriptionAction('status:READ_ONLY', '')).toEqual({ kind: 'status', status: 'READ_ONLY' })
    expect(toSubscriptionAction('resume', '')).toEqual({ kind: 'resume' })
    expect(toSubscriptionAction('extend:MONTH_1', '')).toEqual({ kind: 'extend', preset: 'MONTH_1' })
    expect(toSubscriptionAction('status:EXPIRED', '')).toBeNull()
  })
  it('needs a date for a custom extension', () => {
    expect(toSubscriptionAction('extend:CUSTOM', '')).toBeNull()
    expect(toSubscriptionAction('extend:CUSTOM', '2027-06-15')).toMatchObject({ kind: 'extend', until: expect.any(String) })
  })
  it('lists exactly the presets of the product decision', () => {
    expect(ACTION_OPTIONS.filter((o) => o.value.startsWith('extend:')).map((o) => o.value)).toEqual([
      'extend:DAYS_7', 'extend:DAYS_14', 'extend:DAYS_30', 'extend:MONTH_1', 'extend:MONTH_3', 'extend:CUSTOM',
    ])
  })
})

describe('describeChange', () => {
  it('shows old and new status', () => {
    expect(describeChange({ status: 'TRIAL' }, { status: 'READ_ONLY' })).toBe('Пробный период → Только чтение')
  })
  it('shows the plan and its modules', () => {
    expect(describeChange(null, { plan: 'STARTER', modules: ['SLOTTING'] })).toBe('— → Базовый (Размещение товаров)')
  })
})

describe('SubscriptionDialog', () => {
  beforeEach(() => { mutateAsync.mockReset(); historyState = { isPending: false, isError: false, data: [] } })

  it('shows the effective status as text and the stored one when it differs', () => {
    render(<SubscriptionDialog organization={org} permissions={all} onClose={() => {}} />)
    expect(screen.getByText('Срок подписки истёк')).toBeInTheDocument()
    expect(screen.getByText(/В базе: Пробный период/)).toBeInTheDocument()
  })

  it('shows empty, loading and error history states', () => {
    const { rerender } = render(<SubscriptionDialog organization={org} permissions={all} onClose={() => {}} />)
    expect(screen.getByText('Действий пока нет')).toBeInTheDocument()
    historyState = { isPending: true, isError: false }
    rerender(<SubscriptionDialog organization={org} permissions={all} onClose={() => {}} />)
    expect(screen.getByText('Загрузка…')).toBeInTheDocument()
    historyState = { isPending: false, isError: true, error: new Error('x'), refetch: jest.fn() }
    rerender(<SubscriptionDialog organization={org} permissions={all} onClose={() => {}} />)
    expect(screen.getByText('Не удалось загрузить историю')).toBeInTheDocument()
  })

  it('submits the chosen action with a reason and an idempotency key', async () => {
    mutateAsync.mockResolvedValue({ changed: true })
    render(<SubscriptionDialog organization={org} permissions={all} onClose={() => {}} />)
    await userEvent.type(screen.getByLabelText(/Причина/), 'согласовано')
    await userEvent.click(screen.getByRole('button', { name: 'Применить' }))
    expect(mutateAsync).toHaveBeenCalledWith({
      id: 'o1', action: { kind: 'extend', preset: 'DAYS_7' }, reason: 'согласовано', idempotencyKey: expect.stringMatching(/^sub-/),
    })
    expect(await screen.findByText('Изменение применено.')).toBeInTheDocument()
  })

  it('assigns the basic plan with at most two modules', async () => {
    mutateAsync.mockResolvedValue({ changed: true })
    render(<SubscriptionDialog organization={org} permissions={all} onClose={() => {}} />)
    expect(screen.getByText('Тариф: не назначен')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Действие'), 'plan:STARTER')
    await userEvent.click(screen.getByLabelText('Размещение товаров'))
    await userEvent.click(screen.getByLabelText('3D-погрузка'))
    expect(screen.getByLabelText('Загрузка персонала')).toBeDisabled()
    await userEvent.type(screen.getByLabelText(/Причина/), 'договор 7')
    await userEvent.click(screen.getByRole('button', { name: 'Применить' }))
    expect(mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ action: { kind: 'plan', plan: 'STARTER', modules: ['SLOTTING', 'LOADING'] } }),
    )
  })

  it('installs a licence: shows the organisation number, sends the text and explains the excess', async () => {
    mutateAsync.mockResolvedValue({ changed: true, overLimit: true })
    render(<SubscriptionDialog organization={{ ...org, licenseEndsAt: '2028-02-01T12:00:00Z' }} permissions={all} onClose={() => {}} />)
    expect(screen.getByText(/Лицензия до:/)).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Действие'), 'license')
    expect(screen.getByText('o1')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText(/Причина/), 'договор 7')
    expect(screen.getByRole('button', { name: 'Применить' })).toBeDisabled()
    await userEvent.type(screen.getByLabelText(/Текст лицензии/), ' INVLIC1.a.b ')
    await userEvent.click(screen.getByRole('button', { name: 'Применить' }))
    expect(mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ action: { kind: 'license', license: 'INVLIC1.a.b' } }))
    expect(await screen.findByText(/работа продолжается, но добавить новых нельзя/)).toBeInTheDocument()
  })

  it('changes the time zone', async () => {
    mutateAsync.mockResolvedValue({ changed: true })
    render(<SubscriptionDialog organization={org} permissions={[...all, 'ORGANIZATIONS_EDIT']} onClose={() => {}} />)
    expect(screen.getByText('Часовой пояс: UTC')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Действие'), 'timeZone')
    await userEvent.selectOptions(screen.getByLabelText('Часовой пояс'), 'Europe/Moscow')
    await userEvent.type(screen.getByLabelText(/Причина/), 'клиент в Москве')
    await userEvent.click(screen.getByRole('button', { name: 'Применить' }))
    expect(mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ action: { kind: 'timeZone', timeZone: 'Europe/Moscow' } }),
    )
    expect(describeChange({ timeZone: 'UTC' }, { timeZone: 'Europe/Moscow' })).toBe('UTC → Europe/Moscow')
  })

  it('offers no actions without permissions', () => {
    render(<SubscriptionDialog organization={org} permissions={[]} onClose={() => {}} />)
    expect(screen.getByText('Нет прав на управление подпиской.')).toBeInTheDocument()
  })
})
