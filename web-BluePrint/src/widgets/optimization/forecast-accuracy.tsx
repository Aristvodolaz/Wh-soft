import type { ForecastAccuracy as Report } from '@/features/optimization/api/use-demand'
import { Button } from '@/shared/ui/button'

const pct = (value: number) => `${(value * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} %`

function describe({ windows, total, insufficientShare }: Report): string[] {
  if (windows.length === 0) return ['Истории мало: для проверки нужно не меньше 97 дней, 90 для расчёта и 7 для сравнения.']
  const { model, mean7, mean28 } = total.methods
  const lines = [`Проверено недель: ${windows.length}. Товаров без достаточной истории: ${pct(insufficientShare)}.`]
  if (model.depletionError === null || mean7.depletionError === null || mean28.depletionError === null) {
    lines.push('Срок обнуления сравнить не удалось: за проверенные недели ни одна ячейка не опустела бы.')
  } else {
    const simple = Math.min(mean7.depletionError, mean28.depletionError)
    lines.push(
      `Срок обнуления: средняя ошибка прогноза ${pct(model.depletionError)}, цель — до 11,4 %. Простое среднее ошибается на ${pct(simple)}` +
        (simple < model.depletionError ? ' и пока точнее прогноза.' : '.'),
    )
  }
  lines.push('Остаток ячеек в этой проверке условный: 2, 4 и 6 дней среднего расхода.')
  if (model.wapeWeek !== null) lines.push(`Расход за неделю: ошибка прогноза ${pct(model.wapeWeek)}.`)
  return lines
}

interface ForecastAccuracyProps {
  report?: Report
  checking: boolean
  failed: boolean
  onCheck: () => void
}

/** Compares past forecasts of this warehouse with what really happened. */
export function ForecastAccuracy({ report, checking, failed, onCheck }: ForecastAccuracyProps) {
  return (
    <div className="mt-4 flex flex-wrap items-start justify-between gap-3">
      <div role="status" className="space-y-1 text-sm text-[color:var(--ds-color-text-secondary)]">
        {failed && !checking ? (
          <p>Не удалось проверить прогноз. Попробуйте ещё раз.</p>
        ) : report ? (
          describe(report).map((line) => <p key={line}>{line}</p>)
        ) : (
          <p>Прогноз можно проверить на прошлых неделях этого склада. На большом складе это займёт до минуты.</p>
        )}
      </div>
      <Button size="sm" variant="secondary" loading={checking} onClick={onCheck}>Проверить точность</Button>
    </div>
  )
}
