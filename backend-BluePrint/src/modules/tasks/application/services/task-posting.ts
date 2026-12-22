import { AppException } from '../../../../shared/exceptions/app.exception';

/** Scan evidence the worker sends with completion. Ids are the scanned inventory item and cell. */
export interface CompletionScan {
  inventoryItemId?: string;
  cellId?: string;
  productId?: string;
  quantity?: number;
  /** COUNT: the stock the worker saw when scanning. A different current stock refuses the count. */
  expectedQuantity?: number;
}

export interface PostingTask {
  type: string;
  productId: string | null;
  fromCellId: string | null;
  toCellId: string | null;
  quantity: number | null;
}

/**
 * What completing a task moves in stock. Pure: database checks (item product, current cell,
 * warehouse) run in the lifecycle command, in the same transaction as the movement.
 *  - RECEIVE  → INBOUND of the scanned quantity into the scanned receiving cell.
 *  - PUT_AWAY → TRANSFER of the scanned item from its cell into the scanned destination cell.
 *  - COUNT    → ADJUSTMENT of the scanned item to the counted quantity.
 *  - PACK, INSPECT → no stock change (packing and checks do not move stock).
 *  - TRANSFER, REPLENISH, PICK → handled by the existing posting paths, not here.
 */
export type PostingPlan =
  | { kind: 'NONE' }
  | { kind: 'INBOUND'; productId: string; cellId: string; quantity: number }
  | { kind: 'TRANSFER'; inventoryItemId: string; toCellId: string; quantity: number }
  | { kind: 'COUNT'; inventoryItemId: string; countedQuantity: number; expectedQuantity: number };

export const SCAN_POSTED_TYPES = ['RECEIVE', 'PUT_AWAY', 'COUNT'] as const;

export function planPosting(task: PostingTask, scan: CompletionScan): PostingPlan {
  switch (task.type) {
    case 'RECEIVE': {
      // A receipt task may have no product (order-level); then the scanned product is the one received.
      const productId = task.productId ?? requireUuid(scan.productId, 'Отсканируйте товар приёмки');
      if (task.productId && scan.productId && scan.productId !== task.productId) {
        throw AppException.unprocessable('Отсканированный товар не совпадает с заданием');
      }
      const cellId = requireUuid(scan.cellId, 'Отсканируйте ячейку приёмки');
      if (task.toCellId && cellId !== task.toCellId) {
        throw AppException.unprocessable('Ячейка приёмки не совпадает с заданием');
      }
      const quantity = requirePositive(scan.quantity, 'Укажите принятое количество');
      assertNotAbove(quantity, task.quantity, 'Принято больше, чем в задании');
      return { kind: 'INBOUND', productId, cellId, quantity };
    }
    case 'PUT_AWAY': {
      const inventoryItemId = requireUuid(scan.inventoryItemId, 'Отсканируйте товар для размещения');
      const toCellId = requireUuid(scan.cellId, 'Отсканируйте ячейку размещения');
      if (task.toCellId && toCellId !== task.toCellId) {
        throw AppException.unprocessable('Ячейка размещения не совпадает с заданием');
      }
      const quantity = requirePositive(scan.quantity, 'Укажите размещённое количество');
      assertNotAbove(quantity, task.quantity, 'Размещено больше, чем в задании');
      return { kind: 'TRANSFER', inventoryItemId, toCellId, quantity };
    }
    case 'COUNT': {
      const inventoryItemId = requireUuid(scan.inventoryItemId, 'Отсканируйте пересчитываемый товар');
      if (scan.quantity === undefined || !Number.isInteger(scan.quantity) || scan.quantity < 0) {
        throw AppException.unprocessable('Укажите пересчитанное количество (целое, не меньше нуля)');
      }
      if (scan.expectedQuantity === undefined || !Number.isInteger(scan.expectedQuantity) || scan.expectedQuantity < 0) {
        throw AppException.unprocessable('Отсканируйте товар перед пересчётом: нужен остаток на момент скана');
      }
      return {
        kind: 'COUNT',
        inventoryItemId,
        countedQuantity: scan.quantity,
        expectedQuantity: scan.expectedQuantity,
      };
    }
    default:
      return { kind: 'NONE' };
  }
}

function requireUuid(value: string | undefined, message: string): string {
  if (!value || !/^[0-9a-f-]{36}$/i.test(value)) throw AppException.unprocessable(message);
  return value;
}

function requirePositive(value: number | undefined, message: string): number {
  if (value === undefined || !Number.isInteger(value) || value <= 0) {
    throw AppException.unprocessable(message);
  }
  return value;
}

function assertNotAbove(quantity: number, limit: number | null, message: string): void {
  if (limit !== null && limit !== undefined && quantity > Number(limit)) {
    throw AppException.unprocessable(message);
  }
}
