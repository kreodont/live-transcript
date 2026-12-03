const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync(require('node:path').join(__dirname,'../scripts/live-transcript.js'),'utf8');
function harness(){
 let now=0,id=0; const timers=new Map(), hooks={};
 const c=vm.createContext({console,Hooks:{once:(n,f)=>hooks[n]=f},
 window:{setTimeout:(f,ms)=>{timers.set(++id,{f,at:now+ms});return id},clearTimeout:i=>timers.delete(i),addEventListener(){}},
 game:{user:{isGM:true,id:'gm'},settings:{get:()=>false},socket:{on(){}}}});
 vm.runInContext(source,c);
 vm.runInContext('setStatus=()=>{};setControls=()=>{};setTranscript=()=>{};broadcast=()=>{};flushRawTranscriptSave=async()=>{};handleTranscript=()=>{};',c);
 return {c,hooks,timers,run:s=>vm.runInContext(s,c),async advance(ms){now+=ms;for(const [i,t]of [...timers])if(t.at<=now){timers.delete(i);await t.f();}}};
}
test('world ready never starts recording, even with legacy autoStart=true',()=>{
 const h=harness();h.run('buildOverlay=()=>{};game.settings.get=()=>true;start=()=>{throw Error("auto start")};');
 h.hooks.ready();assert.equal(h.timers.size,0);
});
test('ten minutes of silence stops capture and clears reconnect timers',async()=>{
 const h=harness();
 h.run('state.running=true; state.recognition={stop(){globalThis.recognitionStopped=true}};state.stream={getTracks:()=>[{stop(){globalThis.trackStopped=true}}]};state.speechRestartTimer=window.setTimeout(()=>{throw Error("reconnected")},700000);armIdleTimer();');
 await h.advance(599999);assert.equal(h.run('state.running'),true);
 await h.advance(1);assert.equal(h.run('state.running'),false);
 assert.equal(h.run('recognitionStopped && trackStopped'),true);
 assert.equal(h.timers.size,0);
});
test('stream partials extend deadline; blank text, status and corrections do not',async()=>{
 const h=harness();h.run('state.running=true;stop=async()=>{state.running=false;clearIdleTimer()};armIdleTimer();');
 await h.advance(540000);h.run('onStreamEvent({type:"transcript.partial",text:"Hello"})');
 await h.advance(59999);assert.equal(h.run('state.running'),true);
 h.run('onStreamEvent({type:"transcript.partial",text:" "});onStreamEvent({type:"status",status:"reconnecting"});onStreamEvent({type:"transcript.update",text:"Correction"})');
 await h.advance(540001);assert.equal(h.run('state.running'),false);
});
test('service final resets timer, stop clears it, next start has a fresh deadline',async()=>{
 const h=harness();h.run('state.running=true;stop=async()=>{state.running=false;clearIdleTimer()};armIdleTimer();');
 await h.advance(540000);h.run('onServiceEvent({type:"transcript.final",text:"Hello"})');
 await h.advance(60000);assert.equal(h.run('state.running'),true);
 await h.run('stop()');assert.equal(h.timers.size,0);
 h.run('state.running=true;armIdleTimer()');
 await h.advance(599999);assert.equal(h.run('state.running'),true);
 await h.advance(1);assert.equal(h.run('state.running'),false);
});
