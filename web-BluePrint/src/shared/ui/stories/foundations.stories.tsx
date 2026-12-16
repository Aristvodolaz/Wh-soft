import type { Meta, StoryObj } from '@storybook/react'
import { AlertTriangle, ArrowRightLeft, Boxes, CheckCircle2, ClipboardList, Package, ScanLine, Search, Truck, Warehouse, XCircle } from 'lucide-react'
import { themes, tokens } from '@/shared/design-tokens/tokens'

// Every swatch reads a CSS variable, so the Theme and Density toolbar globals change what is shown.
const meta = { title: 'Foundations/Overview', parameters: { layout: 'fullscreen' } } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

const cssVar = (path: string) => `--ds-${path.split('.').map((s) => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()).join('-')}`
const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="mb-10">
    <h2 className="mb-3 text-lg font-semibold text-[color:var(--ds-color-text-primary)]">{title}</h2>
    {children}
  </section>
)

export const Brand: Story = {
  render: () => (
    <Section title="INVENTUM brand foundations">
      <div className="max-w-xl space-y-3 rounded-[var(--ds-radius-card)] border border-[color:var(--ds-color-border-default)] bg-[var(--ds-color-surface-default)] p-6">
        <p className="text-3xl font-bold tracking-tight text-[color:var(--ds-color-text-primary)]">INVENTUM</p>
        <p className="text-sm text-[color:var(--ds-color-text-secondary)]">Adaptive operations for warehouses. Direction C is the approved working direction; the logo files are owned by the brand workstream (design-system/brand).</p>
        <ul className="list-disc pl-5 text-sm text-[color:var(--ds-color-text-secondary)]">
          <li>Calm, high-contrast surfaces that stay readable in a dim aisle.</li>
          <li>Status is always text plus an icon, never colour alone.</li>
          <li>One token source feeds Web and Android.</li>
        </ul>
      </div>
    </Section>
  ),
}

const SCALES = ['primary', 'neutral', 'success', 'warning', 'danger', 'info'] as const
export const Colours: Story = {
  render: () => (
    <>
      {SCALES.map((scale) => (
        <Section key={scale} title={`Primitive: ${scale}`}>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-6 lg:grid-cols-11">
            {Object.entries(tokens.color[scale]).map(([step, hex]) => (
              <div key={step} className="overflow-hidden rounded-md border border-[color:var(--ds-color-border-default)] text-xs">
                <div className="h-10" style={{ background: hex }} />
                <div className="bg-[var(--ds-color-surface-default)] p-1.5 text-[color:var(--ds-color-text-secondary)]">{step}<br />{hex}</div>
              </div>
            ))}
          </div>
        </Section>
      ))}
    </>
  ),
}

const SEMANTIC_GROUPS = ['surface', 'text', 'border', 'action', 'status'] as const
export const Themes: Story = {
  name: 'Themes (light and dark)',
  render: () => (
    <div className="grid gap-4 lg:grid-cols-2">
      {(['light', 'dark'] as const).map((name) => (
        <div key={name} className={name === 'dark' ? 'dark' : undefined}>
          <div className="rounded-[var(--ds-radius-card)] border border-[color:var(--ds-color-border-default)] bg-[var(--ds-color-canvas)] p-4">
            <h3 className="mb-3 text-base font-semibold capitalize text-[color:var(--ds-color-text-primary)]">{name} theme</h3>
            {SEMANTIC_GROUPS.map((group) => (
              <div key={group} className="mb-3">
                <p className="mb-1 text-xs font-medium uppercase tracking-wide text-[color:var(--ds-color-text-muted)]">{group}</p>
                <div className="flex flex-wrap gap-2">
                  {Object.keys(themes[name]).filter((p) => p.startsWith(`color.${group}.`) && !p.includes('Hover') && !p.includes('Pressed')).map((p) => (
                    <div key={p} className="w-32 overflow-hidden rounded border border-[color:var(--ds-color-border-default)] text-[11px]">
                      <div className="h-8" style={{ background: `var(${cssVar(p)})` }} />
                      <div className="truncate bg-[var(--ds-color-surface-default)] px-1 py-0.5 text-[color:var(--ds-color-text-secondary)]" title={p}>{p.replace('color.', '')}</div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  ),
}

const TYPE_ROLES = ['display', 'heading1', 'heading2', 'heading3', 'heading4', 'title', 'bodyLarge', 'bodyMedium', 'bodySmall', 'label', 'caption', 'overline', 'numericDisplay', 'mono'] as const
export const Typography: Story = {
  render: () => (
    <Section title="Typography roles">
      <div className="space-y-3">
        {TYPE_ROLES.map((role) => {
          const t = tokens.typography[role]
          return (
            <div key={role} className="flex flex-col gap-1 border-b border-[color:var(--ds-color-border-default)] pb-2 sm:flex-row sm:items-baseline sm:gap-6">
              <code className="w-36 shrink-0 text-xs text-[color:var(--ds-color-text-muted)]">{role} {t.fontSize}/{t.lineHeight}</code>
              <span className="text-[color:var(--ds-color-text-primary)]" style={{ fontFamily: t.fontFamily, fontWeight: t.fontWeight, fontSize: t.fontSize, lineHeight: t.lineHeight, letterSpacing: t.letterSpacing }}>
                Приёмка товара 0123456789
              </span>
            </div>
          )
        })}
      </div>
    </Section>
  ),
}

export const SpacingRadiusElevation: Story = {
  name: 'Spacing, radius, elevation',
  render: () => (
    <>
      <Section title="Spacing">
        <div className="space-y-1">
          {Object.entries(tokens.space).map(([k, v]) => (
            <div key={k} className="flex items-center gap-3 text-xs text-[color:var(--ds-color-text-secondary)]">
              <span className="w-16">space.{k}</span>
              <div className="h-3 bg-[var(--ds-color-action-primary-background)]" style={{ width: v }} />
              <span>{v}</span>
            </div>
          ))}
        </div>
      </Section>
      <Section title="Radius">
        <div className="flex flex-wrap gap-3">
          {Object.entries(tokens.radius).filter(([k]) => ['none', 'sm', 'md', 'lg', 'xl', '2xl'].includes(k)).map(([k, v]) => (
            <div key={k} className="flex h-16 w-24 items-center justify-center border border-[color:var(--ds-color-border-strong)] bg-[var(--ds-color-surface-default)] text-xs text-[color:var(--ds-color-text-secondary)]" style={{ borderRadius: v as string }}>{k} {v as string}</div>
          ))}
        </div>
      </Section>
      <Section title="Elevation">
        <div className="flex flex-wrap gap-4">
          {Object.entries(tokens.elevation).filter(([k]) => ['xs', 'sm', 'md', 'lg', 'xl'].includes(k)).map(([k, v]) => (
            <div key={k} className="flex h-16 w-24 items-center justify-center rounded-md bg-[var(--ds-color-surface-elevated)] text-xs text-[color:var(--ds-color-text-secondary)]" style={{ boxShadow: v as string }}>{k}</div>
          ))}
        </div>
      </Section>
      <Section title="Breakpoints">
        <p className="text-sm text-[color:var(--ds-color-text-secondary)]">{Object.entries(tokens.breakpoint).map(([k, v]) => `${k}: ${v}`).join('   ')}</p>
      </Section>
    </>
  ),
}

const ICONS = { Warehouse, Package, Boxes, ScanLine, Truck, ClipboardList, ArrowRightLeft, Search, CheckCircle2, AlertTriangle, XCircle }
export const Icons: Story = {
  render: () => (
    <Section title="Icons (Lucide only)">
      <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6">
        {Object.entries(ICONS).map(([name, Icon]) => (
          <div key={name} className="flex flex-col items-center gap-2 rounded-md border border-[color:var(--ds-color-border-default)] bg-[var(--ds-color-surface-default)] p-3 text-xs text-[color:var(--ds-color-text-secondary)]">
            <Icon aria-hidden="true" className="h-6 w-6 text-[color:var(--ds-color-text-primary)]" />
            {name}
          </div>
        ))}
      </div>
    </Section>
  ),
}
