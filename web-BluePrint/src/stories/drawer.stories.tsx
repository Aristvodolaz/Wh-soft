import type { Meta, StoryObj } from '@storybook/react'
import { useState } from 'react'
import { Drawer } from '@/shared/ui/drawer'
import { Button } from '@/shared/ui/button'

const meta = {
  title: 'Shared/Drawer',
  component: Drawer,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof Drawer>

export default meta

function DrawerDemo() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>Open details</Button>
      <Drawer open={open} onClose={() => setOpen(false)} title="Movement details">
        <div className="p-6 text-sm text-neutral-700 dark:text-neutral-200">
          <p>Receipt RCV-2291 · 24 units · Zone B-02</p>
        </div>
      </Drawer>
    </>
  )
}

export const Closed: StoryObj<typeof DrawerDemo> = { render: () => <DrawerDemo /> }
