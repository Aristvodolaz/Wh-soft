import type { Meta, StoryObj } from '@storybook/react'
import { useState } from 'react'
import { Boxes, ClipboardList, Package, Plus, Settings, Trash2, Warehouse } from 'lucide-react'
import { Badge, Button, Card, CardContent, CardHeader, ConfirmDialog, DataTable, EmptyState, ErrorState, IconButton, Input, InventoryOperationForm, Navigation, ProductCard, ProductListItem, QuantityInput, QueryError, SearchInput, Select, Skeleton, Spinner, StatusIndicator, StockLevel, type ProductSummary } from '@/shared/ui'

const meta = { title: 'Components/Catalogue' } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

const Row = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="mb-8">
    <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-[color:var(--ds-color-text-muted)]">{title}</h2>
    <div className="flex flex-wrap items-start gap-3">{children}</div>
  </section>
)

export const Buttons: Story = {
  render: () => (
    <>
      <Row title="Variants">
        {(['primary', 'secondary', 'ghost', 'danger', 'success', 'warning'] as const).map((v) => <Button key={v} variant={v}>{v}</Button>)}
      </Row>
      <Row title="States">
        <Button loading>Saving</Button>
        <Button disabled>Disabled</Button>
        <Button size="xl">Handheld size</Button>
      </Row>
      <Row title="Icon buttons (label is required)">
        <IconButton label="Add product" icon={<Plus className="h-4 w-4" />} variant="primary" />
        <IconButton label="Settings" icon={<Settings className="h-4 w-4" />} variant="secondary" />
        <IconButton label="Delete" icon={<Trash2 className="h-4 w-4" />} variant="danger" />
        <IconButton label="Loading" icon={<Plus className="h-4 w-4" />} loading />
        <IconButton label="Disabled" icon={<Plus className="h-4 w-4" />} disabled />
        <IconButton label="Touch target" icon={<Plus className="h-5 w-5" />} size="lg" variant="secondary" />
      </Row>
    </>
  ),
}

function FormsDemo() {
  const [qty, setQty] = useState<number | null>(3)
    return (
      <div className="grid max-w-3xl gap-6 sm:grid-cols-2">
        <Input label="SKU" placeholder="Scan or type" helperText="Barcode or article" />
        <Input label="Quantity" defaultValue="-4" error="Quantity cannot be negative" />
        <Input label="Locked" defaultValue="A-01" disabled />
        <Select label="Location" placeholder="Choose" defaultValue=""><option value="a">A-01</option><option value="b">B-02</option></Select>
        <Select label="Location" error="Required" defaultValue=""><option value="">None</option></Select>
        <SearchInput onChange={() => {}} placeholder="Search products" />
        <SearchInput onChange={() => {}} placeholder="Search disabled" disabled />
        <QuantityInput label="Quantity" value={qty} onChange={setQty} min={0} max={10} unit="pcs" />
        <QuantityInput label="Quantity (error)" value={null} onChange={() => {}} error="Enter a number" />
        <QuantityInput label="Quantity (touch)" value={2} onChange={() => {}} size="lg" />
        <QuantityInput label="Quantity (disabled)" value={2} onChange={() => {}} disabled />
      </div>
    )
}

export const Forms: Story = { render: () => <FormsDemo /> }

export const Feedback: Story = {
  render: () => (
    <>
      <Row title="Status (text and icon)">
        <StatusIndicator tone="success">Received</StatusIndicator>
        <StatusIndicator tone="warning">Low stock</StatusIndicator>
        <StatusIndicator tone="danger">Failed</StatusIndicator>
        <StatusIndicator tone="info">In transit</StatusIndicator>
        <StatusIndicator tone="neutral">Draft</StatusIndicator>
      </Row>
      <Row title="Badges">
        {(['active', 'pending', 'in-progress', 'completed', 'cancelled', 'draft', 'failed', 'shipped'] as const).map((v) => <Badge key={v} variant={v}>{v}</Badge>)}
      </Row>
      <Row title="Loading"><Spinner /><Skeleton className="h-4 w-48" /><Skeleton className="h-10 w-32" /></Row>
      <div className="grid gap-4 md:grid-cols-2">
        <Card><EmptyState title="No products" description="Receive goods to see them here." action={<Button size="sm">Receive</Button>} /></Card>
        <Card><ErrorState description="The server did not answer." action={<Button size="sm" variant="secondary">Retry</Button>} /></Card>
        <Card><QueryError query={{ error: new Error('network'), refetch: () => undefined }} /></Card>
      </div>
    </>
  ),
}

function ConfirmDemo() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="danger" onClick={() => setOpen(true)}>Cancel order</Button>
      <ConfirmDialog open={open} onClose={() => setOpen(false)} onConfirm={() => undefined} title="Cancel OUT-1?" confirmLabel="Cancel order" danger>
        A cancelled order cannot go back to work.
      </ConfirmDialog>
    </>
  )
}
export const Confirmation: Story = { render: () => <ConfirmDemo /> }

export const NavigationBar: Story = {
  name: 'Navigation',
  render: () => {
    const items = [
      { href: '/warehouse', label: 'Warehouse', icon: <Warehouse className="h-4 w-4" /> },
      { href: '/products', label: 'Products', icon: <Package className="h-4 w-4" />, badge: 3 },
      { href: '/tasks', label: 'Tasks', icon: <ClipboardList className="h-4 w-4" /> },
      { href: '/stock', label: 'Stock', icon: <Boxes className="h-4 w-4" /> },
    ]
    return (
      <div className="space-y-6">
        <Navigation aria-label="Main (responsive)" items={items} activeHref="/products" />
        <Navigation aria-label="Sidebar" items={items} activeHref="/tasks" orientation="vertical" className="w-64" />
      </div>
    )
  },
}

type Item = { id: string; name: string; sku: string; qty: number }
const empty: Item[] = []
const rows: Item[] = [
  { id: '1', name: 'Milk 3.2%', sku: 'SKU-1', qty: 24 },
  { id: '2', name: 'Kefir 1%', sku: 'SKU-2', qty: 0 },
]
export const DataDisplay: Story = {
  render: () => {
    const columns = [{ key: 'name', header: 'Name', sortable: true }, { key: 'sku', header: 'SKU' }, { key: 'qty', header: 'Qty', className: 'tabular-nums text-right' }]
    return (
      <div className="space-y-6">
        <Card><CardHeader>Table</CardHeader><CardContent className="p-0"><DataTable columns={columns} data={rows} keyExtractor={(r) => r.id} sortKey="name" sortDir="asc" caption="Products" /></CardContent></Card>
        <Card><CardContent><DataTable columns={columns} data={empty} keyExtractor={(r) => r.id} loading /></CardContent></Card>
        <Card><CardContent><DataTable columns={columns} data={empty} keyExtractor={(r) => r.id} /></CardContent></Card>
        <Card><CardContent><DataTable columns={columns} data={empty} keyExtractor={(r) => r.id} error="Could not load products" errorAction={<Button size="sm" variant="secondary">Retry</Button>} /></CardContent></Card>
      </div>
    )
  },
}

const PRODUCTS: ProductSummary[] = [
  { id: 'p1', name: 'Milk 3.2%', sku: 'SKU-1', quantity: 24, unit: 'pcs', threshold: 5, location: 'A-01' },
  { id: 'p2', name: 'Kefir 1%', sku: 'SKU-2', quantity: 4, unit: 'pcs', threshold: 5, location: 'A-02' },
  { id: 'p3', name: 'Cream 20%', sku: 'SKU-3', quantity: 0, unit: 'pcs', threshold: 5, location: 'B-01' },
]
export const InventoryComponents: Story = {
  render: () => (
    <>
      <Row title="Stock level">
        <StockLevel quantity={24} unit="pcs" threshold={5} capacity={40} />
        <StockLevel quantity={4} unit="pcs" threshold={5} capacity={40} />
        <StockLevel quantity={0} unit="pcs" threshold={5} />
      </Row>
      <section className="mb-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {PRODUCTS.map((p) => <ProductCard key={p.id} product={p} onSelect={() => {}} />)}
        <ProductCard loading />
      </section>
      <Card className="max-w-xl">{PRODUCTS.map((p) => <ProductListItem key={p.id} product={p} onSelect={() => {}} selected={p.id === 'p2'} />)}</Card>
    </>
  ),
}

function WorkflowDemo() {
    const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle')
    return (
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>{PRODUCTS.map((p) => <ProductListItem key={p.id} product={p} />)}</Card>
        <InventoryOperationForm
          title="Receiving"
          submitLabel="Receive"
          product={PRODUCTS[0]}
          locations={[{ value: 'A-01', label: 'A-01' }, { value: 'A-02', label: 'A-02' }]}
          loading={state === 'loading'}
          error={state === 'error' ? 'The stock changed. Reload and try again.' : undefined}
          onSubmit={() => { setState('loading'); setTimeout(() => setState('error'), 800) }}
        />
      </div>
    )
}

export const ProductWorkflow: Story = { name: 'Product workflow: receive goods', render: () => <WorkflowDemo /> }
