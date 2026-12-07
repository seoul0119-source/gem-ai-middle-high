import {TRIAL_KEY,TRIAL_PENDING_KEY,TRIAL_GRADES,trialGrade,parseSavedTrial,parsePendingTrial,createTrialFlow} from './lib/trial-entry.js';

const $=id=>document.getElementById(id);
const panels=['registration-panel','recovery-panel','classroom-panel'];
const memory=new Map();
let localSaved=true,activeStudent=null;
function read(key){try{return localStorage.getItem(key)||sessionStorage.getItem(key)||memory.get(key)||null;}catch{return memory.get(key)||null;}}
function write(key,data){const value=JSON.stringify(data);memory.set(key,value);let saved=false;try{localStorage.setItem(key,value);saved=true;}catch{}try{sessionStorage.setItem(key,value);}catch{}localSaved=saved;return saved;}
function remove(key){memory.delete(key);try{localStorage.removeItem(key);}catch{}try{sessionStorage.removeItem(key);}catch{}}
const saved=()=>parseSavedTrial(read(TRIAL_KEY));
const pending=()=>parsePendingTrial(read(TRIAL_PENDING_KEY));
function show(panel){for(const id of panels)$(id).hidden=id!==panel;}
function status(text=''){$('trial-status').textContent=text;}
function error(text=''){$('trial-error').textContent=text;}
function busy(value){for(const id of ['start-trial','retry-entry','different-student','classroom-other-student'])$(id).disabled=value;$('start-trial').textContent=value?'내 교실을 준비하고 있습니다…':'무료체험 시작';}
function classroom(student){
  const grade=trialGrade(student.grade);if(!grade)throw Error('학년 정보를 확인하지 못했습니다. 담당 선생님에게 문의해 주세요.');
  activeStudent=student;
  $('classroom-title').textContent=grade.label+' 교실';
  $('welcome').textContent=student.name+' 학생, 환영합니다.';
  $('classroom-id').textContent='내 학생 ID: '+student.id+' · 자동 발급 완료';
  $('expiry').textContent='체험 만료: '+new Date(student.expiresAt).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'})+' (한국 시간)';
  $('save-note').textContent=localSaved?'이 기기에서는 같은 링크로 다시 입장할 수 있습니다.':'이 기기의 자동 저장이 제한되어 있습니다. 위 학생 ID를 화면으로 저장해 주세요. 발급 기록은 학생관리표에 남습니다.';
  $('trial-subjects').replaceChildren();
  for(const course of GEMEntrance.choices(grade.level,grade.number)){
    const link=document.createElement('a');link.className='subject-link';link.href=GEMEntrance.destination(course);link.setAttribute('aria-label',grade.label+' '+course.label+' 수업 시작');
    const title=document.createElement('span');title.textContent=course.label;
    const detail=document.createElement('small');detail.textContent='수업';link.append(title,detail);
    link.addEventListener('click',async event=>{
      if(event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
      event.preventDefault();if(flow.busy)return;busy(true);error();status('선택한 수업으로 연결하고 있습니다…');
      try{await ensureSession(student);location.assign(link.href);}catch(e){error(e.message);status();busy(false);}
    });
    $('trial-subjects').append(link);
  }
  show('classroom-panel');status();error();history.replaceState(null,'','/trial.html#classroom');
  $('classroom-title').setAttribute('tabindex','-1');$('classroom-title').focus({preventScroll:true});
}
async function session(){
  const response=await fetch('/api/session',{cache:'no-store',signal:AbortSignal.timeout(45000)});
  if(response.status===401)return null;
  const data=await response.json();if(!response.ok)throw Object.assign(Error(data.error||'학생 연결을 확인하지 못했습니다.'),{status:response.status});return data.student;
}
async function ensureSession(student){
  let current=await session();
  if(current?.id!==student.id){const data=await GEMEntrance.requestSession({action:'login',studentId:student.id});current=data.student;}
  if(current?.id!==student.id)throw Error('학생 ID 연결을 확인하지 못했습니다. 다시 연결해 주세요.');
  return current;
}
const flow=createTrialFlow({
  request:async body=>{
    const response=await fetch('/api/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(55000)});
    const data=await response.json();if(!response.ok)throw Object.assign(Error(data.error||'연결이 원활하지 않습니다. 같은 신청으로 다시 연결해 주세요.'),{status:response.status});return data;
  },
  saveStudent:student=>{write(TRIAL_KEY,student);try{sessionStorage.setItem('gem-issued-id-v1',student.id);sessionStorage.setItem('gem-issued-expiry-v1',String(Date.parse(student.expiresAt)));sessionStorage.setItem('gem-issued-program-v1','ko');sessionStorage.setItem('gem-issued-grade-v1',student.grade);localStorage.setItem('gem-program-language','ko');}catch{}},
  savePending:submission=>{
    // Do not send a registration that cannot be recovered after a reload.
    if(!write(TRIAL_PENDING_KEY,submission))throw Error('이 기기에서 신청 정보를 저장하지 못했습니다. 기본 브라우저에서 이 링크를 열고 다시 시도해 주세요.');
  },
  clearPending:()=>remove(TRIAL_PENDING_KEY),newKey:()=>crypto.randomUUID()
});
for(const grade of TRIAL_GRADES){const option=document.createElement('option');option.value=grade;option.textContent=grade;$('trial-grade').append(option);}
function recovery(e){
  show('recovery-panel');const student=saved(),submission=pending();
  $('saved-id').textContent=student?'내 학생 ID: '+student.id:'';
  $('recovery-detail').textContent=student?'발급된 ID를 그대로 사용합니다. 새 ID를 만들 필요가 없습니다.':submission?'기존 신청을 확인합니다. 같은 신청으로 다시 연결해도 ID는 중복 발급되지 않습니다.':'체험 입장을 연결하지 못했습니다.';
  $('retry-entry').hidden=!!e?.expired;
  error(e?.message||'');status();
}
async function enter(input){
  if(flow.busy)return;busy(true);error();status('학생 ID 발급과 입장을 연결하고 있습니다. 잠시 기다려 주세요.');
  try{
    // Web Locks serializes two tabs on the same device. Re-read saved state
    // inside the lock so the second tab uses the first tab's issued ID.
    const run=()=>flow.run(input,saved(),pending());
    const student=navigator.locks?.request?await navigator.locks.request('gem-korean-trial-issuance',run):await run();
    // Confirm that this browser accepted the HttpOnly session cookie.
    const current=await session();if(current?.id!==student.id)throw Error('브라우저의 학생 연결을 확인하지 못했습니다. 기본 브라우저에서 이 링크를 다시 열어 주세요.');
    classroom({...student,name:current.name});
  }catch(e){
    if(saved()||pending())recovery(e);else{show('registration-panel');status();error(e.name==='TimeoutError'?'연결 확인이 길어지고 있습니다. 같은 신청으로 다시 연결해 주세요.':e.message);}
  }finally{busy(false);}
}
$('trial-form').addEventListener('submit',event=>{event.preventDefault();if(!$('trial-form').reportValidity())return;void enter({name:$('trial-name').value,grade:$('trial-grade').value});});
$('retry-entry').addEventListener('click',()=>{const p=pending();void enter(p);});
function otherStudent(){
  if(flow.busy)return;
  // Never discard an unresolved registration: it may already exist in Sheets.
  if(pending()){error('기존 신청 결과를 먼저 확인해 주세요. 담당 선생님이 이름과 학년으로 ID를 확인할 수 있습니다.');return;}
  remove(TRIAL_KEY);activeStudent=null;show('registration-panel');$('trial-form').reset();$('trial-name').focus();status();error();history.replaceState(null,'','/trial.html');
}
$('different-student').addEventListener('click',otherStudent);$('classroom-other-student').addEventListener('click',otherStudent);
window.addEventListener('pageshow',event=>{if(event.persisted&&activeStudent){void ensureSession(activeStudent).then(current=>classroom({...activeStudent,name:current.name})).catch(recovery);}});
async function restore(){
  const student=saved();
  if(student){
    if(Date.parse(student.expiresAt)<=Date.now()){recovery(Object.assign(Error('1일 무료체험 기간이 끝났습니다. 계속 학습하려면 담당 선생님에게 문의해 주세요.'),{expired:true}));return;}
    busy(true);show('recovery-panel');$('saved-id').textContent='내 학생 ID: '+student.id;status('내 교실로 다시 연결하고 있습니다…');
    try{const current=await ensureSession(student);classroom({...student,name:current.name});}catch(e){recovery(e);}finally{busy(false);}return;
  }
  if(pending()){recovery();return;}
  show('registration-panel');
}
void restore();
