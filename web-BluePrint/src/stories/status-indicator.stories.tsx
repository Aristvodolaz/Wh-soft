import type { Meta, StoryObj } from '@storybook/react'
import { StatusIndicator } from '@/shared/ui/status-indicator'

const meta = {
  title: 'Shared/StatusIndicator',
  component: StatusIndicator,
  args: { tone: 'success', children: 'Received' },
  argTypes: { tone: { control: 'select', options: ['success', 'warning', 'danger', 'info', 'neutral'] } },
} satisfies Meta<typeof StatusIndicator>

export default meta
type Story = StoryObj<typeof meta>

export const Success: Story = {}
export const Warning: Story = { args: { tone: 'warning', children: 'Expires in 7 days' } }
export const Danger: Story = { args: { tone: 'danger', children: 'Stock discrepancy' } }
export const Info: Story = { args: { tone: 'info', children: 'Cycle count scheduled' } }
export const Neutral: Story = { args: { tone: 'neutral', children: 'Not started' } }

export const AllTones: Story = {
  render: () => (
    <ul className="flex flex-col gap-2">
      <li><StatusIndicator tone="success">Received</StatusIndicator></li>
      <li><StatusIndicator tone="warning">Expires in 7 days</StatusIndicator></li>
      <li><StatusIndicator tone="danger">Stock discrepancy</StatusIndicator></li>
      <li><StatusIndicator tone="info">Cycle count scheduled</StatusIndicator></li>
      <li><StatusIndicator tone="neutral">Not started</StatusIndicator></li>
    </ul>
  ),
}
