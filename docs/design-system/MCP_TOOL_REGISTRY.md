# MCP and external tool registry

Verified on 2026-12-16 from the session's tool list. "Available" means the tools are loaded in this session. "Authorized" means the server accepted credentials. Nothing below was installed in this wave: no new MCP server or package was added to the repository.

| Tool | Purpose | Source / package | Available | Authorized | Used in this wave | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Figma (`plugin:design:figma`) | read design context, variables, components | official Figma plugin | yes (listed) | **no** (needs `/mcp` authorisation) | no | Figma library **not** created. Repo-based design system completed, as the mission allows. |
| Figma skills (`figma:*`) | guidance for Figma work | plugin skills | yes | n/a | no | Usable once Figma is authorised. |
| Storybook MCP | component docs and story tools | Storybook official | no | n/a | no | Storybook not installed in `web-BluePrint`. See BLOCKERS. |
| Playwright MCP | browser automation and screenshots | Microsoft `playwright-mcp` | no | n/a | no | Not installed. The built-in browser was used instead (below). |
| Built-in browser (`mcp__Claude_Browser__*`) | open and screenshot local HTML | Claude desktop app | yes | n/a | yes | Used to verify the concept board. Files outside the project render as static snapshots. |
| Context7 (`plugin:context7`) | library documentation lookup | plugin | yes (listed) | **no** | no | Needs `/mcp` authorisation. |
| UXKIT (`plugin:website-design:uxkin`) | design-system and UX review | plugin | yes (listed) | **no** | no | Needs `/mcp` authorisation. |
| design skills (`design:*`, `design-skills:*`, `ui-design-review:*`) | critique, accessibility review, design-system guidance | plugins | yes | n/a | no | Available for future review passes. |
| `frontend-design`, `ui-ux-pro-max`, `impeccable`, `brand` skills | design guidance | skill packages | yes | n/a | no | Not invoked in this wave. |
| axe-core, Lighthouse, Style Dictionary, Terrazzo | accessibility and token tooling | npm / CLI | not installed | n/a | no | Contrast is computed by `tokens-lib.mjs` (WCAG 2.x formula). Style Dictionary not adopted (see TOKEN_ARCHITECTURE §7). |
| Android SDK and JDK 17 | compile and unit-test Android | local: SDK under `%LOCALAPPDATA%\Android\Sdk`, JDK via `JAVA_HOME` (Corretto 17) | yes | n/a | yes | Gradle 9.6 wrapper ran successfully. `ANDROID_HOME` points to `D:\Android\Sdk`, which does not exist here, so do not rely on that variable. |

## Decisions
- No new npm packages were added to `web-BluePrint` or `landing-BluePrint` in this wave.
- Token generation uses Node's built-in modules only.
- Connecting Figma would send design context to Figma's service. That needs owner approval because it is an external service with account data. Not done.
