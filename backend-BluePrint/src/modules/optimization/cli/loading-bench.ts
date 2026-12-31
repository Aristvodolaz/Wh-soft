import { packVehicle } from '../domain/loading/guillotine-packer';
import { SYNTHETIC_VEHICLES, syntheticCargo } from '../domain/loading/synthetic-cargo';

/** Balance and time of the packer on repeatable cargo. Touches no database. */
const CASES = [
  { skus: 10 },
  { skus: 50 },
  { skus: 100 },
  { skus: 10, unitsPerSku: 5 },
  { skus: 50, stops: 1 },
  { skus: 50, stops: 12 },
];
const SEEDS = Array.from({ length: 10 }, (_, i) => 101 * (i + 1));

async function main(): Promise<void> {
  console.log(
    '| Кузов | Груз | Не вошло мест | Смещение ЦТ вдоль, % (среднее / худшее) | Предупреждения и нарушения (из 10 наборов) | Время, мс (среднее / худшее) |',
  );
  console.log('|---|---|---|---|---|---|');
  for (const [name, vehicle] of Object.entries(SYNTHETIC_VEHICLES)) {
    for (const { skus, unitsPerSku = 1, stops = 5 } of CASES) {
      const offsets: number[] = [];
      const times: number[] = [];
      const codes: Record<string, number> = {};
      let unplaced = 0;
      for (const seed of SEEDS) {
        const res = await packVehicle(syntheticCargo(skus, seed, { stops, unitsPerSku }), vehicle);
        offsets.push(Math.abs(res.metrics.cogOffsetXPct));
        times.push(res.computeMs);
        unplaced += res.unplaced.length;
        for (const v of res.violations) codes[v.code] = (codes[v.code] ?? 0) + 1;
      }
      const stat = (v: number[]): string =>
        `${(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1)} / ${Math.max(...v).toFixed(1)}`;
      const found = Object.entries(codes).map(([code, n]) => `${code}: ${n}`);
      console.log(
        `| ${name} | ${skus} SKU × ${unitsPerSku}, точек ${stops} | ${unplaced} | ${stat(offsets)} | ${found.join(', ') || 'нет'} | ${stat(times)} |`,
      );
    }
  }
}

void main();
