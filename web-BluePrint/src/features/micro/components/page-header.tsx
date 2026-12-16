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

/** Link styled like a Button. The shared Button renders a <button>, so navigation uses this wrapper class. */
export const linkButtonClass =
  'inline-flex h-9 items-center justify-center gap-2 rounded-md bg-primary-500 px-4 text-base font-medium text-white hover:bg-primary-600 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-2'
export const linkButtonSecondaryClass =
  'inline-flex h-9 items-center justify-center gap-2 rounded-md border border-neutral-300 bg-white px-4 text-base font-medium text-neutral-700 hover:bg-neutral-50 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-2 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-100'
