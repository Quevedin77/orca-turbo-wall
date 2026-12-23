// Pit Wall's worker. Read-only: it reads workspaces and agents through the plugin API and,
// for what the API does not expose (PRs, checks, session titles, last messages), runs
// `orca worktree ps --json`. The API only knows this machine, so paired Orca servers are read
// with `orca environment list` and `orca worktree ps --environment <id>`. Orca Bots come from
// `orca bot list` and `orca bot item list`. The only action it takes is showing a workspace,
// terminal or bot chat when the person clicks a row.
import type { OrcaWorkerApi } from 'orca/worker'
import { execFile } from 'node:child_process'
import path from 'node:path'
import {
  buildSnapshot,
  isRemoteWorkspace,
  mergeSnapshots,
  remoteSnapshot,
  type ApiWorkspace,
  type CliEnvironment,
  type CliWorktree
} from './model'
import { buildBots, type BotData, type CliBot, type CliBotItem } from './bots'
import { validateResult } from './validation'
import { gate, pages, Sources } from './io'
import type { Snapshot } from './protocol'

declare const process: { env: Record<string, string | undefined>; execPath: string; platform: string }

/** `PIT_WALL_ORCA_BIN` overrides where `orca` is looked up (the tests point it nowhere). */
function cliCandidates(): string[] {
  const override = process.env.PIT_WALL_ORCA_BIN
  if (override) {
    if (!/^(?:\/|[A-Za-z]:[\\/])/.test(override)) throw new Error('PIT_WALL_ORCA_BIN must be an absolute trusted executable path')
    return [override]
  }
  const candidates: string[] = []
  if (process.platform === 'win32') {
    // On Windows `orca` resolves to the Electron app (Orca.exe), not to the CLI: a plugin worker
    // runs with ELECTRON_RUN_AS_NODE=1, so that binary answers with a node version instead of CLI
    // output. The CLI launcher under resources/bin is the real thing, and it sits next to the
    // running app.
    candidates.push(path.join(path.dirname(process.execPath), 'resources', 'bin', 'orca.exe'))
  }
  candidates.push('/Applications/Orca.app/Contents/Resources/bin/orca')
  candidates.push('orca')
  return candidates
}
const CLI_TIMEOUT_MS = 8000
/** A paired server answers in about half a second; one that takes longer is skipped this round. */
function remoteTimeoutMs(): number {
  const value = Number(process.env.PIT_WALL_REMOTE_TIMEOUT_MS)
  return Number.isFinite(value) && value >= 100 && value <= 8000 ? value : 3000
}
/** The panel refreshes every few seconds; the CLI answer is reused within this window. */
const CLI_CACHE_MS = 4000
const AGENT_CALLS_IN_PARALLEL = 6
/** Bots and their items change slowly next to sessions: one CLI call per bot every this long. */
const BOT_CACHE_MS = 10_000
/** Open items that matter here: the ones waiting on you and the ones with a worker running. */
const BOT_ITEM_STATUSES = 'needs_you,in_progress'

type CliResult = { worktrees: CliWorktree[] | null; error: string | null }

/** Runs `orca <args> --json` and answers its `result`. */
const cliGate = gate(4)
function runOrca<T>(bin: string, args: string[], timeout: number): Promise<T> {
  return cliGate(() => new Promise<T>((resolve, reject) => {
    execFile(bin, [...args, '--json'], { timeout, maxBuffer: 2 * 1024 * 1024 }, (error, stdout) => {
      // A timeout kills the child: say so in words the panel can show, not as the whole command line.
      if (error?.killed) return reject(new Error(`no answer in ${timeout / 1000} s`))
      if (error) return reject(error)
      try {
        const parsed = JSON.parse(stdout)
        if (!parsed?.ok) return reject(new Error(parsed?.error?.message ?? `orca ${args.join(' ')} failed`))
        validateResult(args, parsed.result)
        resolve(parsed.result ?? {})
      } catch (e) {
        reject(e)
      }
    })
  }))
}

const runCli = (bin: string): Promise<CliWorktree[]> =>
  runOrca<{ worktrees?: CliWorktree[] }>(bin, ['worktree', 'ps'], CLI_TIMEOUT_MS).then((r) => r.worktrees ?? [])

type Remote = { env: CliEnvironment; worktrees: CliWorktree[] }
/** The paired servers that answered, and one line for each that could not be read. */
type Remotes = { answered: Remote[]; errors: string[] }

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  })
  await Promise.all(lanes)
  return out
}

export default function activate(orca: OrcaWorkerApi): void {
  const sources = new Sources()
  let latest: Snapshot | null = null
  const sourceErrors = new Map<string, string>()
  let cliCache: { at: number; result: CliResult } | null = null
  let cliInFlight: Promise<CliResult> | null = null
  let workingBin: string | null = null

  async function readCli(): Promise<CliResult> {
    let lastError = 'orca not found'
    for (const bin of workingBin ? [workingBin] : cliCandidates()) {
      try {
        const worktrees = await runCli(bin)
        workingBin = bin
        return { worktrees, error: null }
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e)
      }
    }
    workingBin = null
    orca.log(`orca worktree ps failed: ${lastError}`)
    return { worktrees: null, error: lastError }
  }

  async function cli(): Promise<CliResult> {
    if (cliCache && Date.now() - cliCache.at < CLI_CACHE_MS) return cliCache.result
    cliInFlight ??= sources.read('local CLI', async () => { const result = await readCli(); if (result.error) throw new Error(result.error); return result }, { worktrees: null, error: 'Local CLI unavailable' } as CliResult).finally(() => (cliInFlight = null))
    const result = await cliInFlight
    cliCache = { at: Date.now(), result }
    return result
  }

  /** Every paired server that answered in time; one that fails or is slow is left out this round, with its error. */
  async function readRemotes(): Promise<Remotes> {
    const bin = workingBin ?? cliCandidates()[0]
    let envs: CliEnvironment[]
    try {
      const result = await sources.read('environment list', () => runOrca<{ environments?: CliEnvironment[] }>(bin, ['environment', 'list'], remoteTimeoutMs()), { environments: [] })
      envs = (result.environments ?? []).filter((e) => e?.id && e.id !== 'local')
    } catch (e) {
      // No paired servers at all is the usual case on older Orca: nothing to warn about.
      orca.log(`orca environment list failed: ${message(e)}`)
      return { answered: [], errors: [`Environment list unavailable: ${message(e)}`] }
    }
    const errors: string[] = []
    const answers = await mapLimit(envs, 4, (env) =>
        sources.read(`remote:${env.id}`, () => runOrca<{ worktrees?: CliWorktree[] }>(bin, ['worktree', 'ps', '--environment', env.id], remoteTimeoutMs()), { worktrees: [] })
          .then((r): Remote => ({ env: { id: env.id, name: env.name || env.id }, worktrees: r.worktrees ?? [] }))
          .catch((e) => {
            const line = `${env.name || env.id}: ${message(e)}`
            orca.log(`paired server skipped: ${line}`)
            errors.push(line)
            return null
          })
    )
    return { answered: answers.filter((a): a is Remote => a !== null), errors: errors.sort() }
  }

  let remoteCache: { at: number; result: Remotes } | null = null
  let remoteInFlight: Promise<Remotes> | null = null

  /**
   * Paired servers never hold up the snapshot: once there is an answer, a refresh runs in the
   * background and the last answer is used meanwhile. Only the very first read waits (bounded by the timeout).
   */
  async function remotes(): Promise<Remotes> {
    if (remoteCache && Date.now() - remoteCache.at < CLI_CACHE_MS) return remoteCache.result
    remoteInFlight ??= readRemotes()
      .then((result) => {
        remoteCache = { at: Date.now(), result }
        return result
      })
      .finally(() => (remoteInFlight = null))
    return remoteCache ? remoteCache.result : remoteInFlight
  }

  /** Every bot on this machine with its open items; a bot whose items can't be read is left out. */
  async function readBots(): Promise<BotData[]> {
    const bin = workingBin ?? cliCandidates()[0]
    let bots: CliBot[]
    try {
      const result = await sources.read('bot list', () => runOrca<{ bots?: CliBot[] }>(bin, ['bot', 'list'], CLI_TIMEOUT_MS), { bots: [] })
      sourceErrors.delete('bots')
      bots = (result.bots ?? []).filter((b) => b?.id && b.name)
    } catch (e) {
      sourceErrors.set('bots', 'Bot list unavailable; data may be stale')
      orca.log(`orca bot list failed: ${e instanceof Error ? e.message : String(e)}`)
      return botCache?.result ?? []
    }
    const answers = await mapLimit(bots, 4, (bot) =>
        sources.read(`bot:${bot.id}`, async () => {
          const result = await pages<CliBotItem>((cursor) => runOrca(bin,
            ['bot', 'item', 'list', '--bot', bot.name, '--status', BOT_ITEM_STATUSES, '--limit', '100', ...(cursor ? ['--cursor', cursor] : [])], CLI_TIMEOUT_MS))
          sourceErrors.delete(bot.id)
          if (result.truncated) sourceErrors.set(bot.id, `${bot.name}: pagination bound reached; results incomplete`)
          return { bot, items: result.items }
        }, { bot, items: [] } as BotData)
          .catch((e) => {
            orca.log(`items of bot ${bot.name} skipped: ${e instanceof Error ? e.message : String(e)}`)
            sourceErrors.set(bot.id, `${bot.name}: items unavailable; data may be stale`)
            return botCache?.result.find(entry => entry.bot.id === bot.id) ?? { bot, items: [] }
          })
    )
    return answers
  }

  let botCache: { at: number; result: BotData[] } | null = null
  let botInFlight: Promise<BotData[]> | null = null

  /** Like paired servers: after the first answer, bots refresh in the background and never hold up the snapshot. */
  async function bots(): Promise<BotData[]> {
    if (botCache && Date.now() - botCache.at < BOT_CACHE_MS) return botCache.result
    botInFlight ??= readBots()
      .then((result) => {
        botCache = { at: Date.now(), result }
        return result
      })
      .finally(() => (botInFlight = null))
    return botCache ? botCache.result : botInFlight
  }

  /**
   * The terminals open in a workspace, or null when Orca can't say (an older Orca, an error, or a
   * list cut at its limit): then every agent with a terminal still shows, as before.
   */
  async function openTerminalsOf(workspaceId: string): Promise<string[] | null> {
    try {
      const { terminals, truncated } = await sources.read(`terminals:${workspaceId}`, () => orca.host.call('terminal.list', { workspaceId }), { terminals: [], truncated: true })
      sourceErrors.delete(`terminal-limit:${workspaceId}`)
      if (truncated) sourceErrors.set(`terminal-limit:${workspaceId}`, 'Terminal list incomplete; closed-session filtering unavailable')
      return truncated ? null : terminals.map((t) => t.id)
    } catch {
      // Every refresh asks again; logging each failure would flood the log on an Orca without it.
      return null
    }
  }

  async function workspaces(): Promise<ApiWorkspace[]> {
    const { workspaces, truncated } = await sources.read('workspace list', () => orca.host.call('workspace.list', { includeStatus: true }), { workspaces: [], truncated: false })
    sourceErrors.delete('workspaces')
    if (truncated) sourceErrors.set('workspaces', 'Workspace list truncated; results incomplete')
    return mapLimit(workspaces, AGENT_CALLS_IN_PARALLEL, async (w) => {
      const [answer, openTerminals] = await Promise.all([
        sources.read(`agents:${w.id}`, () => orca.host.call('agents.list', { workspaceId: w.id }), { agents: [] }).then(result => { sourceErrors.delete(w.id); return result }).catch(() => { sourceErrors.set(w.id, `${w.name}: agents unavailable`); return { agents: [] } }),
        openTerminalsOf(w.id)
      ])
      return {
        id: w.id,
        kind: w.kind,
        name: w.name,
        project: w.project,
        branch: w.branch,
        status: w.status ?? null,
        agents: answer.agents,
        openTerminals
      }
    })
  }

  orca.panels.handle('snapshot', async (): Promise<Snapshot> => {
    const [ws, enrichment, paired, botData] = await Promise.all([workspaces(), cli(), remotes(), bots()])
    const now = Date.now()
    const local = {
      ...buildSnapshot(ws, enrichment.worktrees, now, enrichment.error),
      bots: buildBots(botData, enrichment.worktrees, now)
    }
    latest = {
      ...mergeSnapshots(
        local,
        paired.answered.map((r) => remoteSnapshot(r.env, r.worktrees, now))
      ),
      sourceHealth: sources.health(),
      remoteErrors: [...paired.errors, ...sourceErrors.values(), ...sources.health().filter(h => h.stale).map(h => `${h.source}: ${h.error}; last success ${h.lastSuccess === null ? 'never' : new Date(h.lastSuccess).toISOString()}`)]
    }
    return latest
  })

  orca.panels.handle('open', async (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false }
    const { workspaceId, terminalId } = input
    if (typeof workspaceId !== 'string' || (terminalId != null && typeof terminalId !== 'string')) return { ok: false }
    if (!latest?.worktrees.some(w => w.workspaceId === workspaceId)) return { ok: false }
    if (terminalId && ![...latest.waiting, ...latest.working].some(a => a.workspaceId === workspaceId && a.terminalId === terminalId)) return { ok: false }
    // Orca has no call yet that shows a paired server's workspace in this window.
    if (isRemoteWorkspace(workspaceId)) return { ok: false }
    if (terminalId) {
      try {
        const { focused } = await orca.host.call('terminal.focus', { terminalId })
        if (focused) return { ok: true }
      } catch (e) {
        orca.log(`terminal.focus failed, opening the workspace: ${String(e)}`)
      }
    }
    try {
      const result = await orca.host.call('workspace.open', { workspaceId })
      return { ok: result.opened === true }
    } catch { return { ok: false } }
  })

  orca.panels.handle('openBot', async (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false }
    const { bot, chatId, workspaceId } = input
    if (typeof bot !== 'string' || !latest?.bots.some(b => b.name === bot && (b.chatId ?? null) === (chatId ?? null) && (b.workspaceId ?? null) === (workspaceId ?? null))) return { ok: false }
    let opened = false
    // The bot's home first, so the window shows it; then its chat, made the active tab there.
    if (workspaceId) {
      try {
        opened = (await orca.host.call('workspace.open', { workspaceId })).opened === true
      } catch (e) {
        orca.log(`workspace.open of bot ${bot} failed: ${String(e)}`)
      }
    }
    if (!chatId) return { ok: opened }
    try {
      await runOrca(workingBin ?? cliCandidates()[0], ['bot', 'chats', 'open', chatId, '--bot', bot, '--focus'], CLI_TIMEOUT_MS)
      return { ok: true }
    } catch (e) {
      orca.log(`orca bot chats open ${chatId} failed: ${e instanceof Error ? e.message : String(e)}`)
      return { ok: opened }
    }
  })
}
