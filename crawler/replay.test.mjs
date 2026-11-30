import assert from 'node:assert/strict';
import test from 'node:test';
import {classifyActivation, firefoxRedirectDiagnostic, scope, selectCandidates} from './replay.mjs';

const source='https://www.example.com/';
const target='https://app.example.com/read';
const measurement=(chrome,firefox,url=target)=>({
  url:target,scope:'Same-site cross-origin',
  chrome:{activation:{state:chrome,url}},
  firefox:{outcome:'response',activation:{state:firefox,url}},
});

test('count a gap only for comparable activations of the selected target',()=>{
  assert.equal(classifyActivation(measurement('used','ordinary'),true,true),'Firefox navigation reuse gap');
  assert.equal(classifyActivation(measurement('used','used'),true,true),'Both reused prefetch');
  assert.equal(classifyActivation(measurement('used','unobserved'),true,true),'Inconclusive');
  assert.equal(classifyActivation(measurement('used','ordinary'),false,true),'Inconclusive');
  assert.equal(classifyActivation(measurement('used','ordinary',source),true,true),'Inconclusive');
});

test('permit matched redirects and keep cross-site scope in the expected bucket',()=>{
  const redirect=measurement('used','ordinary',source);
  redirect.chrome.responseUrl=source;
  assert.equal(classifyActivation(redirect,true,true),'Firefox navigation reuse gap');
  redirect.scope='Cross-site';
  redirect.firefox.outcome='none';
  assert.equal(classifyActivation(redirect,true,true),'Expected cross-site restriction');
  assert.equal(scope(source,target),'Same-site cross-origin');
  assert.equal(scope(source,'http://app.example.com/read'),'Cross-site');
});

test('require matching destinations and link labels for the loaded pages',()=>{
  const cdoc={url:source,links:[[target,'Read'],['https://app.example.com/logout','Logout']]};
  const fdoc={url:source,links:[[target,'Open'],[target,'Read']]};
  const candidates=[{url:target,scope:'Same-site cross-origin'},{url:'https://app.example.com/logout',scope:'Same-site cross-origin'}];
  assert.deepEqual(selectCandidates(candidates,cdoc,fdoc).map(row=>row.labels),[['Read']]);
});

test('attribute a redirect rejection only to one observed speculative request',()=>{
  const address=new URL('/read',source).href;
  const destination=address+'/';
  const header=(name,value)=>({name,value:{type:'string',value}});
  const request={url:address,headers:[header('Sec-Purpose','prefetch')]};
  const events=[
    {method:'network.beforeRequestSent',params:{request,redirectCount:0}},
    {method:'network.responseStarted',params:{request,response:{status:301,headers:[header('location',destination),header('referrer-policy','unsafe-url')]}}},
  ];
  const log='PrefetchRecordParent::AsyncOnChannelRedirect: this=record cross-site redirect rejected (referrer policy not strict enough)';
  assert.deepEqual(firefoxRedirectDiagnostic(source,address,events,log),{
    status:301,destination,scope:'Same origin',referrerPolicy:'unsafe-url',reason:'Referrer policy check',
  });
  events.push({method:'network.beforeRequestSent',params:{request:{...request,url:source},redirectCount:0}});
  assert.equal(firefoxRedirectDiagnostic(source,address,events,log),undefined);
});
