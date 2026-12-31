/** Most rows one list screen keeps in the browser. */
export const LIST_CAP = 2000

/**
 * The server answers with at most 100 rows a page. List screens search and count in the browser, so with the first
 * page alone a product beyond it «does not exist».
 * shortcut: at most LIST_CAP rows, switch the screen to the server search when a list outgrows it
 */
export async function allPages<T>(
  load: (page: { limit: number; cursor?: string }) => Promise<{ items: T[]; nextCursor: string | null }>,
): Promise<{ items: T[]; nextCursor: string | null }> {
  const items: T[] = []
  let nextCursor: string | null = null
  do {
    const page = await load({ limit: 100, cursor: nextCursor ?? undefined })
    items.push(...page.items)
    nextCursor = page.nextCursor
  } while (nextCursor && items.length < LIST_CAP)
  return { items, nextCursor }
}

/** «4» or, when the list was cut, «первые 2000»: a cut list never passes for the whole one. */
export const listTotal = (count: number) => (count >= LIST_CAP ? `первые ${count}` : String(count))
