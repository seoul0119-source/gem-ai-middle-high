import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {TRIAL_GRADES,trialGrade,parseSavedTrial,parsePendingTrial,createTrialFlow} from '../lib/trial-entry.js';
import {getCourse} from '../api/courses.js';
import sessionHandler from '../api/session.js';

const requestKey='d30b3da1-c44d-407f-baf4-9f6b279c060f';
const input={name:'GEM 가상학생',grade:'초등학교 4학년'};
const expiresAt=new Date(Date.now()+86400000).toISOString();
function fixture(request){
  let saved=null,pending=null;
  const flow=createTrialFlow({request,saveStudent:s=>{saved=s;},savePending:p=>{pending=p;},clearPending:()=>{pending=null;},newKey:()=>requestKey});
  return {flow,get saved(){return saved;},get pending(){return pending;}};
}
const issued={student:{id:'T269901',grade:input.grade,membership:{expiresAt}}};
const loggedIn={student:{id:'T269901',name:input.name}};
test('all twelve trial grades lead only to the existing matching Korean subjects and recorded worksheet path',()=>{
  const context={URLSearchParams};vm.runInNewContext(readFileSync('entrance-catalog.js','utf8'),context);
  assert.equal(TRIAL_GRADES.length,12);
  let courses=0;
  for(const label of TRIAL_GRADES){
    const grade=trialGrade(label),items=context.GEMEntrance.choices(grade.level,grade.number);
    assert.ok(items.length>=4);
    for(const item of items){
      const actual=getCourse(item.id);assert.equal(actual.grade,label);
      const url=new URL(context.GEMEntrance.destination(item),'https://gem.test');
      assert.equal(url.pathname,'/materials.html');assert.equal(url.searchParams.get('course'),item.id);assert.equal(url.searchParams.get('classroom'),'1');courses++;
    }
  }
  assert.equal(courses,68);assert.equal(trialGrade('Grade 4'),null);
});
test('ID is saved before login, and login failure retries the same ID without another registration',async()=>{
  const calls=[];let loginAttempts=0;
  const f=fixture(async body=>{
    calls.push(body);
    if(body.action==='register')return issued;
    assert.equal(f.saved.id,'T269901');assert.equal(f.pending,null);
    if(++loginAttempts===1)throw Error('temporary login outage');
    return loggedIn;
  });
  await assert.rejects(f.flow.run(input),/outage/);
  const student=await f.flow.run(null,f.saved,f.pending);
  assert.equal(student.name,input.name);assert.equal(calls.filter(c=>c.action==='register').length,1);assert.equal(loginAttempts,2);
});
test('lost registration response resumes the exact pending payload and upstream request key',async()=>{
  const calls=[];let first=true;
  const f=fixture(async body=>{
    calls.push(body);
    if(body.action==='login')return loggedIn;
    if(first){first=false;throw Error('response lost after Sheet save');}return issued;
  });
  await assert.rejects(f.flow.run(input),/response lost/);
  assert.equal(f.saved,null);assert.equal(f.pending.requestKey,requestKey);
  await f.flow.run(f.pending,f.saved,f.pending);
  assert.equal(calls[0].requestKey,calls[1].requestKey);assert.deepEqual(calls[0],calls[1]);assert.equal(f.saved.id,'T269901');assert.equal(f.pending,null);
});
test('double submit, invalid inputs, and expired trials cannot create extra IDs',async()=>{
  let resolve,calls=0;
  const f=fixture(async body=>{calls++;return body.action==='register'?await new Promise(r=>{resolve=r;}):loggedIn;});
  for(const candidate of [{...input,name:'=SUM(1)'},{...input,grade:'invalid'}])await assert.rejects(f.flow.run(candidate));
  assert.equal(calls,0);
  const first=f.flow.run(input);await assert.rejects(f.flow.run(input),/기다려/);assert.equal(calls,1);
  resolve(issued);await first;assert.equal(calls,2);
  await assert.rejects(f.flow.run(null,{id:'T269901',grade:input.grade,expiresAt:new Date(0).toISOString()}),e=>e.expired===true);assert.equal(calls,2);
  assert.equal(parseSavedTrial('{bad'),null);assert.equal(parsePendingTrial(JSON.stringify({...input,requestKey:'bad'})),null);
});
test('trial registration forwards an optional idempotency key and rejects malformed keys before Sheet writes',async()=>{
  const original=globalThis.fetch;let calls=0;
  globalThis.fetch=async(_url,options)=>{
    calls++;const params=new URLSearchParams(options.body);assert.equal(params.get('requestKey'),requestKey);assert.equal(params.get('registrationType'),'체험');assert.equal(params.has('pledgeConfirmed'),false);
    const data={success:true,studentId:'T269901',name:input.name,grade:input.grade,membership:{plan:'trial',startsAt:new Date().toISOString(),expiresAt}};
    return {ok:true,text:async()=>`<script>window.top.postMessage(${JSON.stringify(data)}, "*");</script>`};
  };
  const response=()=>({status(code){this.statusCode=code;return this;},setHeader(){},end(text){this.body=JSON.parse(text);}});
  try{
    const bad=response();await sessionHandler({method:'POST',body:{action:'register',...input,requestKey:'bad'}},bad);assert.equal(bad.statusCode,400);assert.equal(calls,0);
    const good=response();await sessionHandler({method:'POST',body:{action:'register',...input,requestKey}},good);assert.equal(good.statusCode,200);assert.equal(good.body.student.id,'T269901');assert.equal(calls,1);
  }finally{globalThis.fetch=original;}
});
