import { assert, test } from 'orca/testing'
import { validateData, validateResult } from './validation'
import { buildSnapshot, safeCount, type ApiWorkspace, type CliWorktree } from './model'
import { buildBots } from './bots'
import { seenKey } from './view'
import { sampleSnapshot } from './fixtures'
import { gate, pages, report, Sources, type Health } from './io'
import { realWorktreePs } from './testdata/worktree-ps'

const ps = (worktree: unknown) => validateResult(['worktree', 'ps'], { worktrees: [worktree] })

test('a real `orca worktree ps` answer passes, and the panel gets its PR, sessions and bot home', () => {
  validateResult(['worktree', 'ps'], realWorktreePs)
  validateResult(['worktree', 'ps', '--environment', 'env-1'], realWorktreePs)
  const cli = (realWorktreePs as { worktrees: CliWorktree[] }).worktrees
  const api: ApiWorkspace[] = [
    { id: 'identity:wt2:local:aaa', kind: 'worktree', name: 'menu-top', project: 'storefront', branch: 'feature/menu-top', agents: [{ terminalId: 'term_1', title: 'Claude Code', agent: 'claude', state: 'done', stateStartedAt: 1_700_000_000_000 }] },
    { id: 'identity:wt2:local:bbb', kind: 'worktree', name: 'otto-task', project: 'api', branch: 'otto/task-33', agents: [{ terminalId: null, title: null, agent: 'claude', state: 'working', stateStartedAt: 1_700_000_100_000 }] }
  ]
  const snap = buildSnapshot(api, cli, 1_700_000_200_000)
  assert.deepEqual(snap.worktrees.map((w) => [w.name, w.pr?.number ?? null, w.pr?.passed ?? null]), [['menu-top', 143, 6], ['otto-task', null, null]])
  assert.deepEqual(snap.waiting.map((a) => [a.title, a.lastMessage, a.terminalId]), [['Top category', 'Opened PR #143 as a draft; all 6 checks pass.', 'term_1']])
  assert.deepEqual(snap.working.map((a) => [a.title, a.headless, a.activity]), [['Fix the button', true, 'Bash · npm test']])
  // The bot's home is the row marked `botHome`, not the first worktree that carries its name.
  const bots = buildBots([{ bot: { id: 'b1', name: 'Otto' }, items: [] }], cli, 1_700_000_200_000)
  assert.deepEqual(bots.map((b) => [b.workspaceId, b.state, b.chatId]), [['folder:otto', 'blocked', 'chat-33']])
})

test('fields the panel reads must have the type it expects; the rest is left alone', () => {
  // What reaches the panel's HTML as a number is a number.
  for (const linkedPR of [{ number: '<img src=x onerror=alert(1)>' }, { number: -1 }, { number: 1.5 }, {}, { number: 1, checksSummary: { passed: '<img>' } }, { number: 1, checksSummary: { total: -1 } }, { number: 1, title: {} }, { number: 1, url: 7 }]) {
    assert.throws(() => ps({ worktreeId: 'x', linkedPR }), /linkedPR/)
  }
  for (const row of [null, {}, { worktreeId: 7 }, { worktreeId: 'x', agents: {} }, { worktreeId: 'x', bot: {} }, { worktreeId: 'x', identity: { key: 1 } }, { worktreeId: 'x', agents: [{ address: {} }] }, { worktreeId: 'x', agents: [{ address: 'term_a', activity: { listed: 'yes' } }] }, { worktreeId: 'x', agents: [{ subagents: [{ state: 1 }] }] }]) {
    assert.throws(() => ps(row))
  }
  assert.throws(() => validateResult(['worktree', 'ps'], {}))
  // An error says where: which row, which field.
  assert.throws(() => validateResult(['worktree', 'ps'], { worktrees: [{ worktreeId: 'a' }, { worktreeId: 'b', agents: [{ state: 3 }] }] }), /worktrees\[1\]\.agents\[0\]\.state/)
  // Orca's own fields, whatever their names: an `address` object, a `title` or `number` the panel never reads.
  ps({ worktreeId: 'x', address: { line: 'local' }, parent: { address: {}, state: 'present' }, linkedItems: [{ number: 'A-1', title: 7 }], identity: {} })
  // An agent with no handle yet, or in a state this panel does not know, does not refuse the answer.
  ps({ worktreeId: 'x', agents: [{ state: 'working' }, { address: 'term_1', state: 'paused' }] })
  ps({ worktreeId: 'x', linkedPR: { number: 12, title: '<script>text</script>' } })
  assert.equal(safeCount('<img>'), 0)
})

test('every answer has size limits; other commands have their own shape', () => {
  let nested: unknown = null
  for (let i = 0; i < 22; i++) nested = { nested }
  assert.throws(() => validateData(nested))
  assert.throws(() => validateData('x'.repeat(65537)))
  assert.throws(() => validateData(new Array(10001).fill(0)))
  validateResult(['environment', 'list'], { environments: [{ id: 'e1', name: 'colima', endpoints: [{ id: 'p', kind: 'ws' }] }] })
  assert.throws(() => validateResult(['environment', 'list'], { environments: [{ name: 'colima' }] }))
  validateResult(['bot', 'list'], { bots: [{ id: 'b1', name: 'Otto', paused: false, chats: { count: 2 } }], unreachable: [] })
  assert.throws(() => validateResult(['bot', 'list'], { bots: [{ id: 'b1' }] }))
  const item = { uid: 'u1', number: 33, title: 'Fix', status: 'needs_you', chat: { id: 'c1' }, links: [{ kind: 'dispatch', state: 'working' }] }
  validateResult(['bot', 'item', 'list', '--bot', 'Otto'], { items: [item], nextCursor: 'next' })
  for (const bad of [{ ...item, number: '33' }, { ...item, chat: {} }, { ...item, links: [{}] }, { ...item, title: null }]) {
    assert.throws(() => validateResult(['bot', 'item', 'list', '--bot', 'Otto'], { items: [bad] }))
  }
  assert.throws(() => validateResult(['bot', 'item', 'list'], { items: [], nextCursor: 7 }))
  validateResult(['bot', 'chats', 'open', 'c1', '--bot', 'Otto', '--focus'], { bot: 'Otto', chatId: 'c1', focused: true })
  assert.throws(() => validateResult(['bot', 'chats', 'open', 'c1'], { focused: false }))
  assert.throws(() => validateResult(['plugin', 'list'], {}))
})

test('seen identities are scoped to workspace and host', () => {
  const row = sampleSnapshot(1).waiting[0]
  assert.notEqual(seenKey(row), seenKey({ ...row, workspaceId: 'remote:other:' + row.workspaceId }))
})

test('pagination follows cursors, bounds pages and rejects loops', async () => {
  const cursors: (string | undefined)[] = []
  const result = await pages(async (cursor) => {
    cursors.push(cursor)
    return { items: [cursor ?? 'first'], nextCursor: cursor ? null : 'next' }
  })
  assert.deepEqual(cursors, [undefined, 'next'])
  assert.deepEqual(result, { items: ['first', 'next'], truncated: false })
  assert.equal((await pages(async () => ({ items: [1], nextCursor: 'next' }), 1)).truncated, true)
  await assert.rejects(() => pages(async () => ({ items: [], nextCursor: 'same' })))
})

test('the gate bounds simultaneous callers and releases rejected jobs', async () => {
  const run = gate(4)
  let active = 0
  let peak = 0
  await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      run(async () => {
        peak = Math.max(peak, ++active)
        await new Promise((resolve) => setTimeout(resolve, 2))
        active--
        if (i === 3) throw new Error('test')
      }).catch(() => undefined)
    )
  )
  assert.equal(peak, 4)
  assert.equal(await run(async () => 'ok'), 'ok')
})

const offline = async (): Promise<never> => {
  throw new Error('offline')
}

test('a source that fails keeps its last answer and says since when, then recovers', async () => {
  const logged: string[] = []
  const sources = new Sources(60_000, (line) => logged.push(line))
  await sources.read('a', 'Alpha', async () => [1], () => [])
  const at = sources.health()[0].lastSuccess
  assert.deepEqual(await sources.read('a', 'Alpha', offline, () => []), [1])
  assert.deepEqual(await sources.read('a', 'Alpha', offline, () => []), [1])
  await sources.read('b', 'Beta', async () => [2], () => [])
  assert.deepEqual(sources.health()[0], { source: 'a', label: 'Alpha', lastSuccess: at, stale: true, error: 'offline', failures: 2, kept: true })
  // The same error twice is logged once.
  assert.deepEqual(logged, ['Alpha: offline'])
  await sources.read('a', 'Alpha', async () => [], () => [])
  assert.equal(sources.health()[0].stale, false)
  assert.equal(sources.health()[0].failures, 0)
})

test('a source that never answered falls back, or fails when nothing can stand in for it', async () => {
  const sources = new Sources()
  assert.deepEqual(await sources.read('a', 'Alpha', offline, () => ['fallback']), ['fallback'])
  assert.deepEqual(sources.health()[0], { source: 'a', label: 'Alpha', lastSuccess: null, stale: true, error: 'offline', failures: 1, kept: false })
  await assert.rejects(() => sources.read('b', 'Beta', offline), /offline/)
})

test('an answer too old to show is dropped, and sources that are gone are forgotten', async () => {
  // Nothing is kept: any age is too old.
  const sources = new Sources(-1)
  await sources.read('agents:w1', 'one', async () => [1], () => [])
  assert.deepEqual(await sources.read('agents:w1', 'one', offline, () => []), [])
  assert.equal(sources.health()[0].kept, false)
  assert.ok(sources.health()[0].lastSuccess)
  await sources.read('agents:w2', 'two', offline, () => [])
  await sources.read('agentsX', 'other', offline, () => [])
  sources.prune('agents:', ['agents:w2'])
  assert.deepEqual(sources.health().map((h) => h.source), ['agents:w2', 'agentsX'])
})

test('the report names what failed, says how old kept data is, and tells when sessions may be missing', () => {
  const NOW = 1_000_000
  const down = (source: string, label: string, over: Partial<Health> = {}): Health => ({ source, label, lastSuccess: null, stale: true, error: 'offline', failures: 1, kept: false, ...over })
  const ok = (source: string): Health => ({ source, label: source, lastSuccess: NOW, stale: false, error: null, failures: 0, kept: false })
  assert.deepEqual(report([ok('workspaces'), ok('cli'), ok('agents:w1')], NOW), { remoteErrors: [], warnings: [], incomplete: false })
  // Paired servers by name, sorted; one whose last answer is still shown says how old it is.
  assert.deepEqual(
    report([down('remote:e2', 'slow', { error: 'no answer in 3 s', lastSuccess: NOW - 30_000, kept: true }), down('remote:e1', 'broken')], NOW),
    { remoteErrors: ['broken: offline', 'slow: no answer in 3 s; showing data from 30\u00a0s ago'], warnings: [], incomplete: true }
  )
  // An Orca without the command, a server list or bots never answered: nothing to say. Once they have, there is.
  assert.deepEqual(report([down('environments', 'Paired servers'), down('bots', 'Bots'), down('cli', 'PRs and last messages')], NOW).warnings, ['Paired servers: offline', 'Bots: offline'])
  assert.deepEqual(
    report([down('bots', 'Bots', { lastSuccess: NOW - 5000 }), down('bot:b1', 'Bot Otto'), down('cli', 'PRs and last messages', { lastSuccess: NOW - 60_000, kept: true })], NOW).warnings,
    ['Bots: offline', 'Bot Otto: offline', 'PRs and last messages: offline; showing data from 1\u00a0min ago']
  )
  // Agents: said from the second failure in a row, in one line.
  assert.deepEqual(report([down('agents:w1', 'api')], NOW), { remoteErrors: [], warnings: ['Sessions of api could not be read: offline'], incomplete: true })
  assert.deepEqual(report([down('agents:w1', 'api', { failures: 2 }), down('agents:w2', 'web', { failures: 3 })], NOW).warnings, ['Sessions of api, web could not be read: offline'])
  assert.deepEqual(report(['a', 'b', 'c', 'd'].map((w) => down(`agents:${w}`, w, { failures: 2 })), NOW).warnings, ['Sessions of 4 worktrees could not be read: offline'])
  // Bots hide no session; a source that never answered, try after try, is not there to hide one.
  assert.equal(report([down('bots', 'Bots', { lastSuccess: 1 }), down('bot:b1', 'Bot Otto')], NOW).incomplete, true)
  assert.equal(report([down('environments', 'Paired servers', { failures: 4 })], NOW).incomplete, true)
  assert.equal(report([down('environments', 'Paired servers', { failures: 5 })], NOW).incomplete, true)
  assert.equal(report([down('environments', 'Paired servers', { failures: 50, lastSuccess: 1 })], NOW).incomplete, true)
})
