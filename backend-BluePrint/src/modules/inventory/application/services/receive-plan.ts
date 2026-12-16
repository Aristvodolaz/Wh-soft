import { AppException } from '../../../../shared/exceptions/app.exception';

/** First receipt stores the counted units and the gap. A repeat adds nothing. */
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
  if (input.receivedSoFar > 0)
    return { accepted: 0, discrepancy: input.expected - input.receivedSoFar };
  return { accepted: input.actual, discrepancy: input.expected - input.actual };
}
