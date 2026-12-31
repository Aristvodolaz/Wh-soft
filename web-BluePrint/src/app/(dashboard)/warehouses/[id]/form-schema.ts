import { z } from 'zod'

export const bulkCellsSchema = z.object({
  template: z.string().min(1, 'Обязательное поле').default('A-{row}-{rack}-{shelf}'),
  rows: z.coerce.number().min(1).max(100),
  racks: z.coerce.number().min(1).max(100),
  shelves: z.coerce.number().min(1).max(50),
})

/** The address goes with the code: without it the server cannot tell how far a cell is or how high. */
export function cellSpecs({ template, rows, racks, shelves }: z.infer<typeof bulkCellsSchema>) {
  const numbers = (count: number) => Array.from({ length: count }, (_, i) => String(i + 1).padStart(2, '0'))
  return numbers(rows).flatMap((aisle) =>
    numbers(racks).flatMap((bay) =>
      numbers(shelves).map((level) => ({
        code: template.replace('{row}', aisle).replace('{rack}', bay).replace('{shelf}', level),
        aisle,
        bay,
        level,
      })),
    ),
  )
}
