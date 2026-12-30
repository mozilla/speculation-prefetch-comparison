import test from 'node:test';
import assert from 'node:assert/strict';
import {captureNetwork,publicNetwork} from './network.mjs';
import {publicationPolicy} from './publication-policy.mjs';

const target='https://example.com/article';
const policy=publicationPolicy(new Set(['blocked.org']));

test('CDP retains speculative redirect hops, cache, sizes and relative time',()=>{
  const events=[];
  const emit=(method,timestamp,params)=>events.push({method:'Network.'+method,params:{timestamp,requestId:'1',...params}});
  emit('requestWillBeSent',1,{wallTime:10,request:{url:target,method:'GET'}});
  emit('requestWillBeSent',1.1,{wallTime:10.1,redirectResponse:{status:301},request:{url:target+'/',method:'GET'}});
  emit('responseReceived',1.2,{response:{status:200,fromDiskCache:true}});
  emit('dataReceived',1.3,{dataLength:80});
  emit('loadingFinished',1.4,{encodedDataLength:0});
  events.push({method:'Preload.prefetchStatusUpdated',params:{requestId:'1'}});
  const [a,b]=captureNetwork(events,'chrome',11000,null,target).requests;
  assert.deepEqual([a.status,a.start,a.duration,b.status,b.duration,b.bytes,b.size,b.cached,b.target],
    [301,-1000,100,200,300,0,80,true,true]);
});

test('BiDi separates HTTP status from failure and excludes unrelated contexts and entry loads',()=>{
  const events=[];
  const emit=(method,timestamp,context,request,extra={})=>events.push({method:'network.'+method,params:{timestamp,context,request,...extra}});
  const request={url:target,request:'1',method:'GET',headers:[{name:'Sec-Purpose',value:{value:'prefetch'}}]};
  emit('beforeRequestSent',1,'a',{...request,headers:[]});
  emit('beforeRequestSent',10,'a',request);
  emit('responseStarted',12,'a',request,{response:{status:200}});
  emit('fetchError',16,'a',request);
  emit('beforeRequestSent',20,'b',request);
  const {requests}=captureNetwork(events,'firefox',15,'a',target);
  assert.equal(requests.length,1);
  assert.deepEqual([requests[0].failed,requests[0].status,requests[0].duration],[true,200,6]);
});

test('publisher strips sensitive fields, omits blocked domains and keeps missing values unknown',()=>{
  const requests=['https://blocked.org/a','https://localhost/a','https://example.com/private/app.js?key=secret#token',target]
    .map(url=>({url,headers:'secret',bytes:-1,initiator:'private/path'}));
  const result=publicNetwork({requests,omitted:3},policy);
  assert.equal(result.omitted,5);
  assert.deepEqual(result.requests.map(r=>r.file),['app.js','…']);
  assert.doesNotMatch(JSON.stringify(result),/private|secret|token|blocked|article|bytes/);
});
