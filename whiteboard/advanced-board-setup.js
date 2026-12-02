const en={
 entry:'ap-board',titleSuffix:' · Board lesson',button:'Set up this AP board lesson',
 help:'Prepare questions for the selected AP course. Then return here for the board explanation and the same questions.',
 boardLine:'Set up your board lesson to begin.',status:'The AP board is ready for you to set up a lesson.',
};
const fr={
 entry:'advanced-board',titleSuffix:' · Leçon au tableau',button:'Préparer cette leçon au tableau',
 help:'Prépare les questions de la spécialité ou de l’option choisie. Tu retrouveras au tableau les explications et les mêmes questions.',
 boardLine:'Prépare ta leçon pour commencer.',status:'Le tableau est prêt. Tu peux préparer ta leçon.',
};
export function advancedBoardSetup(course){
 const language=/^materials-fr-advanced-(?:[0-9]|1[0-3])$/.test(course)?'fr':/^materials-en-advanced-(?:[012]|[4-9]|1[0-9]|2[01])$/.test(course)?'en':null;
 if(!language)return null;
 const copy=language==='fr'?fr:en;
 const url='/materials.html?'+new URLSearchParams({course,language,classroom:'1',entry:copy.entry});
 return {...copy,url};
}
