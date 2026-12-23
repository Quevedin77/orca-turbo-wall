/** One FIFO gate shared by every CLI source and navigation call in this worker. */
export function gate(limit: number) {
  let active = 0
  const queue: (() => void)[] = []
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (queue.length >= 256) throw new Error('CLI queue capacity exceeded')
    if (active >= limit) await new Promise<void>(resolve => queue.push(resolve))
    else active++
    try { return await run() } finally {
      const next = queue.shift()
      if (next) next()
      else active--
    }
  }
}
export async function pages<T>(read: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string | null }>, maxPages = 10) {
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
export type Health = { source: string; lastSuccess: number | null; stale: boolean; error: string | null }
export class Sources {
  private entries = new Map<string, { value: unknown; health: Health }>()
  async read<T>(source: string, fetch: () => Promise<T>, fallback: T): Promise<T> {
    const previous = this.entries.get(source)
    try {
      const value = await fetch()
      this.entries.set(source, { value, health: { source, lastSuccess: Date.now(), stale: false, error: null } })
      return value
    } catch (error) {
      const value = previous ? previous.value as T : fallback
      this.entries.set(source, { value, health: { source, lastSuccess: previous?.health.lastSuccess ?? null, stale: true, error: error instanceof Error ? error.message : String(error) } })
      return value
    }
  }
  health(): Health[] { return [...this.entries.values()].map(entry => ({ ...entry.health })) }
}
