import {verifyReviewRequest, reviewOutput} from '../lib/review-tutor.js';

const model = 'gpt-6.2-sol';
const languages = {ko:'Korean', en:'English', fr:'French'};
const schema = {
  type:'object', additionalProperties:false, required:['title','style','lyrics'],
  properties:{title:{type:'string'},style:{type:'string'},lyrics:{type:'string'}},
};
const cues = new Set(['piano','acoustic guitar','strings','flute','organ','a gentle, unhurried tempo','a joyful, lively tempo']);

function send(res,status,data) {
  res.status(status).setHeader('Content-Type','application/json; charset=utf-8');
  res.setHeader('Cache-Control','no-store');
  return res.end(JSON.stringify(data));
}

export default async function handler(req,res) {
  if (req.method!=='POST') return send(res,405,{code:'method_not_allowed'});
  const p=await verifyReviewRequest(req.body);
  if (p?.purpose!=='gem-materials-v1' || p.classroom!=='en' || !['music-compose','music-model-check'].includes(p.mode))
    return send(res,401,{code:'invalid_music_signature'});
  const key=process.env.OPENAI_API_KEY;
  if (!key) return send(res,503,{code:'music_ai_key_missing'});
  const headers={Authorization:'Bearer '+key,'Content-Type':'application/json'};
  try {
    if (p.mode==='music-model-check') {
      const response=await fetch('https://api.openai.com/v1/models/'+model,{headers,signal:AbortSignal.timeout(7000)});
      const data=await response.json();
      return send(res,response.ok && data.id===model?200:503,{model,available:response.ok && data.id===model});
    }
    const {passage,language,arrangement,instrumental}=p;
    if (typeof passage!=='string' || !/^[1-3]?[ A-Za-z]+ [1-9][0-9]{0,2}(?::[1-9][0-9]{0,2}(?:-[1-9][0-9]{0,2})?)?$/.test(passage) ||
        passage.length>100 || !Object.hasOwn(languages,language) || typeof instrumental!=='boolean' ||
        typeof arrangement!=='string' || arrangement.length>160 ||
        (arrangement && !arrangement.split('|').every(cue=>cues.has(cue))))
      return send(res,400,{code:'invalid_music_request'});
    const response=await fetch('https://api.openai.com/v1/responses',{
      method:'POST',headers,signal:AbortSignal.timeout(25000),
      body:JSON.stringify({model,store:false,reasoning:{effort:'low'},max_output_tokens:1200,
        instructions:'Compose one original Christian Scripture song for school-age learners, consistent with historic Reformed Christian teaching. Use only the specified passage and its context. Do not copy Bible translations, hymns, song lyrics, or imitate artists. Give a short title in the requested language and a concise musical style in English. For a vocal song, write all lyrics in the requested language, with simple singable lines and a memorable refrain. For an instrumental, set lyrics to the empty string and describe a wordless arrangement without voices, humming or speech. Avoid mature or frightening imagery. Return only the structured composition.',
        input:JSON.stringify({passage,language:languages[language],arrangement:arrangement.split('|').filter(Boolean),instrumental}),
        text:{format:{type:'json_schema',name:'scripture_song',strict:true,schema}}}),
    });
    const data=await response.json();
    if (!response.ok || data.status!=='completed')
      return send(res,503,{code:[401,403,404].includes(response.status)?'music_model_unavailable':'music_ai_unavailable',usage:data.usage});
    const composition=JSON.parse(reviewOutput(data));
    return send(res,200,{model,composition,usage:data.usage});
  } catch {return send(res,503,{code:'music_ai_unavailable'});}
}
