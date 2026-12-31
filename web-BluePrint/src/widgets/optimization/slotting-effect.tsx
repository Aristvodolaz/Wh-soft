import type { SlottingEffect as Effect } from '@/features/optimization/api/use-slotting'
import { Card, CardContent, CardHeader } from '@/shared/ui/card'

const n = (value: number) => value.toLocaleString('ru-RU')

/** What finished relocations promised and what the picks since then gave. Steps are not measured, and the text says so. */
export function SlottingEffect({ effect: e }: { effect: Effect }) {
  const rows = [
    ['Отборов из новых ячеек', n(e.forecastPicks), n(e.actualPicks)],
    ['Меньше пробега', `${n(e.forecastM)} м`, `${n(e.actualM)} м`],
  ]
  return (
    <Card>
      <CardHeader>
        <h2 className="text-lg font-semibold text-[color:var(--ds-color-text-primary)]">Прогноз и факт перемещений</h2>
      </CardHeader>
      <CardContent className="text-sm text-[color:var(--ds-color-text-secondary)]">
        {e.relocations === 0 ? (
          <p>{`За ${e.windowDays} дней выполненных перемещений по плану нет, сравнивать нечего.`}</p>
        ) : (
          <>
            <div className="relative overflow-x-auto">
              <table className="w-full max-w-xl text-left">
                <caption className="sr-only">Прогноз и факт перемещений</caption>
                <thead>
                  <tr>
                    <th scope="col" className="py-2 pr-4 font-medium">Показатель</th>
                    <th scope="col" className="py-2 pr-4 font-medium">Прогноз</th>
                    <th scope="col" className="py-2 font-medium">Факт</th>
                  </tr>
                </thead>
                <tbody className="text-[color:var(--ds-color-text-primary)]">
                  {rows.map(([name, forecast, fact]) => (
                    <tr key={name}>
                      <th scope="row" className="py-2 pr-4 font-normal">{name}</th>
                      <td className="py-2 pr-4">{forecast}</td>
                      <td className="py-2">{fact}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3">
              {`Перемещений за ${e.windowDays} дней: ${n(e.relocations)}. Факт — это настоящие отборы из новых ячеек после перемещения, а метры посчитаны по координатам ячеек. Шаги сотрудников не измерялись.`}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  )
}
