import { importSchema } from '../form-schema'

const row = { email: ' a@a.ru ', lastName: 'Петров', firstName: 'Пётр', password: 'long-pass' }

it('takes a row without a role and a PIN as a worker', () => {
  expect(importSchema.parse(row)).toEqual({ ...row, email: 'a@a.ru', role: 'WORKER', pin: undefined })
  expect(importSchema.parse({ ...row, role: 'manager', pin: '0123' })).toMatchObject({ role: 'MANAGER', pin: '0123' })
})

it('refuses an unknown role instead of making a worker of it', () => {
  expect(importSchema.safeParse({ ...row, role: 'Начальник' }).error?.issues[0].message).toMatch(/^Одно из/)
})

it('explains a missing column in Russian', () => {
  expect(importSchema.safeParse({}).error?.issues.map((i) => `${i.path}: ${i.message}`)).toEqual([
    'email: Введите email', 'password: Не короче 8 символов', 'firstName: Обязательное поле', 'lastName: Обязательное поле',
  ])
  expect(importSchema.safeParse({ ...row, pin: '12' }).error?.issues[0].message).toBe('От 4 до 6 цифр')
})
