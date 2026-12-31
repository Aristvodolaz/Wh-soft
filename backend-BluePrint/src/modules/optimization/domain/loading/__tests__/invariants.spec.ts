import { CargoItem, Vehicle, packVehicle, verifyPlan } from '../guillotine-packer';
import { loadOrder } from '../scheme';

const VAN: Vehicle = {
  length: 420,
  width: 210,
  height: 210,
  maxPayloadKg: 1200,
  frontAxleX: 60,
  rearAxleX: 330,
  maxFrontAxleKg: 1800,
  maxRearAxleKg: 2000,
  tareKg: 2200,
  tareCogX: 190,
};
const TRUCK: Vehicle = { length: 1360, width: 245, height: 270, maxPayloadKg: 20000 };

/** Park-Miller, so a failing seed can be repeated. */
function rng(seed: number): () => number {
  let a = seed;
  return () => (a = (a * 48271) % 2147483647) / 2147483647;
}

function cargo(units: number, seed: number): CargoItem[] {
  const r = rng(seed);
  const int = (from: number, to: number) => from + Math.floor(r() * (to - from + 1));
  return Array.from({ length: units }, (_, i) => ({
    id: `b${i}`,
    l: int(20, 110),
    w: int(20, 80),
    h: int(15, 90),
    weightKg: int(1, 60),
    stop: int(1, 6),
    fragile: r() < 0.1,
    thisSideUp: r() < 0.2,
    ...(r() < 0.2 ? { maxLoadAboveKg: int(5, 80) } : {}),
  }));
}
const crosses = (a0: number, a1: number, b0: number, b1: number) =>
  a0 < b1 - 1e-6 && b0 < a1 - 1e-6;

describe('loading invariants', () => {
  it.each([
    ['van', VAN, 45],
    ['truck', TRUCK, 120],
  ] as const)(
    'hold on random sets for a %s',
    async (_name, vehicle, units) => {
      for (let seed = 1; seed <= 40; seed += 1) {
        const items = cargo(units, seed * 101);
        const { placements, unplaced, metrics } = await packVehicle(items, vehicle);
        expect({ seed, problems: verifyPlan(items, vehicle, placements) }).toEqual({
          seed,
          problems: [],
        });
        expect([...placements, ...unplaced].map((p) => p.id).sort()).toEqual(
          items.map((i) => i.id).sort(),
        );
        const weight = placements.reduce((s, p) => s + p.weightKg, 0);
        expect(weight).toBeLessThanOrEqual(vehicle.maxPayloadKg);
        expect(metrics.loadedWeightKg).toBeCloseTo(weight, 6);

        // The worker's order: the support is in, and nothing loaded earlier stands on the way from the doors.
        const inside = new Set<string>();
        const order = loadOrder(placements);
        order.forEach((box, i) => {
          expect(box.supportId === null || inside.has(box.supportId)).toBe(true);
          const inTheWay = order
            .slice(0, i)
            .filter(
              (p) =>
                p.x >= box.x + box.dx - 1e-6 &&
                crosses(p.y, p.y + p.dy, box.y, box.y + box.dy) &&
                crosses(p.z, p.z + p.dz, box.z, box.z + box.dz),
            );
          expect({ seed, box: box.id, inTheWay }).toEqual({ seed, box: box.id, inTheWay: [] });
          inside.add(box.id);
        });
      }
    },
    60_000,
  );

  it('uses each of the six orientations when only it fits', async () => {
    const [l, w, h] = [30, 50, 70];
    for (const [length, width, height] of [
      [l, w, h],
      [l, h, w],
      [w, l, h],
      [w, h, l],
      [h, l, w],
      [h, w, l],
    ]) {
      const { placements } = await packVehicle([{ id: 'x', l, w, h, weightKg: 1, stop: 1 }], {
        length,
        width,
        height,
        maxPayloadKg: 10,
      });
      expect(placements[0]).toMatchObject({ dx: length, dy: width, dz: height });
    }
  });

  it('calculates the centre of gravity and the axle loads by the lever rule', async () => {
    const { metrics } = await packVehicle(
      [{ id: 'x', l: 100, w: 210, h: 100, weightKg: 300, stop: 1, thisSideUp: true }],
      { ...VAN, width: 210 },
    );
    // Centre at x = 50. Rear axle: (300·(50−60) + 2200·(190−60)) / 270; the front one takes the rest of 2500 kg.
    expect(metrics.cog).toEqual({ x: 50, y: 105, z: 50 });
    expect(metrics.rearAxleKg).toBeCloseTo(1048.15, 2);
    expect(metrics.frontAxleKg).toBeCloseTo(1451.85, 2);
  });

  it('the checker itself notices a broken plan', () => {
    const items: CargoItem[] = [1, 2].map((n) => ({
      id: `b${n}`,
      l: 50,
      w: 50,
      h: 50,
      weightKg: n * 10,
      stop: n,
      fragile: true,
    }));
    const at = (id: string, x: number, z: number, supportId: string | null = null) => ({
      id,
      x,
      y: 0,
      z,
      dx: 50,
      dy: 50,
      dz: 50,
      weightKg: id === 'b1' ? 10 : 20,
      stop: Number(id[1]),
      supportId,
    });
    const problems = (...p: ReturnType<typeof at>[]) => verifyPlan(items, VAN, p).join();
    expect(problems(at('b1', 0, 0), at('b2', 20, 0))).toContain('overlaps');
    expect(problems(at('b1', 400, 0))).toContain('outside');
    expect(problems(at('b1', 0, 60))).toContain('not fully supported');
    expect(problems(at('b1', 0, 0), at('b2', 0, 50, 'b1'))).toContain('heavier box');
    expect(problems(at('b2', 0, 0), at('b1', 0, 50, 'b2'))).toContain('limit 0 kg');
    expect(problems(at('b1', 0, 0), at('b2', 60, 0))).toContain('LIFO');
  });
});
