import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { ruMessage } from './ru-message';

const SRC = join(__dirname, '../..');
/** What people meet in the panel, on the terminal and in the platform console. The AI modules are not covered. */
const FOLDERS = [
  ...['analytics', 'auth', 'employees', 'integration', 'inventory', 'optimization'],
  ...['orders', 'organization', 'sync', 'tasks', 'warehouse'],
]
  .map((name) => `modules/${name}`)
  .concat(['authz', 'guards', 'subscription', 'tenant'].map((name) => `shared/${name}`));

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return path.endsWith('.ts') && !path.endsWith('spec.ts') ? [path] : [];
  });
}

const REFUSAL =
  /(?:AppException\.(\w+)|new (?:BadRequest|Conflict|Forbidden|NotFound|Unauthorized|ProvisioningValidation)(?:Exception|Error)|new AppException\(\s*'\w+',|denied)\(?\s*(?:'[A-Z_]+', )?('[^']*'|"[^"]*"|`[^`]*`)/g;

describe('ruMessage', () => {
  it('has a Russian text for every refusal of the warehouse modules', () => {
    const found = FOLDERS.flatMap((folder) =>
      files(join(SRC, folder)).flatMap((path) =>
        [...readFileSync(path, 'utf8').matchAll(REFUSAL)].map(([, kind, quoted]) => {
          const text = quoted
            .slice(1, -1)
            .replace(/^\$\{label\}/, 'Cell')
            .replace(/^\$\{field\}/, 'reason')
            .replace(/\$\{[^}]*\}/g, '5');
          return kind === 'notFound' ? `${text} not found` : text;
        }),
      ),
    );
    expect(found.length).toBeGreaterThan(100);
    // A text made only of values (`${a}. ${b}`) has no words of its own to translate.
    const english = found.filter((text) => /[a-z]/i.test(text) && !/[а-яё]/i.test(ruMessage(text)));
    expect([...new Set(english)]).toEqual([]);
  });

  it('keeps the numbers and codes, hides internal ids', () => {
    expect(ruMessage('Insufficient available stock. Requested: 7, Available: 3')).toBe(
      'Не хватает свободного товара: нужно 7, есть 3',
    );
    expect(ruMessage('Barcode with id "4601" not found')).toBe('Штрихкод 4601 не найден');
    expect(ruMessage('Cell with id "0b1f" not found')).toBe('Ячейка не найдена');
    expect(ruMessage('Cannot transition order from "DRAFT" to "SHIPPED"')).toBe(
      'В текущем статусе заказа это действие недоступно',
    );
    expect(ruMessage('Warehouse is inactive')).toBe('Склад отключён');
    expect(ruMessage('Zone is inactive')).toBe('Зона отключена');
    expect(ruMessage('Order "$&" already exists')).toBe('Заказ с номером $& уже есть');
  });

  it('speaks Russian in the platform console and to an integrator', () => {
    expect(ruMessage('subscription cannot change from TRIAL to ACTIVE')).toBe(
      'Из текущего состояния подписки этот переход невозможен',
    );
    expect(ruMessage('Unknown or inactive SKU: A-1, B-2')).toBe(
      'Артикул не найден или отключён: A-1, B-2',
    );
    expect(ruMessage('Validation failed (uuid is expected)')).toBe(
      'Адрес или идентификатор указан неверно. Обновите страницу',
    );
  });

  it('leaves an unknown or Russian text alone', () => {
    expect(ruMessage('По этой строке осталось принять 4 шт.')).toBe(
      'По этой строке осталось принять 4 шт.',
    );
    expect(ruMessage('constructor')).toBe('constructor');
  });
});
