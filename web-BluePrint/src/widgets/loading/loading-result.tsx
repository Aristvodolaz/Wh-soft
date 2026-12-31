'use client'

import { useState } from 'react'
import { AlertTriangle, OctagonX, Send } from 'lucide-react'
import type { LoadingResult as Result } from '@/features/optimization/api/use-loading'
import { Button } from '@/shared/ui/button'
import { Card, CardContent, CardHeader } from '@/shared/ui/card'
import { KpiCard } from '@/shared/ui/kpi-card'
import { Select } from '@/shared/ui/select'
import { LoadScheme } from './load-scheme'

interface LoadingResultProps {
  result: Result
  staff: Array<{ userId: string; name: string }>
  busy: boolean
  onSend: (options: { assignedTo?: string; acceptWarnings: boolean }) => void
  /** Calculates again with another vehicle or without one order. */
  onTry: (change: { vehicleId?: string; withoutOrderId?: string }) => void
}

const pct = (value: number) => `${Math.round(value)}%`

export function LoadingResult({ result: { scheme, unplaced, blockers, alternatives }, staff, busy, onSend, onTry }: LoadingResultProps) {
  const [userId, setUserId] = useState('')
  const [accepted, setAccepted] = useState(false)
  const { vehicle } = scheme
  const left = [...new Set(unplaced.map((u) => u.order))]

  return (
    <section aria-label="Схема погрузки" className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard title="Мест в машине" value={scheme.steps.length} />
        <KpiCard title="Занято объёма" value={pct(scheme.volumePct)} />
        <KpiCard title="Занято грузоподъёмности" value={pct(scheme.payloadPct)} />
        <KpiCard title="Центр тяжести от передней стенки" value={`${Math.round((scheme.cog.x / vehicle.length) * 100)}%`} />
      </div>
      {blockers.length > 0 && (
        <div
          role="alert"
          className="flex gap-3 rounded-lg border border-[color:var(--ds-color-border-default)] p-4 text-sm text-[color:var(--ds-color-status-danger-text)]"
        >
          <OctagonX aria-hidden className="h-5 w-5 shrink-0" />
          <div className="space-y-3">
            <p className="font-semibold">Так грузить нельзя</p>
            <ul className="space-y-1">
              {blockers.map((b) => <li key={b}>{b}</li>)}
              {left.length > 0 && <li>{`Не вошёл груз заказов: ${left.join(', ')}`}</li>}
            </ul>
            {alternatives.vehicles.length + alternatives.orders.length > 0 ? (
              <div className="space-y-2 text-[color:var(--ds-color-text-primary)]">
                <p>Подойдёт любой из вариантов:</p>
                <div className="flex flex-wrap gap-2">
                  {alternatives.vehicles.map((v) => (
                    <Button key={v.id} variant="secondary" disabled={busy} onClick={() => onTry({ vehicleId: v.id })}>
                      {`Взять машину ${[v.name, v.plate].filter(Boolean).join(', ')}`}
                    </Button>
                  ))}
                  {alternatives.orders.map((o) => (
                    <Button key={o.id} variant="secondary" disabled={busy} onClick={() => onTry({ withoutOrderId: o.id })}>
                      {`Убрать заказ ${o.orderNumber}`}
                    </Button>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-[color:var(--ds-color-text-primary)]">Уберите часть заказов или выберите другую машину.</p>
            )}
          </div>
        </div>
      )}
      {scheme.warnings.length > 0 && (
        <div
          role="alert"
          className="flex gap-3 rounded-lg border border-[color:var(--ds-color-border-default)] p-4 text-sm text-[color:var(--ds-color-status-warning-text)]"
        >
          <AlertTriangle aria-hidden className="h-5 w-5 shrink-0" />
          <div className="space-y-1">
            <p className="font-semibold">Рекомендации</p>
            <ul className="space-y-1">
              {scheme.warnings.map((w) => <li key={w}>{w}</li>)}
            </ul>
          </div>
        </div>
      )}
      {scheme.steps.length > 0 && (
        <Card>
          <CardHeader><h2 className="text-lg font-semibold text-[color:var(--ds-color-text-primary)]">Порядок погрузки</h2></CardHeader>
          <CardContent><LoadScheme scheme={scheme} /></CardContent>
        </Card>
      )}
      {blockers.length === 0 && (
        <div className="flex flex-wrap items-end gap-4">
          <Select label="Кто грузит" value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">Любой свободный</option>
            {staff.map((s) => <option key={s.userId} value={s.userId}>{s.name}</option>)}
          </Select>
          {scheme.warnings.length > 0 && (
            <label className="flex h-9 items-center gap-2 text-sm text-[color:var(--ds-color-text-primary)]">
              <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
              Грузить с этими предупреждениями
            </label>
          )}
          <Button
            loading={busy}
            disabled={scheme.warnings.length > 0 && !accepted}
            onClick={() => onSend({ assignedTo: userId || undefined, acceptWarnings: accepted })}
          >
            <Send aria-hidden className="h-4 w-4" /> Отправить на ТСД
          </Button>
        </div>
      )}
    </section>
  )
}
