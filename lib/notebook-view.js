// Frozen notebook presentations share the same retained-view transport as other tools.
const R=require('./results');
function attach(data,{title,url,definition,notRun=false}={}){
 const savedDefinition=definition||data.definition;
 const snapshot={...data,title:title||savedDefinition?.title||data.id,url,definition:savedDefinition,notRun};
 return R.saveView('notebook',snapshot,{title:snapshot.title||'Notebook'}).replace('/show/','/play/');
}
function fromView(url){
 try{const r=R.load(R.referenceId(url));return r?.kind==='view'&&r.view==='notebook'?{...r.data,replayUrl:url}:undefined;}catch{return undefined;}
}
module.exports={attach,fromView};
