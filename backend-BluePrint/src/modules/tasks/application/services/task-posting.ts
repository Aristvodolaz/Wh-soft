import { AppException } from '../../../../shared/exceptions/app.exception';

/** Scan evidence the worker sends with completion. Ids are the scanned inventory item and cell. */
export interface CompletionScan {
  inventoryItemId?: string;
  cellId?: string;
  productId?: string;
  quantity?: number;
  /** COUNT: the stock the worker saw when scanning. A different current stock refuses the count. */
  expectedQuantity?: number;
  /** RECEIVE: what is written on the goods. */
  lotNumber?: string;
  serialNumber?: string;
  expiryDate?: string;
}

export interface PostingTask {
  type: string;
  productId: string | null;
  fromCellId: string | null;
  toCellId: string | null;
  quantity: number | null;
  /** The stock row the task was created for, when it names one. */
  inventoryItemId?: string | null;
  /** A receipt of a supply: the supply line itself says how much may still come, surplus included. */
  orderId?: string | null;
}

/**
 * What completing a task moves in stock. Pure: database checks (item product, current cell,
 * warehouse) run in the lifecycle command, in the same transaction as the movement.
 *  - RECEIVE  → INBOUND of the scanned quantity into the scanned receiving cell.
 *  - PUT_AWAY → TRANSFER of the scanned item from its cell into the scanned destination cell.
 *  - COUNT    → ADJUSTMENT of the scanned item to the counted quantity.
 *  - PACK, INSPECT, LOAD → no stock change (shipping the order posts it).
 *  - TRANSFER, REPLENISH, PICK, SHIP → handled by the order and stock commands, not here.
 */
export type PostingPlan =
  | { kind: 'NONE' }
  | {
      kind: 'INBOUND';
      productId: string;
      cellId: string;
      quantity: number;
      lotNumber?: string;
      serialNumber?: string;
      expiryDate?: string;
    }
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
      if (!task.orderId) assertNotAbove(quantity, task.quantity, 'Принято больше, чем в задании');
      if (scan.serialNumber && quantity !== 1) {
        throw AppException.unprocessable('Серийный товар принимается по одной штуке');
      }
      const { lotNumber, serialNumber, expiryDate } = scan;
      return { kind: 'INBOUND', productId, cellId, quantity, lotNumber, serialNumber, expiryDate };
    }
    case 'PUT_AWAY': {
      const inventoryItemId = requireUuid(
        scan.inventoryItemId ?? task.inventoryItemId ?? undefined,
        'Отсканируйте товар для размещения',
      );
      if (task.inventoryItemId && inventoryItemId !== task.inventoryItemId) {
        throw AppException.unprocessable('Отсканированный товар не совпадает с заданием');
      }
      if (task.productId && scan.productId && scan.productId !== task.productId) {
        throw AppException.unprocessable('Отсканированный товар не совпадает с заданием');
      }
      const toCellId = requireUuid(scan.cellId, 'Отсканируйте ячейку размещения');
      if (task.toCellId && toCellId !== task.toCellId) {
        throw AppException.unprocessable('Ячейка размещения не совпадает с заданием');
      }
      const quantity = requirePositive(scan.quantity, 'Укажите размещённое количество');
      assertNotAbove(quantity, task.quantity, 'Размещено больше, чем в задании');
      return { kind: 'TRANSFER', inventoryItemId, toCellId, quantity };
    }
    case 'COUNT': {
      const inventoryItemId = requireUuid(
        scan.inventoryItemId,
        'Отсканируйте пересчитываемый товар',
      );
      if (scan.quantity === undefined || !Number.isInteger(scan.quantity) || scan.quantity < 0) {
        throw AppException.unprocessable(
          'Укажите пересчитанное количество (целое, не меньше нуля)',
        );
      }
      if (
        scan.expectedQuantity === undefined ||
        !Number.isInteger(scan.expectedQuantity) ||
        scan.expectedQuantity < 0
      ) {
        throw AppException.unprocessable(
          'Отсканируйте товар перед пересчётом: нужен остаток на момент скана',
        );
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
