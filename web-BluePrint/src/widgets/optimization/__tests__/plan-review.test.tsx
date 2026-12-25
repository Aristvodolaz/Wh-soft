import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { SlottingPlan } from '@/features/optimization/api/use-slotting'
import { PlanReview } from '../plan-review'

const rest = { queued: false, viaCode: null, manualReason: null, warnings: [] }
const plan: SlottingPlan = {
  planId: 'plan-1',
  applicable: 1,
  baselineTravelM: 1449.6,
  proposedTravelM: 536.4,
  savedTravelM: 913.2,
  reductionPct: 63,
  classified: [{ picks: 5 }],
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
    show({ classified: [{ picks: 0 }], moves: [] })
    expect(screen.getByText('Недостаточно данных об отгрузках')).toBeInTheDocument()
    show({ stopped: 'size' })
    expect(screen.getByText('Склад слишком велик для расчёта')).toBeInTheDocument()
  })
})
