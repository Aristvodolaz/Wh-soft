import { ruMessage } from './ru-message';

/**
 * class-validator answers with a list of English texts about field names. People get «Поле: что исправить».
 * The list stays a list and a field without a label keeps its name, so an integrator can still find it.
 * `ru-validation.spec.ts` fails when a DTO uses a rule or an own text that is missing here.
 */
const LABELS: Record<string, string> = {
  actualQuantity: 'Фактическое количество',
  address: 'Адрес',
  barcode: 'Штрихкод',
  breakMinutes: 'Перерыв',
  cellId: 'Ячейка',
  cells: 'Ячейки',
  city: 'Город',
  code: 'Код',
  countedQuantity: 'Фактическое количество',
  country: 'Страна',
  customerEmail: 'Email клиента',
  customerName: 'Клиент',
  customerPhone: 'Телефон клиента',
  description: 'Описание',
  dueAt: 'Срок выполнения',
  email: 'Email',
  expectedAt: 'Ожидаемая дата',
  expectedQuantity: 'Учётное количество',
  expiryDate: 'Срок годности',
  firstName: 'Имя',
  fromCellId: 'Ячейка-источник',
  industryProfile: 'Отрасль',
  inventoryItemId: 'Позиция на складе',
  items: 'Строки',
  lastName: 'Фамилия',
  license: 'Текст лицензии',
  lotNumber: 'Партия',
  maxStockLevel: 'Максимальный остаток',
  minStockLevel: 'Минимальный остаток',
  modules: 'Модули',
  name: 'Название',
  notes: 'Примечание',
  operationalProfile: 'Профиль',
  orderId: 'Заказ',
  orderItemId: 'Строка заказа',
  orderNumber: 'Номер заказа',
  orders: 'Заказы',
  password: 'Пароль',
  phone: 'Телефон',
  pin: 'PIN',
  plan: 'Тариф',
  priority: 'Приоритет',
  productId: 'Товар',
  quantity: 'Количество',
  reason: 'Причина',
  requestedQuantity: 'Количество',
  role: 'Роль',
  search: 'Поиск',
  serialNumber: 'Серийный номер',
  sku: 'Артикул',
  slug: 'Код организации',
  tenantSlug: 'Организация',
  timeZone: 'Часовой пояс',
  timezone: 'Часовой пояс',
  title: 'Название',
  toCellId: 'Ячейка-назначение',
  type: 'Тип',
  unit: 'Единица измерения',
  until: 'Дата окончания',
  userId: 'Сотрудник',
  volume: 'Объём',
  warehouseId: 'Склад',
  weight: 'Вес',
  zoneId: 'Зона',
};

const RULES: Array<[RegExp, string]> = [
  [/^should not be empty$/, 'заполните поле'],
  [/^must be a string$/, 'нужен текст'],
  [/^must be a UUID$/, 'выберите значение из списка'],
  [/^must be an integer number$/, 'нужно целое число'],
  [/^must be a number conforming to the specified constraints$/, 'нужно число'],
  [/^must be a positive number$/, 'нужно число больше нуля'],
  [/^must not be less than (\S+)$/, 'не меньше $1'],
  [/^must not be greater than (\S+)$/, 'не больше $1'],
  [/^must be a boolean value$/, 'нужно «да» или «нет»'],
  [/^must be a valid ISO 8601 date string$/, 'укажите правильную дату'],
  [/^must be an email$/, 'укажите правильный адрес почты'],
  [/^must be an array$/, 'нужен список'],
  [/^must be an object$/, 'нужен набор полей'],
  [/^must be either object or array$/, 'нужен набор полей'],
  [/^must be one of the following values: (.*)$/, 'допустимые значения: $1'],
  [/^must match .+ regular expression$/, 'неверный формат'],
  [/^must be longer than or equal to (\d+) and shorter.* (\d+) characters$/, 'от $1 до $2 знаков'],
  [/^must be longer than or equal to (\d+) characters$/, 'не короче $1 знаков'],
  [/^must be shorter than or equal to (\d+) characters$/, 'не длиннее $1 знаков'],
  [/^must contain at least (\d+) elements$/, 'строк в списке не меньше $1'],
  [/^must contain no more than (\d+) elements$/, 'строк в списке не больше $1'],
];

/** `path` is `items.0.sku`: list positions are shown as line numbers. */
function place(path: string): string {
  const parts = path.split('.');
  const field = parts.pop() as string;
  const label = Object.prototype.hasOwnProperty.call(LABELS, field) ? LABELS[field] : field;
  const line = parts.reverse().find((part) => /^\d+$/.test(part));
  return line === undefined ? label : `Строка ${Number(line) + 1}, ${label}`;
}

export function ruValidation(message: string): string {
  // An own text of a DTO; a nested one carries the path in front: «items.0.PIN must …».
  for (const text of [message, message.replace(/^(?:\w+\.)+/, '')]) {
    const own = ruMessage(text);
    if (own !== text) return own;
  }
  const extra = /^(?:(.+)\.)?property (\S+) should not exist$/.exec(message);
  if (extra) return `Лишнее поле: ${[extra[1], extra[2]].filter(Boolean).join('.')}`;
  // «items.each value in modules must …», «items.nested property 0 must …»
  const plain = message.replace(/(each value in |nested property )/, '');
  const [, path, rule] = /^(\S+) (.+)$/s.exec(plain) ?? [];
  if (path) {
    for (const [pattern, text] of RULES) {
      const match = pattern.exec(rule);
      if (match) return `${place(path)}: ${text.replace(/\$(\d)/g, (_, n) => match[Number(n)])}`;
    }
  }
  return message;
}
