import {
  BacktestReport,
  Method,
  METHODS,
  Score,
  TARGET_ERROR,
} from '../domain/forecasting/backtest';

export interface ReportSource {
  kind: 'synthetic' | 'csv' | 'database';
  /** File, seed or warehouse, for the heading. */
  name: string;
  /** Lines of the file that were skipped. */
  skippedLines?: number;
  /** What the check of the file found: gaps, returns, repeated lines. */
  notes?: string[];
}

const NAMES: Record<Method, string> = {
  model: 'Прогноз «Инвентума»',
  hybrid: 'Гибрид с TSB (опыт)',
  paths: 'Сценарии (опыт)',
  mean7: 'Среднее за 7 дней',
  mean28: 'Среднее за 28 дней',
  sba: 'Croston-SBA',
  tsb: 'TSB',
};
const pct = (value: number | null) =>
  value === null ? '—' : `${(value * 100).toFixed(1).replace('.', ',')} %`;

/** One sentence that also says when the forecast loses to a simple average. */
export function verdict({ methods }: Score): string {
  const simple = methods.mean7.depletionError;
  if (methods.model.depletionError === null || simple === null) {
    return 'Срок обнуления сравнить не удалось: ни одна ячейка не опустела за 7 дней или истории мало.';
  }
  const compare = (key: 'depletionError' | 'wapeWeek', what: string) => {
    const best = methods.mean7[key]! < methods.mean28[key]! ? 'mean7' : 'mean28';
    const [own, other] = [methods.model[key]!, methods[best][key]!];
    const result = own < other ? 'точнее' : own > other ? '**проигрывает**' : 'не лучше';
    return `${what}: прогноз ${result} (${pct(own)} против ${pct(other)}, лучшее простое: «${NAMES[best]}»).`;
  };
  return `${compare('depletionError', 'Срок обнуления')} ${compare('wapeWeek', 'Спрос за неделю')}`;
}

function stockNote({ actualStock: a }: BacktestReport): string[] {
  if (!a) {
    return [
      '**Остаток модельный.** Ошибка срока ниже — **условная оценка**. Известны только продажи, поэтому начальный остаток условный: 2, 4 и 6 дней среднего расхода. Это оценка метода, а не проверка срока обнуления настоящих ячеек.',
    ];
  }
  return [
    `**Остаток настоящий**, из движений ячейки. Проверок: ${a.used}. Не проверено: ячейка уже была пуста — ${a.empty}, товар ушёл из неё не продажей — ${a.interrupted}, остаток или продажи из ячейки неизвестны — ${a.unknown}.`,
    '',
    `Недель, когда товара не было на складе: ${a.stockoutWeeks}, ошибка спроса по ним не считается. Прогнозов, в чьи 90 дней попали такие дни: ${a.stockoutTraining}, они могут быть занижены. Пересчётов, не совпавших с движениями: ${a.corrections}. Ячеек, где ушло больше, чем было: ${a.broken}.`,
  ];
}

export function toMarkdown(report: BacktestReport, source: ReportSource): string {
  const { total, windows, groups, skus } = report;
  const escape = (text: string) => text.replace(/[|\r\n]/g, ' ');
  const lines = [
    '# Проверка точности прогноза',
    '',
    `Источник: ${escape(source.name)}.`,
    ...(source.kind === 'synthetic'
      ? [
          '',
          '**Данные придуманы программой. Результат проверяет метод и ничего не говорит о точности на складе клиента. Ссылаться на него как на достижение цели 11,4 % нельзя.**',
        ]
      : []),
    ...(source.skippedLines ? ['', `Пропущено строк с ошибками: ${source.skippedLines}.`] : []),
    ...(source.notes?.length
      ? ['', '## Данные', '', ...source.notes.map((n) => `- ${escape(n)}`)]
      : []),
    '',
  ];
  if (windows.length === 0) {
    lines.push(
      'Истории мало: для одного окна нужно 97 дней подряд (90 для расчёта и 7 для сравнения).',
    );
    return lines.join('\n') + '\n';
  }
  lines.push(
    `Окон: ${windows.length}, проверены дни с ${windows[0].testFrom} по ${windows[windows.length - 1].testTo}. Каждое окно: 90 дней расчёта, следующие 7 дней сравнения.`,
    '',
    ...(report.gapWindows
      ? [
          `Недель сравнения с пропуском в данных: ${report.gapWindows}. Они не проверялись: пропуск не значит, что продаж не было.`,
          '',
        ]
      : []),
    `Товаров: ${report.products}. Не хватило истории: ${report.insufficientProducts} (${pct(report.insufficientShare)}).`,
    '',
    verdict(total),
    '',
    ...stockNote(report),
    '',
    '## Итог',
    '',
    `Проверок срока: ячейка опустела за 7 дней — ${total.depleted}, не опустела — ${total.censored} (точный срок неизвестен, в ошибку не входят). Пар «товар и окно»: ${total.cases}, из них без продаж за 7 дней: ${total.zeroDemand}.`,
    '',
    '| Способ | Ошибка срока, средняя | Ошибка срока, медиана | Случаев с ошибкой до 11,4 % | Раньше / позже факта | Смещение | Верно «дольше 7 дней» | Ошибка спроса за неделю | Ошибка спроса за день |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...METHODS.map((method) => {
      const m = total.methods[method];
      return `| ${NAMES[method]} | ${pct(m.depletionError)} | ${pct(m.depletionErrorMedian)} | ${pct(m.withinTarget)} | ${pct(m.early)} / ${pct(m.late)} | ${pct(m.depletionBias)} | ${pct(m.censoredAgreed)} | ${pct(m.wapeWeek)} | ${pct(m.wapeDay)} |`;
    }),
    '',
    '## Задания на пополнение',
    '',
    `Задание нужно, если по осторожной оценке ячейка опустеет за 36 ч. За это время опустело ячеек: ${total.urgent}. «Лишнее» — задание есть, а ячейка за 36 ч не опустела. Часть таких заданий неизбежна: это цена осторожности.`,
    '',
    '| Способ | Ошибка срока, средняя | Заданий | Опустела без задания | Лишних заданий |',
    '|---|---:|---:|---:|---:|',
    ...METHODS.map((method) => {
      const m = total.methods[method];
      return `| ${NAMES[method]} | ${pct(m.depletionError)} | ${m.tasks} | ${m.missed} | ${m.extra} |`;
    }),
    '',
    'Оба опыта в работе выключены. Включать опыт стоит, только если на истории клиента у него меньше и средняя ошибка срока, и число ячеек, опустевших без задания.',
    '',
    'То же по группам, «опустела без задания / лишних»:',
    '',
    `| Группа | Опустело за 36 ч | ${METHODS.map((m) => NAMES[m]).join(' | ')} |`,
    `|---|${'---:|'.repeat(1 + METHODS.length)}`,
    ...groups.map(
      (g) =>
        `| ${escape(g.group)} | ${g.urgent} | ${METHODS.map((m) => `${g.methods[m].missed} / ${g.methods[m].extra}`).join(' | ')} |`,
    ),
    '',
    '## По группам',
    '',
    `| Группа | Товаров | Ячейка опустела / нет | ${METHODS.map((m) => `Срок: ${NAMES[m]}`).join(' | ')} | Прогноз раньше / позже | ${METHODS.map((m) => `Спрос за неделю: ${NAMES[m]}`).join(' | ')} |`,
    `|---|${'---:|'.repeat(3 + 2 * METHODS.length)}`,
    ...groups.map(
      (g) =>
        `| ${escape(g.group)} | ${g.products} | ${g.depleted} / ${g.censored} | ${METHODS.map((m) => pct(g.methods[m].depletionError)).join(' | ')} | ${pct(g.methods.model.early)} / ${pct(g.methods.model.late)} | ${METHODS.map((m) => pct(g.methods[m].wapeWeek)).join(' | ')} |`,
    ),
    '',
    '## Товары с наибольшей ошибкой срока',
    '',
    '| Артикул | Группа | Проверок | Ошибка срока |',
    '|---|---|---:|---:|',
    ...[...skus]
      .filter((s) => s.methods.model.depletionError !== null)
      .sort((a, b) => b.methods.model.depletionError! - a.methods.model.depletionError!)
      .slice(0, 20)
      .map(
        (s) =>
          `| ${escape(s.sku)} | ${escape(s.group)} | ${s.depleted} | ${pct(s.methods.model.depletionError)} |`,
      ),
    '',
    `Ошибка срока = |прогноз − факт| / факт. Цель бизнес-плана: не более ${pct(TARGET_ERROR)} на горизонте 7 суток. Все товары есть в файлах JSON и CSV.`,
  );
  return lines.join('\n') + '\n';
}

/** Opens in Russian Excel: semicolons, decimal comma, UTF-8 mark. */
export function toCsv(report: BacktestReport): string {
  const cell = (value: string | number | null) => {
    if (value === null) return '';
    if (typeof value === 'number') return String(value).replace('.', ',');
    // A text that begins like a formula must stay a text.
    const text = /^[=+\-@\t\r\n]/.test(value) ? `'${value}` : value;
    return /[";\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const percent = (value: number | null) => (value === null ? null : Math.round(value * 1000) / 10);
  const header = [
    'Артикул',
    'Группа',
    'Окон проверено',
    'Окон без истории',
    'Окон без продаж',
    'Ячейка опустела',
    'Не опустела',
    ...METHODS.map(
      (m) => `Ошибка срока %${report.actualStock ? '' : ' (условный остаток)'}: ${NAMES[m]}`,
    ),
    ...METHODS.map((m) => `Ошибка спроса за неделю %: ${NAMES[m]}`),
  ];
  const rows = report.skus.map((s) => [
    s.sku,
    s.group,
    s.cases,
    s.insufficient,
    s.zeroDemand,
    s.depleted,
    s.censored,
    ...METHODS.map((m) => percent(s.methods[m].depletionError)),
    ...METHODS.map((m) => percent(s.methods[m].wapeWeek)),
  ]);
  return '\uFEFF' + [header, ...rows].map((row) => row.map(cell).join(';')).join('\r\n') + '\r\n';
}
