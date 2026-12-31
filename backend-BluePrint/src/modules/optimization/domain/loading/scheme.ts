import type { Placement } from './guillotine-packer';

/** One box for the worker. `n` is the loading order, `paint` the drawing order (see below). */
export interface LoadStep {
  n: number;
  name: string;
  sku: string;
  order: string;
  stop: number;
  weightKg: number;
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  dz: number;
  /** Step number of the box underneath, null on the floor. */
  on: number | null;
  /** Drawing order for a view from the doors, from the right and from above: later covers earlier. */
  paint: number;
  /** Where to put it, as the worker sees it standing at the doors. */
  place: string;
}

export interface BoxInfo {
  name: string;
  sku: string;
  order: string;
}

const EPS = 1e-6;
const cm = (n: number): number => Math.round(n);

/**
 * Order in which boxes can physically go in: last delivery first, then from the front wall to the
 * doors, then bottom-up. Placement order alone may put a box behind one that already stands there.
 */
export function loadOrder(placements: Placement[]): Placement[] {
  return [...placements].sort((a, b) => b.stop - a.stop || a.x - b.x || a.z - b.z || a.y - b.y);
}

/** a is not in front of b: it is deeper, further left or lower. */
const behind = (a: Placement, b: Placement): boolean =>
  a.x + a.dx <= b.x + EPS || a.y + a.dy <= b.y + EPS || a.z + a.dz <= b.z + EPS;

/** Guillotine layouts have no covering cycles, so a plain topological order always exists. */
export function paintOrder(boxes: Placement[]): number[] {
  const rank = new Array<number>(boxes.length).fill(-1);
  let next = 0;
  const visit = (i: number): void => {
    if (rank[i] !== -1) return;
    rank[i] = -2;
    boxes.forEach((other, j) => {
      if (j !== i && behind(other, boxes[i]) && !behind(boxes[i], other)) visit(j);
    });
    rank[i] = next++;
  };
  boxes.forEach((_, i) => visit(i));
  return rank;
}

function placeText(p: Placement, on: number | null, width: number): string {
  const depth = p.x < 1 ? 'вплотную к передней стенке' : `${cm(p.x)} см от передней стенки`;
  const side =
    p.y < 1
      ? 'вплотную к левому борту'
      : p.y + p.dy > width - 1
        ? 'вплотную к правому борту'
        : `${cm(p.y)} см от левого борта`;
  return `${on === null ? 'На пол' : `На место № ${on}`}, ${depth}, ${side}`;
}

export function loadSteps(
  placements: Placement[],
  width: number,
  info: (id: string) => BoxInfo,
): LoadStep[] {
  const ordered = loadOrder(placements);
  const number = new Map(ordered.map((p, i) => [p.id, i + 1]));
  const paint = paintOrder(ordered);
  const round = (v: number): number => Math.round(v * 10) / 10;
  return ordered.map((p, i) => {
    const on = p.supportId === null ? null : number.get(p.supportId)!;
    return {
      n: i + 1,
      ...info(p.id),
      stop: p.stop,
      weightKg: p.weightKg,
      x: round(p.x),
      y: round(p.y),
      z: round(p.z),
      dx: round(p.dx),
      dy: round(p.dy),
      dz: round(p.dz),
      on,
      paint: paint[i],
      place: placeText(p, on, width),
    };
  });
}
