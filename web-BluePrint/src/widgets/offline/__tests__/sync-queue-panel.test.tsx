import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SyncQueuePanel } from '../sync-queue-panel'
import type { OutboxEntry } from '@/shared/lib/offline/types'

const row = (opId: string, status: OutboxEntry['status'], code?: string): OutboxEntry => ({
  opId,
  seq: 1,
  type: 'TASK_START',
  payload: {},
  occurredAt: '2026-06-01T00:00:00.000Z',
  status,
  attempts: 0,
  nextAttemptAt: 0,
  lastError: code ? { code, message: code } : undefined,
})

describe('SyncQueuePanel', () => {
  it('shows pending, rejected, and conflict, and retries only when the operator asks', async () => {
    const onRetry = jest.fn()
    render(
      <SyncQueuePanel
        entries={[row('a', 'PENDING'), row('b', 'REJECTED', 'UNPROCESSABLE_ENTITY'), row('c', 'REJECTED', 'CONFLICT')]}
        onRetry={onRetry}
      />,
    )
    expect(screen.getByText('Ожидает')).toBeInTheDocument()
    expect(screen.getByText('Отклонено')).toBeInTheDocument()
    expect(screen.getByText('Конфликт')).toBeInTheDocument()
    const buttons = screen.getAllByRole('button', { name: 'Повторить' })
    expect(buttons).toHaveLength(2)
    await userEvent.click(buttons[1])
    expect(onRetry).toHaveBeenCalledWith('c')
  })
})
