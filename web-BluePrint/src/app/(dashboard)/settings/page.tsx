import type { Metadata } from 'next'
import { TwoFactorCard } from '@/features/auth/components/two-factor-card'

export const metadata: Metadata = { title: 'Настройки' }

export default function SettingsPage() {
  return (
    <div className="p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">Настройки</h1>
      </div>
      <TwoFactorCard />
    </div>
  )
}
