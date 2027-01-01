'use client'

import { Suspense, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { CheckCircle2 } from 'lucide-react'
import { Button, ErrorState, Input, QueryError, Select, Skeleton } from '@/shared/ui'
import { useIssue, useProducts, useReceive, useZones } from '../api/use-micro'
import type { CommandResult } from '../api/micro-api'
import { errorMessage, FRACTIONAL_NOTICE, ISSUE_REASONS, newIdempotencyKey, parseWholeNumber, UNIT_LABEL } from '../lib/format'
import { PageHeader } from './page-header'

type Mode = 'receive' | 'issue'
type Step = 'edit' | 'confirm' | 'done'

function Operations() {
  const params = useSearchParams()
  const [mode, setMode] = useState<Mode>(params?.get('type') === 'issue' ? 'issue' : 'receive')
  const [productId, setProductId] = useState(params?.get('productId') ?? '')
  const [quantity, setQuantity] = useState('1')
  const [comment, setComment] = useState('')
  const [reason, setReason] = useState('')
  const [zoneId, setZoneId] = useState('')
  const [step, setStep] = useState<Step>('edit')
  const [touched, setTouched] = useState(false)
  const [result, setResult] = useState<CommandResult | null>(null)
  const key = useRef(newIdempotencyKey())

  const products = useProducts('')
  const zones = useZones()
  const zone = zones.data?.items.find((z) => z.id === zoneId)
  const receive = useReceive()
  const issue = useIssue()
  const command = mode === 'receive' ? receive : issue
  const product = products.data?.items.find((p) => p.id === productId)
  const qty = parseWholeNumber(quantity, 1)
  const errors = {
    product: product ? undefined : 'Выберите товар',
    quantity: qty === null ? 'Целое число от 1' : mode === 'issue' && product && qty > product.available ? `Доступно только ${product.available}` : undefined,
    reason: mode === 'issue' && !reason ? 'Укажите причину' : undefined,
  }
  const invalid = Boolean(errors.product || errors.quantity || errors.reason)
  const unit = product ? (UNIT_LABEL[product.unit] ?? product.unit) : ''

  const review = () => {
    setTouched(true)
    if (invalid) return
    receive.reset()
    issue.reset()
    key.current = newIdempotencyKey()
    setStep('confirm')
  }

  const confirm = async () => {
    if (!product || qty === null) return
    const note = mode === 'issue' ? [reason, comment.trim()].filter(Boolean).join(': ') : comment.trim()
    try {
      setResult(await command.mutateAsync({ idempotencyKey: key.current, productId: product.id, quantity: qty, note: note || undefined, zoneId: zoneId || undefined }))
      setStep('done')
    } catch {
      // Stay on the confirmation step. Pressing confirm again reuses the key, so it cannot apply twice.
    }
  }

  const reset = () => {
    setStep('edit')
    setTouched(false)
    setQuantity('1')
    setComment('')
    setReason('')
    setResult(null)
  }

  const verb = mode === 'receive' ? 'Приход' : 'Расход'

  return (
    <>
      <PageHeader title="Операции" description="Приход и расход товара" />
      <div role="group" aria-label="Тип операции" className="mb-4 inline-flex gap-1">
        {(['receive', 'issue'] as const).map((m) => (
          <Button key={m} variant={mode === m ? 'primary' : 'secondary'} aria-pressed={mode === m} disabled={step !== 'edit'} onClick={() => setMode(m)}>
            {m === 'receive' ? 'Приход' : 'Расход'}
          </Button>
        ))}
      </div>

      {products.isLoading ? (
        <Skeleton className="h-40 max-w-lg" />
      ) : products.isError ? (
        <ErrorState action={<Button variant="secondary" onClick={() => products.refetch()}>Повторить</Button>} />
      ) : step === 'edit' ? (
        <form className="flex max-w-lg flex-col gap-4" noValidate aria-label={verb} onSubmit={(e) => { e.preventDefault(); review() }}>
          <Select label="Товар" placeholder="Выберите товар" value={productId} onChange={(e) => setProductId(e.target.value)} error={touched ? errors.product : undefined}>
            {products.data?.items.map((p) => (
              <option key={p.id} value={p.id}>{p.name} · {p.sku} · остаток {p.available}</option>
            ))}
          </Select>
          <Input label="Количество" inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value)} error={touched ? errors.quantity : undefined} helperText={FRACTIONAL_NOTICE} />
          {mode === 'issue' && (
            <Select label="Причина" placeholder="Выберите причину" value={reason} onChange={(e) => setReason(e.target.value)} error={touched ? errors.reason : undefined}>
              {ISSUE_REASONS.map((r) => (
                <option key={r} value={r}>{r}</option>
              ))}
            </Select>
          )}
          {zones.isLoadingError && <QueryError query={zones} title="Не удалось загрузить зоны" className="py-4" />}
          {(zones.data?.items.length ?? 0) > 0 && (
            <Select label="Зона" value={zoneId} onChange={(e) => setZoneId(e.target.value)} helperText={mode === 'issue' ? 'Без выбора — со склада, где больше остатка' : 'Без выбора — общая зона'}>
              <option value="">{mode === 'issue' ? 'Любая зона' : 'Общая зона'}</option>
              {zones.data?.items.map((z) => (
                <option key={z.id} value={z.id}>{z.name} · {z.code}</option>
              ))}
            </Select>
          )}
          <Input label="Комментарий (необязательно)" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={200} />
          <Button write type="submit" size="lg">Проверить</Button>
        </form>
      ) : step === 'confirm' && product && qty !== null ? (
        <section aria-label="Подтверждение" className="flex max-w-lg flex-col gap-4">
          <p className="text-base">
            <strong>{verb}:</strong> {product.name} ({product.sku}), {qty} {unit}.{' '}
            {mode === 'receive' ? `Остаток станет ${product.quantity + qty}.` : `Остаток станет ${product.quantity - qty}.`}
          </p>
          {zone && <p className="text-sm">Зона: {zone.name} ({zone.code})</p>}
          {mode === 'issue' && <p className="text-sm">Причина: {reason}</p>}
          {command.isError && <ErrorState className="py-2" title="Операция не выполнена" description={errorMessage(command.error)} />}
          <div className="flex gap-2">
            <Button write size="lg" loading={command.isPending} onClick={confirm}>Подтвердить</Button>
            <Button size="lg" variant="secondary" disabled={command.isPending} onClick={() => setStep('edit')}>Назад</Button>
          </div>
        </section>
      ) : (
        <section aria-label="Результат" role="status" className="flex max-w-lg flex-col gap-4">
          <p className="flex items-center gap-2 text-base font-medium">
            <CheckCircle2 aria-hidden="true" className="h-5 w-5 text-[color:var(--ds-color-status-success-text)]" />
            {result?.replayed ? 'Эта операция уже была выполнена ранее. Остаток не изменён.' : 'Операция выполнена.'}
          </p>
          <p className="text-sm">{result?.product.name}: остаток {result?.product.quantity} {unit}</p>
          <Button onClick={reset}>Новая операция</Button>
        </section>
      )}
    </>
  )
}

export function OperationsScreen() {
  return (
    <Suspense fallback={<Skeleton className="h-40 max-w-lg" />}>
      <Operations />
    </Suspense>
  )
}
