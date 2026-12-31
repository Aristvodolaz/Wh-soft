import { cn } from '@/shared/lib/cn'

export interface NavigationItem {
  href: string
  label: string
  icon?: React.ReactNode
  badge?: number
}

interface NavigationProps {
  items: NavigationItem[]
  /** href of the current page; the match sets aria-current="page". */
  activeHref: string
  'aria-label': string
  /** vertical: sidebar; horizontal: tab bar. responsive: horizontal below md, vertical from md. */
  orientation?: 'vertical' | 'horizontal' | 'responsive'
  /** Lets the app plug in next/link without this component depending on the router. */
  renderLink?: (item: NavigationItem, props: { className: string; 'aria-current'?: 'page'; children: React.ReactNode }) => React.ReactNode
  className?: string
}

const layout = {
  vertical: 'flex-col',
  horizontal: 'flex-row overflow-x-auto',
  responsive: 'flex-row overflow-x-auto md:flex-col md:overflow-visible',
}

export function Navigation({ items, activeHref, orientation = 'responsive', renderLink, className, ...rest }: NavigationProps) {
  return (
    <nav aria-label={rest['aria-label']} className={className}>
      <ul className={cn('flex gap-1', layout[orientation])}>
        {items.map((item) => {
          const current = item.href === activeHref
          const linkProps = {
            className: cn(
              'flex min-h-[var(--ds-density-touch-target-min)] items-center gap-2 whitespace-nowrap rounded-[var(--ds-radius-control)] px-3 text-sm font-medium',
              'focus-visible:outline focus-visible:outline-2 focus-visible:outline-[color:var(--ds-color-focus-ring)]',
              current
                ? 'bg-[var(--ds-color-selection-background)] text-[color:var(--ds-color-selection-text)]'
                : 'text-[color:var(--ds-color-text-secondary)] hover:bg-[var(--ds-color-interactive-hover)]'
            ),
            'aria-current': current ? ('page' as const) : undefined,
            children: (
              <>
                {item.icon && <span aria-hidden="true" className="inline-flex shrink-0">{item.icon}</span>}
                <span>{item.label}</span>
                {item.badge !== undefined && item.badge > 0 && (
                  <span className="ml-auto rounded-full bg-[var(--ds-color-status-info-background)] px-1.5 text-xs tabular-nums text-[color:var(--ds-color-status-info-text)]">
                    {item.badge}
                    <span className="sr-only"> новых</span>
                  </span>
                )}
              </>
            ),
          }
          return <li key={item.href}>{renderLink ? renderLink(item, linkProps) : <a href={item.href} {...linkProps} />}</li>
        })}
      </ul>
    </nav>
  )
}
