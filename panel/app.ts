// Pit Wall's visual panel: an org chart of what you launched (you → projects → open sessions),
// who is waiting on you, and every worktree. It reads everything from the plugin's worker.
import '../src/protocol'
import type { FrameEvents } from 'orca/frame'
import { isRemoteWorkspace, type AgentRow, type BotRow, type PrInfo, type RowState, type Snapshot, type WorktreeRow } from '../src/protocol'
import { short } from '../src/time'
import {
  buildView,
  canBeSeen,
  groupWorktrees,
  isSeenRow,
  pruneSeen,
  seenKey,
  type ProjectWorktrees,
  type PrRow,
  type Seen,
  type View
} from '../src/view'

const REFRESH_MS = 5000
/** How often to ask Orca which workspace is focused, in case `workspace.changed` did not arrive. */
const FOCUS_POLL_MS = 1000
const EVENT_DEBOUNCE_MS = 400
/** Version 2 keys carry the workspace (and so the server): the old ones could not tell two servers apart. */
const SEEN_KEY = 'seen-v2'
/** Seen marks are forgotten when their session closes; past this many they are tidied even on a partial read. */
const SEEN_MAX = 2000
/** Warnings drawn one by one; the rest are counted. */
const MAX_NOTES = 3
/** Longest animation period in index.html; every other period divides it. */
const ANIM_MS = 3200
type Tab = 'overview' | 'sessions' | 'worktrees' | 'prs'

const STATE: Record<RowState, { tag: string; color: string; legend: string }> = {
  blocked: { tag: 'PERMISSION', color: 'var(--c-blocked)', legend: 'needs permission' },
  waiting: { tag: 'QUESTION', color: 'var(--c-waiting)', legend: 'question' },
  idle: { tag: 'IDLE', color: 'var(--c-idle)', legend: 'idle' },
  done: { tag: 'DONE', color: 'var(--c-done)', legend: 'done' },
  working: { tag: 'WORKING', color: 'var(--c-working)', legend: 'working' }
}

const app = document.getElementById('app') as HTMLElement
let snap: Snapshot | null = null
let seen: Seen = {}
let tab: Tab = 'overview'
let error: string | null = null
let lastOk = 0
/** What Orca says is focused now (`workspace.changed`); null when nothing is. */
type Focus = FrameEvents['workspace.changed']['context']
let focus: Focus = null
/** The snapshot id of the focused workspace, worked out once per draw. */
let here: string | null = null
/**
 * The terminal of the session last opened from this panel. Orca says which workspace is focused
 * but not which of its tabs, so when that workspace has several sessions this one is marked.
 */
let lastOpened: string | null = null
/** How many sessions the focused workspace has, worked out once per draw. */
let hereSessions = 0
/** Rows by id, for clicks: the DOM only carries the id. */
let rows = new Map<string, AgentRow>()
/** Bot rows by key, for clicks. Rebuilt on every draw. */
let bots = new Map<string, BotRow>()
/** Each worktree's PR, so a session can show the one where it works. Rebuilt on every draw. */
let prByWorkspace = new Map<string, PrInfo>()

// ---------- data ----------

let inFlight = false
/** Asked for while one was on its way: that answer may predate what changed, so another follows it. */
let again = false
async function refresh(): Promise<void> {
  if (inFlight) {
    again = true
    return
  }
  inFlight = true
  try {
    snap = await orca.plugin.request('snapshot', undefined, { timeoutMs: 20000 })
    lastOk = Date.now()
    error = null
    // With a source down a session can be missing without having closed: forget nothing then.
    const pruned = snap.incomplete && Object.keys(seen).length < SEEN_MAX ? null : pruneSeen(snap, seen)
    if (pruned) await saveSeen(pruned)
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
  } finally {
    inFlight = false
    render()
    if (again) {
      again = false
      void refresh()
    }
  }
}

async function loadSeen(): Promise<void> {
  try {
    const value = await orca.storage.get(SEEN_KEY)
    seen = value && typeof value === 'object' && !Array.isArray(value) ? (value as Seen) : {}
  } catch {
    seen = {}
  }
}

async function saveSeen(next: Seen): Promise<void> {
  seen = next
  try {
    await orca.storage.set(SEEN_KEY, next)
  } catch (e) {
    console.error('[pit-wall] could not save seen sessions', e)
  }
}

async function openRow(row: AgentRow): Promise<void> {
  if (row.host) return // No navigation occurred, so this session must remain unread.
  if (await open(row.workspaceId, row.terminalId)) {
    lastOpened = row.sessionId
    if (canBeSeen(row)) await saveSeen({ ...seen, [seenKey(row)]: true })
    render()
  }
}

async function open(workspaceId: string, terminalId?: string | null): Promise<boolean> {
  if (isRemoteWorkspace(workspaceId)) return false
  try {
    // Never `undefined`: Orca refuses a request that carries one.
    const result = await orca.plugin.request('open', { workspaceId, terminalId: terminalId ?? null })
    if (!result.ok) throw new Error('Orca did not open the session')
    return true
  } catch (e) {
    error = `Could not open: ${e instanceof Error ? e.message : String(e)}`
    render()
    return false
  }
}

function openBot(b: BotRow): void {
  if (!b.chatId && !b.workspaceId) return
  orca.plugin.request('openBot', { bot: b.name, chatId: b.chatId, workspaceId: b.workspaceId }).then(
    ({ ok }) => {
      if (ok) return
      error = `Could not open ${b.name}: open it from Orca's Bots.`
      render()
    },
    (e: unknown) => {
      error = `Could not open ${b.name}: ${e instanceof Error ? e.message : String(e)}`
      render()
    }
  )
}

/**
 * Which snapshot workspace is the one open in Orca. The context's id is not always the id
 * `workspace.list` uses, so its terminals and then its name and branch settle it.
 */
function focusedWorkspace(s: Snapshot, f: Focus): string | null {
  if (!f) return null
  if (f.workspaceId && s.worktrees.some((w) => w.workspaceId === f.workspaceId)) return f.workspaceId
  const terminals = new Set(f.terminals.map((t) => t.id))
  const byTerminal = [...s.waiting, ...s.working].find((a) => a.terminalId && terminals.has(a.terminalId))
  if (byTerminal) return byTerminal.workspaceId
  const branch = f.branch.replace(/^refs\/heads\//, '')
  const byName = s.worktrees.filter((w) => w.name === f.displayName && (!branch || w.branch === branch))
  return byName.length === 1 ? byName[0].workspaceId : null
}

/** Opens a PR in the browser. Orca asks the first time for a host the plugin has not opened before. */
function openPr(url: string): void {
  if (!orca.shell) {
    error = 'Opening links needs the Orca desktop app.'
    render()
    return
  }
  orca.shell.openExternal(url).catch((e: unknown) => {
    error = `Could not open the PR: ${e instanceof Error ? e.message : String(e)}`
    render()
  })
}

const isHere = (workspaceId: string): string => (workspaceId === here ? ' here' : '')
/** A session is open now when its workspace is and, if that workspace has several, it was the last opened here. */
const sessionIsHere = (a: AgentRow): boolean =>
  a.workspaceId === here && (hereSessions <= 1 || a.sessionId === lastOpened)
const HERE_TITLE = ' · open now'

// ---------- html helpers ----------

const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

const ago = (at: number | null): string => (at ? short(at, Date.now()) : '')

const where = (a: { project: string; workspace: string }): string =>
  a.project === a.workspace ? a.project : `${a.project} › ${a.workspace}`

const initial = (s: string): string => esc((s.trim()[0] ?? '?').toUpperCase())

function rowId(a: AgentRow): string {
  rows.set(a.key, a)
  return esc(a.key)
}

// ---------- pieces ----------

/** Classes for a row by its state; a session you've already seen stays still. */
function live(state: RowState, isSeen: boolean): string {
  return isSeen ? ' seen' : ` s-${state}`
}

const LOCK =
  '<svg viewBox="0 0 24 26" fill="currentColor"><path d="M6 10V7a6 6 0 0 1 12 0v3h1a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V12a2 2 0 0 1 2-2h1zm3 0h6V7a3 3 0 0 0-6 0v3z"/></svg>'
const CHECK =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5l3.2 3L13 4.5"/></svg>'

/** The state's shape: what it is reads from the shape, motion only where something is happening. */
function icon(state: RowState): string {
  const inner =
    state === 'working'
      ? '<i></i><i></i><i></i>'
      : state === 'waiting'
        ? '?'
        : state === 'blocked'
          ? LOCK
          : state === 'done'
            ? CHECK
            : '<span class="dot"></span>'
  return `<span class="ic ic-${state}" style="--c:${STATE[state].color}">${inner}</span>`
}

/** A finished session you haven't opened yet. Only the org chart says so: the lists already split new from seen. */
const isNew = (a: AgentRow, isSeen: boolean): boolean => a.state === 'done' && !isSeen
const NEW = '<span class="new">NEW</span>'
/** A headless session Orca runs as a worker: no terminal, a click opens its workspace. */
const WORKER = '<span class="worker" title="Headless worker: no terminal, opens its workspace">WORKER</span>'
/** A session or worktree on a paired Orca server: its name. Orca can't show it here yet, so a click opens nothing. */
const hostTag = (host: string | undefined, dismissable = false): string =>
  host
    ? `<span class="worker" title="${esc(`On ${host}, a paired Orca server: open it from Orca's sidebar`)}">${esc(host.toUpperCase())}</span>`
    : ''
const worker = (a: AgentRow): string => (a.headless ? WORKER : '') + hostTag(a.host, canBeSeen(a))

const PR_GLYPH =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="M6 9v12"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/></svg>'

/**
 * The session's PR, a link to GitHub; nothing when its worktree has none. A button of its own
 * right after the session's button (one button can't hold another); index.html draws it inside
 * the session's row.
 */
function prLine(a: AgentRow): string {
  const pr = prByWorkspace.get(a.workspaceId)
  if (!pr) return ''
  const label = `${PR_GLYPH}<b>#${esc(String(pr.number))}</b>`
  return pr.url
    ? `<button class="pr-line" type="button" data-pr="${esc(pr.url)}" title="${esc(`Open ${pr.url} · ${pr.title}`)}">${label}<span class="arrow">↗</span></button>`
    : `<span class="pr-line" title="${esc(pr.title)}">${label}</span>`
}

function kpi(label: string, value: number, color: string): string {
  return `<div class="kpi${value ? '' : ' zero'}" style="--c:${color}">
    <div class="label">${label}</div><div class="value">${value}</div></div>`
}

function node(a: AgentRow, isSeen: boolean): string {
  const s = STATE[a.state]
  const atHere = sessionIsHere(a)
  return `<button class="node${live(a.state, isSeen)}${atHere ? ' here' : ''}" data-row="${rowId(a)}"
      title="${esc(`${s.tag} · ${a.title} · ${where(a)}${atHere ? HERE_TITLE : ''}`)}">
    ${icon(a.state)}
    <span class="body"><span class="title trunc">${esc(a.title)}</span>${
      a.workspace !== a.project ? `<span class="wt-name trunc">${esc(a.workspace)}</span>` : ''
    }</span>
    ${worker(a)}${isNew(a, isSeen) ? NEW : ''}<span class="ago">${ago(a.since)}</span>
  </button>${prLine(a)}`
}

function office(o: View['offices'][number]): string {
  const color = o.fresh ? 'var(--c-waiting)' : o.working ? 'var(--c-working)' : 'var(--c-done)'
  const parts = [
    o.fresh ? `${o.fresh} waiting` : '',
    o.working ? `${o.working} working` : '',
    o.seen ? `${o.seen} seen` : ''
  ].filter(Boolean)
  return `<div class="office${o.fresh ? ' hot' : ''}" data-office>
    <div class="office-head">
      <span class="office-icon" style="--c:${color}">${initial(o.project)}</span>
      <div class="trunc"><b class="trunc">${esc(o.project)}</b><small>${parts.join(' · ')}</small></div>
    </div>
    ${o.sessions.map((a) => node(a, isSeenRow(a, seen))).join('')}
  </div>`
}

function item(a: AgentRow, isSeen = false): string {
  const s = STATE[a.state]
  const detail =
    a.state === 'working'
      ? a.activity
      : a.state === 'idle'
        ? 'Idle at the prompt, waiting for you'
        : a.lastMessage
          ? `“${a.lastMessage}”`
          : null
  return `<button class="item${live(a.state, isSeen)}" style="--c:${s.color}" data-row="${rowId(a)}">
    <div class="top">${icon(a.state)}<span class="tag">${s.tag}</span><span class="title trunc">${esc(a.title)}</span>${worker(a)}<span class="ago">${ago(a.since)}</span></div>
    <div class="sub trunc">${esc(where(a))}</div>
    ${detail ? `<div class="msg trunc">${esc(detail)}</div>` : ''}
  </button>${prLine(a)}`
}

/** A bot that needs you or is busy: one row per bot, a click opens its chat. */
function botItem(b: BotRow): string {
  bots.set(b.key, b)
  const s = STATE[b.state]
  const counts = [b.needsYou ? `${b.needsYou} need${b.needsYou === 1 ? 's' : ''} you` : '', b.running ? `${b.running} running` : '']
    .filter(Boolean)
    .join(' · ')
  const canOpen = !!(b.chatId || b.workspaceId)
  const tip = !canOpen
    ? `${b.name}: no chat to open from here, open it from Orca's Bots`
    : b.chatId
      ? `Open ${b.name}'s chat`
      : `Open ${b.name}'s home`
  return `<button class="item${live(b.state, false)}" style="--c:${s.color}"${
    canOpen ? ` data-bot="${esc(b.key)}"` : ' aria-disabled="true"'
  } title="${esc(tip)}">
    <div class="top">${icon(b.state)}<span class="tag">${s.tag}</span><span class="title trunc">${esc(b.title)}</span><span class="worker">BOT</span><span class="ago">${ago(b.since)}</span></div>
    <div class="sub trunc">${esc(b.name)}${counts ? ` · ${counts}` : ''}</div>
    ${b.detail ? `<div class="msg trunc">${esc(b.detail)}</div>` : ''}
  </button>`
}

function list(title: string, items: AgentRow[], empty: string, isSeen = false, botRows: BotRow[] = []): string {
  const n = items.length + botRows.length
  return `<h2><span>${title}</span><span>${n}</span></h2>
    ${n ? botRows.map(botItem).join('') + items.map((a) => item(a, isSeen)).join('') : `<div class="empty">${empty}</div>`}`
}

function seenList(view: View): string {
  if (!view.looked.length) return ''
  return `<details><summary><h2><span>Opened, already seen</span><span>${view.looked.length}</span></h2></summary>
    ${view.looked.map((a) => item(a, true)).join('')}</details>`
}

/** A Map, not an object: the state comes from outside, and `constructor` is a key of every object. */
const PR_STATE = new Map<string, [string, string]>([
  ['draft', ['draft', 'var(--muted)']],
  ['open', ['open', 'var(--c-working)']],
  ['merged', ['merged', 'var(--c-done)']],
  ['closed', ['closed', 'var(--muted)']]
])
const CHECKS: Record<string, string> = {
  success: 'var(--c-done)',
  failure: 'var(--c-blocked)',
  pending: 'var(--c-waiting)',
  neutral: 'var(--muted)'
}

function prChips(pr: NonNullable<WorktreeRow['pr']>): string[] {
  const [text, color] = PR_STATE.get(pr.state.toLowerCase()) ?? [pr.state, 'var(--muted)']
  const chips = [`<span class="chip c" style="--c:${color}">PR #${esc(String(pr.number))} ${esc(text)}</span>`]
  if (pr.checks && pr.total)
    chips.push(`<span class="chip c" style="--c:${CHECKS[pr.checks]}">checks ${esc(String(pr.passed))}/${esc(String(pr.total))}</span>`)
  return chips
}

function agentChips(w: WorktreeRow): string[] {
  const chips: string[] = []
  if (w.agentsWaiting)
    chips.push(`<span class="chip c" style="--c:var(--c-waiting)"><span class="dot"></span>${w.agentsWaiting} waiting</span>`)
  if (w.agentsWorking)
    chips.push(`<span class="chip c" style="--c:var(--c-working)">${icon('working')}${w.agentsWorking} working</span>`)
  return chips
}

function worktree(w: WorktreeRow): string {
  // The project is the group's header, so only a branch that differs from the name is worth repeating.
  const sub = w.branch && w.branch !== w.name ? w.branch : ''
  const chips = [...(w.pr ? prChips(w.pr) : []), ...agentChips(w)]
  return `<button class="wt${isHere(w.workspaceId)}" data-ws="${esc(w.workspaceId)}"${
    w.workspaceId === here ? ` title="${esc(w.name + HERE_TITLE)}"` : ''
  }>
    <div class="top"><span class="name trunc">${esc(w.name)}</span>${hostTag(w.host)}<span class="ago">${ago(w.lastActivityAt)}</span></div>
    ${sub ? `<div class="muted trunc">${esc(sub)}</div>` : ''}
    ${chips.length ? `<div class="chips">${chips.join('')}</div>` : ''}
  </button>`
}

// ---------- views ----------

function overview(view: View): string {
  const k = view.kpis
  const legend = (['blocked', 'waiting', 'idle', 'done', 'working'] as RowState[])
    .map((s) => `<span>${icon(s)}${STATE[s].legend}</span>`)
    .join('')
  return `
    <div class="kpis">
      ${kpi('Waiting on you', k.fresh, 'var(--c-waiting)')}
      ${kpi('Working', k.working, 'var(--c-working)')}
      ${kpi('Idle', k.idle, 'var(--c-idle)')}
      ${kpi('Sessions', k.sessions, 'var(--c-done)')}
      ${kpi('Projects', k.projects, 'var(--c-done)')}
      ${kpi('Worktrees', k.worktrees, 'var(--muted)')}
    </div>
    <div class="chart" id="chart">
      <svg class="wires" id="wires"></svg>
      <div class="me" id="me"><span class="badge">YOU</span>
        <div><b>You · in command</b><small>${k.sessions} open session${k.sessions === 1 ? '' : 's'}</small></div></div>
      ${
        view.offices.length
          ? `<div class="offices">${view.offices.map(office).join('')}</div>`
          : `<div class="empty">No open sessions.</div>`
      }
      <div class="legend">${legend}</div>
    </div>
    ${todo(view)}
    <p class="hint">Click a session → jump to its terminal; a bot → its chat. Finished sessions you open move to “already seen”.</p>`
}

const TODO_ROWS = 6
/** What tells one focusable element of the panel from another, across redraws. */
const FOCUS_ATTRS = ['data-row', 'data-bot', 'data-ws', 'data-tab', 'data-pr'] as const

/** Bots that need you, then the sessions that have waited longest, at most six rows; the Sessions tab has the rest. */
function todo(view: View): string {
  const sessionRows = view.fresh.slice(0, Math.max(0, TODO_ROWS - view.botsNeedYou.length))
  const botRows = view.botsNeedYou.slice(0, TODO_ROWS)
  const shown = sessionRows.length + botRows.length
  const all = view.kpis.fresh
  return `<h2><span>What to do now</span><span>${all}</span></h2>
    ${shown ? botRows.map(botItem).join('') + sessionRows.map((a) => item(a)).join('') : '<div class="empty">Nothing new. All seen or working.</div>'}
    ${all > shown ? `<button class="hint" data-tab="sessions">See all ${all} →</button>` : ''}`
}

function sessions(view: View): string {
  return `
    ${list('Waiting on you', view.fresh, 'Nothing new. All seen or working.', false, view.botsNeedYou)}
    ${list('Working now', view.working, 'No active agents.', false, view.botsWorking)}
    ${seenList(view)}`
}

function worktreeGroup(g: ProjectWorktrees): string {
  const color = g.waiting ? 'var(--c-waiting)' : g.working ? 'var(--c-working)' : 'var(--muted)'
  const parts = [
    `${g.worktrees.length} worktree${g.worktrees.length === 1 ? '' : 's'}`,
    g.waiting ? `${g.waiting} waiting` : '',
    g.working ? `${g.working} working` : ''
  ].filter(Boolean)
  return `<section class="wt-group${g.waiting ? ' hot' : ''}">
    <div class="office-head wt-head">
      <span class="office-icon" style="--c:${color}">${initial(g.project)}</span>
      <div class="trunc"><b class="trunc">${esc(g.project)}</b><small>${parts.join(' · ')}</small></div>
    </div>
    ${g.worktrees.map(worktree).join('')}
  </section>`
}

function worktrees(s: Snapshot): string {
  const groups = groupWorktrees(s.worktrees)
  return `<h2><span>Worktrees by project</span><span>${s.worktrees.length}</span></h2>${groups.map(worktreeGroup).join('')}`
}

function prItem(w: PrRow, color: string, dim = false): string {
  const chips = [...prChips(w.pr), ...agentChips(w)]
  return `<button class="item${dim ? ' seen' : ''}" style="--c:${color}" data-ws="${esc(w.workspaceId)}" title="${esc(w.pr.title)}">
    <div class="top"><span class="title trunc">${esc(w.pr.title)}</span><span class="ago">${ago(w.lastActivityAt)}</span></div>
    <div class="sub trunc">${esc(where({ project: w.project, workspace: w.name }))}</div>
    <div class="chips">${chips.join('')}</div>
  </button>`
}

function prList(title: string, items: PrRow[], color: string): string {
  if (!items.length) return ''
  return `<h2><span>${title}</span><span>${items.length}</span></h2>${items.map((w) => prItem(w, color)).join('')}`
}

function prs(view: View): string {
  const p = view.prs
  const finished = p.finished.length
    ? `<details><summary><h2><span>Merged or closed</span><span>${p.finished.length}</span></h2></summary>
      ${p.finished.map((w) => prItem(w, 'var(--line)', true)).join('')}</details>`
    : ''
  if (!p.active && !finished) return `<div class="empty">No pull requests in your worktrees.</div>`
  return `
    ${prList('Checks failing', p.failing, 'var(--c-blocked)')}
    ${prList('Checks running', p.pending, 'var(--c-waiting)')}
    ${prList('Ready for review', p.ready, 'var(--c-done)')}
    ${prList('Drafts', p.drafts, 'var(--muted)')}
    ${p.active ? '' : `<div class="empty">No open pull requests.</div>`}
    ${finished}
    <p class="hint">Click a PR → open its worktree.</p>`
}

function header(): string {
  const live = liveText()
  return `<header>
    <div class="brand"><span class="logo">P</span>PIT WALL</div>
    <div class="live${live.ok ? '' : ' off'}" id="live"><span class="dot"></span>${esc(live.text)}</div>
  </header>`
}

function tabs(view: View): string {
  const t = (id: Tab, label: string, n?: number) =>
    `<button role="tab" data-tab="${id}" aria-selected="${tab === id}">${label}${n !== undefined ? `<span class="n">${n}</span>` : ''}</button>`
  return `<nav role="tablist">${t('overview', 'Overview')}${t('sessions', 'Sessions', view.kpis.fresh)}${t('worktrees', 'Worktrees', view.kpis.worktrees)}${t('prs', 'PRs', view.prs.active)}</nav>`
}

/**
 * A redraw replaces the panel's HTML. One that lands between pressing and releasing the mouse removes
 * the element you pressed, so the click never fires and you have to click again. Redraws asked for
 * while the pointer is down wait until just after the click.
 */
let pressing = false
let redrawHeld = false

app.addEventListener('pointerdown', () => {
  pressing = true
})
for (const type of ['pointerup', 'pointercancel'] as const) {
  window.addEventListener(type, () => {
    if (!pressing) return
    pressing = false
    // The click fires after pointerup: redraw on the next task, once it has been handled.
    if (redrawHeld) setTimeout(render, 0)
    redrawHeld = false
  })
}

function render(): void {
  if (pressing) {
    redrawHeld = true
    return
  }
  draw()
}

function draw(): void {
  rows = new Map()
  bots = new Map()
  prByWorkspace = new Map(snap ? snap.worktrees.flatMap((w) => (w.pr ? [[w.workspaceId, w.pr] as const] : [])) : [])
  if (!snap) {
    app.innerHTML = error
      ? `${header()}<div class="alert" style="--c:var(--c-blocked)">Could not read Orca: ${esc(error)}</div>`
      : `${header()}<p class="muted">Loading…</p>`
    return
  }
  const view = buildView(snap, seen)
  here = focusedWorkspace(snap, focus)
  hereSessions = [...snap.waiting, ...snap.working].filter((a) => a.workspaceId === here).length
  const notes = [...(snap.remoteErrors ?? []).map((e) => `Paired server ${e}`), ...(snap.warnings ?? [])]
  const note = (text: string): string => `<div class="alert" style="--c:var(--c-waiting)">${esc(text)}</div>`
  const alerts = [
    error ? `<div class="alert" style="--c:var(--c-blocked)">${esc(error)}</div>` : '',
    snap.enrichmentError ? note(`No PRs or last messages: “orca worktree ps” failed (${snap.enrichmentError}).`) : '',
    ...notes.slice(0, MAX_NOTES).map(note),
    notes.length > MAX_NOTES ? note(`…and ${notes.length - MAX_NOTES} more warning${notes.length - MAX_NOTES === 1 ? '' : 's'}.`) : ''
  ].join('')
  const body =
    tab === 'overview'
      ? overview(view)
      : tab === 'sessions'
        ? sessions(view)
        : tab === 'worktrees'
          ? worktrees(snap)
          : prs(view)
  // Keep the reader where they were across the 5 s redraws.
  const y = window.scrollY
  const openDetails = !!app.querySelector('details[open]')
  // Every animation shares one clock, so a redraw continues them instead of restarting them.
  document.documentElement.style.setProperty('--phase', `-${Date.now() % ANIM_MS}ms`)
  // The redraw replaces every element: keyboard focus goes back to the one that stands for the same thing.
  // A session is drawn in the org chart and again in the list, so which of its copies had it counts too.
  const active = document.activeElement as HTMLElement | null
  const attr = active ? FOCUS_ATTRS.find((key) => active.hasAttribute(key)) : undefined
  const value = attr && active ? active.getAttribute(attr) : null
  const copies = (): HTMLElement[] =>
    attr ? Array.from(app.querySelectorAll<HTMLElement>(`[${attr}]`)).filter((el) => el.getAttribute(attr) === value) : []
  const nth = active ? copies().indexOf(active) : -1
  app.innerHTML = header() + tabs(view) + alerts + body
  if (nth >= 0) {
    const now = copies()
    ;(now[nth] ?? now[0])?.focus({ preventScroll: true })
  }
  if (openDetails) app.querySelector('details')?.setAttribute('open', '')
  window.scrollTo(0, y)
  layoutChart()
}

/** Masonry for the project boxes, then the wires to them. */
function layoutChart(): void {
  packOffices()
  drawWires()
}

const OFFICE_ROW_PX = 2
const OFFICE_GAP_PX = 12

/** Each project box spans as many grid rows as it is tall, so short ones don't stretch to a tall neighbour. */
function packOffices(): void {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-office]'))) {
    const rows = Math.ceil((el.getBoundingClientRect().height + OFFICE_GAP_PX) / OFFICE_ROW_PX)
    el.style.gridRowEnd = `span ${rows}`
  }
}

/** Curved wires from you to each project, as on an org chart. */
function drawWires(): void {
  const chart = document.getElementById('chart')
  const svg = document.getElementById('wires')
  const me = document.getElementById('me')
  if (!chart || !svg || !me) return
  const box = chart.getBoundingClientRect()
  const m = me.getBoundingClientRect()
  const x0 = m.left + m.width / 2 - box.left
  const y0 = m.bottom - box.top
  const paths = Array.from(chart.querySelectorAll<HTMLElement>('[data-office]')).map((el) => {
    const r = el.getBoundingClientRect()
    const x1 = r.left + r.width / 2 - box.left
    const y1 = r.top - box.top
    const mid = (y0 + y1) / 2
    return `<path d="M${x0},${y0} C${x0},${mid} ${x1},${mid} ${x1},${y1}" />`
  })
  svg.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`)
  svg.innerHTML = paths.join('')
}

// ---------- events ----------

app.addEventListener('click', (event) => {
  // A session's PR link is a button of its own: it opens the PR, not the terminal.
  const pr = (event.target as HTMLElement).closest<HTMLElement>('[data-pr]')
  if (pr?.dataset.pr) {
    openPr(pr.dataset.pr)
    return
  }
  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-row],[data-bot],[data-ws],[data-tab]')
  if (!target) return
  if (target.dataset.tab) {
    tab = target.dataset.tab as Tab
    window.scrollTo(0, 0)
    render()
  } else if (target.dataset.row) {
    const row = rows.get(target.dataset.row)
    if (row) openRow(row)
  } else if (target.dataset.bot) {
    const b = bots.get(target.dataset.bot)
    if (b) openBot(b)
  } else if (target.dataset.ws) {
    open(target.dataset.ws)
  }
})

new ResizeObserver(() => layoutChart()).observe(document.body)

/** "live · 13:58:02" while data is fresh; otherwise how old it is. */
function liveText(): { text: string; ok: boolean } {
  const stale = !lastOk || Date.now() - lastOk > 3 * REFRESH_MS
  if (error || stale) {
    return { text: lastOk ? `no data · last update ${short(lastOk, Date.now())} ago` : 'offline', ok: false }
  }
  return { text: `live · ${new Date().toLocaleTimeString('en-GB', { hour12: false })}`, ok: true }
}

setInterval(() => {
  const live = document.getElementById('live')
  if (!live) return
  const { text, ok } = liveText()
  live.classList.toggle('off', !ok)
  live.lastChild!.textContent = text
}, 1000)

setInterval(() => {
  if (document.visibilityState === 'visible') void refresh()
}, REFRESH_MS)

let debounce: ReturnType<typeof setTimeout> | undefined
orca.on('agent.status.changed', () => {
  clearTimeout(debounce)
  debounce = setTimeout(() => void refresh(), EVENT_DEBOUNCE_MS)
})
orca.on('workspace.changed', ({ context }) => setFocus(context))

/** Redraws only when the focused workspace or its terminals really changed. */
function setFocus(context: Focus): void {
  if (JSON.stringify(context) === JSON.stringify(focus)) return
  focus = context
  render()
}

// Switching worktree from Orca's menus does not always send `workspace.changed`, so ask too.
setInterval(() => {
  if (document.visibilityState !== 'visible') return
  orca.host.call('workspace.readContext', {}).then(setFocus, (e: unknown) => {
    console.error('[pit-wall] could not read the focused workspace', e)
  })
}, FOCUS_POLL_MS)
orca.on('theme', () => layoutChart())
orca.storage.onDidChange(({ key }) => {
  if (key === SEEN_KEY) void loadSeen().then(render)
})

render()
void loadSeen().then(refresh)
