import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { basename, join } from 'path';
import { backtest, BacktestReport } from '../domain/forecasting/backtest';
import { DemandRow, decodeCsv, parseDemandCsv } from '../domain/forecasting/demand-history';
import { CellMove } from '../domain/forecasting/actual-stock';
import {
  checkHistory,
  extraColumns,
  parseMovesCsv,
  repeatedLines,
} from '../domain/forecasting/history-file';
import { syntheticDemand } from '../domain/forecasting/synthetic-demand';
import { ReportSource, toCsv, toMarkdown } from './backtest-report';

const USAGE = `Проверка точности прогноза на истории. Базу не меняет.
  --csv <файл>                 выгрузка клиента: артикул; дата; количество; группа (необязательно)
  --moves <файл>               остатки и движения ячеек: артикул; ячейка; дата; операция; количество; группа
                               (необязательно). Срок обнуления сверяется с настоящим остатком ячейки
  --check                      вместе с --csv или --moves: только проверить файл, без расчёта
  --tenant <id> [--warehouse <id>] [--actual-stock]
                               история организации из базы (по умолчанию все её склады). --actual-stock:
                               остаток ячейки восстановить по проведённым движениям
  --synthetic [--seed <число>] придуманные данные, только для проверки метода
  --out <каталог>              куда сохранить JSON, CSV и Markdown (по умолчанию ./forecast-report)`;
const DEFAULT_SEED = 20261230;
const MAX_AGE_DAYS = 3650;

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
  cells?: CellMove[],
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
  return backtest({ own: [], loaded: [...points.values()], products, cells });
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

export async function run(argv: string[], out: (text: string) => void): Promise<void> {
  const moves = option(argv, 'moves');
  const [file, tenant] = [option(argv, 'csv') ?? moves, option(argv, 'tenant')];
  const synthetic = argv.includes('--synthetic');
  if ([option(argv, 'csv'), moves, tenant, synthetic].filter(Boolean).length !== 1) {
    throw new Error(USAGE);
  }

  let results: Array<{ source: ReportSource; report: BacktestReport }>;
  if (file) {
    const today = new Date().toISOString().slice(0, 10);
    const text = decodeCsv(readFileSync(file));
    const movements = moves ? parseMovesCsv(text, today, MAX_AGE_DAYS) : null;
    const { rows, errors } = movements
      ? { ...movements, rows: movements.rows.filter((r) => r.kind === 'sale') }
      : parseDemandCsv(text, today, MAX_AGE_DAYS);
    for (const e of errors.slice(0, 20)) out(`Строка ${e.line}: ${e.message}`);
    if (errors.length > 20) out(`и ещё ${errors.length - 20}`);
    const extra = extraColumns(text);
    if (extra.length) {
      out(
        `Лишние столбцы, проверка их не читает: ${extra.join(', ')}. Удалите их, если там есть личные данные или цены.`,
      );
    }
    const repeated = repeatedLines(text);
    if (repeated) out(repeated);
    checkHistory(rows).forEach(out);
    if (movements && !movements.rows.some((r) => r.kind === 'stock')) {
      throw new Error(
        'Нет ни одной строки «остаток»: без начального остатка срок обнуления не сверить',
      );
    }
    if (argv.includes('--check')) {
      out(errors.length ? `Строк с ошибками: ${errors.length}. Исправьте их.` : 'Файл подходит.');
      return;
    }
    results = [
      {
        source: { kind: 'csv', name: `файл ${basename(file)}`, skippedLines: errors.length },
        report: await fromRows(
          rows,
          movements?.rows.map((r) => ({ ...r, productId: r.sku })),
        ),
      },
    ];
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
