'use client'

import { useState, type FormEvent } from 'react'
import { AlertTriangle, Ban, CheckCircle, Copy, KeyRound, Plug, ScrollText } from 'lucide-react'
import { apiClient } from '@/shared/api'
import { formatDateTime } from '@/shared/lib/format'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Card } from '@/shared/ui/card'
import { Input } from '@/shared/ui/input'
import { Modal } from '@/shared/ui/modal'
import { Select } from '@/shared/ui/select'
import { Table } from '@/shared/ui/table'
import {
  useCreateIntegrationKey,
  useExchangeLog,
  useIntegrationKeys,
  useRevokeIntegrationKey,
  type ExchangeLogRow,
  type IntegrationKey,
} from '@/features/integrations/api/use-integration-keys'

const ENDPOINTS = [
  ['PUT', 'products', 'создать или обновить товары'],
  ['POST', 'orders', 'передать заказ на отгрузку или приёмку'],
  ['GET', 'orders', 'получить изменения заказов'],
  ['GET', 'stock', 'получить остатки'],
] as const

const serverMessage = (error: unknown) =>
  (error as { response?: { data?: { message?: string } } } | null)?.response?.data?.message ?? 'Не удалось выполнить запрос. Повторите позже.'

export default function IntegrationsPage() {
  const keys = useIntegrationKeys()
  const create = useCreateIntegrationKey()
  const revoke = useRevokeIntegrationKey()
  const [errorsOnly, setErrorsOnly] = useState(true)
  const log = useExchangeLog(errorsOnly)
  const [name, setName] = useState('')
  const [access, setAccess] = useState('read')
  const [issued, setIssued] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [revoking, setRevoking] = useState<IntegrationKey | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    try {
      const result = await create.mutateAsync({ name: name.trim(), canWrite: access === 'write' })
      setIssued(result.key)
      setCopied(false)
      setName('')
    } catch {
      // shown under the form
    }
  }

  const copy = async () => {
    if (!issued) return
    try {
      await navigator.clipboard.writeText(issued)
      setCopied(true)
    } catch {
      setCopied(false) // the field stays selectable
    }
  }

  const confirmRevoke = async () => {
    if (!revoking) return
    try {
      await revoke.mutateAsync(revoking.id)
      setRevoking(null)
    } catch {
      // shown in the dialog
    }
  }

  return (
    <div className="p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-50 flex items-center gap-2">
          <Plug aria-hidden="true" className="h-6 w-6 text-primary-500" />
          Интеграции
        </h1>
        <p className="text-sm text-neutral-600 dark:text-neutral-400 mt-0.5">
          Обмен с учётной системой или магазином через открытый API
        </p>
      </div>

      <Card className="p-5 space-y-4">
        <h2 className="flex items-center gap-2 font-semibold text-neutral-900 dark:text-neutral-50">
          <KeyRound aria-hidden="true" className="h-4 w-4" />
          Ключи API
        </h2>
        <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
          <Input label="Название" placeholder="Например: 1С бухгалтерия" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={100} />
          <Select label="Доступ" value={access} onChange={(e) => setAccess(e.target.value)}>
            <option value="read">Только чтение</option>
            <option value="write">Чтение и запись</option>
          </Select>
          <Button write type="submit" disabled={create.isPending || name.trim().length < 2}>Создать ключ</Button>
        </form>
        {create.isError && <p role="alert" className="text-sm text-danger-700 dark:text-danger-400">{serverMessage(create.error)}</p>}
        <Table<IntegrationKey>
          caption="Ключи API"
          data={keys.data ?? []}
          loading={keys.isPending}
          error={keys.isError ? serverMessage(keys.error) : undefined}
          errorAction={<Button size="sm" variant="secondary" onClick={() => keys.refetch()}>Повторить</Button>}
          emptyMessage="Ключей пока нет"
          keyExtractor={(k) => k.id}
          columns={[
            { key: 'name', header: 'Название' },
            { key: 'keyPrefix', header: 'Начало ключа', render: (k) => <code className="font-mono-sku text-xs">{k.keyPrefix}…</code> },
            { key: 'canWrite', header: 'Доступ', render: (k) => (k.canWrite ? 'Чтение и запись' : 'Только чтение') },
            { key: 'lastUsedAt', header: 'Последний запрос', render: (k) => (k.lastUsedAt ? formatDateTime(k.lastUsedAt) : 'Не было') },
            {
              key: 'revokedAt',
              header: 'Состояние',
              render: (k) =>
                k.revokedAt ? (
                  <Badge variant="cancelled"><Ban aria-hidden="true" className="h-3 w-3 mr-1" />Отозван</Badge>
                ) : (
                  <Badge variant="active"><CheckCircle aria-hidden="true" className="h-3 w-3 mr-1" />Действует</Badge>
                ),
            },
            {
              key: 'actions',
              header: '',
              render: (k) =>
                !k.revokedAt && (
                  <Button size="sm" variant="secondary" aria-label={`Отозвать ключ ${k.name}`} onClick={() => { revoke.reset(); setRevoking(k) }}>
                    Отозвать
                  </Button>
                ),
            },
          ]}
        />
      </Card>

      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="flex items-center gap-2 font-semibold text-neutral-900 dark:text-neutral-50">
            <ScrollText aria-hidden="true" className="h-4 w-4" />
            Журнал обмена
          </h2>
          <div className="flex items-end gap-2">
            <Select label="Показать" value={errorsOnly ? 'errors' : 'all'} onChange={(e) => setErrorsOnly(e.target.value === 'errors')}>
              <option value="errors">Нерешённые ошибки</option>
              <option value="all">Все записи</option>
            </Select>
            <Button variant="secondary" onClick={() => log.refetch()} disabled={log.isFetching}>Обновить</Button>
          </div>
        </div>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          Последние 50 записей, хранятся 90 дней. Исправьте причину и повторите запрос из внешней системы: ошибка закроется сама, когда он пройдёт.
        </p>
        <Table<ExchangeLogRow>
          caption="Журнал обмена"
          data={log.data ?? []}
          loading={log.isPending}
          error={log.isError ? serverMessage(log.error) : undefined}
          errorAction={<Button size="sm" variant="secondary" onClick={() => log.refetch()}>Повторить</Button>}
          emptyMessage={errorsOnly ? 'Нерешённых ошибок нет' : 'Записей пока нет'}
          keyExtractor={(r) => r.id}
          columns={[
            { key: 'createdAt', header: 'Время', render: (r) => formatDateTime(r.createdAt) },
            { key: 'keyName', header: 'Система', render: (r) => r.keyName ?? '—' },
            { key: 'operation', header: 'Запрос', render: (r) => <code className="font-mono-sku text-xs">{r.operation}</code> },
            { key: 'reference', header: 'Заказ или набор товаров', render: (r) => r.reference ?? '—' },
            {
              key: 'status',
              header: 'Результат',
              render: (r) =>
                r.status < 400 ? (
                  <Badge variant="active"><CheckCircle aria-hidden="true" className="h-3 w-3 mr-1" />Принято</Badge>
                ) : r.resolvedAt ? (
                  <Badge><CheckCircle aria-hidden="true" className="h-3 w-3 mr-1" />Решено</Badge>
                ) : (
                  <Badge variant="cancelled"><AlertTriangle aria-hidden="true" className="h-3 w-3 mr-1" />Ошибка {r.status}</Badge>
                ),
            },
            { key: 'message', header: 'Причина', render: (r) => r.message ?? r.code ?? '—' },
          ]}
        />
      </Card>

      <Card className="p-5 space-y-3 text-sm text-neutral-700 dark:text-neutral-300">
        <h2 className="font-semibold text-neutral-900 dark:text-neutral-50">Что доступно по ключу</h2>
        <p>
          Адрес: <code className="font-mono-sku text-xs break-all">{apiClient.defaults.baseURL}/integration</code>. Ключ передаётся в заголовке{' '}
          <code className="font-mono-sku text-xs">X-API-Key</code>.
        </p>
        <ul className="space-y-1">
          {ENDPOINTS.map(([method, path, text]) => (
            <li key={method + path}>
              <code className="font-mono-sku text-xs">{method} /{path}</code> — {text}
            </li>
          ))}
        </ul>
        <p>
          Готовых коннекторов к 1С, Wildberries, Ozon и СДЭК нет. Обмен с ними настраивает интегратор через этот API.
        </p>
      </Card>

      <Modal open={issued !== null} onClose={() => setIssued(null)} title="Новый ключ API">
        <div className="p-6 space-y-4">
          <p className="text-sm text-warning-700 dark:text-warning-400">
            Ключ показан один раз. Скопируйте его и сохраните в настройках внешней системы.
          </p>
          <Input label="Ключ" value={issued ?? ''} readOnly onFocus={(e) => e.currentTarget.select()} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={copy}>
              <Copy aria-hidden="true" className="h-4 w-4 mr-1" />
              {copied ? 'Скопировано' : 'Скопировать'}
            </Button>
            <Button onClick={() => setIssued(null)}>Готово</Button>
          </div>
        </div>
      </Modal>

      <Modal open={revoking !== null} onClose={() => setRevoking(null)} title="Отозвать ключ?">
        <div className="p-6 space-y-4">
          <p className="text-sm text-neutral-700 dark:text-neutral-300">
            Система с ключом «{revoking?.name}» сразу потеряет доступ. Вернуть отозванный ключ нельзя, можно создать новый.
          </p>
          {revoke.isError && <p role="alert" className="text-sm text-danger-700 dark:text-danger-400">{serverMessage(revoke.error)}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setRevoking(null)}>Отмена</Button>
            <Button variant="danger" onClick={confirmRevoke} disabled={revoke.isPending}>Отозвать</Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
