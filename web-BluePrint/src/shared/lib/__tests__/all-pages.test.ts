import { allPages, LIST_CAP, listTotal } from '../all-pages'

it('collects every page and stops at the last one', async () => {
  const load = jest
    .fn()
    .mockResolvedValueOnce({ items: [1, 2], nextCursor: 'c1' })
    .mockResolvedValueOnce({ items: [3], nextCursor: null })
  expect(await allPages(load)).toEqual({ items: [1, 2, 3], nextCursor: null })
  expect(load.mock.calls.map(([page]) => page.cursor)).toEqual([undefined, 'c1'])
})

it('stops at the cap and says the list is cut', async () => {
  const load = jest.fn(async () => ({ items: new Array(100).fill(0), nextCursor: 'more' }))
  const { items } = await allPages(load)
  expect(items).toHaveLength(LIST_CAP)
  expect(listTotal(items.length)).toBe('первые 2000')
  expect(listTotal(7)).toBe('7')
})
