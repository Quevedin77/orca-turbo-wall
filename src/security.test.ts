import { assert, test } from 'orca/testing'
import { validateData } from './validation'
import { safeCount } from './model'
import { seenKey } from './view'
import { sampleSnapshot } from './fixtures'
test('rejects malformed remote counts, strings, arrays and excessive nesting', () => {
  for (const value of [{ number: '<img src=x>' }, { title: {} }, { agents: {} }, { total: -1 }, { passed: 1.5 }]) assert.throws(() => validateData(value))
  let nested: unknown = null
  for (let i = 0; i < 22; i++) nested = { nested }
  assert.throws(() => validateData(nested))
  validateData({ worktrees: [{ linkedPR: { number: 12, title: '<script>text</script>' } }] })
  assert.equal(safeCount('<img>'), 0)
})
test('seen identities are scoped to workspace and host', () => {
  const row = sampleSnapshot(1).waiting[0]
  assert.notEqual(seenKey(row), seenKey({ ...row, workspaceId: 'remote:other:' + row.workspaceId }))
})

import { gate, pages, Sources } from './io'
import { validateResult } from './validation'
test('required schemas reject missing and malformed nested fields', () => {
  for (const result of [{}, { worktrees: [null] }, { worktrees: [{worktreeId:'x', identity: {}}] }, {worktrees:[{worktreeId:'x',agents:[{address:'term_a', activity: {listed:'yes'}}]}]}]) assert.throws(() => validateResult(['worktree','ps'], result))
  validateResult(['worktree','ps'], { worktrees: [{worktreeId:'x', linkedPR:{number:1}}] })
})
test('pagination follows cursors, bounds pages and rejects loops', async () => {
  const cursors: (string | undefined)[] = []
  const result = await pages(async cursor => { cursors.push(cursor); return {items:[cursor ?? 'first'], nextCursor: cursor ? null : 'next'} })
  assert.deepEqual(cursors, [undefined, 'next'])
  assert.deepEqual(result, {items:['first','next'], truncated:false})
  assert.equal((await pages(async () => ({items:[1],nextCursor:'next'}),1)).truncated, true)
  await assert.rejects(() => pages(async () => ({items:[], nextCursor:'same'})))
})
test('global gate bounds simultaneous callers and releases rejected jobs', async () => {
  const run = gate(4)
  let active = 0, peak = 0
  await Promise.all(Array.from({length:20}, (_, i) => run(async () => {
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setTimeout(resolve, 2))
    active--
    if (i === 3) throw new Error('test')
  }).catch(() => undefined)))
  assert.equal(peak, 4)
  assert.equal(await run(async () => 'ok'), 'ok')
})
test('source failures retain data and success time, then recover independently', async () => {
  const sources = new Sources()
  await sources.read('a', async () => [1], [])
  const at = sources.health()[0].lastSuccess
  assert.deepEqual(await sources.read('a', async () => {throw new Error('offline')}, []), [1])
  await sources.read('b', async () => [2], [])
  assert.deepEqual(sources.health()[0], {source:'a',lastSuccess:at,stale:true,error:'offline'})
  await sources.read('a', async () => [], [])
  assert.equal(sources.health()[0].stale, false)
})
