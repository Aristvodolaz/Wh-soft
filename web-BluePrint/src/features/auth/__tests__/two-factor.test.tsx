import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import toast from 'react-hot-toast'
import { authApi } from '../api/auth-api'
import { LoginForm } from '../components/login-form'
import { TwoFactorCard } from '../components/two-factor-card'

jest.mock('../api/auth-api', () => ({
  authApi: {
    login: jest.fn(),
    twoFactorStatus: jest.fn(),
    twoFactorSetup: jest.fn(),
    twoFactorEnable: jest.fn(),
    twoFactorDisable: jest.fn(),
  },
}))
jest.mock('@/features/micro/api/micro-api', () => ({
  microApi: { capabilities: jest.fn().mockResolvedValue({ operationalProfile: 'WMS' }) },
}))
const api = authApi as jest.Mocked<typeof authApi>
const refusal = (status: number, code: string, message = '') => ({ response: { status, data: { code, message } } })
const show = (ui: React.ReactElement) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>)
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const status = (over = {}) => ({ available: true, enabled: false, required: false, recoveryCodesLeft: 0, ...over })

beforeEach(() => jest.clearAllMocks())

test('sign-in asks for the code only when the server does, and sends it with the password', async () => {
  api.login.mockRejectedValueOnce(refusal(401, 'TWO_FACTOR_REQUIRED'))
  show(<LoginForm />)
  type('Организация', 'acme')
  type('Email', 'admin@acme.com')
  type('Пароль', 'secret-1')
  expect(screen.queryByLabelText(/Код подтверждения/)).toBeNull()
  click('Войти')
  await screen.findByLabelText(/Код подтверждения/)
  expect(toast.error).not.toHaveBeenCalled()

  api.login.mockRejectedValueOnce(refusal(401, 'TWO_FACTOR_INVALID', 'Код не подошёл'))
  type(/Код подтверждения/, '123456')
  click('Войти')
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Код не подошёл'))
  expect(api.login.mock.calls[1][0]).toEqual({
    tenantSlug: 'acme', email: 'admin@acme.com', password: 'secret-1', code: '123456',
  })
})

test('turning on: password, secret, code, recovery codes shown once', async () => {
  api.twoFactorStatus.mockResolvedValue(status())
  api.twoFactorSetup.mockResolvedValue({ secret: 'TESTSECRET', otpauthUrl: 'otpauth://totp/x' })
  api.twoFactorEnable.mockResolvedValue({ recoveryCodes: ['AAAA-BBBB'] })
  show(<TwoFactorCard />)
  expect(await screen.findByText('Выключен')).toBeInTheDocument()
  type(/Текущий пароль/, 'secret-1')
  click('Включить')
  expect(await screen.findByText('TESTSECRET')).toBeInTheDocument()
  api.twoFactorStatus.mockResolvedValue(status({ enabled: true, recoveryCodesLeft: 10 }))
  type(/Код из приложения/, '123456')
  click('Подтвердить')
  expect(await screen.findByText('AAAA-BBBB')).toBeInTheDocument()
  expect(await screen.findByText('Включён')).toBeInTheDocument()
  expect(screen.queryByText('TESTSECRET')).toBeNull()
  click('Коды сохранены')
  await waitFor(() => expect(screen.queryByText('AAAA-BBBB')).toBeNull())
  expect(screen.getByRole('button', { name: 'Отключить' })).toBeInTheDocument()
})

test('is not shown to an account that cannot have it', async () => {
  api.twoFactorStatus.mockResolvedValue(status({ available: false }))
  const { container } = show(<TwoFactorCard />)
  await waitFor(() => expect(container).toBeEmptyDOMElement())
})
