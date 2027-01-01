'use client'

import { useRef, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import toast from 'react-hot-toast'
import { Button, ErrorState, Input, Select } from '@/shared/ui'
import { useCreateProduct } from '../api/use-micro'
import type { MicroUnit } from '../api/micro-api'
import { errorMessage, FRACTIONAL_NOTICE, newIdempotencyKey, parseWholeNumber } from '../lib/format'
import { PageHeader } from './page-header'

// Only whole-unit measures are offered: KG, LITER and METER imply fractions the backend cannot store.
const UNITS: { value: MicroUnit; label: string }[] = [
  { value: 'PIECE', label: 'Штуки' },
  { value: 'BOX', label: 'Коробки' },
  { value: 'PALLET', label: 'Паллеты' },
]

export function CreateProductScreen() {
  const router = useRouter()
  const create = useCreateProduct()
  const key = useRef(newIdempotencyKey())
  const [name, setName] = useState('')
  const [sku, setSku] = useState('')
  const [barcode, setBarcode] = useState('')
  const [unit, setUnit] = useState<MicroUnit>('PIECE')
  const [opening, setOpening] = useState('0')
  const [threshold, setThreshold] = useState('')
  const [touched, setTouched] = useState(false)

  const openingValue = parseWholeNumber(opening, 0)
  const thresholdValue = threshold.trim() === '' ? 0 : parseWholeNumber(threshold, 0)
  const errors = {
    name: name.trim() ? undefined : 'Укажите название',
    opening: openingValue === null ? 'Целое число от 0' : undefined,
    threshold: thresholdValue === null ? 'Целое число от 0 или пусто' : undefined,
  }
  const invalid = Boolean(errors.name || errors.opening || errors.threshold)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (invalid || openingValue === null || thresholdValue === null) return
    try {
      await create.mutateAsync({
        idempotencyKey: key.current,
        name: name.trim(),
        sku: sku.trim() || undefined,
        barcode: barcode.trim() || undefined,
        unit,
        openingBalance: openingValue,
        lowStockThreshold: thresholdValue || undefined,
      })
      key.current = newIdempotencyKey()
      toast.success('Товар создан')
      router.push('/micro/inventory')
    } catch {
      // The same key is kept: pressing the button again repeats the command safely.
    }
  }

  return (
    <>
      <PageHeader title="Новый товар" description="Название, начальный остаток и, при желании, порог «мало»" />
      <form onSubmit={submit} noValidate aria-label="Новый товар" className="flex max-w-lg flex-col gap-4">
        <Input label="Название" required value={name} onChange={(e) => setName(e.target.value)} error={touched ? errors.name : undefined} />
        <Input label="Артикул" value={sku} onChange={(e) => setSku(e.target.value)} helperText="Если оставить пустым, артикул будет создан автоматически." />
        <Input label="Штрихкод (необязательно)" value={barcode} onChange={(e) => setBarcode(e.target.value)} />
        <Select label="Единица измерения" value={unit} onChange={(e) => setUnit(e.target.value as MicroUnit)}>
          {UNITS.map((u) => (
            <option key={u.value} value={u.value}>{u.label}</option>
          ))}
        </Select>
        <Input label="Начальный остаток" inputMode="numeric" value={opening} onChange={(e) => setOpening(e.target.value)} error={touched ? errors.opening : undefined} helperText={FRACTIONAL_NOTICE} />
        <Input label="Порог «мало» (необязательно)" inputMode="numeric" value={threshold} onChange={(e) => setThreshold(e.target.value)} error={touched ? errors.threshold : undefined} helperText="Когда остаток не больше порога, товар помечается как «Мало»." />
        {create.isError && <ErrorState className="py-2" title="Товар не создан" description={errorMessage(create.error)} />}
        <Button write type="submit" size="lg" loading={create.isPending}>Создать товар</Button>
      </form>
    </>
  )
}
