import type { StorybookConfig } from '@storybook/nextjs'

const config: StorybookConfig = {
  // New catalogue stories live next to the components (src/shared/ui/stories) because Tailwind scans src/shared but not src/stories.
  stories: ['../src/stories/**/*.stories.@(ts|tsx)', '../src/shared/ui/stories/**/*.stories.@(ts|tsx)'],
  addons: ['@storybook/addon-a11y'],
  framework: {
    name: '@storybook/nextjs',
    options: {},
  },
  staticDirs: ['../public'],
}

export default config
