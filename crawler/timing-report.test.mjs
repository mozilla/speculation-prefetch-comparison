import assert from 'node:assert/strict';
import {test} from 'node:test';
import {summarizePairs,timingPairStatus} from './timing-report.mjs';

const destination = 'https://example.com/article';
const observation = {
  status:'measured', http:200, url:destination, source:'https://example.com/',
  label:'Read', speculated:false, deliveryType:'',
};

test('accept a prefetch attempt even when the enabled navigation does not reuse it', () => {
  const on = {...observation, speculated:true};
  assert.equal(timingPairStatus({on,off:observation}), 'Comparable');
  assert.equal(timingPairStatus({on,off:{...observation, url:destination+'/changed'}}), 'Different entry, link or destination');
  assert.equal(timingPairStatus({on,off:{...observation, speculated:true}}), 'Control had a speculative prefetch');
  assert.equal(timingPairStatus({on,off:{...observation, prerendered:true}}), 'Prerendered navigation');
  assert.equal(timingPairStatus({on:observation,off:observation}), 'Prefetch attempt unobserved');
});

test('report median paired deltas and keep zero distinct from missing milestones', () => {
  const pairs = [[0,9],[2,1],[10,2],[null,4]].map(([on,off]) => ({
    status:'Comparable', on:{metrics:{responseStart:on}}, off:{metrics:{responseStart:off}},
  }));
  pairs.push({status:'Replay incomplete', on:{metrics:{responseStart:10000}}, off:{metrics:{responseStart:1}}});
  const summary = summarizePairs(pairs);
  assert.deepEqual(summary.responseStart, {count:3,on:2,off:2,delta:1});
  assert.deepEqual(summary.lcp, {count:0,on:null,off:null,delta:null});
});
