'use client'

import { useState } from 'react'
import type { TenantUser } from '@/features/users/api/users-api'
import { Button } from '@/shared/ui/button'
import { Modal } from '@/shared/ui/modal'
import { Select } from '@/shared/ui/select'

interface StaffFormProps {
  staff: Array<{ userId: string; name: string }>
  users: TenantUser[]
  busy: boolean
  onChange: (userId: string, attach: boolean) => void
  onClose: () => void
}

/** Only people on this list can get tasks and shifts on the warehouse. */
export function StaffForm({ staff, users, busy, onChange, onClose }: StaffFormProps) {
  const [picked, setPicked] = useState('')
  const here = new Set(staff.map((s) => s.userId))
  const free = users.filter((u) => u.isActive && !here.has(u.id))
  const userId = free.some((u) => u.id === picked) ? picked : ''
  return (
    <Modal open onClose={onClose} title="Сотрудники склада" size="sm">
      <div className="space-y-4 p-6">
        <p className="text-sm text-[color:var(--ds-color-text-secondary)]">
          Задачи и смены на этом складе можно назначать только этим сотрудникам.
        </p>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault()
            onChange(userId, true)
          }}
        >
          <Select
            label="Добавить"
            required
            value={userId}
            onChange={(e) => setPicked(e.target.value)}
            helperText={free.length ? undefined : 'Все активные сотрудники уже привязаны'}
          >
            <option value="">Выберите сотрудника</option>
            {free.map((u) => <option key={u.id} value={u.id}>{`${u.firstName} ${u.lastName}`}</option>)}
          </Select>
          <div className="flex justify-end">
            <Button write type="submit" size="sm" disabled={!userId || busy}>Привязать</Button>
          </div>
        </form>
        <ul className="max-h-64 divide-y divide-[color:var(--ds-color-border-default)] overflow-y-auto">
          {staff.map((s) => (
            <li key={s.userId} className="flex items-center justify-between gap-3 py-2 text-sm text-[color:var(--ds-color-text-primary)]">
              {s.name}
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                aria-label={`Отвязать: ${s.name}`}
                onClick={() => onChange(s.userId, false)}
              >
                Отвязать
              </Button>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  )
}
