import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {readFileSync} from 'node:fs';
import {boardSpeech,boardSpeechRequest,BOARD_SPEECH_MODEL,BOARD_SPEECH_VERSION,boardSpeechProfile} from '../lib/board-speech.js';

const base={purpose:'gem-materials-v1',mode:'board-speech',classroom:'en',timestamp:Date.now(),language:'en',text:'Read this sentence.'};
const pcm=Buffer.alloc(4800),audio=pcm.toString('base64');
class Socket extends EventEmitter{
 readyState=1;sent=[];closed=false;
 send(text){this.sent.push(JSON.parse(text));}
 close(){this.closed=true;this.readyState=3;}
 terminate(){this.close();}
 event(event){this.emit('message',Buffer.from(JSON.stringify(event)));}
}
async function fixture(payload=base,timeoutMs=500){
 const old=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='synthetic-server-key';
 const socket=new Socket();let url,headers;
 const pending=boardSpeech(payload,{timeoutMs,connect:(u,h)=>{url=u;headers=h;return socket;}});
 await Promise.resolve();socket.emit('open');
 return {socket,pending,url,headers,restore(){if(old===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=old;}};
}
function start(f,language='en'){
 f.socket.event({type:'session.updated',session:{model:BOARD_SPEECH_MODEL,audio:{output:{voice:boardSpeechProfile(language).voice}}}});
 f.socket.event({type:'response.created',response:{id:'response-one'}});
}
function finish(f,transcript=base.text,status='completed'){
 f.socket.event({type:'response.output_audio.delta',response_id:'response-one',delta:audio});
 f.socket.event({type:'response.output_audio_transcript.done',response_id:'response-one',transcript});
 f.socket.event({type:'response.done',response:{id:'response-one',status}});
}
test('all three board languages use the current Realtime model, fixed native accents and verified WAV output',async()=>{
 for(const [language,locale,pattern,text] of [['ko','ko-KR',/South Korean.*Seoul/,'시간 단서를 찾아보세요.'],['en','en-US',/General American/,'Find the time clue.'],['fr','fr-FR',/metropolitan France/,'Repère l’indice de temps.']]){
  const f=await fixture({...base,language,text});try{
   assert.equal(f.url,'wss://api.openai.com/v1/realtime?model='+BOARD_SPEECH_MODEL);assert.equal(f.headers.Authorization,'Bearer synthetic-server-key');
   assert.match(f.socket.sent[0].session.instructions,pattern);assert.equal(f.socket.sent[0].session.audio.input.turn_detection,null);assert.deepEqual(f.socket.sent[0].session.tools,[]);
   start(f,language);assert.equal(f.socket.sent[1].response.input[0].content[0].text,text);finish(f,text);
   const result=await f.pending;assert.equal(result.locale,locale);assert.equal(result.model,BOARD_SPEECH_MODEL);assert.equal(result.version,BOARD_SPEECH_VERSION);assert.equal(result.mimeType,'audio/wav');
   const bytes=Buffer.from(result.audio,'base64');assert.equal(bytes.toString('ascii',0,4),'RIFF');assert.equal(bytes.readUInt32LE(24),24000);assert.equal(bytes.length,pcm.length+44);assert(f.socket.closed);
  }finally{f.restore();}
 }
});
test('paraphrasing, added answers and truncated responses are never returned or cached as lesson narration',async()=>{
 for(const [text,status] of [['Read a different sentence.','completed'],[base.text+' The answer is B.','completed'],[base.text,'incomplete']]){
  const f=await fixture();try{start(f);finish(f,text,status);await assert.rejects(f.pending,/board_narration_changed/);assert(f.socket.closed);}finally{f.restore();}
 }
});
test('invalid caller overrides cannot choose a model, voice, locale or provider',()=>{
 for(const patch of [{model:'old-model'},{voice:'other'},{language:'xx'},{text:''},{text:'x'.repeat(4097)},{mode:'speech'},{classroom:'fr'}])assert.throws(()=>boardSpeechRequest({...base,...patch}),/invalid_board_speech/);
 const handler=readFileSync(new URL('../api/review-tutor.js',import.meta.url),'utf8');
 assert(handler.indexOf('await verifyReviewRequest(body)')<handler.indexOf('await boardSpeech(payload)'));
 assert.match(handler,/mode==='speech'[\s\S]+worksheetSpeech\(payload\)/);
});
test('wrong voices, crossed response chunks, provider errors, silence and broken connections close without a paid retry',async()=>{
 for(const failure of ['voice','response','provider','silence','closed']){
  const f=await fixture(base,15);try{
   if(failure==='voice')f.socket.event({type:'session.updated',session:{model:BOARD_SPEECH_MODEL,audio:{output:{voice:'other'}}}});
   else if(failure==='response'){start(f);f.socket.event({type:'response.output_audio.delta',response_id:'another-response',delta:audio});}
   else if(failure==='provider')f.socket.event({type:'error',error:{code:'model_not_found'}});
   else if(failure==='closed')f.socket.emit('close');
   await assert.rejects(f.pending);assert(f.socket.closed);assert(f.socket.sent.length<=2);
  }finally{f.restore();}
 }
});

 test('spoken numbers must retain signs, fractions and mathematical symbols',async()=>{
 for(const [text,transcript] of [['The value is -3.','The value is 3.'],['The fraction is 1/2.','The fraction is 12.']]){
  const f=await fixture({...base,text});try{start(f);finish(f,transcript);await assert.rejects(f.pending,/board_narration_changed/);}finally{f.restore();}
 }
});
