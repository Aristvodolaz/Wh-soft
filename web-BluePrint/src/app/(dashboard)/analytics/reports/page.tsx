'use client'

import { useEffect, useState, useMemo } from 'react'
import { isAxiosError } from 'axios'
import { subDays } from 'date-fns'
import { FileDown, FileSpreadsheet, FileText } from 'lucide-react'
import toast from 'react-hot-toast'
import type { ReportKind } from '@/entities/analytics/types'
import { useReport } from '@/features/analytics/api/use-analytics'
import { filterRows, saveFile, toCsv, toPdf, toXls, toXlsx } from '@/features/analytics/lib/export-report'
import { XlsLimitError } from '@/features/analytics/lib/export-xls'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { useWarehouses } from '@/features/warehouses/api/use-warehouses'
import { formatDate, formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { Card, CardContent } from '@/shared/ui/card'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'
import { QueryError } from '@/shared/ui/query-error'
import { Table } from '@/shared/ui/table'

const KINDS: Record<ReportKind, string> = {
  stock: 'Остатки на сейчас',
  movements: 'История операций',
  orders: 'Заказы по дате создания',
  receipts: 'Приёмка: недостачи, излишки, отказы',
  shipments: 'Отгрузка',
  counts: 'Инвентаризация',
  'pick-errors': 'Ошибки комплектации',
  employees: 'Работа сотрудников',
  kpi: 'Показатели склада (KPI)',
  optimization: 'Результаты оптимизации',
}
const SHOWN = 20

const day = (date: Date) => formatDate(date, 'yyyy-MM-dd')

export default function ReportsPage() {
  const { selectedWarehouseId, setWarehouse } = useAuthStore()
  const warehousesQuery = useWarehouses()
  const warehouses = warehousesQuery.data
  useEffect(() => {
    if (!selectedWarehouseId && warehouses?.length) setWarehouse(warehouses[0].id)
  }, [warehouses, selectedWarehouseId, setWarehouse])

  const [kind, setKind] = useState<ReportKind>('stock')
  const [from, setFrom] = useState(() => day(subDays(new Date(), 29)))
  const [building, setBuilding] = useState(false)
  const [to, setTo] = useState(() => day(new Date()))
  const warehouseId = selectedWarehouseId ?? ''
  const period = kind !== 'stock'
  const report = useReport(kind, period ? { warehouseId, from, to } : { warehouseId })
  const [filter, setFilter] = useState('')
  const loaded = report.isError || report.isFetching ? undefined : report.data
  const data = useMemo(() => loaded && { ...loaded, rows: filterRows(loaded.rows, filter) }, [loaded, filter])

  const warehouse = warehouses?.find((w) => w.id === warehouseId)?.name ?? ''
  const range = period && from && to ? `${formatDate(from)} – ${formatDate(to)}` : formatDate(new Date())
  const filtered = filter.trim() ? `Фильтр: ${filter.trim()}. ` : ''
  const name = data ? `${data.title} ${range}${filtered && ' (фильтр)'}` : ''
  const message = isAxiosError(report.error) ? report.error.response?.data?.message : undefined
  const none = !data?.rows.length

  const savePdf = async () => {
    if (!data) return
    const subtitle = `Склад: ${warehouse}. ${period ? `Период: ${range}. ` : ''}${filtered}Сформирован: ${data.generatedAt} (${data.timeZone}). Строк: ${data.rows.length}`
    setBuilding(true)
    try {
      saveFile(await toPdf(data, subtitle), `${name}.pdf`)
    } catch {
      toast.error('Не удалось собрать PDF. Повторите или скачайте Excel')
    } finally {
      setBuilding(false)
    }
  }

  const saveXls = () => {
    if (!data) return
    try {
      saveFile(toXls(data), `${name}.xls`)
    } catch (error) {
      toast.error(error instanceof XlsLimitError ? error.message : 'Не удалось собрать XLS. Скачайте XLSX')
    }
  }

  return (
    <section aria-label="Отчёты" className="space-y-6 p-6">
      <h1 className="text-2xl font-bold text-[color:var(--ds-color-text-primary)]">Отчёты</h1>
      <div className="flex flex-wrap items-end gap-4">
        <Select label="Отчёт" value={kind} onChange={(e) => setKind(e.target.value as ReportKind)}>
          {Object.entries(KINDS).map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </Select>
        <Select label="Склад" value={warehouseId} onChange={(e) => setWarehouse(e.target.value)}>
          {warehouses?.map((w) => (
            <option key={w.id} value={w.id}>{w.name}</option>
          ))}
        </Select>
        {period && (
          <>
            <Input type="date" label="С" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
            <Input type="date" label="По" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          </>
        )}
        <Input
          type="search"
          label="Содержит"
          placeholder="Товар, сотрудник, зона, номер…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>
      <div className="flex flex-wrap gap-3">
        <Button disabled={none} onClick={() => data && saveFile(toXlsx(data), `${name}.xlsx`)}>
          <FileSpreadsheet aria-hidden="true" className="h-4 w-4" /> Excel (XLSX)
        </Button>
        <Button variant="secondary" disabled={none} onClick={saveXls}>
          <FileSpreadsheet aria-hidden="true" className="h-4 w-4" /> Excel 97–2003 (XLS)
        </Button>
        <Button variant="secondary" disabled={none} onClick={() => data && saveFile(toCsv(data), `${name}.csv`)}>
          <FileDown aria-hidden="true" className="h-4 w-4" /> CSV
        </Button>
        <Button variant="secondary" disabled={none || building} onClick={savePdf}>
          <FileText aria-hidden="true" className="h-4 w-4" /> {building ? 'Собираем PDF…' : 'PDF'}
        </Button>
      </div>
      {warehousesQuery.isLoadingError && <QueryError query={warehousesQuery} title="Не удалось загрузить склады" className="py-4" />}
      <Card>
        <CardContent>
          <Table
            caption={KINDS[kind]}
            columns={(data?.header ?? []).map((header, i) => ({
              key: String(i),
              header,
              render: (row: { cells: Array<string | number | null> }) => row.cells[i] ?? '—',
            }))}
            data={(data?.rows ?? []).slice(0, SHOWN).map((cells, id) => ({ id, cells }))}
            keyExtractor={(row) => String(row.id)}
            loading={report.isFetching}
            error={report.isError ? (typeof message === 'string' ? message : 'Не удалось построить отчёт') : undefined}
            errorAction={<Button variant="secondary" onClick={() => report.refetch()}>Повторить</Button>}
            emptyMessage={filtered && loaded?.rows.length ? 'По фильтру ничего не найдено' : 'За выбранный период данных нет'}
          />
          {data && !none && (
            <p className="mt-3 text-sm text-[color:var(--ds-color-text-secondary)]">
              {data.rows.length > SHOWN
                ? `Показаны первые ${SHOWN} строк из ${formatNumber(data.rows.length)}, в файл попадут все.`
                : `Строк: ${data.rows.length}.`}
            </p>
          )}
        </CardContent>
      </Card>
    </section>
  )
}
