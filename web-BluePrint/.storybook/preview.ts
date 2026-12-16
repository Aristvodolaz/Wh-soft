import type { Decorator, Preview } from '@storybook/react'
import { createElement } from 'react'
// Global tokens and Tailwind: the same stylesheet the app imports (globals.css imports tokens.css).
import '../src/styles/globals.css'

// Theme toggle: the app switches themes with a `.dark` class (tailwind darkMode: "class", tokens.css `.dark`).
const withTheme: Decorator = (Story, context) => {
  const dark = context.globals.theme === 'dark'
  return createElement(
    'div',
    { className: dark ? 'dark' : undefined },
    createElement(
      'div',
      { className: 'min-h-screen bg-neutral-50 p-6 text-neutral-900 dark:bg-neutral-900 dark:text-neutral-100' },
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
  },
  initialGlobals: { theme: 'light' },
  decorators: [withTheme],
  parameters: {
    layout: 'fullscreen',
  },
}

export default preview
