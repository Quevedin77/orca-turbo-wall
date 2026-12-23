// Exercise the installed worker entry directly with synthetic parent IPC; no profile or server startup.
const {fork}=require('node:child_process')
const assert=require('node:assert/strict')
const base='/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/main/'
const protocol=require(base+'chunks/node-workers-desktop-Dw8HlGn2.js')
const child=fork(base+'plugin-host-entry.js',[],{env:{PATH:process.env.PATH,PIT_WALL_ORCA_BIN:process.cwd()+'/src/testdata/fake-orca.mjs',PIT_WALL_REMOTE_TIMEOUT_MS:'1000'},stdio:['ignore','pipe','pipe','ipc']})
child.stdout.on('data',data=>process.stdout.write(data));child.stderr.on('data',data=>process.stderr.write(data))
const timer=setTimeout(()=>{console.error('Timeout');child.kill();process.exitCode=1},15000)
let passed=false
child.on('message',message=>{
 if(message.kind==='evt'&&message.event==='fatal'){console.error(message);process.exitCode=1;child.kill()}
 if(message.kind==='evt'&&message.event==='ready') child.send({orca:1,kind:'req',id:900,method:'panel.request',params:{name:'snapshot',input:null,panel:{id:'test',surface:'panel',contributionId:'pit-wall'}}})
 if(message.kind==='req'){
  const results={'workspace.list':{workspaces:[],truncated:false}}
  child.send({orca:1,kind:'res',id:message.id,result:results[message.method]??{}})
 }
 if(message.kind==='res'&&message.id===900){
  console.log(JSON.stringify(message))
  try {assert.ok(message.result);assert.equal(message.result.worktrees.length,1);passed=true}catch(e){console.error(e);process.exitCode=1}
  child.send(protocol.O('shutdown',{}))
 }
})
child.on('exit',(code,signal)=>{clearTimeout(timer);console.log(JSON.stringify({passed,code,signal}));if(!passed)process.exitCode=1})
child.send(protocol.O('init',{pluginId:'local.pit-wall',pluginRoot:process.cwd(),mainEntry:'src/worker.ts',grantedCapabilities:[]}))
