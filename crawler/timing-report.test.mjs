import assert from 'node:assert/strict';
import {test} from 'node:test';
import {medianInterval,summarizeGroups,summarizePairs,timingPairStatus} from './timing-report.mjs';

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

test('require both A/A arms to be disabled and retain the same navigation checks', () => {
  const pair = {on:observation,off:observation};
  assert.equal(timingPairStatus(pair, {aa:true}), 'Comparable');
  assert.equal(timingPairStatus({...pair,on:{...observation,speculated:true}}, {aa:true}), 'Control had a speculative prefetch');
  assert.equal(timingPairStatus({...pair,off:{...observation,url:destination+'/changed'}}, {aa:true}), 'Different entry, link or destination');
});

test('report median paired deltas and keep zero distinct from missing milestones', () => {
  const pairs = [[0,9],[2,1],[10,2],[null,4]].map(([on,off]) => ({
    status:'Comparable', on:{metrics:{responseStart:on}}, off:{metrics:{responseStart:off}},
  }));
  pairs.push({status:'Replay incomplete', on:{metrics:{responseStart:10000}}, off:{metrics:{responseStart:1}}});
  const summary = summarizePairs(pairs);
  assert.deepEqual(summary.responseStart, {count:3,on:2,off:2,delta:1,low:null,high:null,late:{on:0,off:0}});
  assert.deepEqual(summary.lcp, {count:0,on:null,off:null,delta:null,low:null,high:null,late:{on:0,off:0}});
});

test('bound the median with sign-test order statistics', () => {
  assert.equal(medianInterval([1,2,3,4,5]), null);
  assert.deepEqual(medianInterval([6,1,5,2,4,3]), [1,6]);
  assert.deepEqual(medianInterval([10,1,9,2,8,3,7,4,6,5]), [2,9]);
  assert.deepEqual(medianInterval(Array.from({length:20}, (_, i) => i)), [5,14]);
});

test('summarize all attempts and each reuse outcome, keeping unknown reuse apart', () => {
  const pair = (deliveryType, on) => ({status:'Comparable',
    on:{deliveryType, metrics:{fcp:on}}, off:{deliveryType:'', metrics:{fcp:100}}});
  const groups = summarizeGroups([pair('navigational-prefetch',40), pair('',130), pair('cache',150), pair(null,500),
    {status:'Replay incomplete', on:{}, off:{}}]);
  assert.equal(groups.all.fcp.count, 4);
  assert.equal(groups.all.fcp.delta, 40);
  assert.equal(groups.reused.fcp.count, 1);
  assert.equal(groups.reused.fcp.delta, -60);
  assert.equal(groups.unused.fcp.count, 2);
  assert.equal(groups.unused.fcp.delta, 40);
  assert.equal(groups.unknown.fcp.count, 1);
  assert.equal(groups.unknown.fcp.delta, 400);
});

test('count milestones past the window per arm instead of dropping them silently', () => {
  const pair = (on, off, late = {}) => ({status:'Comparable',
    on:{deliveryType:'', metrics:{fcp:on}, late:late.on ?? []}, off:{deliveryType:'', metrics:{fcp:off}, late:late.off ?? []}});
  const summary = summarizePairs([pair(null,1000,{on:['fcp']}), pair(null,null,{on:['fcp'],off:['fcp']}), pair(900,1000),
    {status:'Replay incomplete', on:{late:['fcp']}, off:{late:['fcp']}}]);
  assert.equal(summary.fcp.count, 1);
  assert.deepEqual(summary.fcp.late, {on:2, off:1});
  assert.deepEqual(summary.lcp.late, {on:0, off:0});
});
