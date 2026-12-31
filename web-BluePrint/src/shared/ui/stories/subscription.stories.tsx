import type { Meta, StoryObj } from '@storybook/react'
import { Button, EmptyState, ErrorState, Skeleton, SubscriptionBanner, SubscriptionStatus, type SubscriptionState } from '@/shared/ui'
import { Boxes } from 'lucide-react'

const meta = { title: 'Components/Subscription' } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

const all: SubscriptionState[] = ['PENDING', 'TRIAL', 'ACTIVE', 'READ_ONLY', 'EXPIRED', 'SUSPENDED', 'ARCHIVED']

export const Statuses: Story = {
  render: () => <div className="flex flex-wrap gap-3">{all.map((s) => <SubscriptionStatus key={s} status={s} />)}</div>,
}

export const Banners: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      <SubscriptionBanner status="TRIAL" trialDaysLeft={10} action={<Button size="sm" variant="secondary">Связаться</Button>} />
      <SubscriptionBanner status="TRIAL" trialDaysLeft={0} />
      <SubscriptionBanner status="READ_ONLY" />
      <SubscriptionBanner status="EXPIRED" action={<Button size="sm" variant="secondary">Продлить</Button>} />
      <SubscriptionBanner status="SUSPENDED" />
      <SubscriptionBanner status="ARCHIVED" />
    </div>
  ),
}

export const PilotScreenStates: Story = {
  render: () => (
    <div className="grid gap-6 md:grid-cols-3">
      <EmptyState icon={<Boxes className="h-10 w-10" />} title="Остатков пока нет" description="Добавьте первый товар или импортируйте список." />
      <ErrorState description="Проверьте соединение и повторите." action={<Button variant="secondary">Повторить</Button>} />
      <div className="space-y-2" aria-busy="true" aria-label="Загрузка"><Skeleton className="h-8 w-full" /><Skeleton className="h-8 w-full" /><Skeleton className="h-8 w-2/3" /></div>
    </div>
  ),
}
