import { classifyReservation, ReservationCandidate } from './reservation-reconciliation';

const base: ReservationCandidate = {
  reservationId: 'r1',
  orderId: 'o1',
  orderItemId: 'i1',
  lotId: 'l1',
  reservedQty: 60,
  orderStatus: 'PACKED',
  itemFound: true,
  requested: 100,
  pickedItem: 0,
  shippedItem: 0,
  itemUnreleased: 60,
  shipments: 0,
  orderFullyShipped: false,
  lotQuantity: 100,
  lotReserved: 60,
  lotUnreleased: 60,
};

describe('classifyReservation', () => {
  it('AT-RES-01: fully shipped order with a residual reservation is safe to release the residual only', () => {
    const k = classifyReservation({
      ...base,
      orderStatus: 'SHIPPED',
      pickedItem: 100,
      shippedItem: 100,
      shipments: 1,
      orderFullyShipped: true,
    });
    expect(k.classification).toBe('SAFE_TO_RECONCILE');
    expect(k.expectedReleaseQty).toBe(60);
  });

  it('AT-RES-02: partial shipment keeps the reservation needed for the remaining quantity', () => {
    const k = classifyReservation({
      ...base,
      orderStatus: 'PACKED',
      pickedItem: 40,
      shippedItem: 40,
      shipments: 1,
      itemUnreleased: 60,
    });
    expect(k.classification).toBe('CONSISTENT');
    expect(k.expectedReleaseQty).toBe(0);
  });

  it('AT-RES-03: cancelled order with no picks is released; cancelled after picks is not', () => {
    const released = classifyReservation({ ...base, orderStatus: 'CANCELLED' });
    expect(released.classification).toBe('SAFE_TO_RECONCILE');
    expect(released.expectedReleaseQty).toBe(60);
    const picked = classifyReservation({ ...base, orderStatus: 'CANCELLED', pickedItem: 10 });
    expect(picked.classification).toBe('MANUAL_REVIEW_REQUIRED');
    expect(picked.expectedReleaseQty).toBe(0);
  });

  it('AT-RES-04: SHIPPED status without shipment records is never released automatically', () => {
    const k = classifyReservation({
      ...base,
      orderStatus: 'SHIPPED',
      shipments: 0,
      orderFullyShipped: false,
    });
    expect(k.classification).toBe('MANUAL_REVIEW_REQUIRED');
    expect(k.expectedReleaseQty).toBe(0);
  });

  it('AT-RES-10: reservations exceeding the remaining need are ambiguous and left untouched', () => {
    const k = classifyReservation({ ...base, itemUnreleased: 120 });
    expect(k.classification).toBe('AMBIGUOUS');
    expect(k.expectedReleaseQty).toBe(0);
  });

  it('a reservation whose line is not on its order is an invalid relationship', () => {
    expect(classifyReservation({ ...base, itemFound: false }).classification).toBe(
      'INVALID_RELATIONSHIP',
    );
  });

  it('an unknown status is never auto-corrected', () => {
    expect(classifyReservation({ ...base, orderStatus: 'RETURNED' }).classification).toBe(
      'MANUAL_REVIEW_REQUIRED',
    );
  });
});
