import type { Metadata } from 'next'
import { LoginForm } from '@/features/auth/components/login-form'

export const metadata: Metadata = {
  title: 'Вход',
}

export default function LoginPage() {
  return (
    <div className="min-h-screen bg-neutral-50 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        {/* Logo */}
        <div className="text-center mb-8">
          <img src="/brand/inventum-symbol.svg" alt="" width={48} height={48} className="mx-auto mb-4" />
          <h1 className="text-2xl font-bold text-neutral-900">Инвентум</h1>
          <p className="text-sm text-neutral-500 mt-1">Система управления складом</p>
        </div>

        {/* Card */}
        <div className="bg-white rounded-xl border border-neutral-200 shadow-sm p-8">
          <h2 className="text-xl font-semibold text-neutral-900 mb-6">Вход в систему</h2>
          <LoginForm />
        </div>

        <p className="text-center text-xs text-neutral-400 mt-6">
          Инвентум © {new Date().getFullYear()}
        </p>
      </div>
    </div>
  )
}
