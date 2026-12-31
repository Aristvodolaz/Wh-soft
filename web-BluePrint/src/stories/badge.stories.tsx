import type { Meta, StoryObj } from '@storybook/react'
import { Badge } from '@/shared/ui/badge'

const meta = {
  title: 'Shared/Badge',
  component: Badge,
  args: { variant: 'active', children: 'Active' },
  argTypes: {
    variant: {
      control: 'select',
      options: ['active', 'pending', 'in-progress', 'completed', 'cancelled', 'draft', 'failed', 'shipped', 'default'],
    },
  },
} satisfies Meta<typeof Badge>

export default meta
type Story = StoryObj<typeof meta>

export const Active: Story = {}
export const Pending: Story = { args: { variant: 'pending', children: 'Pending' } }
export const Failed: Story = { args: { variant: 'failed', children: 'Failed' } }
export const NoDot: Story = { args: { dot: false, children: 'No dot' } }

export const AllVariants: Story = {
  render: () => (
    <div className="flex flex-wrap gap-2">
      <Badge variant="active">Active</Badge>
      <Badge variant="pending">Pending</Badge>
      <Badge variant="in-progress">In progress</Badge>
      <Badge variant="completed">Completed</Badge>
      <Badge variant="cancelled">Cancelled</Badge>
      <Badge variant="draft">Draft</Badge>
      <Badge variant="failed">Failed</Badge>
      <Badge variant="shipped">Shipped</Badge>
      <Badge variant="default">Default</Badge>
    </div>
  ),
}
