/** Validate external JSON before it reaches typed transforms or HTML templates. */
export function validateData(value: unknown, depth = 0): void {
  if (depth > 20) throw new Error('CLI response exceeds nesting limit')
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return
  if (typeof value === 'string') {
    if (value.length > 65536) throw new Error('CLI string exceeds limit')
    return
  }
  if (Array.isArray(value)) {
    if (value.length > 10000) throw new Error('CLI list exceeds limit')
    for (const entry of value) validateData(entry, depth + 1)
    return
  }
  if (!value || typeof value !== 'object') throw new Error('Invalid CLI value')
  const lists = new Set(['worktrees', 'environments', 'bots', 'items', 'agents', 'subagents', 'links'])
  const counts = new Set(['number', 'passed', 'total'])
  const strings = new Set(['id', 'name', 'worktreeId', 'displayName', 'repo', 'path', 'branch', 'state', 'title', 'url', 'address', 'conversationName', 'taskTitle', 'lastAssistantMessage', 'toolName', 'toolInput', 'chatId', 'orcaSessionId'])
  for (const [key, entry] of Object.entries(value)) {
    if (entry != null) {
      if (lists.has(key) && !Array.isArray(entry)) throw new Error(`Invalid CLI list: ${key}`)
      if (counts.has(key) && !(typeof entry === 'number' && Number.isSafeInteger(entry) && entry >= 0)) throw new Error(`Invalid CLI count: ${key}`)
      if (strings.has(key) && typeof entry !== 'string') throw new Error(`Invalid CLI string: ${key}`)
    }
    validateData(entry, depth + 1)
  }
}

type Obj = Record<string, unknown>
const object = (v: unknown): Obj => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Expected object')
  return v as Obj
}
function fields(v: unknown, required: string[], strings: string[] = [], numbers: string[] = [], booleans: string[] = []): Obj {
  const row = object(v)
  for (const key of required) if (typeof row[key] !== 'string' || !row[key]) throw new Error(`Missing ${key}`)
  for (const key of strings) if (row[key] != null && typeof row[key] !== 'string') throw new Error(`Invalid ${key}`)
  for (const key of numbers) if (row[key] != null && !(typeof row[key] === 'number' && Number.isFinite(row[key]) && row[key] >= 0)) throw new Error(`Invalid ${key}`)
  for (const key of booleans) if (row[key] != null && typeof row[key] !== 'boolean') throw new Error(`Invalid ${key}`)
  return row
}
function list(row: Obj, key: string, check: (v: unknown) => void, required = false) {
  if (row[key] == null && !required) return
  if (!Array.isArray(row[key])) throw new Error(`Missing or invalid ${key}`)
  for (const entry of row[key]) check(entry)
}
function agent(v: unknown) {
  const row = fields(v, ['address'], ['state','agentType','displayName','conversationName','taskTitle','lastAssistantMessage','toolName','toolInput','orcaSessionId'], ['stateStartedAt'], ['structuredHostOwned'])
  if (row.state != null && !['working','blocked','waiting','done'].includes(row.state as string)) throw new Error('Unknown agent state')
  if (row.activity != null) fields(row.activity, [], ['title'], [], ['listed','unread'])
  if (row.mainAgent != null) fields(row.mainAgent, [], ['state'], ['stateStartedAt'])
  list(row, 'subagents', v => { fields(v, [], ['state','description','agentType']) })
}
function worktree(v: unknown) {
  const row = fields(v, ['worktreeId'], ['displayName','repo','path','branch','workspaceKind','bot','status'], ['lastActivityAt'], ['isArchived','botHome'])
  if (row.identity != null) fields(row.identity, ['key'])
  list(row, 'agents', agent)
  if (row.linkedPR != null) {
    const pr = fields(row.linkedPR, [], ['state','title','url','checksStatus'])
    if (typeof pr.number !== 'number' || !Number.isSafeInteger(pr.number) || pr.number < 0) throw new Error('Invalid PR number')
    if (pr.checksSummary != null) fields(pr.checksSummary, [], [], ['passed','total'])
  }
}
export function validateResult(args: string[], value: unknown): void {
  validateData(value)
  const row = object(value)
  if (args[0] === 'worktree') list(row, 'worktrees', worktree, true)
  else if (args[0] === 'environment') list(row, 'environments', v => { fields(v, ['id'], ['name']) }, true)
  else if (args[1] === 'list') list(row, 'bots', v => { fields(v, ['id','name'], [], [], ['paused']) }, true)
  else if (args[1] === 'item') {
    list(row, 'items', v => {
      const item = fields(v, ['uid','title','status'], [], ['number','updatedAt','snoozedUntil'])
      if (typeof item.number !== 'number') throw new Error('Missing item number')
      if (item.chat != null) fields(item.chat, ['id'], ['title'])
      if (item.question != null) fields(item.question, [], ['text'])
      list(item, 'links', v => { fields(v, ['kind'], ['state','title']) })
    }, true)
    if (row.nextCursor != null && (typeof row.nextCursor !== 'string' || row.nextCursor.length > 4096)) throw new Error('Invalid pagination cursor')
  } else if (args[1] === 'chats' && row.focused !== true) throw new Error('Chat was not focused')
}
