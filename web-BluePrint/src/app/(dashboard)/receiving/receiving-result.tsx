export function ReceivingResult({
  expected,
  received,
  placed,
}: {
  expected: number
  received: number
  placed: number
}) {
  const gap = expected - received
  return (
    <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
      <div>
        <dt className="text-neutral-500 dark:text-neutral-400">Ожидается</dt>
        <dd className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">{expected}</dd>
      </div>
      <div>
        <dt className="text-neutral-500 dark:text-neutral-400">Принято</dt>
        <dd className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">{received}</dd>
      </div>
      <div>
        <dt className="text-neutral-500 dark:text-neutral-400">Расхождение</dt>
        <dd className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">{gap}</dd>
      </div>
      <div>
        <dt className="text-neutral-500 dark:text-neutral-400">Размещено</dt>
        <dd className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">{placed}</dd>
      </div>
    </dl>
  )
}
