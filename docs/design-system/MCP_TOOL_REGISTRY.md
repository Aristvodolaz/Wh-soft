# MCP and design tool registry

Status as of 2026-12-17. Each row records what was checked in this repository, not what was planned.
No external account was created and no broad permission was granted. Confidential repository content was not uploaded to any external service.

## Verified and in use

| Tool | Source | Version (from manifest) | Status | Verified capability |
|---|---|---|---|---|
| Storybook | `web-BluePrint/package.json` devDependencies | 8.6.19 (`storybook`, `@storybook/react`, `@storybook/nextjs`) | Installed, project-local | `build-storybook` ran in the design-system workstream (exit 0, output to a scratch directory) |
| Storybook a11y addon | `@storybook/addon-a11y` | 8.6.19 | Installed, project-local | Available in the Storybook panel. No automated axe run has been recorded for this repository |
| Project token pipeline | `design-system/scripts/build-tokens.mjs` | in repository | In use | `--check` exit 0 (7 outputs up to date); `node --test design-system/tests/tokens.test.mjs` 17 pass, 0 fail |
| Tailwind CSS | `web-BluePrint/package.json` | ^3.4.4 | Installed | Used by the web build. The generated Tailwind mapping `tailwind-theme.ts` is not yet wired into `tailwind.config.ts` |
| Lucide icons | `lucide-react` | ^0.400.0 | Installed | Icons on web, per the project design rules |
| Jest | `web-BluePrint/package.json` | 30.x in the project | Installed | 25 suites, 174 tests passed (web) |
| Built-in browser | Claude Browser tools (`mcp__Claude_Browser__*`) | session tool | Available in this session | Used for the Storybook overflow scan and the MICRO journey check. It is not the Playwright MCP server |
| Microsoft Edge headless | local install | version not recorded | Available | Used to render brand PDF and PNG exports (`--print-to-pdf`, screenshots) |
| graphify | local skill (`~/.claude/skills/graphify`) | skill file present | Available as a skill | Not run for this repository in this round |

## Not installed or not authorised

| Tool | Status | Reason |
|---|---|---|
| Figma MCP (official) | Not authorised | The Figma plugin requires OAuth authentication, which must be completed through `/mcp` by the owner. Until then the capability is unavailable. Local SVG and HTML prototypes are used instead |
| Playwright MCP | Not installed | The built-in browser tools cover the same checks for this round. Installing a new MCP server needs separate approval |
| Storybook MCP | Not installed | No verified official package was added. Storybook is used directly |
| Dedicated accessibility scanner (axe CLI, pa11y) | Not installed | Only the Storybook a11y addon is present. A full scan has not been run |
| Style Dictionary | Not used | The project uses its own DTCG build script, which is covered by tests |

## Rules that apply

- Do not upload repository content, credentials or commercial documents to any external tool.
- Install only verified, free, project-scoped tools, and only with approval.
- Record each new tool here with its version, permissions and verified capability before it is used in a workflow.
