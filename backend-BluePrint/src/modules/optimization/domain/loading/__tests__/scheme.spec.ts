import { CargoItem, packVehicle } from '../guillotine-packer';
import { loadOrder, loadSteps, paintOrder } from '../scheme';

const VAN = { length: 420, width: 210, height: 210, maxPayloadKg: 1500 };

function cargo(n: number, seed: number): CargoItem[] {
  let s = seed;
  const r = (max: number): number => {
    s = (s * 48271) % 2147483647;
    return s % max;
  };
  return Array.from({ length: n }, (_, i) => ({
    id: `b${i}`,
    l: 30 + r(50),
    w: 25 + r(40),
    h: 20 + r(40),
    weightKg: 2 + r(25),
    stop: 1 + r(4),
  }));
}
const cross = (a0: number, a1: number, b0: number, b1: number): boolean =>
  a0 < b1 - 1e-6 && b0 < a1 - 1e-6;

describe('loading scheme', () => {
  it('never asks to put a box behind, or under, one that is already in', async () => {
    for (let seed = 1; seed <= 10; seed++) {
      const steps = loadOrder(
        (await packVehicle(cargo(45, seed * 7919), VAN, { timeLimitMs: 500 })).placements,
      );
      expect(steps.length).toBeGreaterThan(30);
      steps.forEach((box, i) => {
        const before = steps.slice(0, i);
        const blocked = before.filter(
          (p) =>
            p.x >= box.x + box.dx - 1e-6 &&
            cross(p.y, p.y + p.dy, box.y, box.y + box.dy) &&
            cross(p.z, p.z + p.dz, box.z, box.z + box.dz),
        );
        expect(blocked).toEqual([]);
        if (box.supportId) expect(before.map((p) => p.id)).toContain(box.supportId);
        expect(before.every((p) => p.stop >= box.stop)).toBe(true);
      });
    }
  });

  it('draws every covering box after the one it covers', async () => {
    const boxes = (await packVehicle(cargo(45, 4242), VAN, { timeLimitMs: 500 })).placements;
    const rank = paintOrder(boxes);
    expect([...rank].sort((a, b) => a - b)).toEqual(boxes.map((_, i) => i));
    const covers = (a: (typeof boxes)[0], b: (typeof boxes)[0]): boolean => {
      // Shared depth line of the view: moving into the picture lowers x, y and z together.
      const lo = Math.max(b.x - a.x - a.dx, b.y - a.y - a.dy, b.z - a.z - a.dz);
      const hi = Math.min(b.x + b.dx - a.x, b.y + b.dy - a.y, b.z + b.dz - a.z);
      return hi > Math.max(lo, 0) + 1e-6;
    };
    boxes.forEach((a, i) =>
      boxes.forEach((b, j) => {
        if (i !== j && covers(a, b)) expect(rank[j]).toBeGreaterThan(rank[i]);
      }),
    );
  });

  it('tells the worker the place in words', () => {
    const p = {
      id: 'a',
      x: 0,
      y: 0,
      z: 0,
      dx: 60,
      dy: 40,
      dz: 30,
      weightKg: 9,
      stop: 1,
      supportId: null,
    };
    const steps = loadSteps(
      [p, { ...p, id: 'b', z: 30, weightKg: 5, supportId: 'a' }, { ...p, id: 'c', x: 60, y: 170 }],
      210,
      (id) => ({ name: id, sku: id, order: 'SO-1' }),
    );
    expect(steps.map((s) => s.place)).toEqual([
      'На пол, вплотную к передней стенке, вплотную к левому борту',
      'На место № 1, вплотную к передней стенке, вплотную к левому борту',
      'На пол, 60 см от передней стенки, вплотную к правому борту',
    ]);
  });
});
