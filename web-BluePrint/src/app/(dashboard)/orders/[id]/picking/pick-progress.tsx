export function PickProgress({ picked, total }: { picked: number; total: number }) {
  return (
    <p>
      Собрано <span>{picked}</span> из <span>{total}</span>
    </p>
  )
}
