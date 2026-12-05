import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {serveStudentPage} from '../lib/student-page.js';
const source=readFileSync(new URL('../entrance-catalog.js',import.meta.url),'utf8');
const courses=JSON.parse(readFileSync(new URL('../lib/material-catalog.json',import.meta.url),'utf8'));
const context={URLSearchParams};vm.runInNewContext(source,context);const entrance=context.GEMEntrance;
const index=readFileSync(new URL('../index.html',import.meta.url),'utf8');

function assertAdvancedDestination(url,language,course,library=false){
 assert.equal(url.pathname,'/materials.html');
 assert.equal(url.searchParams.get('language'),language);
 assert.equal(url.searchParams.get('course'),course);
 assert.equal(url.searchParams.get('classroom'),library?null:'1');
 assert.equal(url.searchParams.get('browse'),library?'1':null);
 assert.equal(url.searchParams.get('entry'),library?null:language==='fr'?'advanced-board':'ap-board');
}

test('all 96 regular EN/FR selections enter the new authenticated worksheet classroom for the exact grade and subject',()=>{
 let count=0;
 for(const language of ['en','fr'])for(const level of ['elementary','middle','high'])for(const grade of entrance.internationalGrades(language,level))for(const subject of ['math','science','language','social']){
  const url=new URL(entrance.internationalDestination(language,level,grade.value,subject),'https://portal.test');
  assert.equal(url.pathname,'/materials.html');assert.equal(url.searchParams.get('classroom'),'1');assert.equal(url.searchParams.get('language'),language);
  const course=courses.find(c=>c.id===url.searchParams.get('course'));
  assert.equal(course.language,language);assert.equal(course.grade,grade.label);count++;
  const library=new URL(entrance.internationalDestination(language,level,grade.value,subject,'general',true),'https://portal.test');
  assert.equal(library.searchParams.get('course'),course.id);assert.equal(library.searchParams.get('browse'),'1');assert.equal(library.searchParams.has('classroom'),false);
 }
 assert.equal(count,96);
 assert.throws(()=>entrance.internationalDestination('fr','middle',10,'math'));
});

test('AP course entry opens its authenticated board and retains the explicit library button',async()=>{
 const {getBoardCourse}=await import('../whiteboard/board-courses.js');
 const paths={en:{math:3,science:8,language:2,social:1}};
 const seen=new Set();
 for(const [language,subjects]of Object.entries(paths))for(const [subject,n]of Object.entries(subjects))for(let i=1;i<=n;i++){
  const args=[language,'high',language==='fr'?10:9,subject,'advanced'+i];
  const url=new URL(entrance.internationalDestination(...args),'https://portal.test');
  const course=url.searchParams.get('course');
  assert.ok(courses.some(c=>c.id===course&&c.language===language));
  const ap=language==='fr'||!(subject==='science'&&[1,8].includes(i));
  if(ap){assertAdvancedDestination(url,language,course);assert.equal(getBoardCourse(course).id,course);seen.add(course);}
  else {assert.equal(url.pathname,'/materials.html');assert.equal(url.searchParams.get(i===8?'browse':'classroom'),'1');assert.equal(url.searchParams.has('entry'),false);}
  const materials=new URL(entrance.internationalDestination(...args,true),'https://portal.test');
  assertAdvancedDestination(materials,language,course,true);
 }
 assert.equal(new URL(entrance.internationalDestination('en','high',11,'science','advanced4'),'https://portal.test').searchParams.get('course'),'materials-en-advanced-7','AP Chemistry must not become AP Physics 2');
 assert.equal(entrance.apSocialCourses.length,10);
 for(const {label,value} of entrance.apSocialCourses){
  for(const library of [false,true]){
   const url=new URL(entrance.internationalDestination('en','high',9,'social','advanced1',library,value),'https://portal.test');
   const course='materials-en-advanced-'+value;
   assertAdvancedDestination(url,'en',course,library);
   assert.equal(getBoardCourse(course).title,label);
   if(!library)seen.add(course);
  }
 }
 assert.throws(()=>entrance.internationalDestination('en','high',9,'social','advanced1',false,'999'));
 assert.equal(seen.size,21);
});

test('actual login submit sends the selected AP Social Studies course to the board, except via the separate library button',async()=>{
 const handlerSource=index.slice(index.indexOf('    loginForm.addEventListener("submit"'),index.lastIndexOf('  </script>'));
 for(const button of ['login-button','materials-login']){
  let handler,actual,logins=0;const ctx={URLSearchParams,loginForm:{addEventListener:(_n,f)=>handler=f},studentIdInput:{value:'SYNTHETIC',focus(){}},loginError:{textContent:''},loginButton:{disabled:false,textContent:''},document:{getElementById:n=>n==='ap-social-course'?{value:'20'}:{disabled:false}},boardEntrance:Promise.resolve(null),entranceParams:new URLSearchParams(),GEMEntrance:{...entrance,requestSession:async()=>{logins++;return {student:{id:'SYNTHETIC'}};}},selectedEntranceMode:'regular',selectedLanguage:'en',selectedSchoolLevel:'high',selectedInternationalGrade:9,selectedSubject:'social',selectedHighSchoolPathway:'advanced1',selectedSupportCourse:'',supportRoutes:{},location:{search:''},prepareParentRegistrationNotice:()=>false,enterClassroom:async value=>{actual=new URL(value,'https://portal.test');},updateLoginButtonLabel(){}};
  vm.runInNewContext(handlerSource,ctx);await handler({preventDefault(){},submitter:{id:button}});
  assert.equal(logins,1);assert.equal(ctx.loginError.textContent,'');
  assertAdvancedDestination(actual,'en','materials-en-advanced-20',button==='materials-login');
 }
});


test('each of the 14 French specialties opens the corresponding French board, never a library by default',async()=>{
 const {getBoardCourse}=await import('../whiteboard/board-courses.js');
 const {advancedBoardSetup}=await import('../whiteboard/advanced-board-setup.js');
 const seen=new Set();
 for(const [subject,choices] of Object.entries({math:[['advanced1',0],['advanced2',1],['advanced3',2]],science:[['advanced1',3],['advanced2',4],['advanced3',5],['advanced4',6]],language:[7,8,9,10,11].map(id=>['advanced1',id]),social:[12,13].map(id=>['advanced1',id])})){
  for(const [pathway,n] of choices){
   const id='materials-fr-advanced-'+n,group=entrance.internationalBoardChoices('fr','high',subject,pathway);
   const choice=group.length?String(n):undefined;
   if(choice)assert.equal(group.find(item=>item.value===choice)?.label,getBoardCourse(id).title);
   for(const materials of [false,true]){
    const url=new URL(entrance.internationalDestination('fr','high',12,subject,pathway,materials,choice),'https://portal.test');
    assertAdvancedDestination(url,'fr',id,materials);
   }
   const setup=advancedBoardSetup(id),url=new URL(setup.url,'https://portal.test');
   assert.equal(url.pathname,'/materials.html');
   assert.equal(url.searchParams.get('classroom'),'1');
   assert.equal(url.searchParams.get('entry'),'advanced-board');
   assert.equal(url.searchParams.get('language'),'fr');
   assert.equal(url.searchParams.get('course'),id);
   assert.match(setup.button,/tableau/);
   seen.add(id);
  }
 }
 assert.equal(seen.size,14);
 assert.equal(advancedBoardSetup('materials-fr-advanced-14'),null);
 assert.equal(advancedBoardSetup('materials-fr-bac-dissertation'),null);
 assert.throws(()=>entrance.internationalDestination('fr','high',12,'social','advanced1',false,'7'));
});
test('real homepage submit handler routes English middle math and French CP math to the new classrooms and leaves Korean routing intact',async()=>{
 const handlerSource=index.slice(index.indexOf('    loginForm.addEventListener("submit"'),index.lastIndexOf('  </script>'));
 for(const language of ['en','fr','ko']){
  let handler,destination,logins=0;
  const ctx={URLSearchParams,loginForm:{addEventListener:(_n,f)=>handler=f},studentIdInput:{value:'SYNTHETIC',focus(){}},loginError:{textContent:''},loginButton:{disabled:false,textContent:''},document:{getElementById:()=>({disabled:false})},boardEntrance:Promise.resolve(null),entranceParams:new URLSearchParams(),GEMEntrance:{...entrance,requestSession:async body=>{assert.equal(body.action,'login');logins++;return {student:{id:'SYNTHETIC'}};}},selectedEntranceMode:'regular',selectedLanguage:language,selectedSchoolLevel:language==='en'?'middle':'elementary',selectedInternationalGrade:language==='en'?6:1,selectedSubject:'math',selectedHighSchoolPathway:'general',selectedSupportCourse:'',supportRoutes:{},koreanDestination:()=>'/materials.html?course=e1-math&language=ko&classroom=1',location:{search:''},prepareParentRegistrationNotice:()=>false,enterClassroom:async value=>{destination=value},updateLoginButtonLabel(){}};
  vm.runInNewContext(handlerSource,ctx);await handler({preventDefault(){},submitter:{id:'login-button'}});
  assert.equal(logins,1);assert.equal(ctx.loginError.textContent,'');
  const url=new URL(destination,'https://portal.test');assert.equal(url.pathname,'/materials.html');assert.equal(url.searchParams.get('classroom'),'1');assert.equal(url.searchParams.get('course'),language==='en'?'materials-en-6-0':language==='fr'?'materials-fr-1-0':'e1-math');
 }
});

test('slow login aborts and errors remain errors instead of granting entry',async()=>{
 let expire,signal,cleared=0;
 const ctx={URLSearchParams,AbortController,setTimeout:f=>{expire=f;return 1},clearTimeout:()=>cleared++,fetch:async(_url,options)=>{signal=options.signal;return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('aborted'))));}};
 vm.runInNewContext(source,ctx);const pending=ctx.GEMEntrance.requestSession({action:'login',studentId:'SYNTHETIC'});expire();
 await assert.rejects(pending,/입장 확인 시간이/);assert.equal(signal.aborted,true);assert.equal(cleared,1);
 ctx.fetch=async()=>Response.json({error:'회원 이용이 제한되었습니다.'},{status:403});await assert.rejects(ctx.GEMEntrance.requestSession({action:'login'}),e=>e.status===403&&/제한/.test(e.message));
});

test('worksheet bridge posts the signed ticket and exact French specialty destination once to the shared new classroom',async()=>{
 const html=readFileSync(new URL('../materials.html',import.meta.url),'utf8'),script=html.match(/<script>([\s\S]*)<\/script>/)[1];
 let release,requests=0,submitted=0;const forms=[],nodes={status:{textContent:''},retry:{disabled:false}};
 const destination=new URL(entrance.internationalDestination('fr','high',12,'math','advanced3'),'https://portal.test');
 assertAdvancedDestination(destination,'fr','materials-fr-advanced-2');
 const ctx={URLSearchParams,location:{search:destination.search,replace:()=>assert.fail('must not redirect a signed session')},GEMEntrance:{requestSession:async body=>{requests++;assert.equal(body.classroom,'en');await new Promise(r=>release=r);return {ticket:'synthetic-ticket'}}},document:{getElementById:id=>nodes[id],createElement:tag=>({tag,children:[],append(n){this.children.push(n)},submit(){submitted++}}),body:{append:n=>forms.push(n)}}};
 vm.runInNewContext(script,ctx);await ctx.enter();assert.equal(requests,1,'double click does not allocate another pass');release();for(let i=0;i<4;i++)await Promise.resolve();
 assert.equal(submitted,1);assert.equal(forms[0].action,'https://gem-english-middle-school-math.seoul0119.chatgpt.site/api/learning/entry');
 assert.deepEqual(Object.fromEntries(forms[0].children.map(n=>[n.name,n.value])),{ticket:'synthetic-ticket',destination:'/materials'+ctx.location.search});
});

test('expired portal sessions preserve only the selected worksheet parameters while returning to ID login',async()=>{
 for(const [language,course,entry] of [['fr','materials-fr-1-0',undefined],['en','materials-en-advanced-7','ap-board']]){
  const headers={};let status;
  await serveStudentPage({method:'GET',headers:{},query:{page:'materials',language,course,classroom:'1',entry,redirect:'https://untrusted.test'}},{setHeader:(k,v)=>headers[k]=v,status:n=>{status=n;return {end(){}}}});
  assert.equal(status,303);const target=new URL(headers.Location,'https://portal.test');
  assert.equal(target.origin,'https://portal.test');assert.equal(target.searchParams.get('materials'),'1');assert.equal(target.searchParams.get('course'),course);assert.equal(target.searchParams.get('classroom'),'1');assert.equal(target.searchParams.get('language'),language);assert.equal(target.searchParams.get('entry'),entry??null);assert.equal(target.searchParams.has('redirect'),false);
 }
});

test('Baccalaureate entrance and library use the same authenticated French board courses',async()=>{
 const {getBoardCourse}=await import('../whiteboard/board-courses.js');
 const supportDeclaration=index.slice(index.indexOf('    const supportRoutes = {'),index.indexOf('    const pathwayCatalog = {'));
 const handlerSource=index.slice(index.indexOf('    loginForm.addEventListener("submit"'),index.lastIndexOf('  </script>'));
 for(const submitter of ['login-button','materials-login']){
  let handler,destination;
  const ctx={URLSearchParams,loginForm:{addEventListener:(_n,f)=>handler=f},studentIdInput:{value:'SYNTHETIC'},loginError:{textContent:''},loginButton:{disabled:false},document:{getElementById:()=>({disabled:false})},boardEntrance:Promise.resolve(null),entranceParams:new URLSearchParams(),GEMEntrance:{...entrance,requestSession:async()=>({student:{id:'SYNTHETIC'}})},selectedEntranceMode:'exams',selectedLanguage:'ko',selectedSupportCourse:'bac',location:{search:''},prepareParentRegistrationNotice:()=>false,enterClassroom:async value=>{destination=value},updateLoginButtonLabel(){}};
  ctx.ibTrack='writing';
  vm.runInNewContext(supportDeclaration+handlerSource,ctx);await handler({preventDefault(){},submitter:{id:submitter}});
  assert.equal(ctx.loginError.textContent,'');
  const url=new URL(destination,'https://portal.test');assert.equal(url.pathname,'/materials.html');assert.equal(url.searchParams.get('language'),'fr');assert.equal(url.searchParams.get('course'),'materials-fr-bac-dissertation');
  assert.equal(url.searchParams.get(submitter==='login-button'?'classroom':'browse'),'1');
 }
 for(const suffix of ['dissertation','documents','grand-oral','recherche','argumentation']){
  const course=getBoardCourse('materials-fr-bac-'+suffix);assert(course);assert.equal(course.language,'fr');assert.equal(course.worksheetOnly,true);
 }
});


test('the public Bible entrance opens the chosen class or chapter without student login',async()=>{
 const helperStart=index.indexOf('    function bibleDestination(');
 const helperEnd=index.indexOf('    if (supportRoutes[entranceParams.get("exam")])',helperStart);
 const clickSource=index.match(/bibleOpen\.addEventListener\("click"[^\n]+/)[0];
 const submitStart=index.indexOf('    loginForm.addEventListener("submit"');
 const source=index.slice(helperStart,helperEnd)+clickSource+'\n'+index.slice(submitStart,index.lastIndexOf('  </script>'));
 assert.match(index,/loginForm\.hidden = bible/);
 for(const language of ['ko','en','fr'])for(const grade of ['1','7','12']){
  let click,submit,destination;
  const ctx={URLSearchParams,bibleOpen:{addEventListener:(_name,fn)=>click=fn},loginForm:{addEventListener:(_name,fn)=>submit=fn},
   entranceParams:new URLSearchParams(),selectedEntranceMode:'bible',
   bibleLanguage:{value:language},bibleGrade:{value:grade},
   location:{assign:url=>{destination=new URL(url);}},
   GEMEntrance:{requestSession:()=>assert.fail('Bible entry must not request a student session')}};
  vm.runInNewContext(source,ctx);
  await submit({preventDefault(){}});
  assert.equal(destination,undefined);
  click();
  assert.equal(destination.origin,'https://gem-english-middle-school-math.seoul0119.chatgpt.site');
  assert.equal(destination.pathname,'/bible');
  assert.equal(destination.searchParams.get('language'),language);
  assert.equal(destination.searchParams.get('grade'),grade);
  ctx.entranceParams=new URLSearchParams({language,grade,book:'LEV',chapter:'27',worksheet:'historical-id'});
  click();
  assert.equal(destination.pathname,'/classroom');
  assert.equal(destination.searchParams.get('course'),'materials-'+language+'-bible-g'+grade);
  assert.equal(destination.searchParams.get('bibleChapter'),'27');
  assert.equal(destination.searchParams.has('worksheet'),false);
 }
});
