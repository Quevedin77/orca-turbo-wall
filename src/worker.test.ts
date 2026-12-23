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
  assert.ok(snap.enrichmentError)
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
    await worker.deactivate()
  }
})

test('open rejects identifiers absent from the current snapshot', async () => {
  const host = mockHost({ results: { 'terminal.focus': { focused: true }, 'workspace.open': { opened: true } } })
  const worker = await mountWorker(main, { host })
  assert.deepEqual(await worker.request('open', { workspaceId: 'w1', terminalId: 'term_1' }), { ok: false })
  assert.equal(host.callsOf('terminal.focus').length, 0)
  assert.equal(host.callsOf('workspace.open').length, 0)
  await worker.deactivate()
})

test('snapshot adds the paired servers that answer and skips the ones that fail or are slow', async () => {
  if (!canRunFakeCli) return
  const env = (globalThis as unknown as { process: { env: Record<string, string> } }).process.env
  const before = env.PIT_WALL_ORCA_BIN
  env.PIT_WALL_ORCA_BIN = new URL('./testdata/fake-orca.mjs', import.meta.url).pathname
  env.PIT_WALL_REMOTE_TIMEOUT_MS = '1000'
  try {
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
    // The servers left out say why, so the panel can show it instead of skipping them silently.
    assert.deepEqual(snap.remoteErrors, ['remote:env-down: unreachable: worktree ps --environment env-down --json; last success never', 'remote:env-slow: no answer in 1 s; last success never'])
    // Orca can't show a paired server's workspace here yet: open does nothing.
    const answer = await worker.request('open', { workspaceId: snap.working[0].workspaceId })
    assert.deepEqual(answer, { ok: false })
    assert.equal(host.callsOf('workspace.open').length, 0)
    await worker.deactivate()
  } finally {
    env.PIT_WALL_ORCA_BIN = before
    delete env.PIT_WALL_REMOTE_TIMEOUT_MS
  }
})

test('snapshot lists the bots that need you, and openBot opens the bot\'s chat', async () => {
  if (!canRunFakeCli) return
  const env = (globalThis as unknown as { process: { env: Record<string, string> } }).process.env
  const before = env.PIT_WALL_ORCA_BIN
  env.PIT_WALL_ORCA_BIN = new URL('./testdata/fake-orca.mjs', import.meta.url).pathname
  try {
    const host = mockHost({ results: { 'workspace.list': workspaces, 'agents.list': agents, 'workspace.open': { opened: true } } })
    const worker = await mountWorker(main, { host })
    const snap = await worker.request('snapshot')
    assert.deepEqual(
      snap.bots.map((b) => [b.name, b.state, b.title, b.detail, b.chatId]),
      [['Otto', 'waiting', '#33 Fix the button', 'Open a PR?', 'chat-33']]
    )
    assert.deepEqual(await worker.request('openBot', { bot: 'Otto', chatId: 'chat-33', workspaceId: null }), { ok: true })
    assert.equal(host.callsOf('workspace.open').length, 0)
    // A chat Orca can't open, with no home to fall back on, says so.
    assert.deepEqual(await worker.request('openBot', { bot: 'Otto', chatId: 'gone' }), { ok: false })
    await worker.deactivate()
  } finally {
    env.PIT_WALL_ORCA_BIN = before
  }
})

test('snapshot still answers when bots can\'t be read', async () => {
  const host = mockHost({ results: { 'workspace.list': workspaces, 'agents.list': agents } })
  const worker = await mountWorker(main, { host })
  const snap = await worker.request('snapshot')
  assert.deepEqual(snap.bots, [])
  await worker.deactivate()
})

test('current snapshot authorizes terminal focus and validates workspace membership', async () => {
  const id = workspaces.workspaces[0].id
  for (const focused of [true, false]) {
    const host = mockHost({results:{'workspace.list':workspaces,'agents.list':agents,'terminal.list':{terminals:[{id:'term_1'}],truncated:false},'terminal.focus':{focused},'workspace.open':hostError('action_failed')}})
    const worker = await mountWorker(main,{host})
    await worker.request('snapshot')
    assert.deepEqual(await worker.request('open',{workspaceId:id,terminalId:'term_other'}),{ok:false})
    assert.deepEqual(await worker.request('open',{workspaceId:'unknown',terminalId:'term_1'}),{ok:false})
    assert.equal(host.callsOf('terminal.focus').length,0)
    assert.deepEqual(await worker.request('open',{workspaceId:id,terminalId:'term_1'}),{ok:focused})
    assert.equal(host.callsOf('workspace.open').length,focused ? 0 : 1)
    assert.deepEqual(await worker.request('openBot',{bot:'invented',chatId:'other'}),{ok:false})
    await worker.deactivate()
  }
})
