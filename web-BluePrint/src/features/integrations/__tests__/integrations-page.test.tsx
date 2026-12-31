import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import IntegrationsPage from '@/app/(dashboard)/integrations/page'

const create = jest.fn()
const revoke = jest.fn()
const useExchangeLog = jest.fn((errorsOnly: boolean) => ({
  isPending: false, isError: false, isFetching: false, refetch: jest.fn(),
  data: errorsOnly ? [{ id: '5', createdAt: '2027-01-01T00:00:00Z', keyName: '1С', operation: 'POST orders', reference: 'ERP-7', items: 1, status: 422, code: 'UNPROCESSABLE_ENTITY', message: 'Нет товара', durationMs: 4, resolvedAt: null }] : [],
}))
const key = { id: 'k1', name: '1С', keyPrefix: 'inv_abcdef', canWrite: true, createdAt: '2027-01-01T00:00:00Z', lastUsedAt: null, revokedAt: null }

jest.mock('../api/use-integration-keys', () => ({
  useExchangeLog: (errorsOnly: boolean) => useExchangeLog(errorsOnly),
  useIntegrationKeys: () => ({ isPending: false, isError: false, data: [key, { ...key, id: 'k2', name: 'Старый', revokedAt: '2027-01-02T00:00:00Z' }] }),
  useCreateIntegrationKey: () => ({ mutateAsync: create, isPending: false, isError: false }),
  useRevokeIntegrationKey: () => ({ mutateAsync: revoke, isPending: false, isError: false, reset: jest.fn() }),
}))

describe('IntegrationsPage', () => {
  it('shows a new key once', async () => {
    create.mockResolvedValue({ ...key, key: 'inv_secret' })
    render(<IntegrationsPage />)
    await userEvent.type(screen.getByLabelText(/Название/), 'Магазин')
    await userEvent.selectOptions(screen.getByLabelText('Доступ'), 'write')
    await userEvent.click(screen.getByRole('button', { name: 'Создать ключ' }))
    expect(create).toHaveBeenCalledWith({ name: 'Магазин', canWrite: true })
    expect(await screen.findByDisplayValue('inv_secret')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Готово' }))
    expect(screen.queryByDisplayValue('inv_secret')).not.toBeInTheDocument()
  })

  it('starts the journal with unsettled errors and explains them in text', async () => {
    render(<IntegrationsPage />)
    expect(screen.getByText('ERP-7')).toBeInTheDocument()
    expect(screen.getByText('Ошибка 422')).toBeInTheDocument()
    expect(screen.getByText('Нет товара')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Показать'), 'all')
    expect(screen.getByText('Записей пока нет')).toBeInTheDocument()
  })

  it('revokes only after a confirmation and does not claim ready connectors', async () => {
    revoke.mockResolvedValue(undefined)
    render(<IntegrationsPage />)
    expect(screen.getByText('Отозван')).toBeInTheDocument()
    expect(screen.getByText(/Готовых коннекторов к 1С, Wildberries, Ozon и СДЭК нет/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Отозвать ключ 1С' }))
    expect(revoke).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Отозвать' }))
    expect(revoke).toHaveBeenCalledWith('k1')
  })
})
