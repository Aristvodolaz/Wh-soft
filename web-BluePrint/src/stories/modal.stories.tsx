import type { Meta, StoryObj } from '@storybook/react'
import { useState } from 'react'
import { Modal } from '@/shared/ui/modal'
import { Button } from '@/shared/ui/button'

const meta = {
  title: 'Shared/Modal',
  component: Modal,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof Modal>

export default meta

function ModalDemo({ size }: { size?: 'sm' | 'md' | 'lg' }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>Open dialog</Button>
      <Modal open={open} onClose={() => setOpen(false)} title="Confirm stock adjustment" size={size}>
        <div className="flex flex-col gap-4 p-6 text-sm text-neutral-700 dark:text-neutral-200">
          <p>Adjust the quantity of SKU 4-410 from 12 to 10. This is recorded in the movement history.</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={() => setOpen(false)}>Confirm</Button>
          </div>
        </div>
      </Modal>
    </>
  )
}

export const Closed: StoryObj<typeof ModalDemo> = { render: () => <ModalDemo /> }
export const Small: StoryObj<typeof ModalDemo> = { render: () => <ModalDemo size="sm" /> }
