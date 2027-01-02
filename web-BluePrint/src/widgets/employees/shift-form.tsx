'use client'

import { useState } from 'react'
import type { NewShift } from '@/features/employees/api/use-workload'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Modal } from '@/shared/ui/modal'
import { Select } from '@/shared/ui/select'

interface ShiftFormProps {
  staff: Array<{ userId: string; name: string }>
  busy: boolean
  onSave: (shift: NewShift) => Promise<unknown>
  onClose: () => void
}

/** An end at or before the start means a night shift that ends on the next day. */
export function shiftTimes(day: string, from: string, to: string): Omit<NewShift, 'userId'> {
  const start = new Date(`${day}T${from}`)
  const end = new Date(`${day}T${to}`)
  if (end <= start) end.setDate(end.getDate() + 1)
  return { startsAt: start.toISOString(), endsAt: end.toISOString() }
}

export function ShiftForm({ staff, busy, onSave, onClose }: ShiftFormProps) {
  const [userId, setUserId] = useState('')
  const [day, setDay] = useState(() => new Date().toLocaleDateString('sv-SE')) // YYYY-MM-DD, local
  const [from, setFrom] = useState('08:00')
  const [to, setTo] = useState('17:00')
  return (
    <Modal open onClose={onClose} title="Назначить смену" size="sm">
      <form
        className="space-y-4 p-6"
        onSubmit={(e) => {
          e.preventDefault()
          onSave({ userId, ...shiftTimes(day, from, to) }).then(onClose, () => undefined)
        }}
      >
        <Select
          label="Сотрудник"
          required
          value={userId}
          onChange={(e) => setUserId(e.target.value)}
          helperText={staff.length ? undefined : 'Сначала привяжите людей кнопкой «Сотрудники склада»'}
        >
          <option value="">Выберите сотрудника</option>
          {staff.map((s) => <option key={s.userId} value={s.userId}>{s.name}</option>)}
        </Select>
        <Input label="Дата" type="date" required value={day} onChange={(e) => setDay(e.target.value)} />
        <div className="grid grid-cols-2 gap-4">
          <Input label="Начало" type="time" required value={from} onChange={(e) => setFrom(e.target.value)} />
          <Input
            label="Окончание"
            type="time"
            required
            value={to}
            onChange={(e) => setTo(e.target.value)}
            helperText={to <= from ? 'На следующий день' : undefined}
          />
        </div>
        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose}>Отмена</Button>
          <Button write type="submit" loading={busy}>Назначить</Button>
        </div>
      </form>
    </Modal>
  )
}
