// The `result` of `orca worktree ps --json` as Orca 1.4.320 writes it: every key a real answer
// carries, with made-up values. The CLI stand-ins used to be much smaller than the real thing, so
// checks that refused real answers passed their tests. Three rows: a git worktree with a PR and a
// session in a terminal, a bot's home with a chat and an agent that has no handle yet, and a
// worktree a bot works in (it carries the bot's name too, but is not its home).
const ADDRESS = { environment: 'local', worktree: 'storefront/menu-top', line: 'local › storefront/menu-top' }
const ENVIRONMENT = { id: 'local', name: 'This Mac' }

const agent = (over: Record<string, unknown>) => ({
  paneKey: 'pane-1:leaf-1',
  orcaSessionId: 'sess-1',
  parentPaneKey: null,
  state: 'done',
  agentType: 'claude',
  prompt: 'Move the top category',
  taskTitle: null,
  displayName: null,
  conversationName: 'Top category',
  lastAssistantMessage: 'Opened PR #143 as a draft; all 6 checks pass.',
  toolName: null,
  toolInput: null,
  interrupted: false,
  mainAgent: { state: 'done', outcome: 'completed', stateStartedAt: 1_700_000_000_000 },
  stateStartedAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_500,
  children: [],
  subagentObservation: 'none',
  hasLivePty: true,
  programStatus: { state: 'idle', message: 'at its prompt', observedAt: 1_700_000_000_500 },
  botLatestRequest: null,
  activity: { listed: true, status: 'done', unread: true, clearable: true, sortAt: 1_700_000_000_000, title: 'Top category' },
  ...over
})

const row = (over: Record<string, unknown>) => ({
  workspaceKind: 'git',
  worktreeId: 'repo-1::/w/menu-top',
  repoId: 'repo-1',
  hostId: 'local',
  identity: { key: 'wt2:local:aaa', executionHostId: 'local', instanceId: 'inst-1' },
  terminalPlatform: 'darwin',
  repo: 'storefront',
  path: '/w/menu-top',
  branch: 'feature/menu-top',
  isArchived: false,
  isMainWorktree: false,
  hasHostSidebarActivity: true,
  defaultBranch: false,
  worktreeInstanceId: 'inst-1',
  parentWorktreeId: null,
  childWorktreeIds: [],
  workspaceLineage: null,
  displayName: 'menu-top',
  workspaceStatus: 'active',
  sortOrder: 1,
  manualOrder: 1,
  lastActivityAt: 1_700_000_000_000,
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  linkedGitLabMR: null,
  linkedGitLabIssue: null,
  linkedItems: [],
  comment: '',
  isPinned: false,
  isActive: true,
  unread: false,
  liveTerminalCount: 1,
  hasAttachedPty: true,
  unverifiableTerminalCount: 0,
  lastOutputAt: 1_700_000_000_000,
  preview: 'Opened PR #143',
  status: 'inactive',
  agents: [],
  sidebarStatus: 'done',
  terminalVerdict: 'idle',
  environment: ENVIRONMENT,
  parent: null,
  // An object, on every row; so is `parent.address`. Neither is an agent's `address`, which is text.
  address: ADDRESS,
  createdAt: 1_690_000_000_000,
  creatorProvenance: { kind: 'user' },
  ...over
})

export const realWorktreePs: unknown = {
  worktrees: [
    row({
      linkedPR: {
        number: 143,
        state: 'open',
        title: 'feat: top category',
        url: 'https://github.com/acme/storefront/pull/143',
        checksStatus: 'success',
        checksSummary: { state: 'success', total: 6, passed: 6, failed: 0, cancelled: 0, pending: 0, neutral: 0 }
      },
      linkedItems: [
        {
          provider: 'github',
          type: 'pr',
          number: 143,
          url: 'https://github.com/acme/storefront/pull/143',
          title: 'feat: top category',
          origins: [{ kind: 'agent', tabId: 'tab-1', hostId: 'local', label: 'claude', agent: 'claude', sessionId: 'sess-1' }]
        }
      ],
      agents: [agent({ address: 'term_1' })]
    }),
    row({
      workspaceKind: 'git',
      worktreeId: 'repo-2::/w/otto-task',
      identity: { key: 'wt2:local:bbb', executionHostId: 'local', instanceId: 'inst-2' },
      repo: 'api',
      displayName: 'otto-task',
      branch: 'otto/task-33',
      bot: 'Otto',
      botOwner: { installationId: 'install-1', botId: 'b1', how: 'dispatch', placement: 'worktree', originChatSessionId: 'chat-33' },
      workspaceLineage: { parentWorkspaceKey: 'folder:otto', parentInstanceId: 'inst-3', childInstanceId: 'inst-2' },
      parent: { state: 'present', selector: 'Bots/Otto', environment: ENVIRONMENT, address: { ...ADDRESS, worktree: 'Bots/Otto' } },
      address: { ...ADDRESS, worktree: 'api/otto-task' },
      // A worker Orca runs with no terminal: its address is its session, and Orca owns it.
      agents: [
        agent({
          address: 'orca_session_id:sess-2',
          orcaSessionId: 'sess-2',
          state: 'working',
          structuredHostOwned: true,
          conversationName: 'Fix the button',
          lastAssistantMessage: null,
          toolName: 'Bash',
          toolInput: 'npm test',
          mainAgent: { state: 'working', outcome: 'running', stateStartedAt: 1_700_000_100_000 },
          stateStartedAt: 1_700_000_100_000,
          botLatestRequest: { from: 'owner', name: 'You', text: 'Fix the button' },
          activity: { listed: true, status: 'working', unread: false, clearable: false, sortAt: 1_700_000_100_000, title: 'Fix the button', childOf: 'chat-33', foldedChild: true }
        })
      ]
    }),
    row({
      workspaceKind: 'folder-workspace',
      worktreeId: 'folder:otto',
      identity: { executionHostId: 'local', instanceId: 'inst-3' },
      repo: 'Bots',
      displayName: 'Otto',
      branch: '',
      bot: 'Otto',
      botHome: true,
      address: { ...ADDRESS, worktree: 'Bots/Otto' },
      agents: [
        // A bot chat: a session without a terminal that Orca does not run as a worker.
        agent({ address: 'orca_session_id:chat-33', orcaSessionId: 'chat-33', state: 'blocked', conversationName: 'Button', lastAssistantMessage: 'May I push?' }),
        // Open, with no handle yet: no `address` at all.
        agent({ paneKey: 'pane-9:leaf-9', orcaSessionId: 'sess-9', state: 'working' })
      ]
    })
  ],
  hostScope: { hostIds: ['local'], omittedHostIds: [], omittedHostSelectors: [] },
  totalCount: 3,
  truncated: false,
  installationId: 'install-1'
}
