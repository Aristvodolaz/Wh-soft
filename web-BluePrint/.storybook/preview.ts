import type { Decorator, Preview } from '@storybook/react'
import { createElement } from 'react'
// Global tokens and Tailwind: the same stylesheet the app imports (globals.css imports tokens.css).
import '../src/styles/globals.css'

// Theme toggle: the app switches themes with a `.dark` class (tailwind darkMode: "class", tokens.css `.dark`).
const withTheme: Decorator = (Story, context) => {
  const dark = context.globals.theme === 'dark'
  return createElement(
    'div',
    { className: dark ? 'dark' : undefined, 'data-density': context.globals.density },
    createElement(
      'div',
      // Inline style: .storybook and src/stories are outside the Tailwind content globs, so utility classes would not be generated.
      { style: { minHeight: '100vh', padding: '16px', background: 'var(--ds-color-canvas)', color: 'var(--ds-color-text-primary)' } },
      createElement(Story)
    )
  )
}

const preview: Preview = {
  globalTypes: {
    theme: {
      description: 'Theme',
      toolbar: {
        title: 'Theme',
        icon: 'mirror',
        items: [
          { value: 'light', title: 'Light' },
          { value: 'dark', title: 'Dark' },
        ],
        dynamicTitle: true,
      },
    },
    density: {
      description: 'Density',
      toolbar: {
        title: 'Density',
        icon: 'component',
        items: [
          { value: 'comfortable', title: 'Comfortable' },
          { value: 'compact', title: 'Compact' },
          { value: 'handheld', title: 'Handheld' },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { theme: 'light', density: 'comfortable' },
  decorators: [withTheme],
  parameters: {
    layout: 'fullscreen',
  },
}

export default preview
