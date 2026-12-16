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
    <dl className="grid grid-cols-4 gap-3 text-sm">
      <div>
        <dt className="text-neutral-500">Ожидается</dt>
        <dd className="text-lg font-semibold">{expected}</dd>
      </div>
      <div>
        <dt className="text-neutral-500">Принято</dt>
        <dd className="text-lg font-semibold">{received}</dd>
      </div>
      <div>
        <dt className="text-neutral-500">Расхождение</dt>
        <dd className="text-lg font-semibold">{gap}</dd>
      </div>
      <div>
        <dt className="text-neutral-500">Размещено</dt>
        <dd className="text-lg font-semibold">{placed}</dd>
      </div>
    </dl>
  )
}
