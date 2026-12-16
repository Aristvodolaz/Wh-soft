# MCP and external tool registry

Updated 2026-12-16 on branch `feature/adaptive-inventory-platform`. "Available" means the tool is loaded in this session. "Authorized" means the service accepted credentials. "Installed" means added to the repository with a pinned version. Only free, project-scoped npm packages were installed, and only after a registry check (licence, version, peer compatibility) and a real build.

## Packages installed in this wave (`web-BluePrint`)

| Package | Exact version | Licence | Why | Verification |
| --- | --- | --- | --- | --- |
| `storybook` | 8.6.19 | MIT | Storybook core (devDependency) | `npm run build-storybook` exit 0 |
| `@storybook/nextjs` | 8.6.19 | MIT | Framework for Next.js 14 | peer deps: `next` ^13.5 to ^15, `react` ^18 accepted; build exit 0 |
| `@storybook/react` | 8.6.19 | MIT | Types and renderer required by the framework (`Meta`, `StoryObj`) | type check exit 0 |
| `@storybook/addon-a11y` | 8.6.19 | MIT | Accessibility panel (axe-core, transitive `axe-core` 4.11.1, MPL-2.0) | peer `storybook` ^8.6.19 satisfied; addon present in the built manager bundle |
| `webpack` | 5.97.1 | MIT | Pinned explicitly. Storybook 8 builds failed with the resolved 5.113.0 (see below) | `build-storybook` exit 0 with 5.97.1 |

Commands run (in `web-BluePrint`):

| Command | Exit code | Result |
| --- | --- | --- |
| `npm install --save-dev --save-exact storybook@8.6.19 @storybook/nextjs@8.6.19 @storybook/react@8.6.19 @storybook/addon-a11y@8.6.19` | 0 | added 423, changed 10 transitive packages (patch or minor bumps of `@babel/*`, `side-channel`, `side-channel-list`), removed 0 |
| `npm build-storybook` with webpack 5.113.0 (resolved by default) | 1 | `Failed to build the preview`: `Module not found: TypeError: Cannot read properties of undefined (reading 'tap')`. Reproduced with a plain story that has no repo imports, so the failure is in the framework and builder, not in the components. |
| `npm install --no-save webpack@5.97.1` then `build-storybook` | 0 | Preview built |
| `npm install --save-dev --save-exact webpack@5.97.1` | 0 | pinned |
| `npm run build-storybook` (final) | 0 | 27 stories indexed; output `web-BluePrint/storybook-static/` |

Storybook 11 was not used. `@storybook/nextjs` 11.0.6 requires `next` ^15 or ^16, and this repo is on Next 14.2.29.

## External tools

| Tool | Purpose | Source / package | Version | Licence | Available | Authorized | Installed | Status | Verification performed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Figma MCP (`plugin:design:figma`) | read design context, variables, components | official Figma plugin | n/a | proprietary service | listed | **no** | no | **BLOCKED** | Not used. Needs `/mcp` authorisation by the owner. Connecting sends design context to an external service, which needs owner approval. |
| Figma skills (`figma:*`) | guidance for Figma work | plugin skills | n/a | n/a | yes | n/a | n/a | BLOCKED (depends on Figma) | Not invoked. |
| Storybook MCP (`@storybook/mcp`, `@storybook/addon-mcp`) | component docs and story tools for agents | Storybook official (GitHub `storybookjs/storybook`) | 11.0.6 on npm | MIT | n/a | n/a | no | **NOT_STARTED** (version mismatch) | Both packages require `storybook` ^11.0.6 (and `@storybook/addon-vitest` for the MCP addon). No 8.x line exists (`npm view @storybook/mcp@8` returned 404). The repo stays on Storybook 8 because of Next 14. Upgrading Next is a separate decision. |
| Storybook (this wave) | component catalogue and docs | Storybook official | 8.6.19 | MIT | yes | n/a | yes | IMPLEMENTED, build VERIFIED | See the packages table above. Runtime checks in a browser were not run. |
| Playwright MCP (`@playwright/mcp`) | browser automation and screenshots | Microsoft `playwright-mcp` (GitHub `microsoft/playwright-mcp`) | 0.0.87 on npm | Apache-2.0 | no | n/a | no | NOT_STARTED | Metadata checked. Not installed: no browser binaries were downloaded, and no visual or axe run was needed to complete the build. |
| `@playwright/test` | browser test runner | Microsoft `playwright` | 1.66.0 on npm | Apache-2.0 | no | n/a | no | NOT_STARTED | Not installed. Required by the visual regression task (DS-P1-09). |
| `@axe-core/playwright` | axe checks in Playwright | Deque (`dequelabs/axe-core-npm`) | 4.14.1 on npm | MPL-2.0 | no | n/a | no | NOT_STARTED | Not installed. Runtime axe on each story is DS-P1-08. The axe-core engine present through the Storybook a11y addon (4.11.1) has not been run against any story. |
| Storybook a11y addon (`@storybook/addon-a11y`) | axe checks in the Storybook panel | Storybook official | 8.6.19 | MIT | yes | n/a | yes | IMPLEMENTED (panel present), runtime axe NOT_STARTED | Verified by build and peer check only. |
| Graphify (`graphify` skill) | knowledge graph of the codebase | local skill `~/.claude/skills/graphify/SKILL.md` | n/a | local | yes (file present) | n/a | n/a | VERIFIED (installed locally) | Skill file exists on this machine. Not run for this task. |
| Design token tooling (`design-system/scripts/build-tokens.mjs`) | validate, generate and check token outputs | this repository, Node built-ins only | n/a | project | yes | n/a | n/a | VERIFIED | `--check` exit 0 ("token outputs up to date (5 files)"); build exit 0, no changes to generated files; `node --test design-system/tests/tokens.test.mjs` exit 0, 11 of 11 pass. Style Dictionary and Terrazzo not adopted (see TOKEN_ARCHITECTURE §7). |
| Context7 (`plugin:context7`) | library documentation lookup | plugin | n/a | n/a | listed | **no** | no | BLOCKED (authorisation) | Not used. |
| UXKIT (`plugin:website-design:uxkin`) | design-system and UX review | plugin | n/a | n/a | listed | **no** | no | BLOCKED (authorisation) | Not used. |
| Lighthouse | performance and accessibility audit | Google Chrome tooling | n/a | Apache-2.0 | no | n/a | no | NOT_STARTED | Not installed. |
| design skills (`design:*`, `design-skills:*`, `ui-design-review:*`) | critique, accessibility review, design-system guidance | plugins | n/a | n/a | yes | n/a | n/a | not run in this wave | Available for later review passes. |
| Android SDK and JDK 17 | compile and unit-test Android | local | n/a | n/a | yes | n/a | n/a | VERIFIED in an earlier wave | Gradle 9.6 wrapper ran in an earlier wave. `ANDROID_HOME` points to `D:\Android\Sdk`, which does not exist here. Not re-run in this wave. |

## Not started

- Visual regression (DS-P1-09): needs Playwright and baselines. Not done.
- Runtime axe on stories (DS-P1-08): the addon is in place but no axe run was executed.
- Figma library (DS-P2-04): BLOCKED until the owner authorises Figma.

## Decisions
- Storybook 8.6.19 is pinned because the repo is on Next 14.2.29 and React 18.3.1. The official `@storybook/nextjs` 8.6.19 peer range covers both.
- `webpack` is pinned to 5.97.1 because 5.113.0 breaks the Storybook 8 preview build. Revisit when Storybook or Next is upgraded.
- `package-lock.json` changed by the install: 10 transitive packages moved by patch or minor versions, none removed.
- The Storybook output directory `web-BluePrint/storybook-static/` is not in `.gitignore`. Add it in a follow-up (`.gitignore` is outside this wave's ownership).
- Connecting Figma would send design context to Figma's service. That needs owner approval. Not done.
- See `COMPONENT_INVENTORY.md` for the component list used to choose stories.
