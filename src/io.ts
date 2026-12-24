// How the worker reads its sources: a gate for CLI processes, cursor pages, and a memory of what
// each source said last, so one that stops answering does not empty the panel. Pure, tested in
// src/security.test.ts.
import { ago } from './time'

/** A FIFO gate: at most `limit` jobs run at once, the rest wait their turn. */
export function gate(limit: number) {
  let active = 0
  const queue: (() => void)[] = []
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (queue.length >= 256) throw new Error('CLI queue capacity exceeded')
    if (active >= limit) await new Promise<void>((resolve) => queue.push(resolve))
    else active++
    try {
      return await run()
    } finally {
      const next = queue.shift()
      if (next) next()
      else active--
    }
  }
}

/** Follows `nextCursor` up to `maxPages` pages; `truncated` says there was more. */
export async function pages<T>(
  read: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string | null }>,
  maxPages = 10
) {
  const items: T[] = []
  const visited = new Set<string>()
  let cursor: string | undefined
  for (let page = 0; page < maxPages; page++) {
    const result = await read(cursor)
    items.push(...result.items)
    if (!result.nextCursor) return { items, truncated: false }
    if (visited.has(result.nextCursor)) throw new Error('Repeated pagination cursor')
    visited.add(result.nextCursor)
    cursor = result.nextCursor
  }
  return { items, truncated: true }
}

export type Health = {
  source: string
  /** How the panel names it: "Worktrees", a server's name, "Bot Otto". */
  label: string
  lastSuccess: number | null
  /** The last read failed. */
  stale: boolean
  error: string | null
  /** Reads failed in a row. */
  failures: number
  /** While stale: its last answer is still being used. */
  kept: boolean
}

type Entry = { value: unknown; at: number | null; health: Health }

const text = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/**
 * What each source said last. A source that fails keeps its last answer for `keepMs`, so a
 * hiccup does not make sessions vanish; after that the answer is too old to show and it is dropped.
 */
export class Sources {
  private entries = new Map<string, Entry>()

  constructor(
    private keepMs = 120_000,
    /** Told once per new error, not on every retry. */
    private log: (line: string) => void = () => {}
  ) {}

  /**
   * Reads a source. When it fails: its last answer if still recent, else `fallback()`; with
   * neither, the error goes up to the caller.
   */
  async read<T>(source: string, label: string, fetch: () => Promise<T>, fallback?: () => T): Promise<T> {
    const previous = this.entries.get(source)
    try {
      const value = await fetch()
      const now = Date.now()
      this.entries.set(source, {
        value,
        at: now,
        health: { source, label, lastSuccess: now, stale: false, error: null, failures: 0, kept: false }
      })
      return value
    } catch (e) {
      const error = text(e)
      const kept = previous != null && previous.at !== null && Date.now() - previous.at <= this.keepMs
      if (previous?.health.error !== error) this.log(`${label}: ${error}`)
      this.entries.set(source, {
        value: kept ? previous.value : undefined,
        at: kept ? previous.at : null,
        health: {
          source,
          label,
          lastSuccess: previous?.health.lastSuccess ?? null,
          stale: true,
          error,
          failures: (previous?.health.failures ?? 0) + 1,
          kept
        }
      })
      if (kept) return previous.value as T
      if (fallback) return fallback()
      throw e
    }
  }

  health(): Health[] {
    return [...this.entries.values()].map((entry) => ({ ...entry.health }))
  }

  /** Forgets the sources under `prefix` that are not in `live`: a worktree, server or bot that is gone. */
  prune(prefix: string, live: Iterable<string>): void {
    const keep = new Set(live)
    for (const source of this.entries.keys()) {
      if (source.startsWith(prefix) && !keep.has(source)) this.entries.delete(source)
    }
  }
}

// Failure count never establishes that a source is absent.

export type Report = {
  /** One line per paired server that failed, by name. */
  remoteErrors: string[]
  /** One line for each other source that is missing or old. */
  warnings: string[]
  /** A source of sessions is down: one can be missing without having closed. */
  incomplete: boolean
}

/**
 * What the panel should say about the sources that failed. Keys say what a source is:
 * `workspaces`, `agents:<workspace>`, `cli`, `environments`, `remote:<server>`, `bots`, `bot:<id>`.
 */
export function report(health: Health[], now: number): Report {
  const line = (h: Health): string =>
    `${h.label}: ${h.error}${h.kept && h.lastSuccess !== null ? `; showing data from ${ago(h.lastSuccess, now)}` : ''}`
  const remoteErrors: string[] = []
  const warnings: string[] = []
  const agentsDown: Health[] = []
  let incomplete = false
  for (const h of health) {
    if (!h.stale) continue
    const kind = h.source.split(':', 1)[0]
    // A failed read is unknown, even when it has never succeeded.
    incomplete = true
    if (kind === 'remote') remoteErrors.push(line(h))
    else if (kind === 'agents') {
      // Surface the first failure; confirmed removal prunes this source.
      agentsDown.push(h)
    } else if (kind === 'cli') {
      // With nothing kept, the snapshot's `enrichmentError` says it.
      if (h.kept) warnings.push(line(h))
    } else if (kind === 'environments' || kind === 'bots') {
      // Unsupported commands and failed connections must remain visible.
      warnings.push(line(h))
    } else warnings.push(line(h))
  }
  if (agentsDown.length) {
    const names = agentsDown.length <= 3 ? agentsDown.map((h) => h.label).join(', ') : `${agentsDown.length} worktrees`
    warnings.push(`Sessions of ${names} could not be read: ${agentsDown[0].error}`)
  }
  return { remoteErrors: remoteErrors.sort(), warnings, incomplete }
}
