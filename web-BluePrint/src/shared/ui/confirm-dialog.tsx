'use client'

import { Button } from './button'
import { Modal } from './modal'

interface ConfirmDialogProps {
  open: boolean
  title: string
  /** What will happen, in one or two sentences. */
  children: React.ReactNode
  /** The action itself («Отгрузить»), not «Да». */
  confirmLabel: string
  onConfirm: () => void
  onClose: () => void
  danger?: boolean
}

/** Asks before an action that cannot be undone. Closes itself; the caller shows the result. */
export function ConfirmDialog({ open, title, children, confirmLabel, onConfirm, onClose, danger }: ConfirmDialogProps) {
  return (
    <Modal open={open} onClose={onClose} title={title} size="sm">
      <div className="space-y-4 p-6 text-sm text-neutral-700 dark:text-neutral-200">
        <div>{children}</div>
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>Назад</Button>
          <Button
            write
            variant={danger ? 'danger' : 'primary'}
            onClick={() => {
              onClose()
              onConfirm()
            }}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
