# ADR-002: Partial shipment allocation and shipped quantity

Status: ACCEPTED (2026-12-16). Depends on: DOMAIN_INVARIANTS.md (approved decisions 1 to 8).

## Context
A shipment must reduce stock once per unit, never ship more than was picked, and never consume another order's reservation. The first partial-shipping version shipped every unshipped unit at once, so a shipment of 40 of 100 picked units could not be expressed.

## Decision
- A ship command has an optional `quantity` (positive integer). Omitted means all unshipped picked units.
- Units are allocated to picks in `(created_at, id)` order. `order_picks.shipped_quantity` is the only shipped state per pick. No shipped column is added to `order_items`.
- The order becomes SHIPPED only when the total shipped reaches the total requested.
- A pick cannot exceed the line's `allocated_quantity` (reservation). This is checked in the command so the caller gets a domain error.
- Migration 025 keeps `SUM(shipped_quantity) = SUM(deducted)` per order for data created before migration 024 (see MIGRATION_POLICY.md).

## Consequences
- Shipped quantity is the sum of pick rows; a line's shipped quantity is derived, not stored.
- Ship order is a prefix over picks, so repeated partial shipments are consistent with one total.
- Migrations 024 and 025 were checked against the derivation; see the verification record in the PR description.
- Reassigning a reservation between orders is out of scope here (decision 1 allows a later, explicit command).
