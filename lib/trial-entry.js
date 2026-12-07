// No alternate student register: use the existing Sheet issuer and signed login.
export const TRIAL_KEY = 'gem-korean-trial-v1';
export const TRIAL_PENDING_KEY = 'gem-korean-trial-pending-v1';
export const TRIAL_GRADES = Object.freeze([
  ...Array.from({length:6},(_,i)=>`초등학교 ${i+1}학년`),
  ...Array.from({length:3},(_,i)=>`중학교 ${i+1}학년`),
  ...Array.from({length:3},(_,i)=>`고등학교 ${i+1}학년`)
]);
export function trialGrade(grade) {
  const index=TRIAL_GRADES.indexOf(grade);
  return index<0 ? null : {level:index<6?'elementary':index<9?'middle':'high',number:index<6?index+1:index<9?index-5:index-8,label:grade};
}
export function validTrialName(name) {
  return typeof name==='string' && !!name.trim() && name.trim().length<=40 && !/^[=+@-]|[<>\x00-\x1f]/.test(name.trim());
}
const validKey=key=>/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(String(key||''));
export function parseSavedTrial(text) {
  try {
    const data=JSON.parse(text);
    return /^T[0-9]{6}$/.test(data?.id||'') && trialGrade(data.grade) && Number.isFinite(Date.parse(data.expiresAt)) ? data : null;
  } catch { return null; }
}
export function parsePendingTrial(text) {
  try {
    const data=JSON.parse(text);
    return validTrialName(data?.name) && trialGrade(data.grade) && validKey(data.requestKey) ? data : null;
  } catch { return null; }
}
export function createTrialFlow({request,saveStudent,savePending,clearPending,newKey,now=()=>Date.now()}) {
  let busy=false;
  async function run(input,saved,pending) {
    if(busy)throw Error('체험 입장을 준비하고 있습니다. 잠시 기다려 주세요.');
    busy=true;
    try {
      let student=saved;
      if(!student) {
        if(!validTrialName(input?.name)||!trialGrade(input?.grade))throw Error('학생 이름과 학년을 확인해 주세요.');
        const submission=pending || {name:input.name.trim(),grade:input.grade,requestKey:newKey()};
        if(!validKey(submission.requestKey))throw Error('체험 신청을 준비하지 못했습니다. 새로고침해 주세요.');
        // Persist before sending: retrying this same payload is idempotent upstream.
        savePending(submission);
        const data=await request({action:'register',...submission});
        const expiry=data.student?.membership?.expiresAt;
        if(!/^T[0-9]{6}$/.test(data.student?.id||'')||data.student.grade!==submission.grade||!Number.isFinite(Date.parse(expiry)))throw Error('발급 결과를 확인하지 못했습니다. 같은 신청으로 다시 연결해 주세요.');
        student={id:data.student.id,grade:submission.grade,expiresAt:expiry};
        // Keep the ID before login so a login outage cannot issue another ID.
        saveStudent(student);
        clearPending();
      }
      if(Date.parse(student.expiresAt)<=now())throw Object.assign(Error('1일 무료체험 기간이 끝났습니다. 계속 학습하려면 담당 선생님에게 문의해 주세요.'),{expired:true});
      const data=await request({action:'login',studentId:student.id});
      if(data.student?.id!==student.id)throw Error('학생 ID 연결을 확인하지 못했습니다. 다시 연결해 주세요.');
      return {...student,name:data.student.name};
    } finally {busy=false;}
  }
  return {run,get busy(){return busy;}};
}
