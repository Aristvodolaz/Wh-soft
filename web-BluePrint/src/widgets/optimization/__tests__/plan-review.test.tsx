import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ClassifiedProduct, SlottingPlan } from '@/features/optimization/api/use-slotting'
import { ClassMatrix } from '../class-matrix'
import { PlanReview } from '../plan-review'
import { SlottingEffect } from '../slotting-effect'
import { SlottingSettings } from '../slotting-settings'

const product = (over: Partial<ClassifiedProduct> = {}): ClassifiedProduct => ({
  productId: 'p', sku: 'SKU-P', abc: 'A', xyz: 'X', picks: 5, reason: 'Строк отбора: 5', zone: 'GOLD', warnings: [], ...over,
})
const rest = { reason: 'Ближе к отгрузке на 4 м', queued: false, viaCode: null, manualReason: null, warnings: [] }
const plan: SlottingPlan = {
  planId: 'plan-1',
  applicable: 1,
  baselineTravelM: 1449.6,
  proposedTravelM: 536.4,
  savedTravelM: 913.2,
  reductionPct: 63,
  classified: [product()],
  unaddressedCells: 0,
  blocked: [],
  skippedSkus: ['Z-1', 'Z-2', 'Z-3', 'Z-4', 'Z-5', 'Z-6'].map((sku) => ({ productId: sku, sku, reason: 'Зарезервирован под заказ' })),
  moves: [
    { productId: 'a', sku: 'SKU-A', abc: 'A', xyz: 'X', fromCode: 'D-1', toCode: 'A-1', savedTravelM: 592.8, quantity: 5, openTask: false, ...rest },
    { productId: 'b', sku: 'SKU-B', abc: 'B', xyz: 'Y', fromCode: 'C-1', toCode: 'A-2', savedTravelM: 10, quantity: 2, openTask: true, ...rest },
  ],
}
const show = (over: Partial<SlottingPlan> = {}, canApply = true, onApply = jest.fn().mockResolvedValue({})) => {
  render(<PlanReview plan={{ ...plan, ...over }} canApply={canApply} applying={false} onApply={onApply} />)
  return onApply
}

describe('PlanReview', () => {
  it('shows the moves, names task state in text and marks travel as an estimate', () => {
    show()
    expect(screen.getByRole('row', { name: /SKU-A.*D-1 → A-1.*Нет/ })).toBeInTheDocument()
    expect(screen.getByRole('row', { name: /SKU-B.*Создано/ })).toBeInTheDocument()
    expect(screen.getByText(/Фактический пробег не измерялся/)).toBeInTheDocument()
    expect(screen.queryByText(/экономи/i)).not.toBeInTheDocument()
  })

  it('explains swaps, waiting moves, refusals and goods that stay', () => {
    const [a, b] = plan.moves
    show({
      moves: [
        { ...a, viaCode: 'X-9', warnings: [{ code: 'HEAVY_ABOVE_WAIST', message: 'Единица весит 30 кг' }] },
        { ...b, queued: true },
        { ...a, productId: 'c', sku: 'SKU-C', manualReason: 'Свободной подходящей ячейки нет' },
      ],
    })
    expect(screen.getByRole('row', { name: /SKU-A.*D-1 → X-9 → A-1.*Единица весит 30 кг/ })).toBeInTheDocument()
    expect(screen.getByRole('row', { name: /SKU-B.*Ждёт очереди/ })).toBeInTheDocument()
    expect(screen.getByRole('row', { name: /SKU-C.*Не создаётся.*Свободной подходящей ячейки нет/ })).toBeInTheDocument()
    expect(screen.getByText('Зарезервирован под заказ: Z-1, Z-2, Z-3, Z-4, Z-5 и ещё 1')).toBeInTheDocument()
  })

  it('creates tasks only after confirmation, for the plan on screen', async () => {
    const onApply = show()
    fireEvent.click(screen.getByRole('button', { name: 'Создать задания (1)' }))
    expect(onApply).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Создать' }))
    expect(onApply).toHaveBeenCalledWith('plan-1')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('offers no action to a reader or when every move already has a task', () => {
    show({}, false)
    show({ applicable: 0 })
    expect(screen.queryByRole('button', { name: /Создать задания/ })).not.toBeInTheDocument()
  })

  it('explains an empty result instead of showing zero savings', () => {
    show({ classified: [product({ picks: 0 })], moves: [] })
    expect(screen.getByText('Недостаточно данных об отгрузках')).toBeInTheDocument()
    show({ stopped: 'size' })
    expect(screen.getByText('Склад слишком велик для расчёта')).toBeInTheDocument()
  })

  it('says why goods move, why a better cell did not fit and which cells have no address', () => {
    const message = 'Товар 200×30×30 см не помещается в ячейку A-1: 50×50×50 см'
    show({
      unaddressedCells: 7,
      blocked: [{ productId: 'a', sku: 'SKU-A', idealCode: 'A-1', reasons: [{ code: 'TOO_BIG', message }] }],
    })
    expect(screen.getByRole('row', { name: /SKU-A.*Ближе к отгрузке на 4 м/ })).toBeInTheDocument()
    expect(screen.getByText(`SKU-A → A-1: ${message}`)).toBeInTheDocument()
    expect(screen.getByText(/Ячеек без ряда или стеллажа: 7/)).toBeInTheDocument()
  })
})

describe('ClassMatrix', () => {
  it('counts nine classes and opens the products of one with the reason, zone and warnings', () => {
    const warnings = [{ code: 'HEAVY_ABOVE_WAIST', message: 'Единица весит 30 кг' }]
    render(<ClassMatrix items={[product(), product({ productId: 'q', sku: 'SKU-Q', abc: 'C', xyz: 'Z', zone: null, reason: 'За 90 дней отгрузок не было', warnings })]} />)
    expect(screen.getAllByRole('button', { name: /^Класс/ })).toHaveLength(9)
    fireEvent.click(screen.getByRole('button', { name: 'Класс CZ: 1' }))
    expect(screen.getByRole('row', { name: /SKU-Q.*CZ.*отгрузок не было.*Не участвует.*30 кг/ })).toBeInTheDocument()
    expect(screen.queryByText('SKU-P')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Класс AX: 1' }))
    expect(screen.getByRole('row', { name: /SKU-P.*Золотая.*Нет/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Товары с замечаниями к месту: 1' }))
    expect(screen.getByText('SKU-Q')).toBeInTheDocument()
  })
})

describe('SlottingSettings', () => {
  const settings = { abcAPct: 80, abcBPct: 95, xyzXPct: 50, xyzYPct: 100, heavyKg: 15, maxHeavyLevel: 2, goldenFrom: 2, goldenTo: 3 }

  it('saves all thresholds as numbers and keeps the form open after a refusal', async () => {
    const onSave = jest.fn().mockRejectedValueOnce(new Error('422')).mockResolvedValue(undefined)
    render(<SlottingSettings settings={settings} canEdit saving={false} onSave={onSave} />)
    fireEvent.click(screen.getByRole('button', { name: 'Настроить' }))
    fireEvent.change(screen.getByLabelText(/Тяжелее, кг/), { target: { value: '12.5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ ...settings, heavyKg: 12.5 }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('offers no editing to a reader', () => {
    render(<SlottingSettings settings={settings} canEdit={false} saving={false} onSave={jest.fn()} />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('SlottingEffect', () => {
  const effect = { relocations: 2, windowDays: 90, forecastM: 500, actualM: 350, forecastPicks: 40, actualPicks: 28 }

  it('puts the forecast next to the fact and says that steps are not measured', () => {
    const { rerender } = render(<SlottingEffect effect={effect} />)
    expect(screen.getByRole('row', { name: 'Меньше пробега 500 м 350 м' })).toBeInTheDocument()
    expect(screen.getByText(/Шаги сотрудников не измерялись/)).toBeInTheDocument()
    rerender(<SlottingEffect effect={{ ...effect, relocations: 0 }} />)
    expect(screen.getByText(/сравнивать нечего/)).toBeInTheDocument()
  })
})
