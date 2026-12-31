import { render, screen } from '@testing-library/react'
import { SubscriptionBanner, SubscriptionStatus } from '../subscription-status'

describe('SubscriptionStatus', () => {
  it.each([
    ['PENDING', 'Ожидает активации'], ['TRIAL', 'Пробный период'], ['ACTIVE', 'Подписка активна'], ['READ_ONLY', 'Только чтение'],
    ['EXPIRED', 'Срок подписки истёк'], ['SUSPENDED', 'Доступ приостановлен'], ['ARCHIVED', 'В архиве'],
  ] as const)('%s shows text', (s, text) => {
    render(<SubscriptionStatus status={s} />)
    expect(screen.getByText(text)).toBeInTheDocument()
  })
})

describe('SubscriptionBanner', () => {
  it('is hidden for ACTIVE and for a trial with plenty of time', () => {
    const { container, rerender } = render(<SubscriptionBanner status="ACTIVE" />)
    expect(container).toBeEmptyDOMElement()
    rerender(<SubscriptionBanner status="TRIAL" trialDaysLeft={60} />)
    expect(container).toBeEmptyDOMElement()
  })
  it('announces trial end with day plural', () => {
    render(<SubscriptionBanner status="TRIAL" trialDaysLeft={3} />)
    expect(screen.getByRole('status')).toHaveTextContent('через 3 дня')
  })
  it('warns about the end of a licence only in the last two weeks', () => {
    const { container, rerender } = render(<SubscriptionBanner status="ACTIVE" licenseDaysLeft={15} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<SubscriptionBanner status="ACTIVE" licenseDaysLeft={14} />)
    expect(screen.getByRole('status')).toHaveTextContent('Срок лицензии закончится через 14 дней')
  })
  it('says EXPIRED keeps read access; SUSPENDED is an alert', () => {
    const { rerender } = render(<SubscriptionBanner status="EXPIRED" />)
    expect(screen.getByRole('status')).toHaveTextContent('Просмотр и экспорт доступны')
    rerender(<SubscriptionBanner status="SUSPENDED" />)
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })
})
