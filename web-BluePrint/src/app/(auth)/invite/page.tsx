import type { Metadata } from 'next'
import { InvitationAcceptForm } from '@/features/auth/components/invitation-accept-form'

export const metadata: Metadata = {
  title: 'Приглашение',
}

export default function InvitePage() {
  return (
    <div className="min-h-screen bg-neutral-50 dark:bg-neutral-900 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">Инвентум</h1>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 mt-1">Система управления складом</p>
        </div>
        <div className="bg-white dark:bg-neutral-800 rounded-xl shadow-sm border border-neutral-200 dark:border-neutral-700 p-6">
          <InvitationAcceptForm />
        </div>
      </div>
    </div>
  )
}
