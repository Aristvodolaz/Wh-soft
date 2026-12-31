# Web test notes (P0-09)

Scope: `web-BluePrint` unit tests, type check, lint and production build.

## Jest configuration fix

- Symptom: `npx jest` and `npm test` exited 1 before any test ran. Jest could not compile `web-BluePrint/jest.config.ts` (TS2345 on the `fakeTimers` option).
- Cause: `next/jest` types its argument with `@jest/types` 30.3.0, which is resolved at the top level. The project's `jest` 30.5.x `Config` type lists newer `fakeTimers.doNotFake` values (for example `"Temporal"`). The two types are incompatible.
- Fix: `const config = {...} satisfies Config` in `web-BluePrint/jest.config.ts`. The config is still checked against jest's own `Config` type, and the value passed to `createJestConfig` no longer carries the incompatible type. No test or setting changed.

## Results

Commands run from `web-BluePrint/` with Node v22.14.0.

| Check | Command | Working tree (branch with uncommitted shared/ui work) | HEAD `61f2d554` |
|---|---|---|---|
| Unit tests | `npx jest --runInBand` (`npm test`) | exit 0; 20 suites, 115 tests passed, 0 failed, 0 skipped | before fix: exit 1 (config compile error). After applying the same config fix: exit 0; 18 suites, 110 tests passed |
| Type check | `npx tsc --noEmit` | exit 0 | exit 0 |
| Lint | `npm run lint` (`next lint`) | exit 0; no ESLint warnings or errors | exit 0; no ESLint warnings or errors |
| Build | `npm run build` (`next build`) | exit 0; 19 app routes generated | exit 0 |

Notes:

- The two extra suites in the working tree are the uncommitted `shared/ui` tests (`input-a11y`, `status-indicator`). They are not owned by this agent and were not edited.
- `tsconfig.json` includes only `src/**`, so `tsc --noEmit` does not type-check `jest.config.ts`. That is why the config error only appeared through Jest's loader. A green type check does not prove the Jest config loads; run `npx jest` for that.
- No test failed, so no test was deleted, skipped or changed.
- Coverage (`npm run test:coverage`) was not run.

## Commit drift during the run

The branch HEAD moved while this run was in progress. Other sessions committed `1fae2e6e`, `b3de3617`, `0cac20de` and `f1a0021c`. The HEAD comparison above is pinned to `61f2d554`, the commit this task names. The working tree results were taken before those commits landed.

## Remaining blockers

- `jest.config.ts` fix is uncommitted. It needs a commit in this agent's scope before HEAD can pass unit tests.
- `npm ci` reports deprecated `glob` versions and an npm audit warning. These are not addressed here.
- No end-to-end tests exist in `web-BluePrint`. Unit tests, lint and build passing do not show the UI works in a browser.
