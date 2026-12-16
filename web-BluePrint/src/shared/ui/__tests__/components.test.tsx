import React from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  DataTable,
  ErrorState,
  IconButton,
  InventoryOperationForm,
  Navigation,
  ProductCard,
  ProductListItem,
  QuantityInput,
  StockLevel,
  stockLevelState,
} from '..'

const product = { id: 'p1', name: 'Молоко 3,2%', sku: 'SKU-1', quantity: 4, unit: 'шт', threshold: 5, location: 'A-01' }

describe('IconButton', () => {
  it('has an accessible name from label and defaults to type=button', () => {
    render(<IconButton label="Закрыть" icon={<svg />} />)
    const btn = screen.getByRole('button', { name: 'Закрыть' })
    expect(btn).toHaveAttribute('type', 'button')
  })

  it('is disabled and busy while loading, and does not fire onClick', async () => {
    const onClick = jest.fn()
    render(<IconButton label="Сохранить" icon={<svg />} loading onClick={onClick} />)
    const btn = screen.getByRole('button', { name: 'Сохранить' })
    expect(btn).toBeDisabled()
    expect(btn).toHaveAttribute('aria-busy', 'true')
    await userEvent.click(btn)
    expect(onClick).not.toHaveBeenCalled()
  })
})

describe('QuantityInput', () => {
  it('increments and decrements by step within bounds', async () => {
    const onChange = jest.fn()
    render(<QuantityInput label="Количество" value={2} onChange={onChange} min={0} max={3} />)
    await userEvent.click(screen.getByRole('button', { name: 'Увеличить: Количество' }))
    expect(onChange).toHaveBeenLastCalledWith(3)
  })

  it('disables increase at max and decrease at min', () => {
    const { rerender } = render(<QuantityInput label="Qty" value={3} onChange={() => {}} min={0} max={3} />)
    expect(screen.getByRole('button', { name: 'Увеличить: Qty' })).toBeDisabled()
    rerender(<QuantityInput label="Qty" value={0} onChange={() => {}} min={0} max={3} />)
    expect(screen.getByRole('button', { name: 'Уменьшить: Qty' })).toBeDisabled()
  })

  it('reports empty input as null and links the error to the field', async () => {
    const onChange = jest.fn()
    render(<QuantityInput label="Qty" value={5} onChange={onChange} error="Нужно число" />)
    const input = screen.getByLabelText('Qty')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input.getAttribute('aria-describedby')).toBe(screen.getByText('Нужно число').id)
    await userEvent.clear(input)
    expect(onChange).toHaveBeenLastCalledWith(null)
  })

  it('disables every control when disabled', () => {
    render(<QuantityInput label="Qty" value={1} onChange={() => {}} disabled />)
    expect(screen.getByLabelText('Qty')).toBeDisabled()
    expect(screen.getAllByRole('button')).toHaveLength(2)
    screen.getAllByRole('button').forEach((b) => expect(b).toBeDisabled())
  })
})

describe('ErrorState', () => {
  it('announces the failure with role=alert and shows text', () => {
    render(<ErrorState description="Сервер недоступен" action={<button>Повторить</button>} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Не удалось загрузить данные')
    expect(screen.getByText('Сервер недоступен')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument()
  })
})

describe('StockLevel', () => {
  it('classifies quantity against the threshold', () => {
    expect(stockLevelState(0, 5)).toBe('out')
    expect(stockLevelState(5, 5)).toBe('low')
    expect(stockLevelState(6, 5)).toBe('available')
  })

  it('shows the state as text with the quantity, and a meter when capacity is set', () => {
    render(<StockLevel quantity={4} unit="шт" threshold={5} capacity={10} />)
    expect(screen.getByText('Мало: 4 шт')).toBeInTheDocument()
    const meter = screen.getByRole('meter')
    expect(meter).toHaveAttribute('aria-valuenow', '4')
    expect(meter).toHaveAttribute('aria-valuemax', '10')
  })
})

describe('ProductListItem and ProductCard', () => {
  it('is a button that selects the product when onSelect is given', async () => {
    const onSelect = jest.fn()
    render(<ProductListItem product={product} onSelect={onSelect} />)
    await userEvent.click(screen.getByRole('button', { name: /Молоко/ }))
    expect(onSelect).toHaveBeenCalledWith(product)
  })

  it('renders as plain content without onSelect', () => {
    render(<ProductListItem product={product} />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getByText(/SKU-1/)).toBeInTheDocument()
  })

  it('card shows a busy skeleton while loading and the product when loaded', () => {
    const { rerender } = render(<ProductCard loading />)
    expect(screen.getByLabelText('Загрузка товара')).toHaveAttribute('aria-busy', 'true')
    rerender(<ProductCard product={product} />)
    expect(screen.getByRole('heading', { name: 'Молоко 3,2%' })).toBeInTheDocument()
    expect(screen.getByText('Мало: 4 шт')).toBeInTheDocument()
  })
})

describe('Navigation', () => {
  it('marks only the active link with aria-current and labels the landmark', () => {
    render(<Navigation aria-label="Главное меню" activeHref="/stock" items={[{ href: '/', label: 'Главная' }, { href: '/stock', label: 'Склад', badge: 3 }]} />)
    expect(screen.getByRole('navigation', { name: 'Главное меню' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Склад/ })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: 'Главная' })).not.toHaveAttribute('aria-current')
  })
})

describe('DataTable states', () => {
  const columns = [{ key: 'name', header: 'Название', sortable: true }]
  it('shows an error with its action instead of rows', () => {
    render(<DataTable columns={columns} data={[{ name: 'a' }]} keyExtractor={(r) => r.name} error="Нет связи" errorAction={<button>Повторить</button>} />)
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })
  it('shows a loading status instead of rows', () => {
    render(<DataTable columns={columns} data={[]} keyExtractor={(r) => r.name} loading />)
    expect(screen.getByRole('status', { name: 'Загрузка' })).toBeInTheDocument()
  })
  it('exposes the sort direction with aria-sort', () => {
    render(<DataTable columns={columns} data={[{ name: 'a' }]} keyExtractor={(r) => r.name} sortKey="name" sortDir="asc" caption="Товары" />)
    expect(screen.getByRole('columnheader', { name: 'Название' })).toHaveAttribute('aria-sort', 'ascending')
    expect(screen.getByRole('table', { name: 'Товары' })).toBeInTheDocument()
  })
})

describe('InventoryOperationForm', () => {
  const locations = [{ value: 'L1', label: 'A-01' }]
  const base = { title: 'Приёмка', submitLabel: 'Принять', product, locations }

  it('blocks submit and shows errors when the location is missing', async () => {
    const onSubmit = jest.fn()
    render(<InventoryOperationForm {...base} onSubmit={onSubmit} />)
    await userEvent.click(screen.getByRole('button', { name: 'Принять' }))
    expect(screen.getByText('Выберите ячейку', { selector: 'p' })).toBeInTheDocument()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('rejects a quantity above the caller-supplied maximum', async () => {
    const onSubmit = jest.fn()
    render(<InventoryOperationForm {...base} maxQuantity={3} initialQuantity={5} onSubmit={onSubmit} />)
    await userEvent.selectOptions(screen.getByLabelText('Ячейка'), 'L1')
    await userEvent.click(screen.getByRole('button', { name: 'Принять' }))
    expect(screen.getByText('Не больше 3')).toBeInTheDocument()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('submits the entered values', async () => {
    const onSubmit = jest.fn()
    render(<InventoryOperationForm {...base} initialQuantity={2} onSubmit={onSubmit} />)
    await userEvent.selectOptions(screen.getByLabelText('Ячейка'), 'L1')
    await userEvent.type(screen.getByLabelText('Комментарий'), ' ok ')
    await userEvent.click(screen.getByRole('button', { name: 'Принять' }))
    expect(onSubmit).toHaveBeenCalledWith({ quantity: 2, locationId: 'L1', note: 'ok' })
  })

  it('disables the form while loading and shows a server error', () => {
    const { rerender } = render(<InventoryOperationForm {...base} loading onSubmit={() => {}} />)
    expect(screen.getByRole('button', { name: 'Принять' })).toBeDisabled()
    expect(screen.getByLabelText('Ячейка')).toBeDisabled()
    rerender(<InventoryOperationForm {...base} error="Остаток изменился" onSubmit={() => {}} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Остаток изменился')
  })
})
