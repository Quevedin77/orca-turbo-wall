// A snapshot to render in tests and `orca plugin check` scenarios.
import type { Snapshot } from './protocol'

export function sampleSnapshot(now: number): Snapshot {
  return {
    generatedAt: now,
    enrichmentError: null,
    remoteErrors: [],
    warnings: [],
    incomplete: false,
    bots: [],
    waiting: [
      {
        key: 'a1',
        state: 'blocked',
        since: now - 3 * 60_000,
        project: 'api',
        workspace: 'feature/order-platform',
        workspaceId: 'w2',
        title: 'Registrar plataforma del pedido',
        lastMessage: '¿Puedo ejecutar las migraciones contra la base de datos local?',
        activity: null,
        terminalId: 'term_a1',
        sessionId: 'term_a1',
        headless: false
      },
      {
        key: 'a2',
        state: 'done',
        since: now - 40_000,
        project: 'storefront',
        workspace: 'menu-top-category',
        workspaceId: 'w1',
        title: 'Categoría TOP en pedidos iOS/Android',
        lastMessage: 'He abierto el PR #143 en borrador; los 6 checks pasan.',
        activity: null,
        terminalId: 'term_a2',
        sessionId: 'term_a2',
        headless: false
      }
    ],
    working: [
      {
        key: 'a3',
        state: 'working',
        since: now - 12 * 60_000,
        project: 'web',
        workspace: 'feat/app-banner',
        workspaceId: 'w3',
        title: 'Banner de la app nativa',
        lastMessage: null,
        activity: 'Bash · pnpm test --filter web',
        terminalId: 'term_a3',
        sessionId: 'term_a3',
        headless: false
      }
    ],
    worktrees: [
      {
        key: 'w1',
        workspaceId: 'w1',
        project: 'storefront',
        name: 'menu-top-category',
        branch: 'feature/menu-top-category',
        kind: 'worktree',
        pr: { number: 143, state: 'draft', title: 'feat: top category', url: 'https://github.com/acme/storefront/pull/143', checks: 'success', passed: 6, total: 6 },
        lastActivityAt: now - 40_000,
        agentsWaiting: 1,
        agentsWorking: 0
      },
      {
        key: 'w2',
        workspaceId: 'w2',
        project: 'api',
        name: 'feature/order-platform',
        branch: 'feature/order-platform',
        kind: 'worktree',
        pr: { number: 5485, state: 'open', title: 'feat(bills)', url: 'https://github.com/acme/api/pull/5485', checks: 'failure', passed: 11, total: 13 },
        lastActivityAt: now - 3 * 60_000,
        agentsWaiting: 1,
        agentsWorking: 0
      },
      {
        key: 'w4',
        workspaceId: 'w4',
        project: 'notes',
        name: 'drafts',
        branch: null,
        kind: 'folder',
        pr: null,
        lastActivityAt: now - 2 * 86_400_000,
        agentsWaiting: 0,
        agentsWorking: 0
      }
    ]
  }
}
