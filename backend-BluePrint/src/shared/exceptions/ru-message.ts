/**
 * Refusals are written in English in the services; people read them in Russian in the panel and on the terminal.
 * Translated once, where an answer leaves the server. Clients tell errors apart by `code`, never by this text.
 * `ru-message.spec.ts` fails when a warehouse module gets a refusal that is missing here.
 */
const THINGS: Record<string, [name: string, ending: '' | 'а' | 'о']> = {
  'Active shift': ['Открытая смена', 'а'],
  Barcode: ['Штрихкод', ''],
  Cell: ['Ячейка', 'а'],
  'Cell zone': ['Зона ячейки', 'а'],
  'Eligible storage cell': ['Подходящая ячейка хранения', 'а'],
  Employee: ['Сотрудник', ''],
  'Integration key': ['Ключ API', ''],
  InventoryItem: ['Остаток', ''],
  Order: ['Заказ', ''],
  OrderItem: ['Строка заказа', 'а'],
  PendingTask: ['Свободное задание', 'о'],
  Product: ['Товар', ''],
  'Product stock': ['Остаток товара', ''],
  StockCount: ['Инвентаризация', 'а'],
  StockCountLine: ['Строка инвентаризации', 'а'],
  Task: ['Задание', 'о'],
  User: ['Сотрудник', ''],
  Vehicle: ['Машина', 'а'],
  Warehouse: ['Склад', ''],
  Zone: ['Зона', 'а'],
};

const STALE = 'Данные изменились, пока вы работали. Обновите экран и повторите';
const BAD_LIST = 'Список изменился, откройте его заново';
const REPEATED = 'Этот номер операции уже использован. Обновите экран и повторите';
const WHOLE = 'Количество должно быть целым числом больше нуля';

const TEXTS: Record<string, string> = {
  // Access and sign-in
  'Invalid credentials': 'Неверные данные для входа',
  'Invalid login input': 'Заполните данные для входа',
  'Invalid PIN login input': 'Заполните данные для входа',
  'Missing credentials': 'Заполните данные для входа',
  'Missing X-Client header': 'Запрос отклонён: неизвестное приложение',
  'Origin not allowed': 'Запрос отклонён: неизвестный адрес панели',
  'PIN authentication is only available for warehouse workers':
    'Вход по PIN доступен только работникам склада',
  'PIN login is not configured for this account': 'Для этой учётной записи PIN не задан',
  'Password login is not available for this account':
    'Для этой учётной записи вход по паролю закрыт',
  'Too many attempts. Try again later.': 'Слишком много попыток. Повторите позже',
  'Invalid or expired token': 'Сеанс истёк, войдите снова',
  'Session is no longer valid': 'Сеанс завершён, войдите снова',
  'Refresh already rotated': 'Сеанс уже обновлён, повторите действие',
  'Refresh token is invalid or has expired': 'Сеанс истёк, войдите снова',
  'Refresh token reuse detected. Please log in again.':
    'Сеанс закрыт из соображений безопасности, войдите снова',
  'User not authenticated': 'Войдите в систему',
  Unauthorized: 'Войдите в систему',
  Forbidden: 'Недостаточно прав',
  'Not allowed to perform this stock operation': 'Недостаточно прав для этой операции с товаром',
  'Not allowed to perform this task action': 'Недостаточно прав для этого действия с заданием',
  'Not allowed to manage employees': 'Недостаточно прав для управления сотрудниками',
  'Not allowed to manage this role': 'Недостаточно прав для управления этой ролью',
  'Internal server error': 'Ошибка сервера. Повторите позже',

  // Employees
  'At least one administrator must keep access to every warehouse':
    'Хотя бы у одного администратора должен остаться доступ ко всем складам',
  'Cannot remove the last active administrator; assign another SUPER_ADMIN first':
    'Это последний администратор. Сначала назначьте другого',
  'Email is already used in this tenant': 'Этот email уже занят в организации',
  'Employee still has open tasks or shifts on this warehouse':
    'У сотрудника остались открытые задания или смены на этом складе',
  'Employee has no access to this warehouse; grant it first':
    'У сотрудника нет доступа к этому складу. Сначала выдайте доступ',
  'Employee is not assigned to this warehouse': 'Сотрудник не закреплён за этим складом',
  'Cannot assign an inactive employee': 'Сотрудник отключён, назначить его нельзя',
  'A shift must end after it starts and last at most 24 hours':
    'Смена должна закончиться позже начала и длиться не больше 24 часов',
  'PIN must be 4 to 6 digits': 'PIN должен содержать от 4 до 6 цифр',
  'Password must be at least 8 characters': 'Пароль должен быть не короче 8 символов',

  // Stock
  'Destination cell weight capacity exceeded':
    'Товар не помещается в ячейку: превышен допустимый вес',
  'Destination cell volume capacity exceeded':
    'Товар не помещается в ячейку: превышен допустимый объём',
  'Reserved units cannot be merged into an occupied cell':
    'Часть товара в резерве, его нельзя объединить с товаром в этой ячейке. Выберите другую ячейку',
  'Stock changed since it was read': STALE,
  'The goods are already placed. Use a transfer': 'Товар уже размещён. Используйте перемещение',
  'Command id was already used for another movement': REPEATED,
  'Inventory item does not belong to the specified warehouse': 'Этот товар лежит на другом складе',
  'fromCellId does not match the current location of the inventory item':
    'Товар уже лежит в другой ячейке. Обновите экран',
  'TRANSFER into the same cell is not allowed': 'Товар уже лежит в этой ячейке',
  'TRANSFER requires a source cell and a destination cell':
    'Укажите, из какой ячейки и в какую переместить товар',
  'A serial is one unit': 'Серийный товар принимается по одной штуке',
  'A serial item moves one unit at a time': 'Серийный товар перемещают по одной штуке',
  'ADJUSTMENT is not a stock move': 'Исправить остаток можно только корректировкой',
  'Movement was not recorded': 'Движение не записано, повторите',
  'Unknown movement type': 'Неизвестный тип движения',
  'Adjustment reason is required': 'Укажите причину корректировки',
  'Adjustment result must be an integer': 'Остаток после корректировки должен быть целым числом',
  'Provide either actualQuantity or delta': 'Укажите либо фактическое количество, либо разницу',
  'expectedQuantity must be a non-negative integer':
    'Учётное количество должно быть целым числом не меньше нуля',
  'Quantity cannot be negative': 'Количество не может быть меньше нуля',
  'Received quantity cannot be negative': 'Количество не может быть меньше нуля',
  'Quantity cannot fall below the reserved amount':
    'Остаток не может стать меньше зарезервированного под заказы',
  'Quantity must be a positive integer': WHOLE,
  'Expected quantity must be a positive integer': WHOLE,
  'Tenant and warehouse are required': 'Укажите склад',

  // Supplies and orders
  'Only an inbound supply can be received': 'Принимать можно только поставку',
  'Confirm the supply before receiving': 'Сначала подтвердите поставку',
  'The supply belongs to another warehouse': 'Эта поставка едет на другой склад',
  'Order changed since it was read': STALE,
  'Pick changed since it was read': STALE,
  'Command id was already used for another order': REPEATED,
  'Items can only be added while the order is in DRAFT status':
    'Добавлять строки можно только в черновик заказа',
  'Items can only be removed while the order is in DRAFT status':
    'Удалять строки можно только из черновика заказа',
  'Order can only be updated while in DRAFT status': 'Изменять можно только черновик заказа',
  'Order cannot be reserved in this status': 'В этом статусе товар под заказ не резервируют',
  'Order cannot be shipped from this status': 'В этом статусе заказ нельзя отгрузить',
  'Order is already shipped': 'Заказ уже отгружен',
  'Order is not in picking': 'Заказ не в сборке',
  'Order line product is missing or inactive': 'Товар в строке не найден или отключён',
  'Order line quantity must be a positive integer': WHOLE,
  'Empty order cannot be confirmed': 'В заказе нет строк, подтвердить его нельзя',
  'Incomplete order cannot be confirmed': 'Товара не хватает на весь заказ, подтвердить его нельзя',
  'Incomplete order cannot be shipped': 'Заказ собран не полностью, отгрузить его нельзя',
  'Insufficient available quantity': 'Не хватает свободного товара',
  'Nothing to ship': 'Нечего отгружать',
  'No stock matches the lot and cell': 'В этой ячейке нет такой партии',
  'This lot is reserved for another order': 'Эта партия зарезервирована под другой заказ',
  'Scan does not match an order line': 'Этого товара нет в заказе',
  'Pick quantity must be a positive integer': WHOLE,
  'Pick quantity exceeds the line': 'Собрано больше, чем указано в строке заказа',
  'Pick quantity exceeds the allocated quantity': 'Собрано больше, чем зарезервировано под заказ',
  'Pick quantity exceeds the available stock': 'Столько свободного товара в ячейке нет',
  'Pick quantity exceeds the stock': 'Столько товара в ячейке нет',
  'PICKED is set by the pick command when all lines are full':
    'Заказ станет собранным сам, когда собраны все строки',
  'Reserve was already released': 'Резерв уже снят',
  'Ship quantity must be a positive integer no greater than the picked quantity not yet shipped':
    'Отгрузить можно не больше, чем собрано и ещё не отгружено',
  'Shipping requires a shipment command with commandId': 'Отгрузите заказ кнопкой «Отгрузить»',
  'Unknown order type': 'Неизвестный тип заказа',

  // Tasks
  'Task changed since it was read': STALE,
  'Task was already claimed': 'Это задание уже взял другой сотрудник',
  'A posted task cannot be cancelled without a compensating command':
    'По заданию уже проведён товар, отменить его нельзя',
  'payload.taskId must be a UUID': 'Задание указано неверно',

  // Warehouses and lists
  'Duplicate barcodes found in the request payload': 'В списке повторяются штрихкоды',
  'Duplicate cell codes found in the request payload': 'В списке повторяются коды ячеек',
  'Invalid list cursor': BAD_LIST,
  'Invalid movement cursor': BAD_LIST,
  'Invalid history cursor': BAD_LIST,

  // Loading and slotting
  'Provide `cargo` or `orders` with at least one item': 'Добавьте хотя бы один груз или заказ',
  'Order items for the given orders not found': 'В выбранных заказах нет строк',
  'Slotting plan is stale': 'План устарел: остатки изменились. Рассчитайте его заново',
  'Slotting moves contain a cycle':
    'Перемещения в плане зависят друг от друга по кругу. Рассчитайте план заново',

  // Integrations
  'Unknown or revoked API key': 'Ключ API неизвестен или отозван',
  'This key may only read': 'Ключ API разрешает только чтение',
  'A SKU appears twice in the request': 'Артикул повторяется в запросе',
  'A barcode already belongs to another product': 'Штрихкод уже принадлежит другому товару',
  'Invalid cursor': BAD_LIST,

  // Organisation and platform console
  'Access for this organisation is not available': 'Доступ для организации закрыт',
  'Client access for this organisation is not available.': 'Доступ для организации закрыт',
  'The organisation subscription is read-only': 'Подписка разрешает только просмотр',
  'The organisation subscription is read-only. Changes are not allowed.':
    'Подписка разрешает только просмотр. Изменения недоступны',
  'Command rejected': 'Операция отклонена',
  'The same command is still being processed. Retry shortly.':
    'Эта операция ещё выполняется. Повторите чуть позже',
  'Organisation not found': 'Организация не найдена',
  'Organization not found': 'Организация не найдена',
  'organisation not found': 'Организация не найдена',
  'Platform administration requires a platform administrator':
    'Консоль платформы доступна только администратору платформы',
  'This platform action is not permitted for your administrator role':
    'Недостаточно прав для этого действия в консоли платформы',
  'unknown platform role': 'Неизвестная роль платформы',
  'reason is required': 'Укажите причину',
  'active user not found': 'Действующий пользователь не найден',
  'the user already holds a platform role': 'У пользователя уже есть роль платформы',
  'no active platform role for this user': 'У пользователя нет действующей роли платформы',
  'cannot revoke the last active platform super administrator':
    'Это последний главный администратор платформы. Сначала назначьте другого',
  'provisioningKey was already used for a different request': REPEATED,
  'idempotencyKey was already used for a different action': REPEATED,
  'slug is already used by another organisation': 'Этот код уже занят другой организацией',
  'timeZone must be a valid IANA time zone': 'Неизвестный часовой пояс',
  'timeZone must be a valid IANA time zone, e.g. Europe/Moscow':
    'Неизвестный часовой пояс. Пример: Europe/Moscow',
  'organisation is suspended': 'Организация приостановлена',
  'organisation is already suspended': 'Организация уже приостановлена',
  'organisation is not suspended': 'Организация не приостановлена',
  'organisation is not active': 'Организация не активна',
  'organisation is blocked: reactivate it first':
    'Организация заблокирована. Сначала восстановите доступ',
  'invitation not found or no longer open': 'Приглашение не найдено или уже недействительно',
  'an account with this email already exists': 'Учётная запись с таким email уже есть',
  'this email already has an account in the organisation':
    'У этого email уже есть учётная запись в организации',
  'an open invitation already exists for this email': 'На этот email уже отправлено приглашение',
  'activate the organisation before inviting its administrator':
    'Сначала активируйте организацию, затем приглашайте администратора',
  'activate the organisation before extending its trial':
    'Сначала активируйте организацию, затем продлевайте пробный период',
  'This invitation is not valid. Ask your administrator for a new one.':
    'Приглашение недействительно. Попросите администратора прислать новое',
  'assign a plan before starting the commercial subscription':
    'Сначала назначьте тариф, затем включайте платную подписку',
  'give exactly one of preset or until': 'Выберите либо срок продления, либо дату',
  'until must be in the future': 'Дата окончания должна быть в будущем',
  'until must be later than the current end of the trial':
    'Дата должна быть позже текущего окончания пробного периода. Чтобы закончить его раньше, выберите «Только чтение»',
  'until is more than 5 years ahead': 'Дата окончания не может быть дальше пяти лет',
  'unknown plan': 'Неизвестный тариф',
  'name must be 2-255 characters': 'Название должно содержать от 2 до 255 знаков',
  'slug must be lowercase letters, digits and hyphens':
    'Код организации: строчные латинские буквы, цифры и дефисы',
  'provisioningKey must be 8-64 letters, digits, "-" or "_"':
    'Ключ запроса: от 8 до 64 латинских букв, цифр, «-» или «_»',
  'operationalProfile must be MICRO, BUSINESS or WMS': 'Неизвестный профиль организации',
  'industryProfile is not a supported industry': 'Неизвестная отрасль',
  'email is not valid': 'Укажите правильный адрес почты',
  'password must be at most 72 bytes in UTF-8': 'Пароль слишком длинный',

  // Own texts of request fields
  'email must be a valid email address': 'Укажите правильный адрес почты',
  'PIN must be at least 4 digits': 'PIN должен быть не короче 4 цифр',
  'PIN must not exceed 8 digits': 'PIN должен быть не длиннее 8 цифр',
  'PIN must contain digits only': 'PIN должен состоять только из цифр',
  'At least one cell must be provided': 'Добавьте хотя бы одну ячейку',
  'Maximum 1 000 cells per request': 'За один раз можно создать не больше 1000 ячеек',
  'code must contain only uppercase letters, digits, hyphens, or underscores':
    'Код: только заглавные латинские буквы, цифры, дефис и подчёркивание',

  // The framework
  'ThrottlerException: Too Many Requests': 'Слишком много запросов. Подождите минуту и повторите',
  'request entity too large': 'Слишком много данных в одном запросе',
};

const PATTERNS: Array<[RegExp, string]> = [
  [/^Validation failed \(/, 'Адрес или идентификатор указан неверно. Обновите страницу'],
  [/^Cannot (?:GET|POST|PUT|PATCH|DELETE) /, 'Такого адреса нет'],
  [
    /^Insufficient available quantity of (.+): requested (\d+), available (\d+)$/,
    'Не хватает свободного товара $1: нужно $2, есть $3',
  ],
  [/^Insufficient available stock\. Available: (.+)$/, 'Не хватает свободного товара: есть $1'],
  [/^Order "(.+)" already exists with other contents$/, 'Заказ $1 уже есть с другим содержимым'],
  [/^SKU "(.+)" appears twice in the order$/, 'Артикул $1 повторяется в заказе'],
  [/^Unknown or inactive SKU: (.+)$/, 'Артикул не найден или отключён: $1'],
  [/^Product with barcode "(.+)" already exists$/, 'Товар со штрихкодом $1 уже есть'],
  [/^Too many boxes /, 'Слишком много мест для одного расчёта. Разделите груз на части'],
  [/^Capability .+ is not available$/, 'Эта функция недоступна вашей организации'],
  [/^unknown capability: (.+)$/, 'Неизвестная функция: $1'],
  [/^subscription cannot change from /, 'Из текущего состояния подписки этот переход невозможен'],
  [/^a .+ subscription cannot be resumed$/, 'Подписку в этом состоянии нельзя возобновить'],
  [
    /^the trial of a .+ subscription cannot be extended$/,
    'В этом состоянии подписки пробный период не продлевают',
  ],
  [/^the plan includes at most (\d+) modules$/, 'В тариф входит модулей: не больше $1'],
  [
    /^the organisation has (\d+) active users and (\d+) warehouses, the plan allows (\S+) and (\S+)$/,
    'В организации пользователей: $1, складов: $2. Тариф допускает пользователей: $3, складов: $4',
  ],
  [/^firstName must be 1-100 characters$/, 'Укажите имя, не длиннее 100 знаков'],
  [/^lastName must be 1-100 characters$/, 'Укажите фамилию, не длиннее 100 знаков'],
  [/^reason must be 1-100 characters$/, 'Укажите причину, не длиннее 100 знаков'],
  [/^password must be (\d+)-128 characters$/, 'Пароль должен содержать от $1 до 128 знаков'],
  [
    /^Insufficient available stock\. Requested: (.+), Available: (.+)$/,
    'Не хватает свободного товара: нужно $1, есть $2',
  ],
  [
    /^(?:Order number|Order) "(.+)" (?:already exists|is already taken)$/,
    'Заказ с номером $1 уже есть',
  ],
  [
    /^(?:Product with SKU|SKU) "(.+)" (?:already exists|is already taken)$/,
    'Товар с артикулом $1 уже есть',
  ],
  [
    /^The unit of "(.+)" cannot change while the product is in stock$/,
    'Единицу товара $1 нельзя менять, пока он есть на остатке',
  ],
  [
    /^Warehouse (?:with )?code "(.+)" (?:already exists|is already taken)$/,
    'Склад с кодом $1 уже есть',
  ],
  [
    /^Zone with code "(.+)" already exists in this warehouse$/,
    'Зона с кодом $1 на этом складе уже есть',
  ],
  [
    /^Zone type .+ cannot store inventory$/,
    'В зоне этого типа товар не хранят. Выберите другую ячейку',
  ],
  [/^Cannot transition order from /, 'В текущем статусе заказа это действие недоступно'],
  [/^Order is in terminal status /, 'Заказ уже завершён или отменён'],
  [/^Task can only be (?:assigned|claimed) from PENDING /, 'Задание уже назначено или закрыто'],
  [/^Task is in terminal status /, 'Задание уже закрыто'],
  [/^Task must be ASSIGNED /, 'Начать можно только назначенное задание'],
  [/^Task must be IN_PROGRESS /, 'Сначала начните задание'],
  [
    /^Cannot (?:auto-)?(?:assign|claim) task (?:to|with) inactive user /,
    'Сотрудник отключён, назначить ему задание нельзя',
  ],
  [/^.+ does not take a destination cell$/, 'Для этой операции ячейка назначения не нужна'],
  [/^.+ requires a destination cell$/, 'Укажите ячейку назначения'],
  [/^Unsupported (?:movement|operation) type /, 'Операция не поддерживается. Обновите приложение'],
  [/^Unknown role /, 'Неизвестная роль'],
  [/^Access denied\. Required roles: /, 'Недостаточно прав'],
];

const ABOUT_THING =
  /^([A-Z][A-Za-z ]*?)(?: with id "(.*)")? (not found|is inactive|does not belong to this (?:tenant|warehouse))$/;

const has = (table: object, key: string) => Object.prototype.hasOwnProperty.call(table, key);

/** Text for people. A message without a translation is returned as it is. */
export function ruMessage(message: string): string {
  if (has(TEXTS, message)) return TEXTS[message];
  const about = ABOUT_THING.exec(message);
  if (about && has(THINGS, about[1])) {
    const [name, ending] = THINGS[about[1]];
    // A scanned code helps to see what was read; an internal id does not.
    const shown = about[1] === 'Barcode' && about[2] ? `${name} ${about[2]}` : name;
    if (about[3] === 'not found') return `${shown} не найден${ending}`;
    if (about[3] === 'is inactive') return `${shown} ${ending ? `отключен${ending}` : 'отключён'}`;
    return `${shown} не относится к ${about[3].endsWith('tenant') ? 'вашей организации' : 'этому складу'}`;
  }
  for (const [pattern, text] of PATTERNS) {
    const match = pattern.exec(message);
    if (match) return text.replace(/\$(\d)/g, (_, group) => match[Number(group)]);
  }
  return message;
}
