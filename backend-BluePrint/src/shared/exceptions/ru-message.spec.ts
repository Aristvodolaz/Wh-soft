import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { ruMessage } from './ru-message';

const SRC = join(__dirname, '../..');
/** What a storekeeper meets. The platform console, integrations and AI modules are not covered. */
const FOLDERS = [
  ...['auth', 'employees', 'inventory', 'orders', 'sync', 'tasks', 'warehouse'].map(
    (name) => `modules/${name}`,
  ),
  ...['authz', 'guards', 'tenant'].map((name) => `shared/${name}`),
];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return path.endsWith('.ts') && !path.endsWith('spec.ts') ? [path] : [];
  });
}

const REFUSAL =
  /(?:AppException\.(\w+)|new (?:BadRequest|Conflict|Forbidden|NotFound|Unauthorized)Exception)\(\s*('[^']*'|"[^"]*"|`[^`]*`)/g;

describe('ruMessage', () => {
  it('has a Russian text for every refusal of the warehouse modules', () => {
    const found = FOLDERS.flatMap((folder) =>
      files(join(SRC, folder)).flatMap((path) =>
        [...readFileSync(path, 'utf8').matchAll(REFUSAL)].map(([, kind, quoted]) => {
          const text = quoted
            .slice(1, -1)
            .replace(/^\$\{label\}/, 'Cell')
            .replace(/\$\{[^}]*\}/g, 'X');
          return kind === 'notFound' ? `${text} not found` : text;
        }),
      ),
    );
    expect(found.length).toBeGreaterThan(100);
    expect([...new Set(found)].filter((text) => !/[а-яё]/i.test(ruMessage(text)))).toEqual([]);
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

  it('leaves an unknown or Russian text alone', () => {
    expect(ruMessage('По этой строке осталось принять 4 шт.')).toBe(
      'По этой строке осталось принять 4 шт.',
    );
    expect(ruMessage('constructor')).toBe('constructor');
  });
});
