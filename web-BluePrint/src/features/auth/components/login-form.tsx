'use client'

import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useMutation } from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { microApi } from '@/features/micro/api/micro-api'
import { errorMessage } from '@/features/micro/lib/format'
import toast from 'react-hot-toast'
import { Building2, KeyRound, Lock, Mail } from 'lucide-react'
import { authApi } from '../api/auth-api'
import { useAuthStore } from '../store/auth-store'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'

const loginSchema = z.object({
  email: z.string().email('Введите корректный email'),
  password: z.string().min(6, 'Минимум 6 символов'),
  tenantSlug: z.string().min(1, 'Укажите организацию'),
  code: z.string().trim().max(32).optional(),
})

type LoginFormData = z.infer<typeof loginSchema>

/** Platform operator organisation (backend PLATFORM_OPERATOR_SLUG). Navigation only: /admin is guarded by the server. */
const PLATFORM_OPERATOR_SLUG = 'inventum-platform'

/** Platform operators land on /admin, MICRO tenants on their own workspace; everything else keeps the dashboard. */
export async function resolvePostLoginPath(tenantSlug?: string): Promise<string> {
  if (tenantSlug === PLATFORM_OPERATOR_SLUG) return '/admin'
  try {
    const caps = await microApi.capabilities()
    return caps.operationalProfile === 'MICRO' ? '/micro' : '/dashboard'
  } catch (error) {
    // A suspended company is refused even capabilities; the MICRO shell explains the block instead of an empty dashboard.
    // shortcut: the profile is unknown here, so a suspended BUSINESS/WMS tenant also lands on /micro; add the profile to the refusal if those go live.
    const code = (error as { response?: { data?: { code?: string } } })?.response?.data?.code
    if (code === 'TWO_FACTOR_SETUP_REQUIRED') return '/security'
    return code?.startsWith('SUBSCRIPTION_') ? '/micro' : '/dashboard'
  }
}

export function LoginForm() {
  const router = useRouter()
  const setTokens = useAuthStore((s) => s.setTokens)

  const [codeAsked, setCodeAsked] = useState(false)

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginFormData>({
    resolver: zodResolver(loginSchema),
  })

  const { mutate: login, isPending } = useMutation({
    mutationFn: authApi.login,
    onSuccess: async (data, variables) => {
      setTokens(data.accessToken)
      toast.success('Добро пожаловать!')
      router.push(await resolvePostLoginPath(variables.tenantSlug))
    },
    onError: (error: unknown) => {
      const response = (error as { response?: { status?: number; data?: { code?: string } } })?.response
      const status = response?.status
      if (response?.data?.code === 'TWO_FACTOR_REQUIRED') {
        if (codeAsked) toast.error('Введите код подтверждения')
        setCodeAsked(true)
      } else if (response?.data?.code?.startsWith('TWO_FACTOR_')) {
        toast.error(errorMessage(error))
      } else if (status === 401) {
        toast.error('Неверный email или пароль')
      } else if (status === 404) {
        toast.error('Организация не найдена')
      } else {
        toast.error('Ошибка входа. Попробуйте ещё раз.')
      }
    },
  })

  const onSubmit = (data: LoginFormData) => {
    login({ ...data, code: data.code || undefined })
  }

  return (
    <form method="post" onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      <Input
        label="Организация"
        placeholder="company-slug"
        leftIcon={<Building2 className="h-4 w-4" />}
        error={errors.tenantSlug?.message}
        {...register('tenantSlug')}
      />
      <Input
        label="Email"
        type="email"
        autoComplete="username"
        placeholder="user@company.com"
        leftIcon={<Mail className="h-4 w-4" />}
        error={errors.email?.message}
        {...register('email')}
      />
      <Input
        label="Пароль"
        type="password"
        autoComplete="current-password"
        placeholder="••••••••"
        leftIcon={<Lock className="h-4 w-4" />}
        error={errors.password?.message}
        {...register('password')}
      />
      {codeAsked && (
        <Input
          label="Код подтверждения"
          helperText="Шесть цифр из приложения-аутентификатора или резервный код"
          autoComplete="one-time-code"
          autoFocus
          leftIcon={<KeyRound className="h-4 w-4" />}
          error={errors.code?.message}
          {...register('code')}
        />
      )}
      <Button
        type="submit"
        className="w-full"
        size="lg"
        loading={isPending}
      >
        Войти
      </Button>
    </form>
  )
}
