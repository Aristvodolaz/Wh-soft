import { CargoItem, packVehicle, PackResult, Vehicle, verifyPlan } from '../guillotine-packer';
import { SYNTHETIC_VEHICLES, syntheticCargo } from '../synthetic-cargo';

const VAN = SYNTHETIC_VEHICLES['Фургон 4 м'];
const AXLE_VAN = SYNTHETIC_VEHICLES['Фургон 4 м с осями'];
const TRAILER = SYNTHETIC_VEHICLES['Полуприцеп 13,6 м'];
const SEEDS = Array.from({ length: 10 }, (_, i) => 101 * (i + 1));

const codes = (res: PackResult, severity: 'hard' | 'warning') =>
  res.violations.filter((v) => v.severity === severity).map((v) => v.code);
const pallet = (weightKg: number, over: Partial<CargoItem> = {}): CargoItem => ({
  id: 'pallet',
  l: 120,
  w: 100,
  h: 100,
  weightKg,
  stop: 1,
  thisSideUp: true,
  ...over,
});

describe('balance of the load', () => {
  it('keeps 50 products for 5 delivery points inside the tolerance and against the wall', async () => {
    for (const vehicle of [VAN, AXLE_VAN]) {
      for (const seed of SEEDS) {
        const cargo = syntheticCargo(50, seed);
        const res = await packVehicle(cargo, vehicle);
        expect({ seed, left: res.unplaced, found: res.violations }).toEqual({
          seed,
          left: [],
          found: [],
        });
        expect(verifyPlan(cargo, vehicle, res.placements)).toEqual([]);
      }
    }
  }, 60_000);

  it('does not leave boxes behind for the sake of balance', async () => {
    for (const seed of SEEDS.slice(0, 4)) {
      const res = await packVehicle(syntheticCargo(100, seed), AXLE_VAN);
      expect({ seed, left: res.unplaced }).toEqual({ seed, left: [] });
    }
  }, 60_000);

  it('only warns about a light load at the wall and does not hide it', async () => {
    const res = await packVehicle(syntheticCargo(10, 101), TRAILER);
    expect(codes(res, 'hard')).toEqual([]);
    expect(codes(res, 'warning')).toEqual(['COG_X_OUT_OF_TOLERANCE']);
    expect(Math.min(...res.placements.map((p) => p.x))).toBe(0);
    expect(res.feasible).toBe(false);
  });

  it('moves one heavy pallet to the balance point and asks to block it', async () => {
    const res = await packVehicle([pallet(1500)], VAN);
    expect(res.metrics.cog).toMatchObject({ x: 200, y: 105 });
    expect(codes(res, 'hard')).toEqual([]);
    expect(codes(res, 'warning')).toEqual(['CARGO_NOT_AT_WALL']);

    // Free capacity of the axles: 1600 − 1153.6 in front, 2400 − 946.4 behind, so x = −95 + 375 · 1453.6 / 1900.
    const axles = await packVehicle([pallet(1500)], AXLE_VAN);
    expect(axles.metrics.cog.x).toBeCloseTo(191.9, 1);
    expect(axles.metrics.frontAxleKg!).toBeLessThan(1600);
    expect(axles.metrics.rearAxleKg!).toBeLessThan(2400);
    expect(codes(axles, 'hard')).toEqual([]);
  });

  it('forbids a heavy load whose centre stays outside the tolerance, and says which way it leans', async () => {
    // The heavy box goes to the last delivery point, so the light ones must stand between it and the doors.
    const light = Array.from(
      { length: 6 },
      (_, i): CargoItem => ({
        id: `light${i}`,
        l: 100,
        w: 105,
        h: 200,
        weightKg: 5,
        stop: 1,
        thisSideUp: true,
        fragile: true,
      }),
    );
    const heavy = pallet(1400, { l: 95, w: 210, h: 100, stop: 2 });
    const res = await packVehicle([heavy, ...light], VAN);
    expect(res.unplaced).toEqual([]);
    expect(codes(res, 'hard')).toEqual(['COG_X_OUT_OF_TOLERANCE']);
    expect(res.violations[0].message).toContain('к передней стенке');
  });

  it('forbids a load that takes the weight off the steered axle', async () => {
    const long: Vehicle = {
      length: 600,
      width: 210,
      height: 205,
      maxPayloadKg: 3000,
      frontAxleX: -95,
      rearAxleX: 200,
      tareKg: 2100,
      tareCogX: 40,
      maxFrontAxleKg: 1600,
      maxRearAxleKg: 6000,
    };
    // Six metres of cargo behind an axle that stands two metres from the wall: nowhere to move it.
    const beam = pallet(1500, { l: 600, w: 200 });
    const res = await packVehicle([beam], long);
    expect(codes(res, 'hard')).toEqual(['FRONT_AXLE_UNLOADED']);
  });

  it('says that axle loads are not fully checked while the empty weight is unknown', async () => {
    const unknown = { ...AXLE_VAN, tareKg: undefined, tareCogX: undefined };
    const res = await packVehicle(syntheticCargo(50, 101), unknown);
    expect(codes(res, 'warning')).toContain('AXLE_DATA_INCOMPLETE');
  });
});

describe('load sets', () => {
  it.each(
    Object.entries(SYNTHETIC_VEHICLES).flatMap(([name, vehicle]) =>
      [
        { skus: 10 },
        { skus: 50 },
        { skus: 100 },
        { skus: 10, unitsPerSku: 5 },
        { skus: 50, stops: 1 },
        { skus: 50, stops: 12 },
      ].map((set) => ({ name, vehicle, ...set })),
    ),
  )(
    '$name, $skus SKU × $unitsPerSku, stops $stops: valid within 5 s',
    async ({ vehicle, skus, ...rest }) => {
      const cargo = syntheticCargo(skus, 4242, rest);
      const res = await packVehicle(cargo, vehicle);
      expect(res.placements).toHaveLength(cargo.length);
      expect(verifyPlan(cargo, vehicle, res.placements)).toEqual([]);
      expect(codes(res, 'hard')).toEqual([]);
      expect(res.computeMs).toBeLessThan(5000);
    },
    20_000,
  );

  it('names the reason for every box that stays behind', async () => {
    const box = { l: 100, w: 100, h: 100, stop: 1 };
    const { unplaced } = await packVehicle(
      [
        { id: 'long', ...box, l: 500, weightKg: 10 },
        { id: 'heavy', ...box, weightKg: 1600 },
        ...Array.from({ length: 20 }, (_, i) => ({ id: `b${i}`, ...box, weightKg: 1 })),
      ],
      VAN,
    );
    const reason = (id: string) => unplaced.find((u) => u.id === id)?.reason;
    expect(reason('long')).toBe('TOO_LARGE');
    expect(reason('heavy')).toBe('PAYLOAD_EXCEEDED');
    // 4 × 2 × 2 cubes of a metre fit into 400 × 210 × 205.
    expect(unplaced.filter((u) => u.reason === 'NO_SPACE')).toHaveLength(4);
  });
});
