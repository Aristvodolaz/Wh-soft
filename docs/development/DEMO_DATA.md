# Demonstration data

Source: `backend-BluePrint/src/infrastructure/database/seeds/seed.ts` and `seed-demo-data.ts`. Database: `inventum_demo`. Seeded with `dev.ps1 seed`; re-running leaves all row counts unchanged (verified).

## What exists now (counted on 2026-12-16)
| Item | Count | Notes |
|---|---|---|
| Tenants | 2 | `blueprint-log` holds all demo operations. `wms-demo` holds only the super-admin account, with no operational data. |
| Users | 8 | SUPER_ADMIN 1, WAREHOUSE_ADMIN 1, MANAGER 1, WORKER 4, ANALYST 1 |
| Warehouses | 2 | Second warehouse is the seed's "PLS-001" |
| Zones / cells | 5 / 47 | |
| Products | 12 | Synthetic SKUs (ELEC-, FOOD-, CLOTH-, TOOL-, OFFICE-, CHEM-) |
| Inventory items | 12 | 1 at zero, 2 at or below minimum stock |
| Orders | 17 | DRAFT 2, CONFIRMED 6, IN_PICKING 2, PICKED 1, IN_PACKING 1, PACKED 1, SHIPPED 1, DELIVERED 2, CANCELLED 1 |
| Tasks | 28 | PICK, PACK, RECEIVE, PUT_AWAY, TRANSFER, COUNT, INSPECT, REPLENISH in several states |
| Inventory movements | 6 | INBOUND 3, OUTBOUND 1, TRANSFER 1, ADJUSTMENT 1 |

## Requested scenarios versus what exists
Adaptive MICRO, BUSINESS and WMS profiles are not implemented in the code. The rows below describe the existing seed's coverage only.

| Requirement | Status |
|---|---|
| MICRO: 30 products | Not met: 12 |
| MICRO: opening balances | Met: 12 inventory items |
| MICRO: receiving history | Partly: 3 INBOUND movements and completed RECEIVE tasks |
| MICRO: issue history | Partly: 1 OUTBOUND movement and shipped or delivered orders |
| MICRO: low-stock items | Met: 2 |
| MICRO: out-of-stock items | Met: 1 |
| MICRO: one organisation, one owner, one storage location | Not met: the data uses two warehouses and several users |
| BUSINESS: multiple users, multiple locations | Met for users (8) and warehouses (2) |
| BUSINESS: 300 products | Not met: 12 |
| BUSINESS: movements, discrepancies | Partly: 6 movements, 1 ADJUSTMENT, 1 completed COUNT task |
| WMS: warehouse, zones, cells, products, orders, tasks, picking, shipment history | Met (orders, tasks, cells, shipments) |
| WMS: reservations | Not verified by counting; not checked in this pass |

## Login for demonstration (synthetic)
- Organisation slug: `blueprint-log`, admin e-mail `dmytro.admin@blueprint.com`. The seed header in `seed.ts` gives the password for this and the other demo accounts.
- The super admin (`admin@wms-demo.com`, slug `wms-demo`) shows empty screens because it sees the empty tenant. Use the `blueprint-log` account for screenshots.
- Every value is synthetic and exists only in the local demo database. Do not reuse them anywhere else.

## Gaps to close before the MICRO, BUSINESS and WMS profiles can be shown
1. A profile switch or separate seeds per scenario, with the product counts above (30, 300).
2. Reservations and picking details for the WMS scenario.
3. A single-warehouse MICRO dataset.
