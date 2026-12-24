// Checks what the `orca` CLI answers before the worker uses it. A paired server's answer comes
// from another machine, so nothing here is taken on trust: every field the panel reads has the
// type the code expects, or the whole answer is refused. Fields the panel does not read are left
// alone (Orca adds new ones often), within the size limits below.

const MAX_DEPTH = 20
const MAX_STRING = 65536
const MAX_LIST = 10000

/** Size limits for any JSON value: nesting, string length and list length. */
export function validateData(value: unknown, depth = 0): void {
  if (depth > MAX_DEPTH) throw new Error('CLI response exceeds nesting limit')
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return
  if (typeof value === 'string') {
    if (value.length > MAX_STRING) throw new Error('CLI string exceeds limit')
    return
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_LIST) throw new Error('CLI list exceeds limit')
    for (const entry of value) validateData(entry, depth + 1)
    return
  }
  if (typeof value !== 'object') throw new Error('Invalid CLI value')
  for (const entry of Object.values(value)) validateData(entry, depth + 1)
}

type Obj = Record<string, unknown>
type Shape = { required?: string[]; strings?: string[]; numbers?: string[]; booleans?: string[] }

function object(v: unknown, at: string): Obj {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`Expected an object at ${at}`)
  return v as Obj
}

/** `at` is where the value sits (`worktrees[3].agents[0]`), so an error says which field was wrong. */
function fields(v: unknown, at: string, shape: Shape): Obj {
  const row = object(v, at)
  for (const key of shape.required ?? []) {
    if (typeof row[key] !== 'string' || !row[key]) throw new Error(`Missing ${at}.${key}`)
  }
  for (const key of shape.strings ?? []) {
    if (row[key] != null && typeof row[key] !== 'string') throw new Error(`Invalid ${at}.${key}`)
  }
  for (const key of shape.numbers ?? []) {
    const n = row[key]
    if (n != null && !(typeof n === 'number' && Number.isFinite(n) && n >= 0)) throw new Error(`Invalid ${at}.${key}`)
  }
  for (const key of shape.booleans ?? []) {
    if (row[key] != null && typeof row[key] !== 'boolean') throw new Error(`Invalid ${at}.${key}`)
  }
  return row
}

function list(row: Obj, at: string, key: string, check: (v: unknown, at: string) => void, required = false): void {
  const value = row[key]
  if (value == null && !required) return
  if (!Array.isArray(value)) throw new Error(`Missing or invalid ${at}.${key}`)
  value.forEach((entry, i) => check(entry, `${at}.${key}[${i}]`))
}

const count = (v: unknown): boolean => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

function agent(v: unknown, at: string): void {
  // `address` is absent while an agent has no handle yet, and `state` can be one this panel
  // does not know: model.ts leaves those agents out instead of refusing the whole answer.
  const row = fields(v, at, {
    strings: ['address', 'state', 'agentType', 'displayName', 'conversationName', 'taskTitle', 'lastAssistantMessage', 'toolName', 'toolInput', 'orcaSessionId'],
    numbers: ['stateStartedAt'],
    booleans: ['structuredHostOwned']
  })
  if (row.activity != null) fields(row.activity, `${at}.activity`, { strings: ['title'], booleans: ['listed', 'unread'] })
  if (row.mainAgent != null) fields(row.mainAgent, `${at}.mainAgent`, { strings: ['state'], numbers: ['stateStartedAt'] })
  list(row, at, 'subagents', (s, where) => {
    fields(s, where, { strings: ['state', 'description', 'agentType'] })
  })
}

function worktree(v: unknown, at: string): void {
  const row = fields(v, at, {
    required: ['worktreeId'],
    strings: ['displayName', 'repo', 'path', 'branch', 'workspaceKind', 'bot', 'status'],
    numbers: ['lastActivityAt'],
    booleans: ['isArchived', 'botHome']
  })
  if (row.identity != null) fields(row.identity, `${at}.identity`, { strings: ['key'] })
  list(row, at, 'agents', agent)
  if (row.linkedPR != null) {
    const pr = fields(row.linkedPR, `${at}.linkedPR`, { strings: ['state', 'title', 'url', 'checksStatus'] })
    // These two reach the panel's HTML as numbers: nothing else may pass for one.
    if (!count(pr.number)) throw new Error(`Invalid ${at}.linkedPR.number`)
    if (pr.checksSummary != null) {
      const checks = object(pr.checksSummary, `${at}.linkedPR.checksSummary`)
      for (const key of ['passed', 'total']) {
        if (checks[key] != null && !count(checks[key])) throw new Error(`Invalid ${at}.linkedPR.checksSummary.${key}`)
      }
    }
  }
}

function botItem(v: unknown, at: string): void {
  const item = fields(v, at, { required: ['uid', 'title', 'status'], numbers: ['updatedAt', 'snoozedUntil'] })
  if (!count(item.number)) throw new Error(`Invalid ${at}.number`)
  if (item.chat != null) fields(item.chat, `${at}.chat`, { required: ['id'], strings: ['title'] })
  if (item.question != null) fields(item.question, `${at}.question`, { strings: ['text'] })
  list(item, at, 'links', (l, where) => {
    fields(l, where, { required: ['kind'], strings: ['state', 'title'] })
  })
}

/** Refuses the `result` of `orca <args> --json` unless it has the shape the worker reads. */
export function validateResult(args: string[], value: unknown): void {
  validateData(value)
  const row = object(value, 'result')
  const command = args.slice(0, 3).join(' ')
  if (command.startsWith('worktree ps')) list(row, 'result', 'worktrees', worktree, true)
  else if (command.startsWith('environment list')) {
    list(row, 'result', 'environments', (e, at) => {
      fields(e, at, { required: ['id'], strings: ['name'] })
    }, true)
  } else if (command === 'bot item list') {
    list(row, 'result', 'items', botItem, true)
    if (row.nextCursor != null && (typeof row.nextCursor !== 'string' || row.nextCursor.length > 4096)) {
      throw new Error('Invalid pagination cursor')
    }
  } else if (command.startsWith('bot list')) {
    list(row, 'result', 'bots', (b, at) => {
      fields(b, at, { required: ['id', 'name'], booleans: ['paused'] })
    }, true)
  } else if (command === 'bot chats open') {
    if (row.focused !== true) throw new Error('Orca did not show the chat')
  } else throw new Error(`No shape known for orca ${command}`)
}
