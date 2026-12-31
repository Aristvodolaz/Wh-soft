/** The server allows a number of requests a minute. A long import waits for the next minute instead of losing rows. */
export async function retryThrottled<T>(call: () => Promise<T>, waitMs = 10_000, attempts = 8): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call()
    } catch (error) {
      const status = (error as { response?: { status?: number } }).response?.status
      if (status !== 429 || attempt >= attempts) throw error
      await new Promise((resolve) => setTimeout(resolve, waitMs))
    }
  }
}
