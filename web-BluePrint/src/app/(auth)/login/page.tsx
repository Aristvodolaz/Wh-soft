import type { Metadata } from 'next'
import { LoginForm } from '@/features/auth/components/login-form'

export const metadata: Metadata = {
  title: 'Вход',
}

export default function LoginPage() {
  return (
    <div className="min-h-screen bg-neutral-50 dark:bg-neutral-900 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        {/* Logo */}
        <div className="text-center mb-8">
          <img src="/brand/inventum-symbol.svg" alt="" width={48} height={48} className="mx-auto mb-4" />
          <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">Инвентум</h1>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 mt-1">Система управления складом</p>
        </div>

        {/* Card */}
        <div className="bg-white dark:bg-neutral-800 rounded-xl border border-neutral-200 dark:border-neutral-700 shadow-sm p-8">
          <h2 className="text-xl font-semibold text-neutral-900 dark:text-neutral-100 mb-6">Вход в систему</h2>
          <LoginForm />
        </div>

        <p className="text-center text-xs text-neutral-400 mt-6">
          Инвентум © {new Date().getFullYear()}
        </p>
      </div>
    </div>
  )
}
