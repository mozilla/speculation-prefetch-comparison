import assert from 'node:assert/strict';
import test from 'node:test';
import {effectGap,enabledTimingGap,timingOutcome} from './timing-comparison.mjs';

const manifest = {mode:'retest',threshold:100};
const estimate = {count:10,delta:150,low:20,high:208,late:{on:0,off:0},destination:1};

test('require both a threshold-crossing paired effect and an interval excluding zero',()=>{
  assert.equal(timingOutcome(estimate,manifest),'slower');
  assert.equal(timingOutcome({...estimate,delta:-150,low:-208,high:-20},manifest),'faster');
  assert.equal(timingOutcome({...estimate,delta:100},manifest),'unclear');
  assert.equal(timingOutcome({...estimate,low:0},manifest),'unclear');
  assert.equal(timingOutcome({...estimate,low:null,high:null},manifest),'inconclusive');
});

test('keep short screens, missing pairs, interruptions and missed milestones distinct',()=>{
  assert.equal(timingOutcome({...estimate,count:2,low:null,high:null},{...manifest,mode:'screen'}),'screening');
  assert.equal(timingOutcome(undefined,manifest),'unavailable');
  assert.equal(timingOutcome(estimate,{...manifest,interrupted:true}),'interrupted');
  assert.equal(timingOutcome({...estimate,late:{on:0,off:1}},manifest),'inconclusive');
  assert.equal(timingOutcome({...estimate,mixedDestinations:true},manifest),'inconclusive');
});

test('compare the effects between browsers only for the same measured destination',()=>{
  assert.equal(effectGap({...estimate,delta:80},estimate),70);
  assert.equal(effectGap({...estimate,destination:2},estimate),null);
  assert.equal(effectGap({...estimate,late:{on:0,off:1}},estimate),null);
  assert.equal(effectGap(undefined,estimate),null);
});

test('compare the displayed enabled timings independently of the paired effects',()=>{
  const chrome = {...estimate,on:12.74};
  const firefox = {...estimate,on:31.42,delta:50};
  assert.equal(enabledTimingGap(chrome,firefox),18.7);
  assert.equal(enabledTimingGap(firefox,chrome),-18.7);
  assert.equal(enabledTimingGap(chrome,{...firefox,on:12.71}),0);
  assert.equal(enabledTimingGap(chrome,{...firefox,destination:2}),null);
  assert.equal(enabledTimingGap({...chrome,late:{on:1,off:0}},firefox),null);
  assert.equal(enabledTimingGap(chrome,undefined),null);
});
