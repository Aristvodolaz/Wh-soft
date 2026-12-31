import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, acc);
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) acc.push(path);
  }
  return acc;
}

function normalizePath(path: string): string {
  const normalized = path
    .replace(/\$\{[^}]+\}/g, ':param')
    .replace(/:[A-Za-z0-9_]+/g, ':param')
    .replace(/\/+/g, '/')
    .replace(/\/$/, '');
  return normalized || '/';
}

function serverRoutes(root: string): Set<string> {
  const routes = new Set<string>();
  const files = walk(join(root, 'src')).filter((file) => file.endsWith('.controller.ts'));
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    // A file may declare several controllers; each route belongs to the nearest preceding @Controller.
    const starts = [...source.matchAll(/@Controller\(/g)].map((m) => m.index ?? 0);
    const segments = starts.map((start, i) => source.slice(start, starts[i + 1] ?? source.length));
    for (const segment of segments) {
      const controller = segment.match(/@Controller\(\s*(?:\{\s*path:\s*)?['"]([^'"]+)['"]/);
      const base = controller?.[1] ?? '';
      const calls = segment.matchAll(
        /@(Get|Post|Patch|Put|Delete)\(\s*(?:['"]([^'"]*)['"])?\s*\)/g,
      );
      for (const call of calls) {
        const method = call[1].toUpperCase();
        const sub = call[2] ?? '';
        const path = normalizePath(`/${[base, sub].filter(Boolean).join('/')}`);
        routes.add(`${method} ${path}`);
      }
    }
  }
  return routes;
}

function clientCalls(webRoot: string): string[] {
  const files = [
    ...walk(join(webRoot, 'src', 'features')),
    join(webRoot, 'src', 'widgets', 'layout', 'topbar.tsx'),
    join(webRoot, 'src', 'shared', 'api', 'interceptors.ts'),
  ];
  const calls: string[] = [];
  const pattern = /\.(get|post|patch|put|delete)(?:<[^;(]+>)?\(\s*[`'"](\/[^`'"]+)[`'"]/g;
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    for (const call of source.matchAll(pattern)) {
      calls.push(`${call[1].toUpperCase()} ${normalizePath(call[2])}`);
    }
  }
  return calls;
}

describe('feature API routes', () => {
  it('matches every web feature call to a controller route', () => {
    const backend = join(__dirname, '..', '..');
    const web = join(backend, '..', 'web-BluePrint');
    const routes = serverRoutes(backend);
    const missing = clientCalls(web).filter((call) => !routes.has(call));
    expect(missing).toEqual([]);
  });
});
