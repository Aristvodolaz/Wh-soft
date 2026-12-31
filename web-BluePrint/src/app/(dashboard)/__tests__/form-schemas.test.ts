/**
 * Validation semantics of the dashboard form schemas (R-12, zod 4).
 * Number inputs reach the resolver as strings, so coercion is tested with strings.
 */
import { Role } from '@/entities/auth/types'
import { MovementType, ProductUnit } from '@/entities/inventory/types'
import { OrderType } from '@/entities/order/types'
import { TaskType, TaskPriority } from '@/entities/task/types'
import { employeeSchema } from '../employees/form-schema'
import { moveSchema } from '../inventory/form-schema'
import { createSchema as productSchema } from '../inventory/products/form-schema'
import { addItemSchema as orderItemSchema } from '../orders/[id]/form-schema'
import { createSchema as orderSchema } from '../orders/form-schema'
import { addItemSchema as receivingItemSchema } from '../receiving/form-schema'
import { createSchema as taskSchema } from '../tasks/form-schema'
import { bulkCellsSchema, cellSpecs } from '../warehouses/[id]/form-schema'
import { warehouseSchema } from '../warehouses/form-schema'

const UUID = '550e8400-e29b-41d4-a716-446655440000'

describe('employeeSchema', () => {
  const valid = { id: UUID, firstName: 'Анна', lastName: 'Иванова', email: 'anna@example.com', role: Role.WORKER }

  it('accepts a valid employee and defaults isActive to true', () => {
    const r = employeeSchema.safeParse(valid)
    expect(r.success && r.data.isActive).toBe(true)
  })

  it('keeps an explicit isActive=false', () => {
    const r = employeeSchema.safeParse({ ...valid, isActive: false })
    expect(r.success && r.data.isActive).toBe(false)
  })

  it.each([
    ['bad uuid', { id: 'not-a-uuid' }, 'Введите корректный UUID'],
    ['empty first name', { firstName: '' }, 'Обязательное поле'],
    ['bad email', { email: 'anna@' }, 'Введите email'],
  ])('rejects %s with its message', (_, patch, message) => {
    const r = employeeSchema.safeParse({ ...valid, ...patch })
    expect(r.success).toBe(false)
    expect(r.error?.issues[0].message).toBe(message)
  })

  it('rejects an unknown role', () => {
    expect(employeeSchema.safeParse({ ...valid, role: 'ROOT' }).success).toBe(false)
  })
})

describe('moveSchema', () => {
  it('coerces quantity and defaults type to TRANSFER', () => {
    const r = moveSchema.safeParse({ inventoryItemId: 'i1', quantity: '3' })
    expect(r.success && r.data).toMatchObject({ quantity: 3, type: MovementType.TRANSFER })
  })

  it.each([['0'], ['-1'], ['abc']])('rejects quantity %s', (quantity) => {
    expect(moveSchema.safeParse({ inventoryItemId: 'i1', quantity }).success).toBe(false)
  })

  it('requires an inventory item', () => {
    const r = moveSchema.safeParse({ inventoryItemId: '', quantity: '1' })
    expect(r.error?.issues[0].message).toBe('Укажите позицию')
  })
})

describe('product createSchema', () => {
  it('defaults unit to PIECE and coerces optional numbers', () => {
    const r = productSchema.safeParse({ sku: 'SKU-1', name: 'Товар', minStockLevel: '0', weight: '1.5' })
    expect(r.success && r.data).toMatchObject({ unit: ProductUnit.PIECE, minStockLevel: 0, weight: 1.5 })
  })

  it('leaves omitted optional numbers undefined', () => {
    const r = productSchema.safeParse({ sku: 'SKU-1', name: 'Товар' })
    expect(r.success && r.data.maxStockLevel).toBeUndefined()
  })

  it.each([
    ['negative min stock', { minStockLevel: '-1' }],
    ['non-numeric weight', { weight: 'abc' }],
    ['sku over 100 chars', { sku: 'x'.repeat(101) }],
    ['empty name', { name: '' }],
  ])('rejects %s', (_, patch) => {
    expect(productSchema.safeParse({ sku: 'SKU-1', name: 'Товар', ...patch }).success).toBe(false)
  })
})

describe('order addItemSchema', () => {
  it('coerces quantity and optional price', () => {
    const r = orderItemSchema.safeParse({ productId: 'p1', requestedQuantity: '2', unitPrice: '0' })
    expect(r.success && r.data).toEqual({ productId: 'p1', requestedQuantity: 2, unitPrice: 0 })
  })

  it.each([
    [{ productId: '', requestedQuantity: '1' }],
    [{ productId: 'p1', requestedQuantity: '0' }],
    [{ productId: 'p1', requestedQuantity: '1', unitPrice: '-0.01' }],
  ])('rejects %j', (input) => {
    expect(orderItemSchema.safeParse(input).success).toBe(false)
  })
})

describe('order createSchema', () => {
  it('defaults type OUTBOUND and priority 5; allows an empty email', () => {
    const r = orderSchema.safeParse({ warehouseId: 'w1', customerEmail: '' })
    expect(r.success && r.data).toMatchObject({ type: OrderType.OUTBOUND, priority: 5, customerEmail: '' })
  })

  it('coerces priority from the input', () => {
    const r = orderSchema.safeParse({ warehouseId: 'w1', priority: '10' })
    expect(r.success && r.data.priority).toBe(10)
  })

  it.each([
    ['priority 0', { priority: '0' }],
    ['priority 11', { priority: '11' }],
    ['bad email', { customerEmail: 'client@' }],
    ['no warehouse', { warehouseId: '' }],
  ])('rejects %s', (_, patch) => {
    expect(orderSchema.safeParse({ warehouseId: 'w1', ...patch }).success).toBe(false)
  })
})

describe('receiving addItemSchema', () => {
  it('coerces quantity', () => {
    const r = receivingItemSchema.safeParse({ productId: 'p1', requestedQuantity: '7' })
    expect(r.success && r.data.requestedQuantity).toBe(7)
  })

  it('rejects zero quantity and a missing product', () => {
    expect(receivingItemSchema.safeParse({ productId: 'p1', requestedQuantity: '0' }).success).toBe(false)
    const r = receivingItemSchema.safeParse({ productId: '', requestedQuantity: '1' })
    expect(r.error?.issues[0].message).toBe('Выберите товар')
  })
})

describe('task schemas', () => {
  it('defaults priority to NORMAL', () => {
    const r = taskSchema.safeParse({ warehouseId: 'w1', type: TaskType.PICK, title: 'Собрать' })
    expect(r.success && r.data.priority).toBe(TaskPriority.NORMAL)
  })

  it('rejects an empty title and an unknown type', () => {
    expect(taskSchema.safeParse({ warehouseId: 'w1', type: TaskType.PICK, title: '' }).success).toBe(false)
    expect(taskSchema.safeParse({ warehouseId: 'w1', type: 'DANCE', title: 'x' }).success).toBe(false)
  })
})

describe('bulkCellsSchema', () => {
  it('coerces dimensions and defaults the template', () => {
    const r = bulkCellsSchema.safeParse({ rows: '10', racks: '6', shelves: '4' })
    expect(r.success && r.data).toEqual({ template: 'A-{row}-{rack}-{shelf}', rows: 10, racks: 6, shelves: 4 })
  })

  it.each([
    [{ rows: '0', racks: '1', shelves: '1' }],
    [{ rows: '101', racks: '1', shelves: '1' }],
    [{ rows: '1', racks: '101', shelves: '1' }],
    [{ rows: '1', racks: '1', shelves: '51' }],
    [{ rows: '1', racks: '1', shelves: '1', template: '' }],
  ])('rejects %j', (input) => {
    expect(bulkCellsSchema.safeParse(input).success).toBe(false)
  })

  it('gives every new cell its address, so that distance and height are known', () => {
    const cells = cellSpecs({ template: 'A-{row}-{rack}-{shelf}', rows: 2, racks: 1, shelves: 2 })
    expect(cells.map((c) => c.code)).toEqual(['A-01-01-01', 'A-01-01-02', 'A-02-01-01', 'A-02-01-02'])
    expect(cells[3]).toEqual({ code: 'A-02-01-02', aisle: '02', bay: '01', level: '02' })
  })
})

describe('warehouseSchema', () => {
  it('defaults timezone to UTC', () => {
    const r = warehouseSchema.safeParse({ name: 'Склад', code: 'WH_1' })
    expect(r.success && r.data.timezone).toBe('UTC')
  })

  it.each([['wh-1'], ['WH 1'], ['']])('rejects code %j', (code) => {
    expect(warehouseSchema.safeParse({ name: 'Склад', code }).success).toBe(false)
  })
})
