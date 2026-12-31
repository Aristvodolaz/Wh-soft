import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { escapeHtml } from '../escape-html'

test('markup in a warehouse name stays text', () => {
  const name = `<img src=x onerror="alert('1')"> & Ко`
  const doc = new DOMParser().parseFromString(`<h2 title="${escapeHtml(name)}">${escapeHtml(name)}</h2>`, 'text/html')
  expect(doc.querySelector('img')).toBeNull()
  expect(doc.querySelector('h2')?.textContent).toBe(name)
  expect(doc.querySelector('h2')?.title).toBe(name)
})

test('every file that writes HTML by hand escapes it', () => {
  const src = join(__dirname, '../../..')
  const unsafe = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__'))
    .filter((f) => {
      const code = readFileSync(join(src, f), 'utf8')
      return /document\.write\(|dangerouslySetInnerHTML|\.innerHTML\s*=/.test(code) && !code.includes('escapeHtml(')
    })
  expect(unsafe).toEqual([])
})
