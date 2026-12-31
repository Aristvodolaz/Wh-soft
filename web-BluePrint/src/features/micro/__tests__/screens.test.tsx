import { fireEvent, render, screen, waitFor } from '@/__tests__/test-utils'
import { microApi, type MicroProduct } from '../api/micro-api'
import { CreateProductScreen } from '../components/create-product-screen'
import { HomeScreen } from '../components/home-screen'
import { OperationsScreen } from '../components/operations-screen'

jest.mock('../api/micro-api', () => ({
  microApi: {
    summary: jest.fn(),
    listProducts: jest.fn(),
    createProduct: jest.fn(),
    receive: jest.fn(),
    issue: jest.fn(),
    history: jest.fn(),
    capabilities: jest.fn(),
    getProduct: jest.fn(),
  },
}))
const api = microApi as jest.Mocked<typeof microApi>

const product: MicroProduct = {
  id: 'p1', sku: 'P-1', name: 'Виджет', barcode: null, unit: 'PIECE', lowStockThreshold: 0,
  quantity: 12, reserved: 0, available: 12, status: 'IN_STOCK', createdAt: '2026-12-16T10:00:00.000Z',
}

beforeEach(() => jest.clearAllMocks())

describe('HomeScreen', () => {
  it('shows only numbers the API returned', async () => {
    api.summary.mockResolvedValue({ organizationName: 'Тест', productCount: 7, lowStockCount: 2, outOfStockCount: 1, recent: [] })
    render(<HomeScreen />)
    expect(await screen.findByText('7')).toBeInTheDocument()
    expect(screen.getByText('Операций пока нет')).toBeInTheDocument()
  })
})

describe('CreateProductScreen', () => {
  it('states that fractions are unsupported and refuses a fractional opening balance', async () => {
    render(<CreateProductScreen />)
    expect(screen.getByText(/Дробные количества.*не поддерживаются/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(/Название/), { target: { value: 'Виджет' } })
    fireEvent.change(screen.getByLabelText('Начальный остаток'), { target: { value: '2.5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Создать товар' }))
    expect(await screen.findByText('Целое число от 0')).toBeInTheDocument()
    expect(api.createProduct).not.toHaveBeenCalled()
  })

  it('sends the command with an idempotency key', async () => {
    api.createProduct.mockResolvedValue({ product, movementId: 'm1', replayed: false })
    render(<CreateProductScreen />)
    fireEvent.change(screen.getByLabelText(/Название/), { target: { value: ' Виджет ' } })
    fireEvent.change(screen.getByLabelText('Начальный остаток'), { target: { value: '10' } })
    fireEvent.click(screen.getByRole('button', { name: 'Создать товар' }))
    await waitFor(() => expect(api.createProduct).toHaveBeenCalledTimes(1))
    expect(api.createProduct.mock.calls[0][0]).toMatchObject({ name: 'Виджет', openingBalance: 10, unit: 'PIECE' })
    expect(api.createProduct.mock.calls[0][0].idempotencyKey).toMatch(/^[0-9a-f-]{36}$/)
  })
})

describe('OperationsScreen', () => {
  it('receive: review, confirm, then shows the server balance', async () => {
    api.listProducts.mockResolvedValue({ items: [product], total: 1 })
    api.receive.mockResolvedValue({ product: { ...product, quantity: 17 }, movementId: 'm2', replayed: false })
    render(<OperationsScreen />)
    fireEvent.change(await screen.findByLabelText('Товар'), { target: { value: 'p1' } })
    fireEvent.change(screen.getByLabelText('Количество'), { target: { value: '5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Проверить' }))
    expect(await screen.findByText(/Остаток станет 17/)).toBeInTheDocument()
    expect(api.receive).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }))
    expect(await screen.findByText('Операция выполнена.')).toBeInTheDocument()
    expect(screen.getByText(/остаток 17/)).toBeInTheDocument()
  })

  it('issue: needs a reason and refuses more than is available', async () => {
    api.listProducts.mockResolvedValue({ items: [product], total: 1 })
    render(<OperationsScreen />)
    fireEvent.click(await screen.findByRole('button', { name: 'Расход' }))
    fireEvent.change(screen.getByLabelText('Товар'), { target: { value: 'p1' } })
    fireEvent.change(screen.getByLabelText('Количество'), { target: { value: '99' } })
    fireEvent.click(screen.getByRole('button', { name: 'Проверить' }))
    expect(await screen.findByText('Доступно только 12')).toBeInTheDocument()
    expect(screen.getByText('Укажите причину')).toBeInTheDocument()
    expect(api.issue).not.toHaveBeenCalled()
  })

  it('a repeated confirm after a failure reuses the same idempotency key', async () => {
    api.listProducts.mockResolvedValue({ items: [product], total: 1 })
    api.receive.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({ product, movementId: 'm3', replayed: true })
    render(<OperationsScreen />)
    fireEvent.change(await screen.findByLabelText('Товар'), { target: { value: 'p1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Проверить' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить' }))
    await screen.findByText('Операция не выполнена')
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }))
    expect(await screen.findByText(/уже была выполнена ранее/)).toBeInTheDocument()
    expect(api.receive.mock.calls[0][0].idempotencyKey).toBe(api.receive.mock.calls[1][0].idempotencyKey)
  })
})
