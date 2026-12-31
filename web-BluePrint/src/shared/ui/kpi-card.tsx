import { cn } from '@/shared/lib/cn'
import { TrendingUp, TrendingDown, Minus } from 'lucide-react'
import { Skeleton } from './skeleton'
import { Card } from './card'

interface KpiCardProps {
  title: string
  value: string | number
  trend?: {
    value: number
    label?: string
  }
  icon?: React.ReactNode
  accent?: 'none' | 'primary' | 'success' | 'warning' | 'danger'
  className?: string
  loading?: boolean
}

export function KpiCard({ title, value, trend, icon, accent = 'none', className, loading }: KpiCardProps) {
  if (loading) {
    return (
      <Card className={cn('p-5', className)}>
        <Skeleton className="h-4 w-24 mb-3" />
        <Skeleton className="h-9 w-16 mb-2" />
        <Skeleton className="h-3 w-20" />
      </Card>
    )
  }

  const trendPositive = trend && trend.value > 0
  const trendNegative = trend && trend.value < 0

  return (
    <Card accent={accent} className={cn('p-4 sm:p-5', className)}>
      <div className="flex items-start justify-between gap-2 mb-3">
        <p className="min-w-0 hyphens-auto text-sm text-[color:var(--ds-color-text-secondary)]">{title}</p>
        {icon && <div className="shrink-0 text-neutral-400">{icon}</div>}
      </div>
      <p className="break-words text-xl font-bold sm:text-4xl text-[color:var(--ds-color-text-primary)] mb-1">{value}</p>
      {trend && (
        <div
          className={cn(
            'flex items-center gap-1 text-sm',
            trendPositive && 'text-success-600',
            trendNegative && 'text-danger-600',
            !trendPositive && !trendNegative && 'text-neutral-500'
          )}
        >
          {trendPositive && <TrendingUp className="h-3.5 w-3.5" />}
          {trendNegative && <TrendingDown className="h-3.5 w-3.5" />}
          {!trendPositive && !trendNegative && <Minus className="h-3.5 w-3.5" />}
          <span>
            {trend.value > 0 ? '+' : ''}
            {trend.value}%{trend.label && ` ${trend.label}`}
          </span>
        </div>
      )}
    </Card>
  )
}
