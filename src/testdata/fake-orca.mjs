#!/usr/bin/env node
// A stand-in for the `orca` CLI in src/worker.test.ts: one paired server that answers,
// one that fails and one too slow to wait for, and one bot with an item that needs you.
const args = process.argv.slice(2).join(' ')
const ok = (result) => console.log(JSON.stringify({ ok: true, result }))

// Real rows carry far more than the panel reads. These keep the fields that are easy to get
// wrong: `address` is an object on a worktree (and on its `parent`) but text on an agent, an agent
// with no handle yet has none, and every worktree a bot works in carries the bot's name.
const address = (worktree) => ({ environment: 'local', worktree, line: `local › ${worktree}` })

if (args === 'worktree ps --json') {
  ok({
    worktrees: [
      {
        worktreeId: 'repo1::/w/menu-top',
        workspaceKind: 'git',
        identity: { key: 'wt2:local:aaa', executionHostId: 'local' },
        repo: 'storefront',
        displayName: 'menu-top',
        branch: 'feature/menu-top',
        lastActivityAt: 5,
        address: address('storefront/menu-top'),
        parent: null,
        linkedPR: { number: 143, state: 'open', title: 'feat: top category', url: 'https://github.com/acme/storefront/pull/143', checksStatus: 'success', checksSummary: { state: 'success', passed: 6, total: 6, failed: 0 } },
        agents: [
          { address: 'term_1', state: 'blocked', stateStartedAt: 1, agentType: 'claude', conversationName: 'Top category', lastAssistantMessage: 'May I run the migrations?', activity: { listed: true, unread: true } },
          { paneKey: 'p9', state: 'working', stateStartedAt: 2, agentType: 'claude', activity: { listed: true } }
        ]
      },
      // Otto works here, so the row has its name; its home is the next one.
      { worktreeId: 'repo2::/w/otto-task', workspaceKind: 'git', identity: { key: 'wt2:local:bbb' }, repo: 'api', displayName: 'otto-task', bot: 'Otto', address: address('api/otto-task'), parent: { state: 'present', address: address('Bots/Otto') }, agents: [] },
      { worktreeId: 'folder:otto', workspaceKind: 'folder-workspace', identity: {}, repo: 'Bots', displayName: 'Otto', bot: 'Otto', botHome: true, address: address('Bots/Otto'), parent: null, agents: [] }
    ],
    totalCount: 3,
    truncated: false
  })
} else if (args === 'environment list --json') {
  ok({
    environments: [
      { id: 'env-up', name: 'colima' },
      { id: 'env-down', name: 'broken' },
      { id: 'env-slow', name: 'slow' }
    ]
  })
} else if (args === 'worktree ps --environment env-up --json') {
  ok({
    worktrees: [
      {
        worktreeId: 'repo1::/srv/api-fix',
        identity: { key: 'wt2:host:abc' },
        repo: 'api',
        displayName: 'api-fix',
        branch: 'fix/thing',
        lastActivityAt: 10,
        linkedPR: { number: 4, state: 'unknown' },
        agents: [
          { address: 'term_r1', state: 'working', stateStartedAt: 5, agentType: 'claude', taskTitle: 'Fix the thing', activity: { listed: true } }
        ]
      }
    ]
  })
} else if (args === 'bot list --json') {
  ok({ bots: [{ id: 'b1', name: 'Otto' }], unreachable: [] })
} else if (args === 'bot item list --bot Otto --status needs_you,in_progress --limit 100 --json') {
  ok({
    items: [
      { uid: 'u1', number: 33, title: 'Fix the button', status: 'needs_you', chat: { id: 'chat-33' }, question: { text: 'Open a PR?' }, updatedAt: 7 }
    ]
  })
} else if (args === 'bot chats open chat-33 --bot Otto --focus --json') {
  ok({ bot: 'Otto', chatId: 'chat-33', focused: true })
} else if (args === 'worktree ps --environment env-slow --json') {
  setTimeout(() => ok({ worktrees: [] }), 5000)
} else {
  // As the real CLI: the reason in its JSON, and an exit code that says it failed.
  console.log(JSON.stringify({ ok: false, error: { code: 'unreachable', message: `unreachable: ${args}` } }))
  process.exitCode = 1
}
