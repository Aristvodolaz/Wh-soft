import { z } from 'zod'

/** Form errors without their own text: zod answers in English by default. A text given in a schema still wins. */
z.config({
  customError: (issue) => {
    switch (issue.code) {
      case 'too_small':
        if (issue.origin === 'number') return issue.inclusive === false ? `Больше ${issue.minimum}` : `Не меньше ${issue.minimum}`
        return issue.origin === 'string' && Number(issue.minimum) > 1 ? `Не короче ${issue.minimum} знаков` : 'Заполните поле'
      case 'too_big':
        return issue.origin === 'number' ? `Не больше ${issue.maximum}` : `Не длиннее ${issue.maximum} знаков`
      case 'invalid_type':
        return issue.expected === 'number' || issue.expected === 'int' ? 'Введите число' : 'Заполните поле'
      case 'invalid_format':
        return issue.format === 'email' ? 'Укажите правильный адрес почты' : 'Неверный формат'
      case 'invalid_value':
        return 'Выберите значение из списка'
      default:
        return undefined
    }
  },
})
