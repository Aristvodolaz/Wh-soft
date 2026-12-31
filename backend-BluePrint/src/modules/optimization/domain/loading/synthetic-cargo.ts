import { CargoItem, Vehicle } from './guillotine-packer';

/** Park–Miller: the same seed always gives the same cargo. */
function rng(seed: number): () => number {
  let a = seed;
  return () => (a = (a * 48271) % 2147483647) / 2147483647;
}

/** Body of the independent check of December 2026: nothing is known about its axles. */
const BODY = { length: 400, width: 210, height: 205, maxPayloadKg: 1500 };

/** Made-up but plausible vehicles; distances from the front wall, so an axle under the cab is negative. */
export const SYNTHETIC_VEHICLES: Record<string, Vehicle> = {
  'Фургон 4 м': BODY,
  'Фургон 4 м с осями': {
    ...BODY,
    frontAxleX: -95,
    rearAxleX: 280,
    tareKg: 2100,
    tareCogX: 74,
    maxFrontAxleKg: 1600,
    maxRearAxleKg: 2400,
  },
  'Грузовик 7,5 м': {
    length: 750,
    width: 245,
    height: 240,
    maxPayloadKg: 8000,
    frontAxleX: -110,
    rearAxleX: 440,
    tareKg: 7000,
    tareCogX: 110,
    maxFrontAxleKg: 6300,
    maxRearAxleKg: 11500,
  },
  'Полуприцеп 13,6 м': { length: 1360, width: 245, height: 270, maxPayloadKg: 20000 },
};

/** `skus` different products, `unitsPerSku` boxes of each, spread over the delivery points. */
export function syntheticCargo(
  skus: number,
  seed: number,
  { stops = 5, unitsPerSku = 1 } = {},
): CargoItem[] {
  const r = rng(seed);
  const int = (from: number, to: number): number => from + Math.floor(r() * (to - from + 1));
  return Array.from({ length: skus }, (_, i) => {
    const product = {
      l: int(30, 60),
      w: int(25, 45),
      h: int(20, 45),
      weightKg: int(2, 25),
      fragile: r() < 0.1,
      stop: int(1, stops),
    };
    return Array.from({ length: unitsPerSku }, (_unit, n) => ({
      id: `SKU-${i + 1}:${n + 1}`,
      ...product,
    }));
  }).flat();
}
