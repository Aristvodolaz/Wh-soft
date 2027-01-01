import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { basename, join } from 'path';
import { backtest, BacktestInput, BacktestReport } from '../domain/forecasting/backtest';
import {
  DemandRow,
  decodeCsv,
  parseDemandCsv,
  RETURN_MESSAGE,
} from '../domain/forecasting/demand-history';
import {
  checkHistory,
  extraColumns,
  MoveRow,
  parseMovesCsv,
  repeatedLines,
} from '../domain/forecasting/history-file';
import { syntheticDemand } from '../domain/forecasting/synthetic-demand';
import { ReportSource, toCsv, toMarkdown } from './backtest-report';

const USAGE = `Проверка точности прогноза на истории. Базу не меняет.
  --csv <файл>                 выгрузка клиента: артикул; дата; количество; группа; склад
                               (два последних необязательны). Остаток условный
  --moves <файл>               остатки и движения ячеек: артикул; ячейка; дата; операция; количество; группа;
                               склад (два последних необязательны). Срок обнуления сверяется с настоящим
                               остатком ячейки. В обоих файлах каждый склад считается отдельно
  --check                      вместе с --csv или --moves: только проверить файл, без расчёта
  --part tuning | control      вместе с --csv или --moves: control — только последние 4 недели, их смотрят один раз,
                               когда выбор уже сделан; tuning — всё, что до них
  --tenant <id> [--warehouse <id>] [--actual-stock]
                               история организации из базы (по умолчанию все её склады). --actual-stock:
                               остаток ячейки восстановить по проведённым движениям
  --synthetic [--seed <число>] придуманные данные, только для проверки метода
  --out <каталог>              куда сохранить JSON, CSV и Markdown (по умолчанию ./forecast-report)`;
const DEFAULT_SEED = 20261230;
const MAX_AGE_DAYS = 3650;
const CONTROL_WINDOWS = 4;
const PARTS: Record<string, Pick<BacktestInput, 'maxWindows' | 'skipWindows'>> = {
  tuning: { skipWindows: CONTROL_WINDOWS },
  control: { maxWindows: CONTROL_WINDOWS },
};

function option(argv: string[], name: string): string | undefined {
  const at = argv.indexOf(`--${name}`);
  if (at < 0) return undefined;
  const value = argv[at + 1];
  if (!value || value.startsWith('--')) throw new Error(`--${name}: нужно значение\n${USAGE}`);
  return value;
}

/** Repeated lines of a product and day add up, as in the import on the screen. */
function fromRows(
  rows: Array<Omit<DemandRow, 'line'>>,
  extra: Partial<BacktestInput> = {},
): Promise<BacktestReport> {
  const points = new Map<string, { productId: string; day: string; qty: number }>();
  const products = new Map<string, { sku: string; group?: string }>();
  for (const { sku, day, qty, group } of rows) {
    const key = `${sku}|${day}`;
    const point = points.get(key);
    if (point) point.qty += qty;
    else points.set(key, { productId: sku, day, qty });
    if (group || !products.has(sku)) products.set(sku, { sku, group });
  }
  return backtest({ own: [], loaded: [...points.values()], products, ...extra });
}

async function fromDatabase(
  tenantId: string,
  warehouseId: string | undefined,
  actualStock: boolean,
): Promise<Array<{ source: ReportSource; report: BacktestReport }>> {
  // Only this mode needs a database, so its settings are not asked for in the others.
  const { AppDataSource } = await import('../../../infrastructure/database/data-source');
  const { CommandScopeService } = await import('../../../shared/tenant/command-scope.service');
  const { DemandHistoryService } = await import('../application/services/demand-history.service');
  const { ReplenishmentService } = await import('../application/services/replenishment.service');
  await AppDataSource.initialize();
  try {
    const warehouses: Array<{ id: string; name: string }> = await AppDataSource.query(
      `SELECT id, name FROM warehouses WHERE tenant_id = $1 AND ($2::uuid IS NULL OR id = $2) ORDER BY name`,
      [tenantId, warehouseId ?? null],
    );
    if (!warehouses.length) throw new Error('У этой организации нет такого склада');
    const service = new ReplenishmentService(
      AppDataSource,
      new DemandHistoryService(AppDataSource, new CommandScopeService(AppDataSource)),
    );
    const result = [];
    for (const { id, name } of warehouses) {
      result.push({
        source: {
          kind: 'database' as const,
          name: `склад «${name}», отгрузки и загруженная история`,
        },
        report: await service.accuracy(tenantId, id, { maxWindows: 40, actualStock }),
      });
    }
    return result;
  } finally {
    await AppDataSource.destroy();
  }
}

/** Checks a client file, warehouse by warehouse; with `onlyCheck` nothing is calculated. */
async function fromFile(
  file: string,
  { moves, onlyCheck, part }: { moves: boolean; onlyCheck: boolean; part?: string },
  out: (text: string) => void,
): Promise<Array<{ source: ReportSource; report: BacktestReport }>> {
  const today = new Date().toISOString().slice(0, 10);
  const text = decodeCsv(readFileSync(file));
  const extra = extraColumns(text, moves);
  if (!moves && extra.some((h) => ['операция', 'operation'].includes(h.toLowerCase()))) {
    throw new Error('В файле есть столбец «операция»: это движения. Запустите с --moves');
  }
  const parsed = moves
    ? parseMovesCsv(text, today, MAX_AGE_DAYS)
    : parseDemandCsv(text, today, MAX_AGE_DAYS);
  const rows: Array<Omit<DemandRow, 'line'> & Partial<MoveRow>> = parsed.rows;
  const errors = parsed.errors.filter((e) => e.message !== RETURN_MESSAGE);
  for (const e of errors.slice(0, 20)) out(`Строка ${e.line}: ${e.message}`);
  if (errors.length > 20) out(`и ещё ${errors.length - 20}`);
  const fileNotes: string[] = [];
  if (extra.length) {
    out(
      `Лишние столбцы, проверка их не читает: ${extra.join(', ')}. Удалите их, если там есть личные данные или цены.`,
    );
  }
  const repeated = repeatedLines(text);
  if (repeated) fileNotes.push(repeated);
  const returns = parsed.errors.length - errors.length + rows.filter((r) => r.returned).length;
  if (returns) {
    fileNotes.push(
      `Возвратов: ${returns}. Продажи они не уменьшают${moves ? ', а остаток ячейки увеличивают' : ', в расчёт не входят'}.`,
    );
  }
  fileNotes.forEach(out);

  const warehouses = new Map<string, typeof rows>();
  const several = rows.some((r) => r.warehouse);
  for (const row of rows) {
    const name = row.warehouse ?? (several ? 'не указан' : '');
    const own = warehouses.get(name);
    if (own) own.push(row);
    else warehouses.set(name, [row]);
  }
  if (!warehouses.size) warehouses.set('', []);
  const results: Array<{ source: ReportSource; report: BacktestReport }> = [];
  const refused: string[] = [];
  for (const [warehouse, own] of warehouses) {
    const prefix = warehouse ? `Склад «${warehouse}». ` : '';
    const sales = moves ? own.filter((r) => r.kind === 'sale') : own;
    let notes: string[];
    try {
      notes = checkHistory(sales);
      if (moves && !own.some((r) => r.kind === 'stock')) {
        throw new Error(
          'Нет ни одной строки «остаток»: без начального остатка срок обнуления не сверить',
        );
      }
    } catch (error) {
      refused.push(`${prefix}${(error as Error).message}`);
      continue;
    }
    notes.forEach((note) => out(`${prefix}${note}`));
    if (onlyCheck) continue;
    results.push({
      source: {
        kind: 'csv',
        name: `файл ${basename(file)}${warehouse && `, склад «${warehouse}»`}${part ? `, часть ${part}` : ''}`,
        skippedLines: errors.length,
        notes: [...fileNotes, ...notes],
      },
      report: await fromRows(sales, {
        ...(part ? PARTS[part] : {}),
        ...(moves ? { cells: (own as MoveRow[]).map((r) => ({ ...r, productId: r.sku })) } : {}),
      }),
    });
  }
  if (refused.length === warehouses.size) throw new Error(refused.join('\n'));
  refused.forEach((message) => out(`${message} Этот склад не проверен.`));
  if (onlyCheck) {
    out(
      errors.length || refused.length
        ? `Строк с ошибками: ${errors.length}, складов без проверки: ${refused.length}. Исправьте файл.`
        : 'Файл подходит.',
    );
    if (!moves) {
      out('Фактического остатка в файле нет, поэтому ошибка срока будет условной оценкой.');
    }
  }
  return results;
}

export async function run(argv: string[], out: (text: string) => void): Promise<void> {
  const moves = option(argv, 'moves');
  const [file, tenant] = [option(argv, 'csv') ?? moves, option(argv, 'tenant')];
  const synthetic = argv.includes('--synthetic');
  if ([option(argv, 'csv'), moves, tenant, synthetic].filter(Boolean).length !== 1) {
    throw new Error(USAGE);
  }

  const part = option(argv, 'part');
  if (part && (!file || !(part in PARTS))) throw new Error(USAGE);
  let results: Array<{ source: ReportSource; report: BacktestReport }>;
  if (file) {
    const onlyCheck = argv.includes('--check');
    results = await fromFile(file, { moves: !!moves, onlyCheck, part }, out);
    if (onlyCheck) return;
  } else if (tenant) {
    results = await fromDatabase(
      tenant,
      option(argv, 'warehouse'),
      argv.includes('--actual-stock'),
    );
  } else {
    const seed = Number(option(argv, 'seed') ?? DEFAULT_SEED);
    if (!Number.isInteger(seed)) throw new Error('--seed: нужно целое число');
    results = [
      {
        source: { kind: 'synthetic', name: `придуманные данные, seed ${seed}` },
        report: await fromRows(syntheticDemand(seed)),
      },
    ];
  }

  const dir = option(argv, 'out') ?? 'forecast-report';
  mkdirSync(dir, { recursive: true });
  results.forEach(({ source, report }, i) => {
    const name = join(dir, `forecast-accuracy${results.length > 1 ? `-${i + 1}` : ''}`);
    const markdown = toMarkdown(report, source);
    writeFileSync(`${name}.json`, JSON.stringify({ source, ...report }, null, 2));
    writeFileSync(`${name}.csv`, toCsv(report));
    writeFileSync(`${name}.md`, markdown);
    out(markdown);
    out(`Сохранено: ${name}.json, .csv, .md`);
  });
}

if (require.main === module) {
  run(process.argv.slice(2), (text) => process.stdout.write(`${text}\n`)).catch((error: Error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
}
