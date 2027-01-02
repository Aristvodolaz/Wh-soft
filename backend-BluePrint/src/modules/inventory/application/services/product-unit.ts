import { EntityManager } from 'typeorm';
import { AppException } from '../../../../shared/exceptions/app.exception';

/**
 * Owner's rule of 2027-01-01: the unit cannot change while the product is in stock, or «10 pieces» become «10 boxes».
 * Call it in the transaction that writes the units. Only the products whose unit changes are locked: a lock on all
 * would stop new order lines for them. Stock first, then products, as every stock operation does; a receipt in
 * progress is waited for.
 */
export async function lockUnitChange(
  m: EntityManager,
  tenantId: string,
  units: Array<{ sku: string; unit?: string }>,
): Promise<void> {
  const changed = `FROM products p JOIN jsonb_to_recordset($2::jsonb) AS d(sku text, unit text) ON d.sku = p.sku`;
  const where = `WHERE p.tenant_id = $1 AND p.unit::text <> d.unit`;
  const stock = `${changed} JOIN inventory_items i ON i.product_id = p.id AND i.tenant_id = p.tenant_id ${where}`;
  const params = [tenantId, JSON.stringify(units)];
  await m.query(`SELECT 1 ${stock} ORDER BY i.id FOR SHARE OF i`, params);
  await m.query(`SELECT 1 ${changed} ${where} ORDER BY p.sku FOR UPDATE OF p`, params);
  const [held] = await m.query(
    `SELECT p.sku ${stock} AND i.quantity > 0 ORDER BY p.sku LIMIT 1`,
    params,
  );
  if (held)
    throw AppException.conflict(
      `The unit of "${held.sku}" cannot change while the product is in stock`,
    );
}
