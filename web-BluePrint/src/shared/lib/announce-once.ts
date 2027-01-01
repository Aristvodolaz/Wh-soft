const announced = new Set<string>()

/** The answer to a request and the live event report the same change in any order: only the first one is told to the user. */
export function announceOnce(key: string): boolean {
  if (announced.has(key)) return false
  announced.add(key)
  return true
}
