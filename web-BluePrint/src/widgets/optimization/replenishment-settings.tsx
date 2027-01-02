'use client'

import { useState } from 'react'
import type {
  ReplenishmentSettings as Settings, ReplenishmentSettingsView,
} from '@/features/optimization/api/use-demand'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Card, CardContent, CardHeader } from '@/shared/ui/card'
import { Input } from '@/shared/ui/input'
import { Modal } from '@/shared/ui/modal'

interface ReplenishmentSettingsProps {
  settings: ReplenishmentSettingsView
  canEdit: boolean
  saving: boolean
  onSave: (settings: Settings) => Promise<unknown>
}

export function ReplenishmentSettings({ settings, canEdit, saving, onSave }: ReplenishmentSettingsProps) {
  const [editing, setEditing] = useState(false)
  const { autoEnabled, serverEnabled, leadTimeHours, safetyHours, intervalMinutes } = settings
  const works = autoEnabled && serverEnabled

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    try {
      await onSave({
        autoEnabled: form.has('autoEnabled'),
        leadTimeHours: Number(form.get('leadTimeHours')),
        safetyHours: Number(form.get('safetyHours')),
      })
      setEditing(false)
    } catch {
      // The hook has shown the reason; the form stays open with the typed values.
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-semibold text-[color:var(--ds-color-text-primary)]">Автоматическое пополнение</h2>
          <Badge variant={works ? 'active' : 'draft'}>{works ? 'Включено' : 'Выключено'}</Badge>
        </div>
        {canEdit && <Button write size="sm" variant="secondary" onClick={() => setEditing(true)}>Настроить</Button>}
      </CardHeader>
      <CardContent>
        <p className="text-sm text-[color:var(--ds-color-text-secondary)]">
          {works
            ? `Каждые ${intervalMinutes} мин система сама создаёт задания для ячеек, в которых товар закончится раньше чем через ${leadTimeHours + safetyHours} ч.`
            : !serverEnabled
              ? 'Выключено на сервере для всех складов. Включить может администратор сервера. До этого создавайте задания кнопкой в прогнозе остатков.'
              : 'Для этого склада выключено. Создавайте задания кнопкой в прогнозе остатков.'}
        </p>
      </CardContent>
      <Modal open={editing} onClose={() => setEditing(false)} title="Автоматическое пополнение">
        <form onSubmit={submit} className="space-y-4 p-6">
          <label className="flex items-center gap-2 text-sm text-[color:var(--ds-color-text-primary)]">
            <input type="checkbox" name="autoEnabled" defaultChecked={autoEnabled} />
            Создавать задания автоматически на этом складе
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <Input name="leadTimeHours" label="Время на пополнение, ч" type="number" required min={1} max={336} step={1} defaultValue={leadTimeHours} />
            <Input name="safetyHours" label="Запас времени, ч" type="number" required min={0} max={336} step={1} defaultValue={safetyHours} />
          </div>
          <p className="text-sm text-[color:var(--ds-color-text-secondary)]">
            Задание появится, когда до конца товара в ячейке останется меньше суммы этих сроков. Те же сроки
            использует прогноз остатков.
          </p>
          <div className="flex justify-end gap-3">
            <Button type="button" variant="secondary" onClick={() => setEditing(false)}>Отмена</Button>
            <Button write type="submit" loading={saving}>Сохранить</Button>
          </div>
        </form>
      </Modal>
    </Card>
  )
}
