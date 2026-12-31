import type { z } from 'zod'

/** Checks an imported row; the error names the columns, because the user sees the file and not the form. */
export function parseRow<T extends z.ZodType>(schema: T, row: unknown): z.output<T> {
  const result = schema.safeParse(row)
  if (!result.success)
    throw new Error(result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '))
  return result.data
}
