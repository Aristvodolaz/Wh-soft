import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import ts from 'typescript'
import { escapeHtml } from '../escape-html'

test('markup in a warehouse name stays text', () => {
  const name = `<img src=x onerror="alert('1')"> & Ко`
  const doc = new DOMParser().parseFromString(`<h2 title="${escapeHtml(name)}">${escapeHtml(name)}</h2>`, 'text/html')
  expect(doc.querySelector('img')).toBeNull()
  expect(doc.querySelector('h2')?.textContent).toBe(name)
  expect(doc.querySelector('h2')?.title).toBe(name)
})

/** Without the comments, as the compiler sees them: a mention of the API is not a use of it, nor is escapeHtml. */
const writesRawHtml = (code: string) => {
  const raw = /document\.write\(|dangerouslySetInnerHTML|\.innerHTML\s*=/
  if (!raw.test(code)) return false
  const { outputText } = ts.transpileModule(code, {
    fileName: 'file.tsx',
    compilerOptions: { jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ESNext, removeComments: true },
  })
  return raw.test(outputText) && !outputText.includes('escapeHtml(')
}

test('the check below sees a use and not a comment', () => {
  expect(writesRawHtml('const a = <div>{/* ZERO dangerouslySetInnerHTML */}</div> // el.innerHTML = x')).toBe(false)
  expect(writesRawHtml('const a = <div dangerouslySetInnerHTML={{ __html: x }} />')).toBe(true)
  expect(writesRawHtml("const u = 'https://a.ru'; el.innerHTML = x // escapeHtml(x)")).toBe(true)
  expect(writesRawHtml('el.innerHTML = escapeHtml(x)')).toBe(false)
})

test('every file that writes HTML by hand escapes it', () => {
  const src = join(__dirname, '../../..')
  const unsafe = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__'))
    .filter((f) => writesRawHtml(readFileSync(join(src, f), 'utf8')))
  expect(unsafe).toEqual([])
})
