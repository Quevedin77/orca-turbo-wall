// Runs the worker inside Orca's own plugin host (the entry the installed app ships), talking to it
// the way the app does, with the fake CLI. No profile, no server, nothing of yours is read.
// It proves the worker loads and answers in the real loader, which `orca plugin test` does not.
//
//   npm run test:runtime
//   ORCA_PLUGIN_HOST=/path/to/plugin-host-entry.js npm run test:runtime
const { fork } = require('node:child_process')
const { existsSync } = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const candidates = [
  process.env.ORCA_PLUGIN_HOST,
  '/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/main/plugin-host-entry.js',
  path.join(process.env.HOME ?? '', 'Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/main/plugin-host-entry.js')
].filter(Boolean)
const entry = candidates.find((file) => existsSync(file))
if (!entry) {
  console.error(`Orca's plugin host was not found. Looked in:\n${candidates.map((c) => `  ${c}`).join('\n')}\nSet ORCA_PLUGIN_HOST to its plugin-host-entry.js.`)
  process.exit(1)
}

// The host's wire format: events one way, requests and results both ways.
const event = (name, payload) => ({ orca: 1, kind: 'evt', event: name, payload })
const WORKSPACE = { id: 'identity:wt2:local:aaa', kind: 'worktree', name: 'menu-top', project: 'storefront', branch: 'feature/menu-top', status: { state: 'active', lastActivityAt: 5 } }
const answers = {
  'workspace.list': { workspaces: [WORKSPACE], truncated: false },
  'agents.list': { agents: [{ terminalId: 'term_1', title: 'Claude Code', agent: 'claude', state: 'blocked', stateStartedAt: 1 }] },
  'terminal.list': { terminals: [{ id: 'term_1' }], truncated: false }
}

const child = fork(entry, [], {
  env: { PATH: process.env.PATH, PIT_WALL_ORCA_BIN: path.join(process.cwd(), 'src/testdata/fake-orca.mjs'), PIT_WALL_REMOTE_TIMEOUT_MS: '1000' },
  stdio: ['ignore', 'pipe', 'pipe', 'ipc']
})
child.stdout.on('data', (data) => process.stdout.write(data))
child.stderr.on('data', (data) => process.stderr.write(data))
const timer = setTimeout(() => {
  console.error('No answer in 15 s')
  child.kill()
  process.exitCode = 1
}, 15000)
let passed = false

child.on('message', (message) => {
  if (message.kind === 'evt' && message.event === 'fatal') {
    console.error(message)
    process.exitCode = 1
    child.kill()
  }
  if (message.kind === 'evt' && message.event === 'ready') {
    child.send({ orca: 1, kind: 'req', id: 900, method: 'panel.request', params: { name: 'snapshot', input: null, panel: { id: 'test', surface: 'panel', contributionId: 'pit-wall' } } })
  }
  // The worker asking Orca for something: answer as Orca would.
  if (message.kind === 'req') child.send({ orca: 1, kind: 'res', id: message.id, result: answers[message.method] ?? {} })
  if (message.kind === 'res' && message.id === 900) {
    try {
      const snap = message.result
      assert.ok(snap, JSON.stringify(message))
      // This machine's worktree with its PR from the CLI, and the paired server that answered.
      assert.deepEqual(snap.worktrees.map((w) => [w.name, w.host ?? null, w.pr?.number ?? null]).sort(), [['api-fix', 'colima', 4], ['menu-top', null, 143]])
      assert.deepEqual(snap.waiting.map((a) => [a.title, a.state, a.lastMessage]), [['Top category', 'blocked', 'May I run the migrations?']])
      assert.deepEqual(snap.bots.map((b) => [b.name, b.workspaceId]), [['Otto', 'folder:otto']])
      assert.deepEqual(snap.remoteErrors, ['broken: unreachable: worktree ps --environment env-down --json', 'slow: no answer in 1 s'])
      assert.equal(snap.enrichmentError, null)
      passed = true
      console.log(`snapshot: ${snap.worktrees.length} worktrees, ${snap.waiting.length + snap.working.length} sessions, ${snap.bots.length} bot, ${snap.remoteErrors.length} servers left out`)
    } catch (e) {
      console.error(e)
      process.exitCode = 1
    }
    child.send(event('shutdown', {}))
  }
})
child.on('exit', (code, signal) => {
  clearTimeout(timer)
  console.log(`${passed ? 'PASS' : 'FAIL'}: worker ran in ${entry} (exit ${code}${signal ? `, ${signal}` : ''})`)
  if (!passed) process.exitCode = 1
})
child.send(event('init', { pluginId: 'local.pit-wall', pluginRoot: process.cwd(), mainEntry: 'src/worker.ts', grantedCapabilities: [] }))
