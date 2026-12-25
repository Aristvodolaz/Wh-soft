import { isAxiosError } from 'axios'
import { Button } from './button'
import { ErrorState } from './error-state'

interface QueryErrorProps {
  query: { error: unknown; refetch: () => unknown }
  title?: string
  className?: string
}

/** A failed React Query request, with «Повторить». Show it before the empty state. */
export function QueryError({ query, title, className }: QueryErrorProps) {
  const status = isAxiosError(query.error) ? query.error.response?.status : undefined
  return (
    <ErrorState
      title={title}
      description={
        status === 403
          ? 'Нет доступа к этим данным.'
          : status === 404
            ? 'Запись не найдена.'
            : 'Проверьте соединение и повторите.'
      }
      action={<Button variant="secondary" type="button" onClick={() => query.refetch()}>Повторить</Button>}
      className={className}
    />
  )
}
