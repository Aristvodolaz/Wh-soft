import { buttonVariants } from '@/shared/ui/button'

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold text-[color:var(--ds-color-text-primary)]">{title}</h1>
        {description && <p className="text-sm text-[color:var(--ds-color-text-secondary)]">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  )
}

export const linkButtonClass = buttonVariants()
export const linkButtonSecondaryClass = buttonVariants({ variant: 'secondary' })
