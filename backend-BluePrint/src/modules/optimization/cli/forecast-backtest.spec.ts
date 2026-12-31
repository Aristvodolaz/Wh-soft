import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { CellStock } from '../domain/forecasting/actual-stock';
import { addDays, decodeCsv, parseDemandCsv } from '../domain/forecasting/demand-history';
import { parseMovesCsv, repeatedLines } from '../domain/forecasting/history-file';
import { Score } from '../domain/forecasting/backtest';
import { verdict } from './backtest-report';
import { run } from './forecast-backtest';

describe('forecast-backtest command', () => {
  const dir = mkdtempSync(join(tmpdir(), 'backtest-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const read = (ext: string) => readFileSync(join(dir, `forecast-accuracy.${ext}`), 'utf8');

  it('checks a client file and writes JSON, CSV and Markdown', async () => {
    const end = new Date().toISOString().slice(0, 10);
    const lines = ['артикул;дата;количество;группа', ';плохая строка;1;'];
    for (let i = 100; i > 0; i -= 1) {
      lines.push(`=A1;${addDays(end, -i)};6;Чай`, `=A1;${addDays(end, -i)};4;Чай`);
    }
    const file = join(dir, 'client.csv');
    writeFileSync(file, lines.join('\n'));
    const out: string[] = [];
    await run(['--csv', file, '--out', dir], (text) => out.push(text));

    const json = JSON.parse(read('json'));
    expect(json.source).toEqual({ kind: 'csv', name: 'файл client.csv', skippedLines: 1 });
    expect(json.skus).toHaveLength(1);
    expect(json.total.methods.model.depletionError).toBe(0); // 10 a day, repeated lines added up
    expect(read('csv').split('\r\n')[1]).toMatch(/^'=A1;Чай;1;0;0;3;0;0;/);
    expect(read('md')).toContain('| Чай | 1 | 3 / 0 |');
    expect(read('md')).not.toContain('придуманы');
    expect(out[0]).toContain('Строка 2');
  });

  it('checks real cell stock from a file of movements, and says when the stock is assumed', async () => {
    const end = new Date().toISOString().slice(0, 10);
    const lines = [
      'артикул;ячейка;дата;операция;количество',
      `A1;C1;${addDays(end, -100)};Остаток;35`,
    ];
    for (let i = 100; i > 0; i -= 1) {
      lines.push(
        `A1;C1;${addDays(end, -i)};отгрузка;10`,
        `A1;C1;${addDays(end, -i)};пополнение;10`,
      );
    }
    lines.push(`A1;C1;${addDays(end, -1)};кража;1`);
    const file = join(dir, 'moves.csv');
    writeFileSync(file, lines.join('\n'));
    const out: string[] = [];
    await run(['--moves', file, '--out', dir], (text) => out.push(text));
    expect(out[0]).toContain('Неизвестная операция: кража');
    expect(read('md')).toContain('**Остаток настоящий**');
    expect(JSON.parse(read('json'))).toMatchObject({
      actualStock: { used: 1 },
      total: { depleted: 1, methods: { model: { depletionError: 0 } } },
    });
    await run(['--synthetic', '--seed', '3', '--out', dir], () => undefined);
    expect(read('md')).toContain('**Остаток модельный.**');
  }, 30000);

  it('says in Russian what is wrong with the file before any calculation', async () => {
    const file = join(dir, 'short.csv');
    const check = async (header: string, days: number[], tail = '') => {
      const line = (n: number) => `A1;${addDays('2026-01-01', n)};5${tail}`;
      writeFileSync(file, [header, ...days.map(line)].join('\n'));
      const out: string[] = [];
      await run(['--csv', file, '--check'], (text) => out.push(text));
      return out.join('\n');
    };
    const days = (n: number) => Array.from({ length: n }, (_, i) => i);
    await expect(check('артикул;дата;количество', days(96))).rejects.toThrow(
      'Истории мало: отгрузки с 2026-01-01 по 2026-04-06, это 96 дн. Нужно не меньше 97',
    );
    await expect(check('артикул;дата;количество', [])).rejects.toThrow('ни одной верной строки');
    await expect(check('товар;дата;количество', days(3))).rejects.toThrow('Нужны столбцы: артикул');
    const text = await check(
      'артикул;дата;количество;клиент',
      days(97).filter((n) => n < 40 || n > 44),
      ';Иванов',
    );
    expect(text).toContain('Лишние столбцы, проверка их не читает: клиент');
    expect(text).toContain('Истории хватает на 1 окон');
    expect(text).toContain('Есть 5 дн. подряд без единой отгрузки');
    expect(text).toContain('Файл подходит.');
  });

  it('warns about a file pasted twice, refuses very old movements and reads UTF-16', () => {
    const line = 'A1;C1;01.06.2026;отгрузка;5';
    const text = ['артикул;ячейка;дата;операция;количество', line, line, ''].join('\r\n');
    expect(repeatedLines(text)).toContain(
      'одинаковых строк: 1, например строка 3 повторяет строку 2',
    );
    expect(repeatedLines(text.replace('5', '6'))).toBeNull();
    const old = parseMovesCsv(text.replace('2026', '0026'), '2026-12-31', 3650);
    expect(old.errors).toEqual([{ line: 2, message: 'Старше 3650 дней' }]);
    expect(decodeCsv(Buffer.from(`\uFEFF${text}`, 'utf16le'))).toBe(text);
    expect(() => decodeCsv(Buffer.from(text, 'utf16le'))).toThrow('CSV UTF-8');
  });

  it('reads the templates for the client without an error, and their counts match the movements', () => {
    const template = (name: string) =>
      decodeCsv(
        readFileSync(resolve(__dirname, '../../../../../docs/business-plan/templates', name)),
      );
    const today = '2026-12-31';
    const sales = parseDemandCsv(template('forecast-sales.csv'), today);
    expect([sales.errors, sales.rows.length]).toEqual([[], 4]);
    const { rows, errors } = parseMovesCsv(template('forecast-moves.csv'), today, 3650);
    expect([errors, rows.length]).toEqual([[], 12]);
    const { stats } = new CellStock(rows.map((r) => ({ ...r, productId: r.sku })));
    expect(stats).toMatchObject({ corrections: 0, broken: 0 });
  });

  it('marks invented data and never takes two sources', async () => {
    await run(['--synthetic', '--seed', '3', '--out', dir], () => undefined);
    expect(read('md')).toContain('Данные придуманы программой');
    expect(JSON.parse(read('json')).source.kind).toBe('synthetic');
    await expect(run([], () => undefined)).rejects.toThrow('--csv');
    await expect(run(['--synthetic', '--csv', 'x'], () => undefined)).rejects.toThrow('--csv');
    await expect(run(['--csv'], () => undefined)).rejects.toThrow('нужно значение');
  }, 30000);

  it('says plainly that the forecast loses', () => {
    const m = (error: number) => ({ depletionError: error, wapeWeek: error });
    const text = verdict({ methods: { model: m(0.3), mean7: m(0.4), mean28: m(0.2) } } as Score);
    expect(text).toContain(
      '**проигрывает** (30,0 % против 20,0 %, лучшее простое: «Среднее за 28 дней»)',
    );
  });
});
