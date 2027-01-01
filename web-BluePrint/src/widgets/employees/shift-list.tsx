'use client'

import { useState } from 'react'
import type { PlannedShift } from '@/features/employees/api/use-workload'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Card, CardContent, CardHeader } from '@/shared/ui/card'
import { Modal } from '@/shared/ui/modal'
import { Table } from '@/shared/ui/table'

const at = (iso: string) =>
  new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
const isRunning = (s: PlannedShift) => new Date(s.startsAt) <= new Date()

interface ShiftListProps {
  shifts: PlannedShift[]
  staff: Array<{ userId: string; name: string }>
  canEdit: boolean
  busy: boolean
  onCancel: (shift: PlannedShift) => Promise<unknown>
}

export function ShiftList({ shifts, staff, canEdit, busy, onCancel }: ShiftListProps) {
  const [asked, setAsked] = useState<PlannedShift | null>(null)
  const nameOf = (s: PlannedShift) => staff.find((x) => x.userId === s.userId)?.name ?? '—'
  const close = () => setAsked(null)
  return (
    <Card>
      <CardHeader>
        <h2 className="text-lg font-semibold text-[color:var(--ds-color-text-primary)]">Смены</h2>
      </CardHeader>
      <CardContent>
        <Table
          caption="Текущие и будущие смены"
          columns={[
            { key: 'name', header: 'Сотрудник', render: nameOf },
            { key: 'time', header: 'Время', render: (s: PlannedShift) => `${at(s.startsAt)} – ${at(s.endsAt)}` },
            {
              key: 'state',
              header: 'Состояние',
              render: (s: PlannedShift) =>
                isRunning(s) ? <Badge variant="active">Идёт</Badge> : <Badge>Запланирована</Badge>,
            },
            ...(canEdit
              ? [{
                  key: 'action',
                  header: 'Действие',
                  render: (s: PlannedShift) => (
                    <Button write size="sm" variant="secondary" onClick={() => setAsked(s)}>
                      {isRunning(s) ? 'Завершить' : 'Отменить'}
                    </Button>
                  ),
                }]
              : []),
          ]}
          data={shifts}
          keyExtractor={(s) => s.id}
          emptyMessage="Смен пока нет"
        />
      </CardContent>
      {asked && (
        <Modal open onClose={close} title={isRunning(asked) ? 'Завершить смену сейчас?' : 'Отменить смену?'} size="sm">
          <div className="space-y-4 p-6">
            <p className="text-sm text-[color:var(--ds-color-text-secondary)]">
              {`${nameOf(asked)}, ${at(asked.startsAt)} – ${at(asked.endsAt)}. `}
              {isRunning(asked)
                ? 'Отработанное время сохранится. Назначенные задачи останутся за сотрудником.'
                : 'Смена будет удалена.'}
            </p>
            <div className="flex justify-end gap-3">
              <Button variant="secondary" onClick={close}>Назад</Button>
              <Button variant="danger" loading={busy} onClick={() => onCancel(asked).then(close, close)}>
                {isRunning(asked) ? 'Завершить' : 'Отменить смену'}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </Card>
  )
}
