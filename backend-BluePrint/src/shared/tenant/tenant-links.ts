/**
 * Queries that count rows a composite foreign key would reject.
 * The migration stops when any count is above zero. It does not delete those rows.
 */
export const TENANT_LINK_CHECKS: { name: string; sql: string }[] = [
  {
    name: 'zones.warehouse',
    sql: `SELECT count(*)::int AS n FROM zones z
      LEFT JOIN warehouses w ON w.id = z.warehouse_id AND w.tenant_id = z.tenant_id
      WHERE w.id IS NULL`,
  },
  {
    name: 'cells.warehouse',
    sql: `SELECT count(*)::int AS n FROM cells c
      LEFT JOIN warehouses w ON w.id = c.warehouse_id AND w.tenant_id = c.tenant_id
      WHERE w.id IS NULL`,
  },
  {
    name: 'cells.zone',
    sql: `SELECT count(*)::int AS n FROM cells c
      LEFT JOIN zones z ON z.id = c.zone_id AND z.tenant_id = c.tenant_id AND z.warehouse_id = c.warehouse_id
      WHERE z.id IS NULL`,
  },
  {
    name: 'inventory_items.warehouse',
    sql: `SELECT count(*)::int AS n FROM inventory_items i
      LEFT JOIN warehouses w ON w.id = i.warehouse_id AND w.tenant_id = i.tenant_id
      WHERE w.id IS NULL`,
  },
  {
    name: 'inventory_items.product',
    sql: `SELECT count(*)::int AS n FROM inventory_items i
      LEFT JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
      WHERE p.id IS NULL`,
  },
  {
    name: 'inventory_items.cell',
    sql: `SELECT count(*)::int AS n FROM inventory_items i
      LEFT JOIN cells c ON c.id = i.cell_id AND c.tenant_id = i.tenant_id AND c.warehouse_id = i.warehouse_id
      WHERE i.cell_id IS NOT NULL AND c.id IS NULL`,
  },
  {
    name: 'orders.warehouse',
    sql: `SELECT count(*)::int AS n FROM orders o
      LEFT JOIN warehouses w ON w.id = o.warehouse_id AND w.tenant_id = o.tenant_id
      WHERE w.id IS NULL`,
  },
  {
    name: 'order_items.order',
    sql: `SELECT count(*)::int AS n FROM order_items i
      LEFT JOIN orders o ON o.id = i.order_id AND o.tenant_id = i.tenant_id
      WHERE o.id IS NULL`,
  },
  {
    name: 'order_items.product',
    sql: `SELECT count(*)::int AS n FROM order_items i
      LEFT JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
      WHERE p.id IS NULL`,
  },
  {
    name: 'tasks.warehouse',
    sql: `SELECT count(*)::int AS n FROM tasks t
      LEFT JOIN warehouses w ON w.id = t.warehouse_id AND w.tenant_id = t.tenant_id
      WHERE w.id IS NULL`,
  },
  {
    name: 'tasks.assignee',
    sql: `SELECT count(*)::int AS n FROM tasks t
      LEFT JOIN users u ON u.id = t.assigned_to AND u.tenant_id = t.tenant_id
      WHERE t.assigned_to IS NOT NULL AND u.id IS NULL`,
  },
  {
    name: 'tasks.order',
    sql: `SELECT count(*)::int AS n FROM tasks t
      LEFT JOIN orders o ON o.id = t.order_id AND o.tenant_id = t.tenant_id
      WHERE t.order_id IS NOT NULL AND o.id IS NULL`,
  },
  {
    name: 'tasks.product',
    sql: `SELECT count(*)::int AS n FROM tasks t
      LEFT JOIN products p ON p.id = t.product_id AND p.tenant_id = t.tenant_id
      WHERE t.product_id IS NOT NULL AND p.id IS NULL`,
  },
  {
    name: 'tasks.from_cell',
    sql: `SELECT count(*)::int AS n FROM tasks t
      LEFT JOIN cells c ON c.id = t.from_cell_id AND c.tenant_id = t.tenant_id AND c.warehouse_id = t.warehouse_id
      WHERE t.from_cell_id IS NOT NULL AND c.id IS NULL`,
  },
  {
    name: 'tasks.to_cell',
    sql: `SELECT count(*)::int AS n FROM tasks t
      LEFT JOIN cells c ON c.id = t.to_cell_id AND c.tenant_id = t.tenant_id AND c.warehouse_id = t.warehouse_id
      WHERE t.to_cell_id IS NOT NULL AND c.id IS NULL`,
  },
];

export const TENANT_PARENT_UNIQUES = [
  'ALTER TABLE warehouses ADD CONSTRAINT uq_warehouses_tenant_id UNIQUE (tenant_id, id)',
  'ALTER TABLE zones ADD CONSTRAINT uq_zones_tenant_id UNIQUE (tenant_id, id)',
  'ALTER TABLE cells ADD CONSTRAINT uq_cells_tenant_id UNIQUE (tenant_id, id)',
  'ALTER TABLE products ADD CONSTRAINT uq_products_tenant_id UNIQUE (tenant_id, id)',
  'ALTER TABLE orders ADD CONSTRAINT uq_orders_tenant_id UNIQUE (tenant_id, id)',
  'ALTER TABLE inventory_items ADD CONSTRAINT uq_inventory_items_tenant_id UNIQUE (tenant_id, id)',
  'ALTER TABLE users ADD CONSTRAINT uq_users_tenant_id UNIQUE (tenant_id, id)',
];

export const TENANT_COMPOSITE_FKS = [
  'ALTER TABLE zones ADD CONSTRAINT fk_zones_warehouse_tenant FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id)',
  'ALTER TABLE cells ADD CONSTRAINT fk_cells_warehouse_tenant FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id)',
  'ALTER TABLE cells ADD CONSTRAINT fk_cells_zone_tenant FOREIGN KEY (tenant_id, zone_id) REFERENCES zones (tenant_id, id)',
  'ALTER TABLE inventory_items ADD CONSTRAINT fk_inventory_items_warehouse_tenant FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id)',
  'ALTER TABLE inventory_items ADD CONSTRAINT fk_inventory_items_product_tenant FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)',
  'ALTER TABLE inventory_items ADD CONSTRAINT fk_inventory_items_cell_tenant FOREIGN KEY (tenant_id, cell_id) REFERENCES cells (tenant_id, id)',
  'ALTER TABLE orders ADD CONSTRAINT fk_orders_warehouse_tenant FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id)',
  'ALTER TABLE order_items ADD CONSTRAINT fk_order_items_order_tenant FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id)',
  'ALTER TABLE order_items ADD CONSTRAINT fk_order_items_product_tenant FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)',
  'ALTER TABLE tasks ADD CONSTRAINT fk_tasks_warehouse_tenant FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id)',
  'ALTER TABLE tasks ADD CONSTRAINT fk_tasks_assignee_tenant FOREIGN KEY (tenant_id, assigned_to) REFERENCES users (tenant_id, id)',
  'ALTER TABLE tasks ADD CONSTRAINT fk_tasks_order_tenant FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id)',
  'ALTER TABLE tasks ADD CONSTRAINT fk_tasks_product_tenant FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)',
  'ALTER TABLE tasks ADD CONSTRAINT fk_tasks_from_cell_tenant FOREIGN KEY (tenant_id, from_cell_id) REFERENCES cells (tenant_id, id)',
  'ALTER TABLE tasks ADD CONSTRAINT fk_tasks_to_cell_tenant FOREIGN KEY (tenant_id, to_cell_id) REFERENCES cells (tenant_id, id)',
];
