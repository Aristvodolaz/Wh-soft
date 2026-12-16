'use client'

/** Fixed sample result. It shows measured error and does not claim savings. */
export function PlanReview({
  samples,
  meanAbsoluteError,
  note,
}: {
  samples: number
  meanAbsoluteError: number
  note: string
}) {
  return (
    <section aria-label="Рекомендации" className="p-6 space-y-3">
      <h1 className="text-2xl font-bold text-neutral-900">Рекомендации размещения</h1>
      <p className="text-sm text-neutral-500">Измеренная ошибка</p>
      <p className="text-3xl font-semibold text-neutral-900">{meanAbsoluteError}</p>
      <p className="text-sm text-neutral-600">Наблюдений: {samples}</p>
      <p className="text-sm text-neutral-700">{note}</p>
    </section>
  )
}
