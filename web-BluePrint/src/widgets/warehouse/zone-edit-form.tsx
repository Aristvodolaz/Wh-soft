'use client'

import { useState } from 'react'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Modal } from '@/shared/ui/modal'
import { Select } from '@/shared/ui/select'
import { ZONE_TYPE_LABELS, ZoneType } from '@/entities/warehouse/types'
import type { UpdateZoneDto, Zone } from '@/entities/warehouse/types'

export function ZoneEditForm({
  zone,
  busy,
  onSave,
  onClose,
}: {
  zone: Zone
  busy: boolean
  onSave: (dto: UpdateZoneDto) => void
  onClose: () => void
}) {
  const [name, setName] = useState(zone.name)
  const [type, setType] = useState(zone.type)
  return (
    <Modal open onClose={onClose} title={`Изменить зону ${zone.code}`}>
      <form
        className="space-y-4 p-6"
        onSubmit={(e) => {
          e.preventDefault()
          onSave({ name: name.trim(), type })
        }}
      >
        <Input label="Название" required maxLength={255} value={name} onChange={(e) => setName(e.target.value)} />
        <Select label="Тип зоны" value={type} onChange={(e) => setType(e.target.value as ZoneType)}>
          {Object.values(ZoneType).map((t) => (
            <option key={t} value={t}>{ZONE_TYPE_LABELS[t]}</option>
          ))}
        </Select>
        <p className="text-sm text-[color:var(--ds-color-text-secondary)]">
          Код не меняется: он напечатан на этикетках. От типа зависит, где система ищет место для товара; сменить его можно, только пока зона пуста.
        </p>
        <div className="flex justify-end gap-3 pt-2">
          <Button variant="secondary" type="button" onClick={onClose}>Отмена</Button>
          <Button write type="submit" loading={busy} disabled={!name.trim()}>Сохранить</Button>
        </div>
      </form>
    </Modal>
  )
}
