/** Centimetres. The same rule as `enforce_cell_capacity()` in the database (migration 130); a test compares them. */
export interface Size {
  length: number;
  width: number;
  height: number;
}

export interface ProductSize extends Size {
  /** The product must stand upright: only its length and width may change places. */
  upright: boolean;
}

function sizeOf(length: unknown, width: unknown, height: unknown): Size | null {
  const [l, w, h] = [length, width, height].map((v) =>
    typeof v === 'number' || (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v)) ? Number(v) : 0,
  );
  return l > 0 && w > 0 && h > 0 ? { length: l, width: w, height: h } : null;
}

/** Size of one unit from the product card: `attributes.dimensions` and `attributes.thisSideUp`. Null: not measured. */
export function productSize(attributes: Record<string, unknown> | null): ProductSize | null {
  const d = attributes?.dimensions as Partial<Record<keyof Size, unknown>> | null | undefined;
  const size = sizeOf(d?.length, d?.width, d?.height);
  return size && { ...size, upright: attributes?.thisSideUp === true };
}

export interface CellSizeRow {
  length_cm: string | null;
  width_cm: string | null;
  height_cm: string | null;
}

export const cellSize = (row: CellSizeRow): Size | null =>
  sizeOf(row.length_cm, row.width_cm, row.height_cm);

const sorted = (values: number[]): number[] => [...values].sort((a, b) => a - b);

/** One unit goes into the empty cell in some allowed orientation. */
export function fitsCell(product: ProductSize, cell: Size): boolean {
  if (product.upright && product.height > cell.height) return false;
  const free = (s: Size): number[] =>
    sorted(product.upright ? [s.length, s.width] : [s.length, s.width, s.height]);
  const room = free(cell);
  return free(product).every((side, i) => side <= room[i]);
}

const text = (s: Size): string =>
  `${[s.length, s.width, s.height].join('×').replace(/\./g, ',')} см`;

/** For the worker. Null when the goods fit or something is not measured. */
export function sizeRefusal(
  product: ProductSize | null,
  cell: Size | null,
  cellCode: string,
): string | null {
  if (!product || !cell || fitsCell(product, cell)) return null;
  return (
    `Товар ${text(product)} не помещается в ячейку ${cellCode}: ${text(cell)}` +
    (product.upright ? '. Класть его на бок нельзя' : '')
  );
}
