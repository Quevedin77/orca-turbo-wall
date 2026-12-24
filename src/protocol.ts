// The panel <-> worker contract, declared once: panel/app.ts and src/worker.ts both read it.

export type AgentState = 'working' | 'blocked' | 'waiting' | 'done'
/**
 * What the panel shows. `idle`: Orca's API still says "working" but `orca worktree ps` sees no
 * working agent there (the session was cut off without telling Orca): it is waiting on you.
 */
export type RowState = AgentState | 'idle'

/** One agent session, ready to draw. */
export type AgentRow = {
  key: string
  state: RowState
  /** Since when it has been in `state` (ms epoch). */
  since: number
  project: string
  workspace: string
  workspaceId: string
  title: string
  /** Last thing the agent said, flattened to one line and cut. */
  lastMessage: string | null
  /** For working agents: the tool it is running now, e.g. "Bash · npm test". */
  activity: string | null
  /** Terminal to focus on click; null for a headless session or when Orca no longer has one. */
  terminalId: string | null
  /** The session: its terminal, or the `orca_session_id:…` address of a headless one. */
  sessionId: string
  /** Runs without a terminal (a worker Orca dispatched): a click opens its workspace. */
  headless: boolean
  /** Orca itself marks it read (opened in Orca's sidebar): a finished one counts as seen. */
  read?: boolean
  /** The paired Orca server it runs on; absent on this machine. Remote rows can't be opened from here. */
  host?: string
}

/** Workspace ids of a paired server: never the same as a local one, and never opened from this window. */
export const REMOTE_PREFIX = 'remote:'
export const isRemoteWorkspace = (workspaceId: string): boolean => workspaceId.startsWith(REMOTE_PREFIX)

export type PrInfo = {
  number: number
  state: string
  title: string
  /** The PR on GitHub; only http(s) links are kept. */
  url: string | null
  checks: 'success' | 'failure' | 'pending' | 'neutral' | null
  passed: number
  total: number
}

export type WorktreeRow = {
  key: string
  workspaceId: string
  project: string
  name: string
  branch: string | null
  kind: 'worktree' | 'folder'
  pr: PrInfo | null
  lastActivityAt: number | null
  agentsWaiting: number
  agentsWorking: number
  /** The paired Orca server it lives on; absent on this machine. */
  host?: string
}

/**
 * One Orca Bot that needs you or is busy. A bot that needs you has an open item in "Needs you"
 * or a chat asking you something; a busy one has a turn running or a worker it dispatched.
 */
export type BotRow = {
  key: string
  name: string
  /** `blocked`: a chat waits for a permission; `waiting`: an item or chat waits on you; `working`: busy. */
  state: 'blocked' | 'waiting' | 'working'
  /** Since when it has been in `state` (ms epoch). */
  since: number
  /** What it is about: the item (`#33 Fix the button`) or the chat. */
  title: string
  /** One line under the title: the item's question, or what is running. */
  detail: string | null
  /** The chat a click opens; null when there is none to open. */
  chatId: string | null
  /** The bot's home workspace, opened when there is no chat (or the chat can't be opened). */
  workspaceId: string | null
  /** Open items in "Needs you" plus chats asking you something. */
  needsYou: number
  /** Turns and workers running. */
  running: number
}

export type Snapshot = {
  generatedAt: number
  waiting: AgentRow[]
  working: AgentRow[]
  worktrees: WorktreeRow[]
  /** Bots that need you first, then busy ones. Read with `orca bot list` and `orca bot item list`. */
  bots: BotRow[]
  /** Why `orca worktree ps` gave nothing to show: PRs and last messages are missing. */
  enrichmentError: string | null
  /**
   * One line per paired server that could not be read this round, e.g. "broken: no answer in 3 s".
   * While its last answer is still shown the line ends in "; showing data from 2 min ago".
   */
  remoteErrors: string[]
  /** Anything else that is missing or old this round, one line each, ready to show. */
  warnings: string[]
  /**
   * Some source of sessions could not be read in full, so a session can be missing without having
   * closed. The panel then keeps what it remembers about sessions (the ones already seen).
   */
  incomplete: boolean
}

declare module 'orca' {
  interface PluginRequests {
    /** Everything the panel draws, read fresh from Orca. */
    snapshot: { output: Snapshot }
    /** Shows a session's terminal (when given and still open) or else the workspace. */
    open: {
      input: { workspaceId: string; terminalId?: string | null }
      output: { ok: boolean }
    }
    /** Shows a bot's chat (when given) in its home, or else the bot's home workspace. */
    openBot: {
      input: { bot: string; chatId?: string | null; workspaceId?: string | null }
      output: { ok: boolean }
    }
  }
}
