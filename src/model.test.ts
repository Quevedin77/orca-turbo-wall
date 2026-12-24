import { assert, test } from 'orca/testing'
import { buildSnapshot, flatten, mergeSnapshots, remoteSnapshot, workspacesFromCli, type ApiWorkspace, type CliWorktree } from './model'

const NOW = 1_000_000_000

const api: ApiWorkspace[] = [
  {
    id: 'identity:wt2:local:aaa',
    kind: 'worktree',
    name: 'menu-top',
    project: 'storefront',
    branch: 'feature/menu-top',
    status: { state: 'active', lastActivityAt: NOW - 60_000 },
    agents: [
      { terminalId: 'term_1', title: 'Claude Code', agent: 'claude', state: 'waiting', stateStartedAt: NOW - 5_000 },
      { terminalId: 'term_2', title: 'Refactor', agent: 'claude', state: 'working', stateStartedAt: NOW - 1_000 }
    ]
  },
  {
    id: 'proj::/path/web',
    kind: 'folder',
    name: 'drafts',
    project: 'web',
    branch: null,
    status: { state: 'inactive', lastActivityAt: NOW - 3_600_000 },
    agents: [
      // The API lost this pane's terminal; the CLI still has it, stamped 1 ms apart.
      { terminalId: null, title: null, agent: 'claude', state: 'done', stateStartedAt: NOW - 90_000 },
      // Closed session: no terminal anywhere.
      { terminalId: null, title: null, agent: 'claude', state: 'done', stateStartedAt: NOW - 999_999 }
    ]
  },
  {
    id: 'proj::/path/web',
    kind: 'folder',
    name: 'Blog',
    project: 'web',
    branch: null,
    status: null,
    agents: []
  }
]

const cli: CliWorktree[] = [
  {
    worktreeId: 'x::/whatever',
    displayName: 'menu-top',
    identity: { key: 'wt2:local:aaa' },
    linkedPR: {
      number: 143,
      state: 'draft',
      title: 'feat: top',
      url: 'https://github.com/acme/menu/pull/143',
      checksStatus: 'success',
      checksSummary: { passed: 6, total: 6 }
    },
    agents: [
      { address: 'term_1', state: 'waiting', conversationName: 'Categoría TOP', lastAssistantMessage: '**¿Sigo** con `iOS`?\n\n| a | b |\n|---|---|' },
      { address: 'term_2', state: 'working', conversationName: 'Refactor', toolName: 'Bash', toolInput: 'npm test' }
    ]
  },
  { worktreeId: 'proj::/path/web', displayName: 'Blog', agents: [] },
  {
    worktreeId: 'proj::/path/web',
    displayName: 'drafts',
    agents: [{ address: 'term_9', state: 'done', stateStartedAt: NOW - 90_001, conversationName: 'Update drafts', lastAssistantMessage: 'Hecho.' }]
  }
]

test('sorts agents into waiting and working, enriched from the CLI', () => {
  const snap = buildSnapshot(api, cli, NOW)
  assert.deepEqual(
    snap.waiting.map((a) => [a.title, a.state, a.terminalId, a.lastMessage]),
    [
      ['Update drafts', 'done', 'term_9', 'Hecho.'], // waited longest: first
      ['Categoría TOP', 'waiting', 'term_1', '¿Sigo con iOS?']
    ]
  )
  assert.deepEqual(
    snap.working.map((a) => [a.title, a.activity]),
    [['Refactor', 'Bash · npm test']]
  )
  assert.equal(snap.enrichmentError, null)
})

test('lists every worktree with branch, PR and counts, latest activity first', () => {
  const snap = buildSnapshot(api, cli, NOW)
  assert.deepEqual(
    snap.worktrees.map((w) => [w.name, w.branch, w.pr?.number ?? null, w.pr?.checks ?? null, w.agentsWaiting, w.agentsWorking]),
    [
      ['menu-top', 'feature/menu-top', 143, 'success', 1, 1],
      ['drafts', null, null, null, 1, 0],
      ['Blog', null, null, null, 0, 0]
    ]
  )
  assert.equal(snap.worktrees[0].pr?.url, 'https://github.com/acme/menu/pull/143')
})

test('keeps only http(s) PR links', () => {
  const odd = [{ ...cli[0], linkedPR: { ...cli[0].linkedPR!, url: 'javascript:alert(1)' } }]
  assert.equal(buildSnapshot(api, odd, NOW).worktrees.find((w) => w.pr)?.pr?.url, null)
})

test('works without the CLI: API data only', () => {
  const snap = buildSnapshot(api, null, NOW, 'spawn orca ENOENT')
  assert.equal(snap.enrichmentError, 'spawn orca ENOENT')
  // The folder agent had no terminal in the API and none to borrow: it is left out.
  assert.deepEqual(
    snap.waiting.map((a) => [a.title, a.lastMessage]),
    [['Claude Code', null]]
  )
  assert.equal(snap.worktrees[0].pr, null)
})

test('flatten keeps one readable line and cuts it', () => {
  assert.equal(flatten('# Hecho\n\n- uno\n- [dos](http://x)'), 'Hecho uno dos')
  assert.equal(flatten(''), null)
  const long = flatten('a'.repeat(500))
  assert.equal(long?.length, 140)
  assert.ok(long?.endsWith('…'))
})

test('an agent the API still calls working, but the CLI does not, is idle and waits on you', () => {
  const stuck: ApiWorkspace[] = [
    {
      id: 'identity:wt2:local:bbb',
      kind: 'worktree',
      name: 'voice-to-order',
      project: 'storefront',
      branch: 'feature/voice-to-order',
      status: null,
      agents: [{ terminalId: 'term_5', title: 'Voz', agent: 'claude', state: 'working', stateStartedAt: NOW - 86_400_000 }]
    }
  ]
  const seen: CliWorktree[] = [{ worktreeId: 'x', identity: { key: 'wt2:local:bbb' }, agents: [] }]
  const snap = buildSnapshot(stuck, seen, NOW)
  assert.deepEqual(snap.working, [])
  assert.deepEqual(snap.waiting.map((a) => [a.title, a.state]), [['Voz', 'idle']])
  // Without the CLI there is nothing to contradict the API: it stays working.
  assert.equal(buildSnapshot(stuck, null, NOW).working.length, 1)
})

test('an agent whose own turn is over shows that turn, though Orca still watches a background task', () => {
  const watched: ApiWorkspace[] = [
    {
      id: 'identity:wt2:local:ccc',
      kind: 'worktree',
      name: 'menu-subcategories',
      project: 'storefront',
      branch: 'feature/menu-subcategories',
      status: null,
      agents: [{ terminalId: 'term_7', title: 'Subcategorías', agent: 'claude', state: 'working', stateStartedAt: NOW - 1_700_000 }]
    }
  ]
  const cliFor = (main: string): CliWorktree[] => [
    {
      worktreeId: 'x',
      identity: { key: 'wt2:local:ccc' },
      agents: [{ address: 'term_7', state: 'working', toolName: 'Bash', mainAgent: { state: main, stateStartedAt: NOW - 30_000 } }]
    }
  ]
  const done = buildSnapshot(watched, cliFor('done'), NOW)
  assert.deepEqual(done.working, [])
  // It answered 30 s ago: done since then, not idle since the watch began.
  assert.deepEqual(done.waiting.map((a) => [a.title, a.state, a.since]), [['Subcategorías', 'done', NOW - 30_000]])
  assert.equal(buildSnapshot(watched, cliFor('waiting'), NOW).waiting[0].state, 'waiting')
  // While the agent itself works, it stays working.
  assert.equal(buildSnapshot(watched, cliFor('working'), NOW).working.length, 1)
})

test('an agent waiting on a working subagent stays working, though its own turn is over', () => {
  const api: ApiWorkspace[] = [
    {
      id: 'identity:wt2:local:ddd',
      kind: 'worktree',
      name: 'floorplan',
      project: 'waiter',
      branch: 'feature/floorplan',
      status: null,
      agents: [{ terminalId: 'term_8', title: 'Floorplan', agent: 'claude', state: 'working', stateStartedAt: NOW - 60_000 }]
    }
  ]
  const cliWith = (sub: string): CliWorktree[] => [
    {
      worktreeId: 'x',
      identity: { key: 'wt2:local:ddd' },
      agents: [
        {
          address: 'term_8',
          state: 'working',
          mainAgent: { state: 'done', stateStartedAt: NOW - 20_000 },
          subagents: [{ state: sub, agentType: 'general-purpose', description: 'Review the plan' }]
        }
      ]
    }
  ]
  const busy = buildSnapshot(api, cliWith('working'), NOW)
  assert.deepEqual(busy.waiting, [])
  assert.deepEqual(busy.working.map((a) => [a.state, a.activity]), [['working', 'Subagent · Review the plan']])
  // Once the subagent ends, the session's own turn shows again.
  assert.equal(buildSnapshot(api, cliWith('done'), NOW).waiting[0].state, 'done')
})

test('a headless worker Orca still runs counts as a session, with no terminal to focus', () => {
  const api: ApiWorkspace[] = [
    {
      id: 'identity:wt2:local:eee',
      kind: 'worktree',
      name: 'reportar-merma',
      project: 'waiter',
      branch: 'feature/report-waste',
      status: null,
      agents: [
        { terminalId: null, title: null, agent: 'claude', state: 'working', stateStartedAt: NOW - 10_000, task: { title: 'Reportar merma' } },
        // A worker that finished long ago: Orca no longer runs it.
        { terminalId: null, title: null, agent: 'claude', state: 'done', stateStartedAt: NOW - 500_000 },
        // A coordinator Orca keeps out of its own activity list.
        { terminalId: null, title: null, agent: 'claude', state: 'done', stateStartedAt: NOW - 300_000 }
      ]
    }
  ]
  const cli: CliWorktree[] = [
    {
      worktreeId: 'x',
      identity: { key: 'wt2:local:eee' },
      agents: [
        {
          address: 'orca_session_id:w1',
          state: 'working',
          stateStartedAt: NOW - 10_000,
          structuredHostOwned: true,
          activity: { listed: true },
          toolName: 'Bash',
          toolInput: 'swift test'
        },
        { address: 'orca_session_id:old', state: 'done', stateStartedAt: NOW - 500_000, activity: { listed: true } },
        { address: 'orca_session_id:boss', state: 'done', stateStartedAt: NOW - 300_000, structuredHostOwned: true, activity: { listed: false } }
      ]
    }
  ]
  const snap = buildSnapshot(api, cli, NOW)
  assert.deepEqual(
    snap.working.map((a) => [a.title, a.terminalId, a.sessionId, a.headless, a.activity]),
    [['Reportar merma', null, 'orca_session_id:w1', true, 'Bash · swift test']]
  )
  assert.deepEqual(snap.waiting, [])
  assert.deepEqual([snap.worktrees[0].agentsWaiting, snap.worktrees[0].agentsWorking], [0, 1])
  // Without the CLI nothing says it is alive: it is left out, as before.
  assert.deepEqual(buildSnapshot(api, null, NOW).working, [])
})

test('an agent whose terminal was closed is gone, though agents.list still has it', () => {
  const ws = (openTerminals: string[] | null): ApiWorkspace[] => [
    {
      id: 'identity:wt2:local:ccc',
      kind: 'worktree',
      name: 'cobro-parcial',
      project: 'waiter-app',
      branch: 'feature/partial-payment',
      status: null,
      agents: [
        { terminalId: 'term_open', title: 'Abierta', agent: 'claude', state: 'done', stateStartedAt: NOW - 2_000 },
        { terminalId: 'term_closed', title: 'Cerrada', agent: 'claude', state: 'done', stateStartedAt: NOW - 20_000 },
        // The API lost the terminal and the CLI still names it, but that pane is closed too.
        { terminalId: null, title: 'Cerrada CLI', agent: 'claude', state: 'done', stateStartedAt: NOW - 7_000 }
      ],
      openTerminals
    }
  ]
  const cli: CliWorktree[] = [
    {
      worktreeId: 'x',
      identity: { key: 'wt2:local:ccc' },
      agents: [{ address: 'term_gone', state: 'done', stateStartedAt: NOW - 7_000 }]
    }
  ]
  const snap = buildSnapshot(ws(['term_open', 'term_shell']), cli, NOW)
  assert.deepEqual(snap.waiting.map((a) => a.terminalId), ['term_open'])
  assert.deepEqual([snap.worktrees[0].agentsWaiting, snap.worktrees[0].agentsWorking], [1, 0])
  // When Orca can't say which terminals are open, nothing is hidden: as before.
  assert.deepEqual(buildSnapshot(ws(null), cli, NOW).waiting.map((a) => a.terminalId), ['term_closed', 'term_gone', 'term_open'])
})

test('cleanTitle drops Claude markup from session titles', async () => {
  const { cleanTitle } = await import('./model')
  assert.equal(cleanTitle('<local-command-caveat>Caveat: x</local-command-caveat> Revisar PR'), 'Revisar PR')
  assert.equal(cleanTitle('<command-name>/clear</command-name>'), null)
  assert.equal(cleanTitle('Categoría TOP'), 'Categoría TOP')
})

test('a PR linked by number alone still gives a JSON snapshot', () => {
  const ws: ApiWorkspace[] = [
    { id: 'identity:k1', kind: 'worktree', name: 'fix', project: 'api', branch: 'fix', status: null, agents: [] }
  ]
  const cli: CliWorktree[] = [{ worktreeId: 'r::/fix', identity: { key: 'k1' }, linkedPR: { number: 4, state: 'unknown' } }]
  const snap = buildSnapshot(ws, cli, NOW)
  assert.deepEqual(snap.worktrees[0].pr, {
    number: 4,
    state: 'unknown',
    title: '#4',
    url: null,
    checks: null,
    passed: 0,
    total: 0
  })
  const noState = buildSnapshot(ws, [{ ...cli[0], linkedPR: { number: 7 } }], NOW)
  assert.equal(noState.worktrees[0].pr?.state, 'unknown')
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), snap)
})

const serverRows: CliWorktree[] = [
  {
    worktreeId: 'repo1::/srv/api-fix',
    identity: { key: 'wt2:host:abc' },
    repo: 'api',
    displayName: 'api-fix',
    branch: 'refs/heads/fix/thing',
    lastActivityAt: NOW - 1_000,
    agents: [
      { address: 'term_r1', state: 'working', stateStartedAt: NOW - 2_000, agentType: 'claude', taskTitle: 'Fix it', activity: { listed: true } },
      // A headless worker Orca still runs there.
      {
        address: 'orca_session_id:w1',
        state: 'done',
        stateStartedAt: NOW - 3_000,
        agentType: 'claude',
        conversationName: 'Worker',
        structuredHostOwned: true,
        activity: { listed: true }
      },
      // Closed: Orca no longer lists it.
      { address: 'term_old', state: 'done', stateStartedAt: NOW - 9_000, activity: { listed: false } }
    ]
  },
  { worktreeId: 'f::/srv/notes', workspaceKind: 'folder-workspace', path: '/srv/notes', agents: [] },
  { worktreeId: 'gone', isArchived: true }
]

test("a paired server's workspaces are built from its CLI rows", () => {
  const ws = workspacesFromCli(serverRows, 'colima')
  assert.deepEqual(
    ws.map((w) => [w.id, w.kind, w.name, w.project, w.agents.length]),
    [
      ['identity:wt2:host:abc', 'worktree', 'api-fix', 'api @ colima', 2],
      ['f::/srv/notes', 'folder', 'notes', 'notes @ colima', 0]
    ]
  )
})

test("a paired server's sessions and worktrees show with its name and ids of their own", () => {
  const remote = remoteSnapshot({ id: 'e1', name: 'colima' }, serverRows, NOW)
  assert.deepEqual(
    remote.working.map((a) => [a.title, a.project, a.host, a.terminalId, a.sessionId, a.workspaceId]),
    [['Fix it', 'api @ colima', 'colima', null, 'term_r1', 'remote:e1:identity:wt2:host:abc']]
  )
  assert.deepEqual(
    remote.waiting.map((a) => [a.title, a.state, a.headless, a.host]),
    [['Worker', 'done', true, 'colima']]
  )
  assert.deepEqual(
    remote.worktrees.map((w) => [w.name, w.branch, w.host, w.agentsWorking, w.agentsWaiting]),
    [
      ['api-fix', 'fix/thing', 'colima', 1, 1],
      ['notes', null, 'colima', 0, 0]
    ]
  )

  const local = buildSnapshot(api, null, NOW)
  const merged = mergeSnapshots(local, [remote])
  assert.equal(merged.working.length, local.working.length + 1)
  assert.equal(merged.worktrees.length, local.worktrees.length + 2)
  // Most recently started first, across machines.
  assert.deepEqual(merged.working.map((a) => a.since), [...merged.working.map((a) => a.since)].sort((a, b) => b - a))
  assert.equal(new Set(merged.worktrees.map((w) => w.key)).size, merged.worktrees.length)
})

test("a session Orca marks read carries it; unread or unknown stays unread", () => {
  const ws: ApiWorkspace[] = [
    {
      id: 'identity:wt2:local:rd',
      kind: 'worktree',
      name: 'reads',
      project: 'shop',
      branch: null,
      status: null,
      agents: [
        { terminalId: 'term_r', title: 'Read', agent: 'claude', state: 'done', stateStartedAt: NOW - 3_000 },
        { terminalId: 'term_u', title: 'Unread', agent: 'claude', state: 'done', stateStartedAt: NOW - 2_000 },
        { terminalId: 'term_n', title: 'No mark', agent: 'claude', state: 'done', stateStartedAt: NOW - 1_000 }
      ]
    }
  ]
  const c: CliWorktree[] = [
    {
      worktreeId: 'x',
      identity: { key: 'wt2:local:rd' },
      agents: [
        { address: 'term_r', state: 'done', activity: { listed: true, unread: false } },
        { address: 'term_u', state: 'done', activity: { listed: true, unread: true } },
        { address: 'term_n', state: 'done' }
      ]
    }
  ]
  assert.deepEqual(
    buildSnapshot(ws, c, NOW).waiting.map((a) => [a.title, a.read]),
    [['Read', true], ['Unread', false], ['No mark', false]]
  )
})

test('a CLI answer older than a session\'s "working" does not overrule it', () => {
  const started = NOW - 3_000
  const one = (state: 'working' | 'done'): ApiWorkspace[] => [
    { ...api[0], agents: [{ terminalId: 'term_1', title: 'Refactor', agent: 'claude', state, stateStartedAt: started }] }
  ]
  const answer = (agent: NonNullable<CliWorktree['agents']>[number]): CliWorktree[] => [{ ...cli[0], agents: [agent] }]
  // The CLI was read while the session was still done, and has not answered since (or its answer is the 4 s cache).
  const before = answer({ address: 'term_1', state: 'done', stateStartedAt: NOW - 60_000 })
  assert.deepEqual(buildSnapshot(one('working'), before, NOW, null, started - 1_000).working.map((a) => a.state), ['working'])
  // Read well after the session began working, and the CLI does not see it working: idle.
  assert.deepEqual(buildSnapshot(one('working'), before, NOW, null, NOW).waiting.map((a) => a.state), ['idle'])
  // The same for a turn the CLI saw as over before the session was sent back to work.
  const settled = answer({ address: 'term_1', state: 'working', stateStartedAt: NOW - 60_000, mainAgent: { state: 'done', stateStartedAt: NOW - 50_000 } })
  assert.deepEqual(buildSnapshot(one('working'), settled, NOW, null, started - 1_000).working.map((a) => a.state), ['working'])
  assert.deepEqual(buildSnapshot(one('working'), settled, NOW, null, NOW).waiting.map((a) => a.state), ['done'])
})

test('an agent is matched by its own id before any other is guessed by time', () => {
  // A pane already closed (the API lists it with no terminal) and a real session, half a second apart.
  const ws: ApiWorkspace[] = [
    {
      ...api[0],
      agents: [
        { terminalId: null, title: 'Closed pane', agent: 'claude', state: 'working', stateStartedAt: NOW - 1_500 },
        { terminalId: 'term_2', title: 'Refactor', agent: 'claude', state: 'working', stateStartedAt: NOW - 1_000 }
      ]
    }
  ]
  const answer: CliWorktree[] = [{ ...cli[0], agents: [{ address: 'term_2', state: 'working', stateStartedAt: NOW - 1_000, conversationName: 'Refactor the menu' }] }]
  const snap = buildSnapshot(ws, answer, NOW)
  assert.deepEqual([...snap.waiting, ...snap.working].map((a) => [a.title, a.state, a.terminalId]), [['Refactor the menu', 'working', 'term_2']])
})
