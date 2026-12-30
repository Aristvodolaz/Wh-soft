'use client'

import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import QRCode from 'qrcode'
import toast from 'react-hot-toast'
import { errorMessage } from '@/features/micro/lib/format'
import { Badge, Button, Card, CardContent, CardHeader, Input, QueryError, Skeleton } from '@/shared/ui'
import { authApi } from '../api/auth-api'

const KEY = ['auth', '2fa']
const HINT = 'text-sm text-[color:var(--ds-color-text-secondary)]'

/** Second factor of the signed-in administrator. Renders nothing for everyone else. */
export function TwoFactorCard() {
  const queryClient = useQueryClient()
  const status = useQuery({ queryKey: KEY, queryFn: authApi.twoFactorStatus })
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const canvas = useRef<HTMLCanvasElement>(null)

  const onError = (error: unknown) => toast.error(errorMessage(error))
  const refresh = () => queryClient.invalidateQueries({ queryKey: KEY })
  // gcTime 0: the secret and the recovery codes must not stay in the cache after the card closes.
  const setup = useMutation({ mutationFn: authApi.twoFactorSetup, gcTime: 0, onError, onSuccess: () => setPassword('') })
  const enable = useMutation({
    mutationFn: authApi.twoFactorEnable,
    gcTime: 0,
    onError,
    onSuccess: () => {
      setCode('')
      setup.reset()
      return refresh()
    },
  })
  const disable = useMutation({
    mutationFn: authApi.twoFactorDisable,
    onError,
    onSuccess: () => {
      setCode('')
      enable.reset()
      toast.success('Двухфакторный вход отключён')
      return refresh()
    },
  })

  const otpauthUrl = setup.data?.otpauthUrl
  useEffect(() => {
    if (!otpauthUrl || !canvas.current) return
    QRCode.toCanvas(canvas.current, otpauthUrl, { width: 200, margin: 2 }, (error) => {
      if (error) toast.error('Не удалось показать QR-код. Введите ключ вручную.')
    })
  }, [otpauthUrl])

  if (status.isError) return <QueryError query={status} />
  if (!status.data) return <Skeleton className="h-32" />
  const { available, enabled, required, recoveryCodesLeft } = status.data
  if (!available && !enabled) {
    return required ? (
      <p role="alert" className="text-sm">
        Сервер требует двухфакторный вход, но он не настроен. Обратитесь к администратору сервера.
      </p>
    ) : null
  }

  const submit = (action: () => void) => (event: React.FormEvent) => {
    event.preventDefault()
    action()
  }
  const codeInput = (label: string, helperText?: string) => (
    <Input
      label={label}
      helperText={helperText}
      autoComplete="one-time-code"
      maxLength={32}
      required
      value={code}
      onChange={(e) => setCode(e.target.value)}
    />
  )

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold">Двухфакторный вход</h2>
        <Badge variant={enabled ? 'active' : 'default'}>{enabled ? 'Включён' : 'Выключен'}</Badge>
      </CardHeader>
      <CardContent className="max-w-lg space-y-4">
        {enable.data && (
          <section role="status" className="space-y-3">
            <h3 className="font-medium">Сохраните резервные коды</h3>
            <p className={HINT}>
              Каждый код работает один раз и заменяет приложение, если телефон потерян. Больше они не появятся.
            </p>
            <ul className="grid gap-1 font-mono text-sm sm:grid-cols-2">
              {enable.data.recoveryCodes.map((c) => <li key={c}>{c}</li>)}
            </ul>
            <Button variant="secondary" type="button" onClick={() => enable.reset()}>Коды сохранены</Button>
          </section>
        )}

        {enabled && !enable.data && (
          <form className="space-y-4" onSubmit={submit(() => disable.mutate(code))}>
            <p className={HINT}>
              При входе нужен код из приложения. Резервных кодов осталось: {recoveryCodesLeft}.
              {recoveryCodesLeft < 3 && ' Чтобы получить новые, отключите и снова включите двухфакторный вход.'}
            </p>
            {codeInput('Код для отключения', 'Шесть цифр из приложения или резервный код')}
            <Button type="submit" variant="danger" loading={disable.isPending}>Отключить</Button>
          </form>
        )}

        {!enabled && !setup.data && (
          <form className="space-y-4" onSubmit={submit(() => setup.mutate(password))}>
            <p className={HINT}>
              {required && 'Без двухфакторного входа работа администратора закрыта. '}
              После пароля система будет спрашивать код из приложения-аутентификатора на телефоне. Остальные ваши
              сеансы закроются. Приложение Инвентум для Android пока не спрашивает код, входите через веб-панель.
            </p>
            <Input
              label="Текущий пароль"
              type="password"
              autoComplete="current-password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <Button type="submit" loading={setup.isPending}>Включить</Button>
          </form>
        )}

        {!enabled && setup.data && (
          <form className="space-y-4" onSubmit={submit(() => enable.mutate(code))}>
            <p className={HINT}>Отсканируйте QR-код приложением-аутентификатором или введите ключ вручную.</p>
            <canvas ref={canvas} role="img" aria-label="QR-код для приложения-аутентификатора" />
            <p className="break-all font-mono text-sm">{setup.data.secret}</p>
            {codeInput('Код из приложения')}
            <Button type="submit" loading={enable.isPending}>Подтвердить</Button>
          </form>
        )}
      </CardContent>
    </Card>
  )
}
