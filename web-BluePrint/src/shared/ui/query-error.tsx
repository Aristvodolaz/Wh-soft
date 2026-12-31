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
  const response = isAxiosError(query.error) ? query.error.response : undefined
  const status = response?.status
  // A paused subscription or a module outside the plan is not a matter of the person's role.
  const plan = /^(SUBSCRIPTION|PLAN)_/.test(response?.data?.code ?? '') && response?.data?.message
  return (
    <ErrorState
      title={title}
      description={
        status === 403
          ? plan || 'Нет доступа к этим данным.'
          : status === 404
            ? 'Запись не найдена.'
            : 'Проверьте соединение и повторите.'
      }
      action={<Button variant="secondary" type="button" onClick={() => query.refetch()}>Повторить</Button>}
      className={className}
    />
  )
}
