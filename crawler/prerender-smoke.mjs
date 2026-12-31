import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {launch} from './browsers.mjs';
import {probePrerender,replay} from './replay.mjs';

const server=createServer((req,res)=>{
  res.setHeader('Content-Type','text/html');
  if (req.url==='/article') return res.end('<h1>Destination</h1>');
  const rules='{"prerender":[{"urls":["/article"],"eagerness":"moderate"}]}';
  if (req.url==='/rules') {
    res.setHeader('Content-Type','application/speculationrules+json');
    return res.end(rules);
  }
  if (req.url==='/header') res.setHeader('Speculation-Rules','"/rules"');
  res.end('<a style="display:block;margin:300px 0" href="/article">Read</a>'+
    (req.url==='/'?'<script type="speculationrules">'+rules+'</script>':''));
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browsers=[];
try {
  browsers.push(await launch('chrome',{cleanTiming:true}));
  browsers.push(await launch('firefox'));
  const base='http://127.0.0.1:'+server.address().port;
  for (const [path,kind] of [['/','Inline'],['/header','HTTP header']]) {
    const url=base+path;
    const row=await replay({url},browsers,1000);
    assert.deepEqual(row.prerender,{declared:1,sources:[kind]});
    assert.equal(row.targets.length,0);
    const result=await probePrerender(url,browsers[0],1000);
    console.log(kind,result);
    assert(result.started && result.activated && result.activationStart>0);
  }
} finally {
  server.close();
  await Promise.all(browsers.map(b=>b.stop()));
}
