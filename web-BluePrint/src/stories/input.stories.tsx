import type { Meta, StoryObj } from '@storybook/react'
import { Search } from 'lucide-react'
import { Input } from '@/shared/ui/input'

const meta = {
  title: 'Shared/Input',
  component: Input,
  args: { label: 'SKU', placeholder: 'Enter SKU' },
} satisfies Meta<typeof Input>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}
export const WithHelperText: Story = { args: { helperText: 'Scan or type the product code' } }
export const WithError: Story = { args: { label: 'Quantity', defaultValue: '-4', error: 'Quantity cannot be negative' } }
export const Required: Story = { args: { label: 'Lot number', required: true } }
export const WithLeftIcon: Story = { args: { label: 'Search', placeholder: 'Search products', leftIcon: <Search className="h-4 w-4" aria-hidden="true" /> } }
export const Disabled: Story = { args: { label: 'Location', defaultValue: 'A-01-03', disabled: true } }
