'use client'

import { useState } from 'react'
import type { SlottingMove, SlottingPlan } from '@/features/optimization/api/use-slotting'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Card, CardContent, CardHeader } from '@/shared/ui/card'
import { EmptyState } from '@/shared/ui/empty-state'
import { KpiCard } from '@/shared/ui/kpi-card'
import { Modal } from '@/shared/ui/modal'
import { Table } from '@/shared/ui/table'

const SHOWN = 5
const muted = 'text-sm text-[color:var(--ds-color-text-secondary)]'
const metres = (value: number) => `${Math.round(value).toLocaleString('ru-RU')} м`

const COLUMNS = [
  { key: 'sku', header: 'Товар' },
  { key: 'class', header: 'Класс', render: (m: SlottingMove) => `${m.abc}${m.xyz}` },
  {
    key: 'route',
    header: 'Перемещение',
    render: (m: SlottingMove) => (
      <>
        {`${m.fromCode} → ${m.viaCode ? `${m.viaCode} → ` : ''}${m.toCode}`}
        <p className={muted}>{m.reason}</p>
        {m.warnings.map((w) => <p key={w.code} className={muted}>{w.message}</p>)}
      </>
    ),
  },
  { key: 'quantity', header: 'Количество' },
  { key: 'savedTravelM', header: 'Меньше пробега', render: (m: SlottingMove) => metres(m.savedTravelM) },
  {
    key: 'openTask',
    header: 'Задание',
    render: (m: SlottingMove) =>
      m.queued ? (
        <Badge variant="pending">Ждёт очереди</Badge>
      ) : m.openTask ? (
        <Badge variant="in-progress">Создано</Badge>
      ) : m.manualReason ? (
        <>
          <Badge variant="pending">Не создаётся</Badge>
          <p className={muted}>{m.manualReason}</p>
        </>
      ) : (
        <Badge variant="default">Нет</Badge>
      ),
  },
]

/** "Зарезервирован под заказ: A-1, A-2 и ещё 3", most frequent reason first. */
function staying(skus: SlottingPlan['skippedSkus']): string[] {
  const byReason = new Map<string, string[]>()
  for (const { sku, reason } of skus) byReason.set(reason, [...(byReason.get(reason) ?? []), sku])
  return [...byReason]
    .sort((a, b) => b[1].length - a[1].length)
    .map(([reason, list]) => `${reason}: ${list.slice(0, SHOWN).join(', ')}${list.length > SHOWN ? ` и ещё ${list.length - SHOWN}` : ''}`)
}

interface PlanReviewProps {
  plan: SlottingPlan
  canApply: boolean
  applying: boolean
  onApply: (planId: string) => Promise<unknown>
}

/** Travel figures are the model's estimate for the last 90 days, so the text says so and claims no savings. */
export function PlanReview({ plan, canApply, applying, onApply }: PlanReviewProps) {
  const [confirming, setConfirming] = useState(false)
  const noDemand = plan.classified.every((c) => c.picks === 0)

  if (plan.stopped) {
    return (
      <EmptyState
        title="Склад слишком велик для расчёта"
        description="Расчёт остановлен по ограничению размера или времени. Перемещения не предлагаются."
      />
    )
  }
  if (noDemand) {
    return (
      <EmptyState
        title="Недостаточно данных об отгрузках"
        description="План строится по отгрузкам за последние 90 дней без сегодняшнего. На этом складе их пока нет."
      />
    )
  }

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-3">
        <KpiCard title="Пробег сейчас (оценка)" value={metres(plan.baselineTravelM)} />
        <KpiCard title="Пробег по плану (оценка)" value={metres(plan.proposedTravelM)} />
        <KpiCard title="Разница (оценка)" value={`${plan.reductionPct}%`} />
      </div>
      <p className="text-sm text-[color:var(--ds-color-text-secondary)]">
        Оценка модели по отгрузкам за 90 дней без сегодняшнего и координатам ячеек. Фактический пробег не измерялся.
      </p>
      {plan.unaddressedCells > 0 && (
        <p className={muted}>
          {`Ячеек без ряда или стеллажа: ${plan.unaddressedCells}. Система не знает, где они стоят, поэтому в план они не входят.`}
        </p>
      )}
      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-[color:var(--ds-color-text-primary)]">Предлагаемые перемещения</h2>
          {canApply && plan.applicable > 0 && (
            <Button write size="sm" onClick={() => setConfirming(true)}>{`Создать задания (${plan.applicable})`}</Button>
          )}
        </CardHeader>
        <CardContent>
          <Table
            caption="Предлагаемые перемещения"
            columns={COLUMNS}
            data={plan.moves}
            keyExtractor={(m) => m.productId}
            emptyMessage="Товары уже стоят удачно: перемещений нет"
          />
          {plan.moves.some((m) => m.viaCode) && (
            <p className={`mt-3 ${muted}`}>
              Три ячейки в строке: товары меняются местами, поэтому один из них сначала ждёт в свободной ячейке.
            </p>
          )}
          {plan.blocked.length > 0 && (
            <div className={`mt-3 ${muted}`}>
              <p>{`Лучшая ячейка не подошла: ${plan.blocked.length}`}</p>
              <ul className="list-disc pl-5">
                {plan.blocked.slice(0, SHOWN).map((b) => (
                  <li key={b.productId}>{`${b.sku} → ${b.idealCode}: ${b.reasons.map((r) => r.message).join('; ')}`}</li>
                ))}
                {plan.blocked.length > SHOWN && <li>{`и ещё ${plan.blocked.length - SHOWN}`}</li>}
              </ul>
            </div>
          )}
          {plan.skippedSkus.length > 0 && (
            <div className={`mt-3 ${muted}`}>
              <p>{`Остаются на месте: ${plan.skippedSkus.length}`}</p>
              <ul className="list-disc pl-5">
                {staying(plan.skippedSkus).map((line) => <li key={line}>{line}</li>)}
              </ul>
            </div>
          )}
        </CardContent>
      </Card>
      <Modal open={confirming} onClose={() => setConfirming(false)} title="Создать задания на перемещение?" size="sm">
        <div className="p-6">
        <p className="text-sm text-[color:var(--ds-color-text-secondary)]">
          {`Товаров к перемещению: ${plan.applicable}. Если нужная ячейка ещё занята, задание появится, когда её освободят. Остатки изменятся, когда сотрудник выполнит задание.`}
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirming(false)}>Отмена</Button>
          <Button
            write
            loading={applying}
            onClick={() => onApply(plan.planId).catch(() => undefined).then(() => setConfirming(false))}
          >
            Создать
          </Button>
        </div>
        </div>
      </Modal>
    </>
  )
}
