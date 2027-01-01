'use client'

import { useCallback, useEffect, useState } from 'react'
import { getOfflineSession } from '@/shared/lib/offline/offline-session'
import type { LocalTask, OutboxEntry } from '@/shared/lib/offline/types'
import { SyncQueuePanel } from '@/widgets/offline/sync-queue-panel'
import { Button } from '@/shared/ui/button'

export function OfflineTaskList({
  tasks,
  onStart,
  onComplete,
}: {
  tasks: Array<Pick<LocalTask, 'id' | 'title' | 'status'>>
  onStart: (id: string) => void
  onComplete: (id: string) => void
}) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-neutral-500">Нет сети. Задачи и каталог штрихкодов читаются с этого устройства.</p>
      {tasks.length === 0 ? <p className="text-sm text-neutral-500">Нет локальных задач</p> : null}
      {tasks.map((task) => (
        <div key={task.id} className="rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 p-4 flex items-center justify-between gap-3">
          <div>
            <p className="font-semibold text-neutral-900 dark:text-neutral-100">{task.title}</p>
            <p className="text-xs text-neutral-500">{task.status}</p>
          </div>
          {task.status === 'ASSIGNED' ? (
            <Button write size="sm" onClick={() => onStart(task.id)}>Начать</Button>
          ) : null}
          {task.status === 'IN_PROGRESS' ? (
            <Button write size="sm" onClick={() => onComplete(task.id)}>Завершить</Button>
          ) : null}
        </div>
      ))}
    </div>
  )
}

/** Reads the signed-in user's scoped database. Empty when no session is open. */
export function useOfflineDesk() {
  const [tasks, setTasks] = useState<LocalTask[]>([])
  const [queue, setQueue] = useState<OutboxEntry[]>([])

  const refresh = useCallback(async () => {
    const session = getOfflineSession()
    if (!session) {
      setTasks([])
      setQueue([])
      return
    }
    setTasks(await session.terminal.myTasks())
    setQueue(await session.terminal.queue())
  }, [])

  useEffect(() => {
    void refresh()
    const id = setInterval(() => void refresh(), 1000)
    return () => clearInterval(id)
  }, [refresh])

  return {
    tasks,
    queue,
    start: async (id: string) => {
      await getOfflineSession()?.terminal.startTask(id)
      await refresh()
    },
    complete: async (id: string) => {
      await getOfflineSession()?.terminal.completeTask(id)
      await refresh()
    },
    retry: async (id: string) => {
      await getOfflineSession()?.terminal.retryRejected(id)
      await refresh()
    },
  }
}

export function OfflineDesk({ offline }: { offline: boolean }) {
  const desk = useOfflineDesk()
  return (
    <div className="space-y-4">
      {offline ? (
        <OfflineTaskList tasks={desk.tasks} onStart={(id) => void desk.start(id)} onComplete={(id) => void desk.complete(id)} />
      ) : null}
      <SyncQueuePanel entries={desk.queue} onRetry={(id) => void desk.retry(id)} />
    </div>
  )
}
