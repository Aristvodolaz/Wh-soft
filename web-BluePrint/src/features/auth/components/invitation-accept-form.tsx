'use client'

import { useEffect, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { apiClient } from '@/shared/api'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'

/** Minimum length matches the server (MIN_PASSWORD_LENGTH); the server also caps at 72 UTF-8 bytes. */
const MIN_PASSWORD = 12
const MAX_PASSWORD = 72

function errorMessage(err: unknown): string {
  const message = (err as { response?: { data?: { message?: string | string[] } } })?.response?.data?.message
  if (Array.isArray(message)) return message.join(', ')
  if (message) return message
  return 'Не удалось принять приглашение. Попробуйте ещё раз.'
}

export function InvitationAcceptForm() {
  const [token, setToken] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)

  // The token may arrive in the URL fragment (#token=...). Fragments are not sent to the server or logged.
  useEffect(() => {
    const fromHash = new URLSearchParams(window.location.hash.slice(1)).get('token')
    if (fromHash) setToken(fromHash)
  }, [])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    if (password.length < MIN_PASSWORD) return setError(`Пароль должен быть не короче ${MIN_PASSWORD} символов`)
    if (new TextEncoder().encode(password).length > MAX_PASSWORD) {
      return setError('Пароль слишком длинный: не более 72 байт в UTF-8')
    }
    if (password !== confirm) return setError('Пароли не совпадают')

    setBusy(true)
    try {
      await apiClient.post('/auth/invitations/accept', { token: token.trim(), password })
      setDone(true)
      setPassword('')
      setConfirm('')
      window.history.replaceState(null, '', '/invite')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (done) {
    return (
      <div role="status" className="space-y-4">
        <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">Учётная запись создана</h2>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          Войдите, указав код организации, который сообщил вам администратор, и ваш email с новым паролем.
        </p>
        <Link href="/login" className="inline-block text-sm font-medium text-primary-600 hover:underline">
          Перейти ко входу
        </Link>
      </div>
    )
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <div>
        <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">Принять приглашение</h2>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">Введите токен из приглашения и придумайте пароль.</p>
      </div>
      <Input
        label="Токен приглашения"
        value={token}
        onChange={(e) => setToken(e.target.value)}
        autoComplete="off"
        spellCheck={false}
        required
      />
      <Input
        label="Пароль"
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        autoComplete="new-password"
        helperText={`От ${MIN_PASSWORD} до ${MAX_PASSWORD} символов`}
        required
      />
      <Input
        label="Повторите пароль"
        type="password"
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
        autoComplete="new-password"
        required
      />
      {error && (
        <p role="alert" className="text-sm text-danger-700 dark:text-danger-400">
          {error}
        </p>
      )}
      <Button type="submit" className="w-full" disabled={busy || !token || !password || !confirm}>
        {busy ? 'Создаём учётную запись…' : 'Принять приглашение'}
      </Button>
    </form>
  )
}
