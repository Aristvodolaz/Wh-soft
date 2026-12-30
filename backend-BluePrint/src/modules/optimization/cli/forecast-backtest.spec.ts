import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { addDays } from '../domain/forecasting/demand-history';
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
