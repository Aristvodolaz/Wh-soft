import React, { useState } from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { Modal } from '../modal'
import { Drawer } from '../drawer'

// With a title, the close button is the first focusable element in the dialog.
function ModalHarness({ onClose = () => {} }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button onClick={() => setOpen(true)}>Open</button>
      <Modal open={open} onClose={() => { onClose(); setOpen(false) }} title="Edit warehouse">
        <input aria-label="Name" />
        <button>Save</button>
      </Modal>
    </>
  )
}

const closeButton = () => screen.getByRole('button', { name: 'Закрыть' })

describe('Modal', () => {
  it('is a labelled dialog', () => {
    render(<Modal open onClose={() => {}} title="New product">body</Modal>)
    expect(screen.getByRole('dialog', { name: 'New product' })).toBeInTheDocument()
  })

  it('moves focus into the dialog and returns it to the opener on close', () => {
    render(<ModalHarness />)
    const opener = screen.getByText('Open')
    opener.focus()
    fireEvent.click(opener)
    expect(closeButton()).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(opener).toHaveFocus()
  })

  it('wraps Tab from the last control to the first', () => {
    render(<ModalHarness />)
    fireEvent.click(screen.getByText('Open'))
    screen.getByText('Save').focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(closeButton()).toHaveFocus()
  })

  it('wraps Shift+Tab from the first control to the last', () => {
    render(<ModalHarness />)
    fireEvent.click(screen.getByText('Open'))
    closeButton().focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(screen.getByText('Save')).toHaveFocus()
  })

  it('calls onClose on Escape', () => {
    const onClose = jest.fn()
    render(<ModalHarness onClose={onClose} />)
    fireEvent.click(screen.getByText('Open'))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('locks and restores body scroll', () => {
    const { rerender } = render(<Modal open onClose={() => {}} title="t">x</Modal>)
    expect(document.body.style.overflow).toBe('hidden')
    rerender(<Modal open={false} onClose={() => {}} title="t">x</Modal>)
    expect(document.body.style.overflow).toBe('')
  })
})

describe('Drawer', () => {
  it('is a labelled dialog that closes on Escape', () => {
    const onClose = jest.fn()
    render(<Drawer open onClose={onClose} title="Product">body</Drawer>)
    expect(screen.getByRole('dialog', { name: 'Product' })).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
