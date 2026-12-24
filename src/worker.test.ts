import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

// Keep the test away from the real `orca` CLI: enrichment fails and the API data still shows.
;(globalThis as unknown as { process: { env: Record<string, string> } }).process.env.PIT_WALL_ORCA_BIN =
  '/nonexistent/orca'

/**
 * The fake CLI is a Node script. Windows cannot exec a `.mjs` file directly, and Node refuses to
 * spawn a `.cmd` without a shell, so the tests that need a child CLI only run on macOS and Linux.
 */
const canRunFakeCli =
  (globalThis as unknown as { process: { platform: string } }).process.platform !== 'win32'

const workspaces = {
  workspaces: [
    {
      id: 'identity:wt2:local:aaa',
      kind: 'worktree',
      name: 'menu-top',
      project: 'storefront',
      projectId: 'p1',
      path: '/w/menu-top',
      branch: 'feature/menu-top',
      hostId: 'local',
      status: { state: 'active', unread: false, terminalCount: 1, lastActivityAt: 5 }
    }
  ],
  truncated: false
}

const agents = {
  agents: [
    { terminalId: 'term_1', title: 'Tarea', agent: 'claude', state: 'blocked', stateStartedAt: 1 }
  ]
}

test('snapshot reads workspaces and their agents through the API', async () => {
  const host = mockHost({
    results: { 'workspace.list': workspaces, 'agents.list': agents, 'terminal.list': { terminals: [{ id: 'term_1' }], truncated: false } }
  })
  const worker = await mountWorker(main, { host })
  const snap = await worker.request('snapshot')
  assert.deepEqual(
    snap.waiting.map((a) => [a.project, a.workspace, a.title, a.state, a.terminalId]),
    [['storefront', 'menu-top', 'Tarea', 'blocked', 'term_1']]
  )
  assert.equal(snap.worktrees.length, 1)
  // The reason is words for the panel, never a command line.
  assert.equal(snap.enrichmentError, 'orca not found (/nonexistent/orca)')
  // An Orca with no CLI has no paired servers or bots to list: nothing to warn about.
  assert.deepEqual([snap.remoteErrors, snap.warnings], [[], ['Paired servers: orca not found (/nonexistent/orca)', 'Bots: orca not found (/nonexistent/orca)']])
  assert.deepEqual(host.callsOf('workspace.list')[0], { includeStatus: true })
  assert.deepEqual(host.callsOf('agents.list')[0], { workspaceId: 'identity:wt2:local:aaa' })
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('snapshot leaves out agents whose terminal is no longer open', async () => {
  const host = mockHost({
    results: {
      'workspace.list': workspaces,
      'agents.list': {
        agents: [
          { terminalId: 'term_1', title: 'Abierta', agent: 'claude', state: 'done', stateStartedAt: 1 },
          { terminalId: 'term_closed', title: 'Cerrada', agent: 'claude', state: 'done', stateStartedAt: 2 }
        ]
      },
      'terminal.list': { terminals: [{ id: 'term_1', title: 'claude' }], truncated: false }
    }
  })
  const worker = await mountWorker(main, { host })
  const snap = await worker.request('snapshot')
  assert.deepEqual(snap.waiting.map((a) => a.title), ['Abierta'])
  assert.deepEqual(host.callsOf('terminal.list')[0], { workspaceId: 'identity:wt2:local:aaa' })
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('snapshot keeps every agent when Orca cannot list the open terminals', async () => {
  for (const terminals of [hostError('unknown_method'), { terminals: [], truncated: true }]) {
    const host = mockHost({
      results: { 'workspace.list': workspaces, 'agents.list': agents, 'terminal.list': terminals }
    })
    const worker = await mountWorker(main, { host })
    const snap = await worker.request('snapshot')
    assert.deepEqual(snap.waiting.map((a) => a.terminalId), ['term_1'])
    // One line when a list was cut; none on an Orca that has no `terminal.list` at all.
    assert.equal(snap.warnings.length, 'terminals' in terminals ? 3 : 2)
    await worker.deactivate()
  }
})


const terminals = { terminals: [{ id: 'term_1' }], truncated: false }
const WS = workspaces.workspaces[0].id

test('open focuses the terminal when there is one', async () => {
  const host = mockHost({
    results: { 'workspace.list': workspaces, 'agents.list': agents, 'terminal.list': terminals, 'terminal.focus': { focused: true }, 'workspace.open': { opened: true } }
  })
  const worker = await mountWorker(main, { host })
  await worker.request('snapshot')
  assert.deepEqual(await worker.request('open', { workspaceId: WS, terminalId: 'term_1' }), { ok: true })
  assert.deepEqual(host.callsOf('terminal.focus'), [{ terminalId: 'term_1' }])
  assert.equal(host.callsOf('workspace.open').length, 0)
  await worker.deactivate()
})

test('open falls back to the workspace when the terminal is gone', async () => {
  for (const focus of [{ focused: false }, hostError('not_found')]) {
    const host = mockHost({
      results: { 'workspace.list': workspaces, 'agents.list': agents, 'terminal.list': terminals, 'terminal.focus': focus, 'workspace.open': { opened: true } }
    })
    const worker = await mountWorker(main, { host })
    await worker.request('snapshot')
    assert.deepEqual(await worker.request('open', { workspaceId: WS, terminalId: 'term_1' }), { ok: true })
    assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: WS }])
    await worker.deactivate()
  }
})

test('open shows the workspace when there is no terminal to focus', async () => {
  const host = mockHost({
    results: { 'workspace.list': workspaces, 'agents.list': agents, 'terminal.list': terminals, 'terminal.focus': { focused: true }, 'workspace.open': { opened: true } }
  })
  const worker = await mountWorker(main, { host })
  await worker.request('snapshot')
  // A worktree or PR row and a headless worker send no terminal; a terminal that is not one of
  // this workspace's sessions is never focused.
  for (const terminalId of [null, undefined, 'term_other']) {
    assert.deepEqual(await worker.request('open', { workspaceId: WS, terminalId }), { ok: true })
  }
  assert.equal(host.callsOf('workspace.open').length, 3)
  assert.equal(host.callsOf('terminal.focus').length, 0)
  await worker.deactivate()
})

test('open only opens what the panel shows, and says when Orca could not', async () => {
  const host = mockHost({
    results: { 'workspace.list': workspaces, 'agents.list': agents, 'terminal.list': terminals, 'terminal.focus': { focused: true }, 'workspace.open': hostError('action_failed') }
  })
  const worker = await mountWorker(main, { host })
  await worker.request('snapshot')
  assert.deepEqual(await worker.request('open', { workspaceId: 'unknown', terminalId: 'term_1' }), { ok: false })
  assert.deepEqual(await worker.request('open', { workspaceId: 7 as unknown as string }), { ok: false })
  assert.deepEqual(await worker.request('openBot', { bot: 'invented', chatId: 'other' }), { ok: false })
  assert.deepEqual(host.callsOf('terminal.focus'), [])
  assert.deepEqual(host.callsOf('workspace.open'), [])
  assert.deepEqual(await worker.request('open', { workspaceId: WS }), { ok: false })
  assert.equal(host.callsOf('workspace.open').length, 1)
  await worker.deactivate()
})

test('a worker that has just started answers a click: it reads what the panel shows first', async () => {
  // Orca stops an idle worker and starts a new one on the next request, which can be a click.
  const host = mockHost({
    results: { 'workspace.list': workspaces, 'agents.list': agents, 'terminal.list': terminals, 'terminal.focus': { focused: true }, 'workspace.open': { opened: true } }
  })
  const worker = await mountWorker(main, { host })
  assert.deepEqual(await worker.request('open', { workspaceId: WS, terminalId: 'term_1' }), { ok: true })
  assert.deepEqual(host.callsOf('terminal.focus'), [{ terminalId: 'term_1' }])
  await worker.deactivate()
  // With nothing to read, nothing is opened.
  const blind = mockHost({ results: { 'terminal.focus': { focused: true }, 'workspace.open': { opened: true } } })
  const other = await mountWorker(main, { host: blind })
  assert.deepEqual(await other.request('open', { workspaceId: 'w1', terminalId: 'term_1' }), { ok: false })
  assert.deepEqual([blind.callsOf('terminal.focus').length, blind.callsOf('workspace.open').length], [0, 0])
  await other.deactivate()
})

test('snapshot fails when Orca cannot list the workspaces at all, and keeps the last list through a hiccup', async () => {
  const host = mockHost({ results: { 'workspace.list': hostError('unavailable'), 'agents.list': agents, 'terminal.list': terminals } })
  const worker = await mountWorker(main, { host })
  // Not an empty dashboard: the panel shows the error and keeps what it had.
  await assert.rejects(() => worker.request('snapshot'))
  host.respond('workspace.list', workspaces)
  const first = await worker.request('snapshot')
  assert.deepEqual([first.worktrees.length, first.warnings.length], [1, 2])
  host.respond('workspace.list', hostError('unavailable'))
  const second = await worker.request('snapshot')
  assert.equal(second.worktrees.length, 1)
  assert.equal(second.warnings.length, 3)
  assert.match(second.warnings.find(w => w.startsWith('Worktrees:'))!, /^Worktrees: .*; showing data from \d+\u00a0s ago$/)
  // The panel forgets nothing about sessions while a source is down.
  assert.equal(second.incomplete, true)
  await worker.deactivate()
})

test('a workspace whose agents cannot be read keeps its sessions, and a deleted one leaves no warning behind', async () => {
  const two = { ...workspaces, workspaces: [workspaces.workspaces[0], { ...workspaces.workspaces[0], id: 'identity:wt2:local:bbb', name: 'gone-soon' }] }
  let down = false
  const host = mockHost({
    results: {
      'workspace.list': two,
      'agents.list': ({ workspaceId }: { workspaceId: string }) => {
        if (down && workspaceId === 'identity:wt2:local:bbb') throw hostError('not_found')
        return agents
      },
      'terminal.list': terminals
    }
  })
  const worker = await mountWorker(main, { host })
  assert.equal((await worker.request('snapshot')).waiting.length, 2)
  down = true
  // Once: often a worktree deleted mid-refresh. Its sessions stay; nothing is said yet.
  const once = await worker.request('snapshot')
  assert.deepEqual([once.waiting.length, once.warnings.filter(w => w.startsWith('Sessions'))], [2, ['Sessions of gone-soon could not be read: not_found']])
  const twice = await worker.request('snapshot')
  assert.equal(twice.waiting.length, 2)
  assert.deepEqual(twice.warnings.filter(w => w.startsWith('Sessions')), ['Sessions of gone-soon could not be read: not_found'])
  // Gone from the list: gone from the warnings too.
  host.respond('workspace.list', workspaces)
  const after = await worker.request('snapshot')
  assert.deepEqual([after.waiting.length, after.warnings.filter(w => w.startsWith('Sessions'))], [1, []])
  await worker.deactivate()
})

test('a session in a terminal opened since the last answer still shows when terminal.list fails', async () => {
  const host = mockHost({ results: { 'workspace.list': workspaces, 'agents.list': agents, 'terminal.list': terminals } })
  const worker = await mountWorker(main, { host })
  await worker.request('snapshot')
  host.respond('agents.list', { agents: [...agents.agents, { terminalId: 'term_new', title: 'New', agent: 'claude', state: 'blocked', stateStartedAt: 2 }] })
  host.respond('terminal.list', hostError('rate_limited'))
  const snap = await worker.request('snapshot')
  assert.deepEqual(snap.waiting.map((a) => a.terminalId), ['term_1', 'term_new'])
  await worker.deactivate()
})

const withFakeCli = async (run: () => Promise<void>): Promise<void> => {
  if (!canRunFakeCli) return
  const env = (globalThis as unknown as { process: { env: Record<string, string> } }).process.env
  const before = env.PIT_WALL_ORCA_BIN
  env.PIT_WALL_ORCA_BIN = new URL('./testdata/fake-orca.mjs', import.meta.url).pathname
  env.PIT_WALL_REMOTE_TIMEOUT_MS = '1000'
  try {
    await run()
  } finally {
    env.PIT_WALL_ORCA_BIN = before
    delete env.PIT_WALL_REMOTE_TIMEOUT_MS
  }
}

test('snapshot adds the paired servers that answer and skips the ones that fail or are slow', () =>
  withFakeCli(async () => {
    const host = mockHost({ results: { 'workspace.list': workspaces, 'agents.list': agents, 'workspace.open': { opened: true } } })
    const worker = await mountWorker(main, { host })
    const started = Date.now()
    const snap = await worker.request('snapshot')
    assert.ok(Date.now() - started < 4000, 'a slow server does not hold up the snapshot')
    // Survives the trip to the panel: a PR linked by number alone has no `undefined` fields.
    assert.deepEqual(JSON.parse(JSON.stringify(snap)), snap)
    assert.deepEqual(
      snap.working.map((a) => [a.project, a.workspace, a.title, a.host, a.terminalId]),
      [['api @ colima', 'api-fix', 'Fix the thing', 'colima', null]]
    )
    const remote = snap.worktrees.find((w) => w.host === 'colima')
    assert.equal(remote?.pr?.title, '#4')
    assert.equal(snap.worktrees.length, 2)
    assert.equal(snap.enrichmentError, null)
    // The servers left out say why, by name, so the panel can show it instead of skipping them silently.
    assert.deepEqual(snap.remoteErrors, ['broken: unreachable: worktree ps --environment env-down --json', 'slow: no answer in 1 s'])
    assert.deepEqual(snap.warnings, [])
    assert.equal(snap.incomplete, true)
    // Orca can't show a paired server's workspace here yet: open does nothing.
    const answer = await worker.request('open', { workspaceId: snap.working[0].workspaceId })
    assert.deepEqual(answer, { ok: false })
    assert.equal(host.callsOf('workspace.open').length, 0)
    await worker.deactivate()
  }))

test('a real-shaped `orca worktree ps` answer enriches this machine: PR, checks, title and last message', () =>
  withFakeCli(async () => {
    const host = mockHost({ results: { 'workspace.list': workspaces, 'agents.list': agents, 'terminal.list': terminals } })
    const worker = await mountWorker(main, { host })
    const snap = await worker.request('snapshot')
    assert.equal(snap.enrichmentError, null)
    const local = snap.worktrees.find((w) => !w.host)
    assert.deepEqual([local?.pr?.number, local?.pr?.state, local?.pr?.checks, local?.pr?.passed, local?.pr?.total], [143, 'open', 'success', 6, 6])
    assert.deepEqual(snap.waiting.map((a) => [a.title, a.lastMessage, a.state]), [['Top category', 'May I run the migrations?', 'blocked']])
    await worker.deactivate()
  }))

test("snapshot lists the bots that need you, and openBot opens the bot's home and its chat", () =>
  withFakeCli(async () => {
    const host = mockHost({ results: { 'workspace.list': workspaces, 'agents.list': agents, 'workspace.open': { opened: true } } })
    const worker = await mountWorker(main, { host })
    const snap = await worker.request('snapshot')
    // The home is the folder marked as such, not the first worktree the bot works in.
    assert.deepEqual(
      snap.bots.map((b) => [b.name, b.state, b.title, b.detail, b.chatId, b.workspaceId]),
      [['Otto', 'waiting', '#33 Fix the button', 'Open a PR?', 'chat-33', 'folder:otto']]
    )
    assert.deepEqual(await worker.request('openBot', { bot: 'Otto', chatId: 'chat-33', workspaceId: 'folder:otto' }), { ok: true })
    assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'folder:otto' }])
    // Only a chat and home the panel shows for that bot.
    assert.deepEqual(await worker.request('openBot', { bot: 'Otto', chatId: 'gone', workspaceId: 'folder:otto' }), { ok: false })
    assert.deepEqual(await worker.request('openBot', { bot: 'Otto', chatId: 'chat-33', workspaceId: WS }), { ok: false })
    assert.equal(host.callsOf('workspace.open').length, 1)
    await worker.deactivate()
  }))

test("snapshot still answers when bots can't be read", async () => {
  const host = mockHost({ results: { 'workspace.list': workspaces, 'agents.list': agents } })
  const worker = await mountWorker(main, { host })
  const snap = await worker.request('snapshot')
  assert.deepEqual(snap.bots, [])
  await worker.deactivate()
})
