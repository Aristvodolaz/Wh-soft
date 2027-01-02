'use client'

import { useState, type FormEvent } from 'react'
import { ClipboardX } from 'lucide-react'
import { usePickErrors, useRegisterPickError } from '@/features/orders/api/use-orders'
import { PICK_ERROR_STAGES, PICK_ERROR_TYPES, type OrderPick, type PickErrorStage, type PickErrorType } from '@/entities/order/types'
import { Role } from '@/entities/auth/types'
import { formatDateTime } from '@/shared/lib/format'
import { useHasRole } from '@/shared/hooks/use-permissions'
import { Button } from '@/shared/ui/button'
import { Card, CardContent, CardHeader } from '@/shared/ui/card'
import { Input } from '@/shared/ui/input'
import { Modal } from '@/shared/ui/modal'
import { QueryError } from '@/shared/ui/query-error'
import { Select } from '@/shared/ui/select'
import { Table } from '@/shared/ui/table'

const options = (labels: Record<string, string>) =>
  Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)

/** Mistakes of picking found in this order. Those who may not see them get nothing. */
export function PickErrors({ orderId }: { orderId: string }) {
  const canSee = useHasRole(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  return canSee ? <PickErrorsCard orderId={orderId} /> : null
}

function PickErrorsCard({ orderId }: { orderId: string }) {
  const canRegister = useHasRole(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  const query = usePickErrors(orderId)
  const [open, setOpen] = useState(false)
  const picks = query.data?.picks ?? []

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
        <h3 className="font-semibold">Ошибки комплектации</h3>
        {canRegister && picks.length > 0 && (
          <Button write size="sm" variant="secondary" onClick={() => setOpen(true)}>
            <ClipboardX className="h-3.5 w-3.5" aria-hidden="true" />
            Зарегистрировать ошибку
          </Button>
        )}
      </CardHeader>
      <CardContent>
        {query.isLoadingError ? (
          <QueryError query={query} title="Не удалось загрузить ошибки комплектации" className="py-4" />
        ) : (
          <Table
            caption="Ошибки комплектации"
            loading={query.isLoading}
            data={query.data?.errors ?? []}
            keyExtractor={(e) => e.id}
            emptyMessage={picks.length ? 'Ошибок не зарегистрировано' : 'По заказу ещё ничего не отобрано'}
            columns={[
              { key: 'type', header: 'Ошибка', render: (e) => PICK_ERROR_TYPES[e.type] },
              { key: 'sku', header: 'Товар', render: (e) => `${e.productName} (${e.sku})` },
              { key: 'quantity', header: 'Количество' },
              { key: 'stage', header: 'Когда выявлена', render: (e) => PICK_ERROR_STAGES[e.stage] },
              { key: 'note', header: 'Примечание', render: (e) => e.note ?? '—' },
              {
                key: 'createdAt',
                header: 'Зарегистрировал',
                render: (e) => `${e.registeredByName ?? '—'}, ${formatDateTime(e.createdAt)}`,
              },
            ]}
          />
        )}
      </CardContent>
      <Modal open={open} onClose={() => setOpen(false)} title="Ошибка комплектации">
        <PickErrorForm orderId={orderId} picks={picks} onClose={() => setOpen(false)} />
      </Modal>
    </Card>
  )
}

function pickLabel(p: OrderPick): string {
  const details = [p.lotNumber && `партия ${p.lotNumber}`, p.serialNumber && `серийный ${p.serialNumber}`, p.cellCode && `ячейка ${p.cellCode}`]
  return [`${p.productName} (${p.sku}): ${p.quantity} ед.`, ...details.filter(Boolean), formatDateTime(p.createdAt)].join(', ')
}

function PickErrorForm({ orderId, picks, onClose }: { orderId: string; picks: OrderPick[]; onClose: () => void }) {
  const register = useRegisterPickError(orderId)
  const [pickId, setPickId] = useState(picks.length === 1 ? picks[0].id : '')
  const [type, setType] = useState<PickErrorType | ''>('')
  const pick = picks.find((p) => p.id === pickId)

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!type) return
    const form = new FormData(event.currentTarget)
    const note = String(form.get('note')).trim()
    register.mutate(
      { pickId, type, stage: form.get('stage') as PickErrorStage, quantity: Number(form.get('quantity')), ...(note && { note }) },
      { onSuccess: onClose },
    )
  }

  return (
    <form onSubmit={submit} className="max-h-[80vh] space-y-4 overflow-y-auto p-6">
      <p className="text-sm text-[color:var(--ds-color-text-secondary)]">
        Остатки не изменятся: чтобы исправить остаток, сделайте корректировку. Один вид ошибки по строке заказа учитывается один раз.
      </p>
      <Select label="Отбор" required value={pickId} onChange={(e) => setPickId(e.target.value)}>
        <option value="">Выберите отбор</option>
        {picks.map((p) => <option key={p.id} value={p.id}>{pickLabel(p)}</option>)}
      </Select>
      <Select
        label="Что не так"
        required
        value={type}
        onChange={(e) => setType(e.target.value as PickErrorType)}
        helperText="Пересорт — перепутаны товары этого заказа. Неверный артикул — положен товар, которого в заказе нет"
      >
        <option value="">Выберите вид ошибки</option>
        {options(PICK_ERROR_TYPES)}
      </Select>
      <Select label="Когда выявлена" name="stage" required defaultValue="">
        <option value="">Выберите момент</option>
        {options(pick && !pick.shippedQuantity
          ? { AFTER_PICKING: PICK_ERROR_STAGES.AFTER_PICKING, CONTROL: PICK_ERROR_STAGES.CONTROL }
          : PICK_ERROR_STAGES)}
      </Select>
      <Input
        label="Количество с ошибкой"
        name="quantity"
        type="number"
        min={1}
        max={type === 'SURPLUS' ? undefined : pick?.quantity}
        defaultValue={1}
        required
      />
      <Input label="Примечание" name="note" maxLength={500} />
      <div className="flex justify-end gap-3 pt-2">
        <Button variant="secondary" type="button" onClick={onClose}>Отмена</Button>
        <Button write type="submit" loading={register.isPending}>Зарегистрировать</Button>
      </div>
    </form>
  )
}
