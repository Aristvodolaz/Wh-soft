import { AxiosError, type AxiosAdapter, type AxiosResponse } from 'axios'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/__tests__/test-utils'
import type { Task } from '@/entities/task/types'
import { apiClient } from '@/shared/api/client'
import { AssignTaskForm } from '../assign-task-form'

const task = { id: 't1', warehouseId: 'w1', title: 'Приёмка', type: 'COUNT' } as Task
const original = apiClient.defaults.adapter
afterEach(() => {
  apiClient.defaults.adapter = original
})

const calls: Array<{ url?: string; data: unknown }> = []
/** `workforce` is the status of the warehouse staff list. */
const server = (workforce: number): AxiosAdapter => async (config) => {
  const reply = (status: number, data: unknown) => ({ status, statusText: '', headers: {}, config, data }) as AxiosResponse
  if (config.method !== 'get') {
    calls.push({ url: config.url, data: JSON.parse(config.data) })
    return reply(200, {})
  }
  if (config.url?.includes('/workforce/live')) {
    if (workforce !== 200) throw new AxiosError('refused', undefined, config, null, reply(workforce, {}))
    return reply(200, { staff: [
      { userId: 'u3', name: 'Олег Рабочий', shiftEnd: '2026-12-31T20:00:00Z', loadPct: 0, tasks: 0, allowedTypes: ['PICK'] },
      { userId: 'u4', name: 'Вера Дома', shiftEnd: null, loadPct: null, tasks: 1, allowedTypes: ['COUNT'] },
      { userId: 'u1', name: 'Анна Иванова', shiftEnd: '2026-12-31T20:00:00Z', loadPct: 45, tasks: 3, allowedTypes: ['COUNT'] },
    ] })
  }
  return reply(200, {
    items: [
      { id: 'u2', firstName: 'Пётр', lastName: 'Сидоров', isActive: true },
      { id: 'u3', firstName: 'Уволен', lastName: 'Давно', isActive: false },
    ],
    nextCursor: null,
  })
}

it('lists the warehouse staff and assigns the chosen person', async () => {
  apiClient.defaults.adapter = server(200)
  const onClose = jest.fn()
  render(<AssignTaskForm task={task} onClose={onClose} />)
  await screen.findByRole('option', { name: 'Анна Иванова — на смене, загрузка 45%, задач: 3' })
  expect(screen.getByRole('option', { name: 'Вера Дома — вне смены, задач: 1' })).toBeEnabled()
  expect(screen.getByRole('option', { name: 'Олег Рабочий — нет права на это задание' })).toBeDisabled()
  expect(screen.queryByRole('option', { name: 'Пётр Сидоров' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Назначить' })).toBeDisabled()
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'u1' } })
  fireEvent.click(screen.getByRole('button', { name: 'Назначить' }))
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(calls[0].url).toContain('t1')
  expect(calls[0].data).toMatchObject({ userId: 'u1' })
})

it('offers all active people when the plan has no workforce module', async () => {
  apiClient.defaults.adapter = server(403)
  render(<AssignTaskForm task={task} onClose={jest.fn()} />)
  expect(await screen.findByRole('option', { name: 'Пётр Сидоров' })).toBeInTheDocument()
  expect(screen.queryByRole('option', { name: 'Уволен Давно' })).toBeNull()
})

it('shows the error with a retry when the list fails', async () => {
  apiClient.defaults.adapter = server(500)
  render(<AssignTaskForm task={task} onClose={jest.fn()} />)
  expect(await screen.findByRole('button', { name: 'Повторить' })).toBeInTheDocument()
})
