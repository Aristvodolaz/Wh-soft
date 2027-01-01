/**
 * Who a reader limited to some warehouses sees: people attached to one of them, and people attached to none
 * whose access includes one. `allowed` null: every warehouse.
 */
export function isEmployeeVisible(
  allowed: string[] | null | undefined,
  employee: { readIds: string[] | null; attachedIds: string[] },
): boolean {
  if (!allowed) return true;
  const own = employee.attachedIds.length ? employee.attachedIds : (employee.readIds ?? allowed);
  return own.some((id) => allowed.includes(id));
}
