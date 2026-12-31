import { retryThrottled } from './retry-throttled'

const refusal = (status: number) => ({ response: { status } })

it('waits out the request limit and sends the same row again', async () => {
  const call = jest.fn().mockRejectedValueOnce(refusal(429)).mockRejectedValueOnce(refusal(429)).mockResolvedValue('ok')
  await expect(retryThrottled(call, 0)).resolves.toBe('ok')
  expect(call).toHaveBeenCalledTimes(3)
})

it('does not repeat other refusals and gives up in the end', async () => {
  const conflict = jest.fn().mockRejectedValue(refusal(409))
  await expect(retryThrottled(conflict, 0)).rejects.toEqual(refusal(409))
  expect(conflict).toHaveBeenCalledTimes(1)
  const always = jest.fn().mockRejectedValue(refusal(429))
  await expect(retryThrottled(always, 0, 3)).rejects.toEqual(refusal(429))
  expect(always).toHaveBeenCalledTimes(3)
})
