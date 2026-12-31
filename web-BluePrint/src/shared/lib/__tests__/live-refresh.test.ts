import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { liveRefresh } from '../live-refresh'

beforeEach(() => jest.useFakeTimers())
afterEach(() => jest.useRealTimers())

it('a long list under constant events stays far below 100 requests a minute and still shows the last change', async () => {
  const qc = new QueryClient()
  let version = 0
  let reads = 0
  const observer = new QueryObserver(qc, {
    queryKey: ['tasks', 'all'],
    queryFn: async () => {
      reads++
      return { items: Array(2000).fill(version) }
    },
  })
  const off = observer.subscribe(() => undefined)
  await jest.advanceTimersByTimeAsync(10)
  reads = 0

  const live = liveRefresh(qc)
  for (let second = 0; second < 60; second++) {
    version = second
    live.refresh('tasks')
    if (second === 0) {
      await jest.advanceTimersByTimeAsync(0)
      expect(reads).toBe(1) // the first event is not delayed
    }
    await jest.advanceTimersByTimeAsync(1000)
  }
  expect(reads * 20).toBeLessThanOrEqual(40)

  await jest.advanceTimersByTimeAsync(40_000)
  expect(observer.getCurrentResult().data?.items[0]).toBe(59)

  live.stop()
  live.refresh('orders')
  live.stop()
  expect(jest.getTimerCount()).toBeLessThanOrEqual(1) // only the cache's own timer
  off()
  qc.clear()
})
