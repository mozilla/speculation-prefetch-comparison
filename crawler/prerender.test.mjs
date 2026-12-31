import test from 'node:test';
import assert from 'node:assert/strict';
import {prerenderPlan,prerenderResult} from './prerender.mjs';
import {encodePrerenderCandidates,extendCohort} from './prerender-cohort.mjs';

const url='https://example.com/story';
const key={url,action:'Prerender',loaderId:'entry'};
const ruleSet={id:'inline',loaderId:'entry',sourceText:JSON.stringify({prerender:[{urls:[url]}]})};
const events=[
  {method:'Page.frameNavigated',params:{frame:{loaderId:'entry'}}},
  {method:'Preload.ruleSetUpdated',params:{ruleSet}},
  {method:'Preload.preloadingAttemptSourcesUpdated',params:{loaderId:'entry',preloadingAttemptSources:[
    {key,ruleSetIds:['inline']},{key:{...key,action:'Prefetch'},ruleSetIds:['inline']},
  ]}},
];
const plan=prerenderPlan(events);
const update=(status,attempt=key)=>({method:'Preload.prerenderStatusUpdated',params:{key:attempt,status}});

test('scope declarations to the active page and ignore removed rule sets',()=>{
  assert.equal(plan.declared,1);
  assert.equal(plan.candidates.length,1);
  assert.equal(prerenderPlan([...events,{method:'Preload.ruleSetRemoved',params:{id:'inline'}}]).declared,0);
  assert.equal(prerenderPlan([...events,{method:'Page.frameNavigated',params:{frame:{loaderId:'new'}}}]).declared,0);
});

test('pending, blocked and unrelated attempts do not establish a start',()=>{
  const result=prerenderResult(plan,[update('Pending'),update('Failure'),update('Running',{...key,loaderId:'other'}),
    update('Running',{...key,url:url+'2'})],url);
  assert.equal(result.started,false);
  assert.equal(result.activated,false);
});

test('running survives cancellation and ready does not imply activation',()=>{
  for(const status of ['Failure','Ready','Success']){
    const result=prerenderResult(plan,[update('Running'),update(status)],url,{url,activationStart:0});
    assert.equal(result.started,true);
    assert.equal(result.activated,false);
  }
  assert.equal(prerenderResult(plan,[],url,{url:url+'2',activationStart:2}).activated,false);
  const result=prerenderResult(plan,[],url,{url,activationStart:2});
  assert(result.activated && result.started);
});

test('append only additional HTTPS prerender candidates and preserve base order',()=>{
  const base={source:'original',rows:[{url}]};
  const payload=encodePrerenderCandidates([url,url+'2',url+'2','http://example.org/'].map(url=>({url,rank:'100',has_prerender:true})));
  assert.deepEqual(extendCohort(base,payload).rows.map(r=>r.url),[url,url+'2']);
  assert.equal(extendCohort(base,payload).prerenderAdditions,1);
  assert.equal(extendCohort(base,''),base);
});
