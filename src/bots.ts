// Orca Bots: which ones need you and which are busy. Pure, like model.ts: the worker reads
// `orca bot list`, `orca bot item list` and the bots' home folders in `orca worktree ps`,
// and this file sorts them into one row per bot. src/bots.test.ts feeds it fixtures.
import { flatten, type CliAgent, type CliWorktree } from './model'
import type { BotRow } from './protocol'

/** One bot from `orca bot list --json`. */
export type CliBot = { id: string; name: string; paused?: boolean }

/** One item from `orca bot item list --json`. */
export type CliBotItem = {
  uid: string
  number: number
  title: string
  /** `needs_you`, `in_progress`, `waiting`, `planned`, or a closed status. */
  status: string
  chat?: { id: string; title?: string | null } | null
  question?: { text?: string | null } | null
  /** A `dispatch` link is a worker the bot started; `state: "working"` while it runs. */
  links?: { kind: string; state?: string | null; title?: string | null }[] | null
  snoozedUntil?: number | null
  updatedAt?: number | null
}

export type BotData = { bot: CliBot; items: CliBotItem[] }

const DETAIL_MAX = 140

const isChat = (a: CliAgent): a is CliAgent & { address: string } =>
  !!a.address?.startsWith('orca_session_id:') && a.activity?.listed !== false

const chatIdOf = (a: CliAgent): string => a.orcaSessionId ?? a.address!.slice('orca_session_id:'.length)

const chatTitle = (a: CliAgent, bot: string): string => a.activity?.title || a.conversationName || bot

const itemTitle = (i: CliBotItem): string => `#${i.number} ${i.title}`

const runningWorker = (i: CliBotItem): boolean => (i.links ?? []).some((l) => l.kind === 'dispatch' && l.state === 'working')

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** One row per bot that needs you or is busy; bots with nothing going on are left out. */
export function buildBots(data: BotData[], cli: CliWorktree[] | null, now: number): BotRow[] {
  const rows: BotRow[] = []
  for (const { bot, items } of data) {
    // Every worktree a bot works in carries its name; only its home has `botHome`.
    const home = cli?.find((w) => w.bot === bot.name && w.botHome === true && !w.isArchived)
    const chats = (home?.agents ?? []).filter(isChat)
    // Workers Orca runs headless already show as sessions; here only the bot's own chats ask you.
    const own = chats.filter((a) => a.structuredHostOwned !== true)
    const asking = own.filter((a) => a.state === 'waiting' || a.state === 'blocked')
    const turns = own.filter((a) => a.state === 'working')
    const workers = chats.filter((a) => a.structuredHostOwned === true && a.state === 'working')
    const open = items.filter((i) => !(i.snoozedUntil && i.snoozedUntil > now))
    const needItems = open.filter((i) => i.status === 'needs_you')
    const busyItems = open.filter((i) => i.status === 'in_progress' && runningWorker(i))
    const needsYou = needItems.length + asking.length
    const running = turns.length + Math.max(workers.length, busyItems.length)
    const base = { key: `bot:${bot.id}`, name: bot.name, workspaceId: home?.worktreeId ?? null, needsYou, running }

    if (needsYou) {
      const blocked = asking.find((a) => a.state === 'blocked')
      const chat = blocked ?? asking[0]
      // A permission can't wait; otherwise the oldest item that needs you leads.
      const item = blocked ? undefined : [...needItems].sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0))[0]
      const more = needsYou > 1 ? `${needsYou} things need you` : null
      rows.push(
        item
          ? {
              ...base,
              state: 'waiting',
              since: item.updatedAt ?? now,
              title: itemTitle(item),
              detail: flatten(item.question?.text, DETAIL_MAX) ?? more,
              chatId: item.chat?.id ?? null
            }
          : {
              ...base,
              state: chat.state === 'blocked' ? 'blocked' : 'waiting',
              since: chat.stateStartedAt ?? now,
              title: chatTitle(chat, bot.name),
              detail: flatten(chat.lastAssistantMessage, DETAIL_MAX) ?? more,
              chatId: chatIdOf(chat)
            }
      )
    } else if (running) {
      const turn = [...turns].sort((a, b) => (b.stateStartedAt ?? 0) - (a.stateStartedAt ?? 0))[0]
      const item = busyItems[0]
      const parts = [
        turns.length ? plural(turns.length, 'chat', 'chats') + ' answering' : '',
        running - turns.length ? plural(running - turns.length, 'worker', 'workers') + ' running' : ''
      ].filter(Boolean)
      rows.push({
        ...base,
        state: 'working',
        since: turn?.stateStartedAt ?? item?.updatedAt ?? workers[0]?.stateStartedAt ?? now,
        title: turn ? chatTitle(turn, bot.name) : item ? itemTitle(item) : bot.name,
        detail: parts.join(' · '),
        chatId: turn ? chatIdOf(turn) : (item?.chat?.id ?? null)
      })
    }
  }
  // Needs you first, oldest first, as the sessions' list; then busy ones, the latest first.
  return rows.sort((a, b) =>
    a.state === 'working' || b.state === 'working'
      ? Number(a.state === 'working') - Number(b.state === 'working') || b.since - a.since
      : a.since - b.since
  )
}
