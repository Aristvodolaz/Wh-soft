import fs from 'fs'
import os from 'os'
import path from 'path'
import { csvCell, acceptLead, acceptLeadQueued, allowPost, createDurableLeadStore, createFileLeadStore, Lead, LEAD_RETENTION_MS, QueuedLeadStore, retainLeads } from '../../../../landing-BluePrint/lib/leads'

describe('lead intake', () => {
  it('rejects a bad field, keeps one of two copies, and escapes a formula', () => {
    const rows: Lead[] = []
    const store = {
      has: (email: string) => rows.some((row) => row.email === email),
      add: (lead: Lead) => rows.push(lead),
    }
    expect(acceptLead(store, { email: 'not-an-email' }).status).toBe(400)
    expect(acceptLead(store, { email: 'A@B.co', name: 'Ann' }).status).toBe(201)
    expect(acceptLead(store, { email: 'a@b.co' }).status).toBe(200)
    expect(rows).toHaveLength(1)
    store.add = () => {
      throw new Error('disk full')
    }
    expect(acceptLead(store, { email: 'c@d.co' })).toEqual({ status: 500, body: { error: 'Lead was not saved' } })
    expect(csvCell('=1+1')).toBe(`"'=1+1"`)
    expect(csvCell('say "hi"\nnext')).toBe('"say ""hi""\nnext"')
  })

  it('keeps one row when two posts of the same email overlap', async () => {
    const store = new QueuedLeadStore()
    const [first, second] = await Promise.all([
      acceptLeadQueued(store, { email: 'a@b.co', name: 'Ann' }),
      acceptLeadQueued(store, { email: 'A@B.co' }),
    ])
    const statuses = [first.status, second.status].sort()
    expect(statuses).toEqual([200, 201])
    expect(store.size).toBe(1)
  })

  it('stops a sixth post from the same address inside a minute', () => {
    const hits = new Map<string, number[]>()
    for (let i = 0; i < 5; i += 1) expect(allowPost('1.1.1.1', 1_000, hits)).toBe(true)
    expect(allowPost('1.1.1.1', 1_000, hits)).toBe(false)
    expect(allowPost('1.1.1.1', 61_001, hits)).toBe(true)
  })

  it('returns 500 when the durable write fails and does not keep the lead', async () => {
    const rows: Lead[] = []
    const store = createFileLeadStore({
      read: () => rows,
      write: () => {
        throw new Error('disk full')
      },
    })
    await expect(acceptLeadQueued(store, { email: 'c@d.co' })).resolves.toEqual({
      status: 500,
      body: { error: 'Lead was not saved' },
    })
    expect(rows).toHaveLength(0)
  })

  it('drops a lead older than the retention period', () => {
    const now = Date.parse('2026-06-01T00:00:00.000Z')
    const kept = retainLeads(
      [
        { date: new Date(now - LEAD_RETENTION_MS + 1).toISOString(), email: 'fresh@b.co' },
        { date: new Date(now - LEAD_RETENTION_MS).toISOString(), email: 'edge@b.co' },
        { date: '2026-01-01T00:00:00.000Z', email: 'old@b.co' },
      ],
      now,
    )
    expect(kept.map((row) => row.email)).toEqual(['fresh@b.co'])
  })

  it('keeps one lead file when two stores write the same email', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp19-leads-'))
    try {
      const first = createDurableLeadStore(dir)
      const second = createDurableLeadStore(dir)
      const [left, right] = await Promise.all([
        acceptLeadQueued(first, { email: 'A@B.co', name: 'Ann' }),
        acceptLeadQueued(second, { email: 'a@b.co' }),
      ])
      expect([left.status, right.status].sort()).toEqual([200, 201])
      const rows = first.list()
      expect(rows).toHaveLength(1)
      expect(rows[0].email).toBe('a@b.co')
      expect(fs.readdirSync(dir).filter((name) => name.endsWith('.json'))).toHaveLength(1)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('returns 500 when the durable file cannot be created', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp19-leads-'))
    try {
      const store = createDurableLeadStore(dir, Date.now, {
        exists: () => false,
        read: () => {
          throw new Error('unread')
        },
        writeNew() {
          throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
        },
        remove() {
          return undefined
        },
        names: () => [],
      })
      await expect(acceptLeadQueued(store, { email: 'c@d.co' })).resolves.toEqual({
        status: 500,
        body: { error: 'Lead was not saved' },
      })
      expect(fs.readdirSync(dir).filter((name) => name.endsWith('.json'))).toHaveLength(0)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
