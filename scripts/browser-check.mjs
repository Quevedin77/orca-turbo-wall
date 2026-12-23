import { chromium } from '@playwright/test'
import { build } from 'esbuild'
import { readFile, mkdir } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
await mkdir('review/browser', {recursive:true})
const result = await build({entryPoints:['panel/app.ts'], bundle:true, write:false, format:'iife'})
const fixture = await build({entryPoints:['src/fixtures.ts'], bundle:true, write:false, format:'iife',globalName:'fixtures'})
const browsers=execFileSync('find',[process.env.HOME+'/Library/Caches/ms-playwright','-name','Google Chrome for Testing','-type','f'],{encoding:'utf8'}).trim().split('\n')
const browser=await chromium.launch({executablePath:browsers.at(-1),headless:true})
try {
 const page=await browser.newPage({viewport:{width:420,height:900}})
 const errors=[];page.on('pageerror',e=>errors.push(String(e)))
 await page.setContent((await readFile('panel/index.html','utf8')).replace(/<script[\s\S]*?<\/script>/g,''))
 await page.addScriptTag({content:fixture.outputFiles[0].text})
 await page.evaluate(()=>{
  const w=window;w.data=w.fixtures.sampleSnapshot(Date.now());w.saved={};w.events={};w.openOK=false;w.urls=[]
  w.data.waiting[1].title='<img src=x onerror="window.injected=true">'
  w.data.worktrees[0].pr.number='<img src=x onerror="window.injected=true">'
  w.orca={plugin:{request:async name=>name==='snapshot'?w.data:{ok:w.openOK}},storage:{get:async()=>null,set:async(k,v)=>w.saved[k]=v,onDidChange:()=>{}},on:(name,fn)=>w.events[name]=fn,host:{call:async()=>null},shell:{openExternal:async url=>w.urls.push(url)}}
 })
 await page.addScriptTag({content:result.outputFiles[0].text})
 await page.waitForSelector('[data-row]')
 assert.equal(await page.locator('#app img').count(),0)
 assert.equal(await page.evaluate(()=>window.injected),undefined)
 assert.equal(await page.locator('button button').count(),0)
 const done=page.locator('[data-row]').filter({hasText:'<img'}).first()
 await done.click();await page.waitForTimeout(100)
 assert.deepEqual(await page.evaluate(()=>window.saved),{})
 await page.evaluate(()=>window.openOK=true);await done.click();await page.waitForTimeout(100)
 assert.ok(Object.keys(await page.evaluate(()=>window.saved['seen-v2'])).length)
 const link=page.locator('button[data-pr]').first();await link.focus();await page.keyboard.press('Enter')
 assert.equal((await page.evaluate(()=>window.urls)).length,1)
 const url=await link.getAttribute('data-pr')
 await page.evaluate(()=>window.events['agent.status.changed']())
 await page.waitForTimeout(600)
 assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('data-pr')),url)
 await page.screenshot({path:'review/browser/overview.png',fullPage:true})
 await page.locator('[data-tab="sessions"]').click()
 await page.screenshot({path:'review/browser/sessions.png',fullPage:true})
 assert.deepEqual(errors,[])
 console.log('PASS: escaped hostile fields, no nested controls, failed navigation retains unread, successful navigation stores seen, Enter activates independent PR button, refresh preserves keyboard focus; screenshots captured. Mock bridge, not Orca host integration.')
} finally {await browser.close()}
