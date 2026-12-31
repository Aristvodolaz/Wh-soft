import { AppException } from '../../../../shared/exceptions/app.exception';

/**
 * A line is received in parts, one per lot. The first part may bring more than expected (a surplus is a fact);
 * the next ones only what is still missing. A fully received line refuses more.
 */
export function planReceipt(input: { expected: number; actual: number; receivedSoFar: number }): {
  accepted: number;
  discrepancy: number;
} {
  if (!Number.isInteger(input.expected) || input.expected < 1) {
    throw AppException.unprocessable('Expected quantity must be a positive integer');
  }
  if (!Number.isInteger(input.actual) || input.actual < 0) {
    throw AppException.unprocessable('Received quantity cannot be negative');
  }
  const left = input.expected - input.receivedSoFar;
  if (left <= 0) throw AppException.unprocessable('Строка заказа уже принята');
  if (input.receivedSoFar > 0 && input.actual > left) {
    throw AppException.unprocessable(`По этой строке осталось принять ${left} шт.`);
  }
  return { accepted: input.actual, discrepancy: left - input.actual };
}
