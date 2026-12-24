// Pit Wall's worker. It reads workspaces and agents through the plugin API and, for what the API
// does not expose (PRs, checks, session titles, last messages), runs `orca worktree ps --json`.
// The API only knows this machine, so paired Orca servers are read with `orca environment list`
// and `orca worktree ps --environment <id>`. Orca Bots come from `orca bot list` and
// `orca bot item list`. The only action it takes is showing a workspace, terminal or bot chat
// when the person clicks a row.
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
import { gate, pages, report, Sources } from './io'
import type { Snapshot } from './protocol'

declare const process: { env: Record<string, string | undefined>; execPath: string; platform: string }

const MAC_APP_CLI = '/Applications/Orca.app/Contents/Resources/bin/orca'

/**
 * Where the `orca` CLI can be, the launcher inside the running app first and `orca` on PATH last.
 * `PIT_WALL_ORCA_BIN` replaces them all (the tests point it at a fake).
 */
function cliCandidates(): string[] {
  const override = process.env.PIT_WALL_ORCA_BIN
  if (override) {
    if (!/^(?:\/|[A-Za-z]:[\\/])/.test(override)) throw new Error('PIT_WALL_ORCA_BIN must be an absolute path')
    return [override]
  }
  const candidates: string[] = []
  const appDir = path.dirname(process.execPath)
  if (process.platform === 'win32') {
    // On Windows `orca` resolves to the Electron app (Orca.exe), not to the CLI: a plugin worker
    // runs with ELECTRON_RUN_AS_NODE=1, so that binary answers with a node version instead of CLI
    // output. The CLI launcher under resources/bin is the real thing, and it sits next to the
    // running app.
    candidates.push(path.join(appDir, 'resources', 'bin', 'orca.exe'))
  } else if (process.platform === 'darwin') {
    // The app this worker runs in, wherever it is installed; then the usual place.
    const app = /^(.*?\.app)\/Contents\//.exec(process.execPath)?.[1]
    if (app) candidates.push(`${app}/Contents/Resources/bin/orca`)
    candidates.push(MAC_APP_CLI)
  } else {
    candidates.push(path.join(appDir, 'resources', 'bin', 'orca'))
  }
  candidates.push('orca')
  return [...new Set(candidates)]
}

const CLI_TIMEOUT_MS = 8000
/** `orca worktree ps` is about 4 KB a worktree and a bot item can pass 100 KB: room for both, with an end. */
const CLI_MAX_OUTPUT = 8 * 1024 * 1024
const ERROR_MAX = 200
/** A paired server answers in about half a second; one that takes longer is skipped this round. */
function remoteTimeoutMs(): number {
  const value = Number(process.env.PIT_WALL_REMOTE_TIMEOUT_MS)
  return Number.isFinite(value) && value >= 100 && value <= 8000 ? value : 3000
}
/** The panel refreshes every few seconds; the CLI answer is reused within this window. */
const CLI_CACHE_MS = 4000
const AGENT_CALLS_IN_PARALLEL = 6
/**
 * Bots and their items change slowly next to sessions, and each bot costs one CLI process:
 * they are read every 10 s, more slowly with many bots (2 s a bot, at most every 30 s).
 */
const botCacheMs = (bots: number): number => Math.min(30_000, Math.max(10_000, bots * 2000))
/** Open items that matter here: the ones waiting on you and the ones with a worker running. */
const BOT_ITEM_STATUSES = 'needs_you,in_progress'
const BOT_ITEMS_PER_PAGE = 100
const BOT_ITEM_PAGES = 10
/** What a source said is shown for this long after it stops answering, marked as old. */
const KEEP_STALE_MS = 120_000

/** This launcher is not on this machine: the next candidate may be. */
class CliMissing extends Error {}

const short = (text: string): string => (text.length > ERROR_MAX ? `${text.slice(0, ERROR_MAX - 1)}…` : text)

/** Background reads share this gate, so many bots or servers never start more than four processes at once. */
const cliGate = gate(4)

/** Runs `<bin> <args> --json` and answers its `result`, checked. Errors are words the panel can show. */
function exec<T>(bin: string, args: string[], timeout: number): Promise<T> {
  // `worktree ps`, `bot item list`: the command without its flags and values.
  const flag = args.findIndex((a) => a.startsWith('--'))
  const command = `orca ${args.slice(0, Math.min(flag < 0 ? args.length : flag, 3)).join(' ')}`
  return new Promise<T>((resolve, reject) => {
    execFile(bin, [...args, '--json'], { timeout, maxBuffer: CLI_MAX_OUTPUT }, (error, stdout) => {
      // A timeout kills the child.
      if (error?.killed) return reject(new Error(`no answer in ${timeout / 1000} s`))
      if (error?.code === 'ENOENT' || error?.code === 'EACCES') return reject(new CliMissing(`orca not found (${bin})`))
      if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        return reject(new Error(`${command} answered more than ${CLI_MAX_OUTPUT / 1024 / 1024} MB`))
      }
      // The CLI says why it failed in its JSON, also when it exits with an error code.
      let parsed: { ok?: boolean; result?: unknown; error?: { message?: unknown } } | null
      try {
        parsed = JSON.parse(stdout)
      } catch {
        return reject(new Error(error ? `${command} failed (exit ${error.code ?? '?'})` : `${command} did not answer JSON`))
      }
      if (!parsed?.ok) {
        const why = parsed?.error?.message
        return reject(new Error(typeof why === 'string' && why ? short(why) : `${command} failed`))
      }
      try {
        validateResult(args, parsed.result)
        resolve(parsed.result as T)
      } catch (e) {
        reject(e)
      }
    })
  })
}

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

/** One `orca worktree ps` answer and when it was asked for. */
type CliRead = { worktrees: CliWorktree[]; at: number; total: number | null }
type Remote = { env: CliEnvironment; worktrees: CliWorktree[] }
type BotRead = BotData & { truncated: boolean }
type Workspaces = { list: ApiWorkspace[]; truncated: boolean; terminalsCut: number }

export default function activate(orca: OrcaWorkerApi): void {
  const sources = new Sources(KEEP_STALE_MS, (line) => orca.log(line))
  let latest: Snapshot | null = null
  let workingBin: string | null = null

  /**
   * Runs the CLI with the launcher that worked last, or the first one that exists. All callers share the global process bound, including clicks.
   */
  async function orcaCli<T>(args: string[], timeout: number): Promise<T> {
    const candidates = cliCandidates()
    const order = workingBin && candidates.includes(workingBin) ? [workingBin, ...candidates.filter((c) => c !== workingBin)] : candidates
    let missing: unknown = new Error('orca not found')
    for (const bin of order) {
      try {
        const result = await cliGate(() => exec<T>(bin, args, timeout))
        workingBin = bin
        return result
      } catch (e) {
        if (!(e instanceof CliMissing)) throw e
        missing = e
      }
    }
    workingBin = null
    throw missing
  }

  // ---------- orca worktree ps ----------

  let cliCache: { at: number; result: CliRead | null } | null = null
  let cliInFlight: Promise<CliRead | null> | null = null

  async function readCli(): Promise<CliRead> {
    const at = Date.now()
    const result = await orcaCli<{ worktrees?: CliWorktree[]; truncated?: boolean; totalCount?: number }>(['worktree', 'ps'], CLI_TIMEOUT_MS)
    const worktrees = result.worktrees ?? []
    const total = result.truncated === true ? (typeof result.totalCount === 'number' ? result.totalCount : worktrees.length + 1) : null
    return { worktrees, at, total }
  }

  /** The CLI's answer, or null when there is none to show (`sources` knows why). */
  async function cli(): Promise<CliRead | null> {
    if (cliCache && Date.now() - cliCache.at < CLI_CACHE_MS) return cliCache.result
    cliInFlight ??= sources.read<CliRead | null>('cli', 'PRs and last messages', readCli, () => null).finally(() => (cliInFlight = null))
    const result = await cliInFlight
    cliCache = { at: Date.now(), result }
    return result
  }

  // ---------- paired servers ----------

  /** Every paired server with an answer to show; `sources` holds the error of each that failed. */
  async function readRemotes(): Promise<Remote[]> {
    // An Orca without paired servers (or without the command) has nothing to list: not an error to show.
    const listed = await sources.read(
      'environments',
      'Paired servers',
      () => orcaCli<{ environments?: CliEnvironment[] }>(['environment', 'list'], remoteTimeoutMs()),
      () => ({ environments: [] })
    )
    const envs = (listed.environments ?? []).filter((e) => e?.id && e.id !== 'local')
    sources.prune('remote:', envs.map((e) => `remote:${e.id}`))
    const answers = await mapLimit(envs, 4, async (env): Promise<Remote | null> => {
      const name = env.name || env.id
      const answer = await sources.read<{ worktrees?: CliWorktree[] } | null>(
        `remote:${env.id}`,
        name,
        () => orcaCli(['worktree', 'ps', '--environment', env.id], remoteTimeoutMs()),
        () => null
      )
      return answer ? { env: { id: env.id, name }, worktrees: answer.worktrees ?? [] } : null
    })
    return answers.filter((a): a is Remote => a !== null)
  }

  let remoteCache: { at: number; result: Remote[] } | null = null
  let remoteInFlight: Promise<Remote[]> | null = null

  /**
   * Paired servers never hold up the snapshot: once there is an answer, a refresh runs in the
   * background and the last answer is used meanwhile. Only the very first read waits (bounded by the timeout).
   */
  async function remotes(): Promise<Remote[]> {
    if (remoteCache && Date.now() - remoteCache.at < CLI_CACHE_MS) return remoteCache.result
    remoteInFlight ??= readRemotes()
      .then((result) => {
        remoteCache = { at: Date.now(), result }
        return result
      })
      .finally(() => (remoteInFlight = null))
    if (!remoteCache) return remoteInFlight
    // Nobody waits for this one: a rejection left alone would stop the worker.
    remoteInFlight.catch((e) => orca.log(`paired servers: ${message(e)}`))
    return remoteCache.result
  }

  // ---------- bots ----------

  /** Every bot on this machine with its open items; one whose items can't be read keeps its last ones for a while. */
  async function readBots(): Promise<BotRead[]> {
    // As with paired servers: an Orca without bots has nothing to list.
    const listed = await sources.read('bots', 'Bots', () => orcaCli<{ bots?: CliBot[] }>(['bot', 'list'], CLI_TIMEOUT_MS), () => ({ bots: [] }))
    const list = (listed.bots ?? []).filter((b) => b?.id && b.name)
    sources.prune('bot:', list.map((b) => `bot:${b.id}`))
    return mapLimit(list, 4, (bot) =>
      sources.read<BotRead>(
        `bot:${bot.id}`,
        `Bot ${bot.name}`,
        async () => {
          const result = await pages<CliBotItem>(
            (cursor) =>
              orcaCli(
                ['bot', 'item', 'list', '--bot', bot.name, '--status', BOT_ITEM_STATUSES, '--limit', String(BOT_ITEMS_PER_PAGE), ...(cursor ? ['--cursor', cursor] : [])],
                CLI_TIMEOUT_MS
              ),
            BOT_ITEM_PAGES
          )
          return { bot, items: result.items, truncated: result.truncated }
        },
        () => ({ bot, items: [], truncated: false })
      )
    )
  }

  let botCache: { at: number; result: BotRead[] } | null = null
  let botInFlight: Promise<BotRead[]> | null = null

  /** Like paired servers: after the first answer, bots refresh in the background and never hold up the snapshot. */
  async function bots(): Promise<BotRead[]> {
    if (botCache && Date.now() - botCache.at < botCacheMs(botCache.result.length)) return botCache.result
    botInFlight ??= readBots()
      .then((result) => {
        botCache = { at: Date.now(), result }
        return result
      })
      .finally(() => (botInFlight = null))
    if (!botCache) return botInFlight
    botInFlight.catch((e) => orca.log(`bots: ${message(e)}`))
    return botCache.result
  }

  // ---------- this machine, through the plugin API ----------

  /**
   * The terminals open in a workspace, or null when Orca can't say (an older Orca, an error, or a
   * list cut at its limit): then every agent with a terminal still shows, as before. Never an old
   * answer: a session in a terminal opened since would be taken for closed.
   */
  async function openTerminalsOf(workspaceId: string): Promise<{ ids: string[] | null; cut: boolean }> {
    try {
      const { terminals, truncated } = await orca.host.call('terminal.list', { workspaceId })
      return truncated ? { ids: null, cut: true } : { ids: terminals.map((t) => t.id), cut: false }
    } catch {
      // Every refresh asks again; logging each failure would flood the log on an Orca without it.
      return { ids: null, cut: false }
    }
  }

  async function workspaces(): Promise<Workspaces> {
    // No fallback: without a list of workspaces there is nothing true to show, and the panel says so.
    const { workspaces: rows, truncated } = await sources.read('workspaces', 'Worktrees', () => orca.host.call('workspace.list', { includeStatus: true }))
    sources.prune('agents:', rows.map((w) => `agents:${w.id}`))
    let terminalsCut = 0
    const list = await mapLimit(rows, AGENT_CALLS_IN_PARALLEL, async (w): Promise<ApiWorkspace> => {
      const [answer, terminals] = await Promise.all([
        sources.read(`agents:${w.id}`, w.name, () => orca.host.call('agents.list', { workspaceId: w.id }), () => ({ agents: [] })),
        openTerminalsOf(w.id)
      ])
      if (terminals.cut) terminalsCut++
      return {
        id: w.id,
        kind: w.kind,
        name: w.name,
        project: w.project,
        branch: w.branch,
        status: w.status ?? null,
        agents: answer.agents,
        openTerminals: terminals.ids
      }
    })
    return { list, truncated: truncated === true, terminalsCut }
  }

  // ---------- what is missing or old ----------

  /** What `sources` can't know: answers that came, but cut short. */
  function notices(now: number, ws: Workspaces, enrichment: CliRead | null, botData: BotRead[]): Pick<Snapshot, 'remoteErrors' | 'warnings' | 'incomplete'> {
    const { remoteErrors, warnings, incomplete } = report(sources.health(), now)
    if (ws.truncated) warnings.push('Orca listed only part of your worktrees: the rest are missing here')
    if (ws.terminalsCut) {
      warnings.push(`Closed sessions may still show in ${ws.terminalsCut} worktree${ws.terminalsCut === 1 ? '' : 's'}: Orca listed only part of their terminals`)
    }
    if (enrichment?.total != null) {
      warnings.push(`“orca worktree ps” listed ${enrichment.worktrees.length} of ${enrichment.total} worktrees: the rest show no PR or last message`)
    }
    for (const b of botData) {
      if (b.truncated) warnings.push(`Bot ${b.bot.name}: only its first ${BOT_ITEMS_PER_PAGE * BOT_ITEM_PAGES} open items are counted`)
    }
    return { remoteErrors, warnings, incomplete: incomplete || ws.truncated }
  }

  async function snapshot(): Promise<Snapshot> {
    const [ws, enrichment, paired, botData] = await Promise.all([workspaces(), cli(), remotes(), bots()])
    const now = Date.now()
    const cliError = enrichment ? null : (sources.health().find((h) => h.source === 'cli')?.error ?? 'orca worktree ps failed')
    const local = {
      ...buildSnapshot(ws.list, enrichment?.worktrees ?? null, now, cliError, enrichment?.at),
      bots: buildBots(botData, enrichment?.worktrees ?? null, now)
    }
    latest = {
      ...mergeSnapshots(
        local,
        paired.map((r) => remoteSnapshot(r.env, r.worktrees, now))
      ),
      ...notices(now, ws, enrichment, botData)
    }
    return latest
  }

  /**
   * What the panel is showing, to check a click against. Orca stops an idle worker and starts a
   * new one on the next request: that one has no snapshot yet, so it reads one first.
   */
  async function current(): Promise<Snapshot | null> {
    try {
      return latest ?? (await snapshot())
    } catch {
      return null
    }
  }

  orca.panels.handle('snapshot', snapshot)

  orca.panels.handle('open', async (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false }
    const { workspaceId, terminalId } = input
    if (typeof workspaceId !== 'string' || (terminalId != null && typeof terminalId !== 'string')) return { ok: false }
    // Orca has no call yet that shows a paired server's workspace in this window.
    if (isRemoteWorkspace(workspaceId)) return { ok: false }
    // Only what the panel shows can be opened: the ids come from the panel, not from Orca.
    const shown = await current()
    if (!shown?.worktrees.some((w) => w.workspaceId === workspaceId)) return { ok: false }
    const isSession = !!terminalId && [...shown.waiting, ...shown.working].some((a) => a.workspaceId === workspaceId && a.terminalId === terminalId)
    if (terminalId && isSession) {
      try {
        const { focused } = await orca.host.call('terminal.focus', { terminalId })
        if (focused) return { ok: true }
      } catch (e) {
        orca.log(`terminal.focus failed, opening the workspace: ${message(e)}`)
      }
    }
    try {
      const result = await orca.host.call('workspace.open', { workspaceId })
      return { ok: result.opened === true }
    } catch (e) {
      orca.log(`workspace.open failed: ${message(e)}`)
      return { ok: false }
    }
  })

  orca.panels.handle('openBot', async (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false }
    const { bot, chatId, workspaceId } = input
    if (typeof bot !== 'string') return { ok: false }
    const shown = await current()
    const row = shown?.bots.find((b) => b.name === bot && b.chatId === (chatId ?? null) && b.workspaceId === (workspaceId ?? null))
    if (!row) return { ok: false }
    let opened = false
    // The bot's home first, so the window shows it; then its chat, made the active tab there.
    if (row.workspaceId) {
      try {
        opened = (await orca.host.call('workspace.open', { workspaceId: row.workspaceId })).opened === true
      } catch (e) {
        orca.log(`workspace.open of bot ${bot} failed: ${message(e)}`)
      }
    }
    if (!row.chatId) return { ok: opened }
    try {
      await orcaCli(['bot', 'chats', 'open', row.chatId, '--bot', bot, '--focus'], CLI_TIMEOUT_MS)
      return { ok: true }
    } catch (e) {
      orca.log(`orca bot chats open ${row.chatId} failed: ${message(e)}`)
      return { ok: opened }
    }
  })
}
