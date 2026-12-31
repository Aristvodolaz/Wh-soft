import { createHash } from 'crypto'
import fs from 'fs'
import path from 'path'

export interface LeadInput {
  email?: unknown
  name?: unknown
  phone?: unknown
  company?: unknown
  source?: unknown
}

export interface Lead {
  email: string
  name: string
  phone: string
  company: string
  source: string
  date?: string
}

/** Leads older than this are dropped so stored files do not grow forever. */
export const LEAD_RETENTION_MS = 90 * 24 * 60 * 60 * 1000

/** Keeps rows whose date is inside the retention window. */
export function retainLeads<T extends { date: string }>(
  rows: T[],
  nowMs: number,
  maxAgeMs = LEAD_RETENTION_MS,
): T[] {
  return rows.filter((row) => {
    const savedAt = Date.parse(row.date)
    return Number.isFinite(savedAt) && nowMs - savedAt < maxAgeMs
  })
}

export function parseLead(body: LeadInput): { ok: true; lead: Lead } | { ok: false; status: 400; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, status: 400, error: 'Invalid body' }
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, status: 400, error: 'Invalid email' }
  const text = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '')
  return {
    ok: true,
    lead: {
      email,
      name: text(body.name, 120),
      phone: text(body.phone, 40),
      company: text(body.company, 160),
      source: text(body.source, 40) || 'cta',
    },
  }
}

/** Quote a CSV cell so quotes, newlines, and spreadsheet formulas stay data. */
export function csvCell(value: string): string {
  const safe = /^[=+\-@]/.test(value) ? `'${value}` : value
  return `"${safe.replace(/"/g, '""')}"`
}

export interface LeadStore {
  has(email: string): boolean
  add(lead: Lead): void
}

export function acceptLead(
  store: LeadStore,
  body: LeadInput,
): { status: number; body: Record<string, unknown> } {
  const parsed = parseLead(body)
  if (!parsed.ok) return { status: parsed.status, body: { error: parsed.error } }
  if (store.has(parsed.lead.email)) return { status: 200, body: { duplicate: true } }
  try {
    store.add(parsed.lead)
  } catch {
    return { status: 500, body: { error: 'Lead was not saved' } }
  }
  return { status: 201, body: { saved: true } }
}

const WINDOW_MS = 60_000
const POST_LIMIT = 5

/** At most five posts from one address per minute. */
export function allowPost(ip: string, now: number, hits: Map<string, number[]>, limit = POST_LIMIT): boolean {
  const recent = (hits.get(ip) ?? []).filter((at) => now - at < WINDOW_MS)
  if (recent.length >= limit) {
    hits.set(ip, recent)
    return false
  }
  recent.push(now)
  hits.set(ip, recent)
  return true
}

/** One writer at a time. The second of two overlapping posts sees the first save. */
export class QueuedLeadStore implements LeadStore {
  private readonly rows: Lead[] = []
  private chain: Promise<void> = Promise.resolve()

  has(email: string): boolean {
    return this.rows.some((row) => row.email === email)
  }

  add(lead: Lead): void {
    this.rows.push(lead)
  }

  commit(lead: Lead): Promise<'saved' | 'duplicate'> {
    const run = this.chain.then(async () => {
      await Promise.resolve()
      if (this.has(lead.email)) return 'duplicate' as const
      this.add(lead)
      return 'saved' as const
    })
    this.chain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  get size(): number {
    return this.rows.length
  }
}

export async function acceptLeadQueued(
  store: { commit(lead: Lead): Promise<'saved' | 'duplicate'> },
  body: LeadInput,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const parsed = parseLead(body)
  if (!parsed.ok) return { status: parsed.status, body: { error: parsed.error } }
  try {
    const result = await store.commit(parsed.lead)
    if (result === 'duplicate') return { status: 200, body: { duplicate: true } }
    return { status: 201, body: { saved: true } }
  } catch {
    return { status: 500, body: { error: 'Lead was not saved' } }
  }
}

export interface LeadFile {
  read(): Lead[]
  write(rows: Lead[]): void
}

export interface LeadRecord extends Lead {
  date: string
}

export interface LeadFiles {
  exists(file: string): boolean
  read(file: string): string
  writeNew(file: string, body: string): void
  remove(file: string): void
  names(dir: string): string[]
}

function nodeLeadFiles(): LeadFiles {
  return {
    exists: (file) => fs.existsSync(file),
    read: (file) => fs.readFileSync(file, 'utf8'),
    writeNew: (file, body) => fs.writeFileSync(file, body, { flag: 'wx' }),
    remove: (file) => fs.unlinkSync(file),
    names: (dir) => fs.readdirSync(dir),
  }
}

/** One file per address. The name is the email hash, so two posts share one path. */
export function leadFileName(email: string): string {
  return `${createHash('sha256').update(email).digest('hex')}.json`
}

/**
 * Exclusive create. A second overlapping post of the same address gets EEXIST
 * and is a duplicate. Any other write error is thrown so the caller returns 500.
 */
export function createDurableLeadStore(dir: string, now: () => number = Date.now, files: LeadFiles = nodeLeadFiles()) {
  fs.mkdirSync(dir, { recursive: true })
  const fileOf = (email: string) => path.join(dir, leadFileName(email))

  return {
    async commit(lead: Lead): Promise<'saved' | 'duplicate'> {
      const file = fileOf(lead.email)
      if (files.exists(file)) {
        const row = JSON.parse(files.read(file)) as LeadRecord
        if (retainLeads([row], now()).length === 1) return 'duplicate'
        files.remove(file)
      }
      await Promise.resolve()
      const stored: LeadRecord = { ...lead, date: lead.date ?? new Date(now()).toISOString() }
      try {
        files.writeNew(file, JSON.stringify(stored))
        return 'saved'
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') return 'duplicate'
        throw err
      }
    },
    list(): LeadRecord[] {
      const kept: LeadRecord[] = []
      for (const name of files.names(dir)) {
        if (!name.endsWith('.json')) continue
        const file = path.join(dir, name)
        const row = JSON.parse(files.read(file)) as LeadRecord
        if (retainLeads([row], now()).length === 0) {
          files.remove(file)
          continue
        }
        kept.push(row)
      }
      kept.sort((a, b) => a.date.localeCompare(b.date) || a.email.localeCompare(b.email))
      return kept
    },
  }
}

/** Serializes read-modify-write. A failed write does not report the lead as saved. */
export function createFileLeadStore(file: LeadFile): { commit(lead: Lead): Promise<'saved' | 'duplicate'> } {
  let chain: Promise<void> = Promise.resolve()
  return {
    commit(lead: Lead) {
      const run = chain.then(async () => {
        const rows = file.read()
        if (rows.some((row) => row.email === lead.email)) return 'duplicate' as const
        file.write([...rows, lead])
        return 'saved' as const
      })
      chain = run.then(
        () => undefined,
        () => undefined,
      )
      return run
    },
  }
}
