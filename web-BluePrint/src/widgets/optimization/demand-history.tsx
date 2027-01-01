'use client'

import { useRef, useState } from 'react'
import { AlertTriangle, Upload } from 'lucide-react'
import type { DemandHistorySummary, DemandImportReport } from '@/features/optimization/api/use-demand'
import { Button } from '@/shared/ui/button'
import { Card, CardContent, CardHeader } from '@/shared/ui/card'
import { Modal } from '@/shared/ui/modal'

const day = (iso: string) => iso.split('-').reverse().join('.')
const count = (value: number) => value.toLocaleString('ru-RU')
const muted = 'text-sm text-[color:var(--ds-color-text-secondary)]'
const SHOWN = 10
const STALE_DAYS = 14

function List({ title, items, total }: { title: string; items: string[]; total: number }) {
  if (total === 0) return null
  return (
    <section>
      <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[color:var(--ds-color-status-warning-text)]">
        <AlertTriangle aria-hidden="true" className="h-4 w-4" />
        {`${title}: ${count(total)}`}
      </h3>
      <ul className={`mt-1 space-y-0.5 ${muted}`}>
        {items.slice(0, SHOWN).map((item) => <li key={item}>{item}</li>)}
        {total > SHOWN && <li>{`и ещё ${count(total - Math.min(SHOWN, items.length))}`}</li>}
      </ul>
    </section>
  )
}

interface DemandHistoryProps {
  summary: DemandHistorySummary
  canEdit: boolean
  busy: boolean
  onImport: (file: File, dryRun: boolean) => Promise<DemandImportReport>
  onClear: () => Promise<unknown>
}

/** Two steps on purpose: the user sees errors, spikes and lost days before anything is stored. */
export function DemandHistory({ summary, canEdit, busy, onImport, onClear }: DemandHistoryProps) {
  const input = useRef<HTMLInputElement>(null)
  const [checked, setChecked] = useState<{ file: File; report: DemandImportReport } | null>(null)
  const [clearing, setClearing] = useState(false)
  const report = checked?.report
  const staleDays = summary.to ? Math.floor((Date.now() - Date.parse(summary.to)) / 86_400_000) : 0
  // The mutation already reported the failure.
  const quietly = (action: Promise<unknown>) => action.catch(() => undefined)

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-[color:var(--ds-color-text-primary)]">История спроса</h2>
        {canEdit && (
          <div className="flex gap-2">
            {summary.rows > 0 && (
              <Button write size="sm" variant="secondary" disabled={busy} onClick={() => setClearing(true)}>Удалить загруженное</Button>
            )}
            <Button write size="sm" loading={busy && !checked && !clearing} onClick={() => input.current?.click()}>
              <Upload aria-hidden="true" className="h-4 w-4" /> Загрузить CSV
            </Button>
            <input
              ref={input}
              type="file"
              accept=".csv,text/csv"
              aria-label="Файл истории спроса"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) quietly(onImport(file, true).then((result) => setChecked({ file, report: result })))
              }}
            />
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-2">
        <p className="text-sm text-[color:var(--ds-color-text-primary)]">
          {summary.from && summary.to
            ? `Загружено: ${day(summary.from)} – ${day(summary.to)}, товаров: ${count(summary.products)}, записей: ${count(summary.rows)}.`
            : 'История из прежней системы не загружена. Прогноз строится только по отгрузкам в «Инвентуме».'}
        </p>
        <p className={muted}>
          Файл за последние 180 дней со столбцами «артикул», «дата», «количество». Прогноз считается по последним 90,
          для кнопки «Проверить точность» нужно не меньше 97. Если отгрузка товара за день есть
          в «Инвентуме», используется она, а не строка из файла.
        </p>
        {staleDays > STALE_DAYS && (
          <p className="flex items-center gap-1.5 text-sm text-[color:var(--ds-color-status-warning-text)]">
            <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" />
            {`Файл заканчивается ${staleDays} дн. назад. За следующие дни данных нет: прогноз опирается на период из файла.`}
          </p>
        )}
      </CardContent>

      <Modal open={!!report} onClose={() => setChecked(null)} title="Проверка файла">
        {report && checked && (
          <div className="space-y-4 p-6">
            <p className="text-sm text-[color:var(--ds-color-text-primary)]">
              {report.from && report.to
                ? `Готово к загрузке: записей ${count(report.rows)}, товаров ${count(report.products)}, ${day(report.from)} – ${day(report.to)}.`
                : 'В файле нет строк, которые можно загрузить.'}
            </p>
            <List
              title="Строки с ошибками, будут пропущены"
              total={report.errorCount}
              items={report.errors.map((e) => `Строка ${e.line}: ${e.message}`)}
            />
            <List
              title="Выбросы, прогноз возьмёт меньшее значение"
              total={report.outlierCount}
              items={report.outliers.map((o) => `${o.sku}, ${day(o.day)}: ${count(o.quantity)} → ${count(o.replacedBy)}`)}
            />
            <List
              title="Дни без данных, прогноз возьмёт обычный спрос этого дня недели"
              total={report.gapDays.length}
              items={report.gapDays.map(day)}
            />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setChecked(null)}>Отмена</Button>
              <Button
                disabled={report.rows === 0}
                loading={busy}
                onClick={() => quietly(onImport(checked.file, false).then(() => setChecked(null)))}
              >
                Загрузить
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={clearing} onClose={() => setClearing(false)} title="Удалить загруженную историю?" size="sm">
        <div className="p-6">
        <p className={muted}>
          {`Будет удалено записей: ${count(summary.rows)}. Отгрузки, проведённые в «Инвентуме», останутся. Вернуть историю можно только повторной загрузкой файла.`}
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setClearing(false)}>Отмена</Button>
          <Button variant="danger" loading={busy} onClick={() => quietly(onClear().then(() => setClearing(false)))}>Удалить</Button>
        </div>
        </div>
      </Modal>
    </Card>
  )
}
