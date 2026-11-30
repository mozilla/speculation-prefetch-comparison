import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {writeFile} from 'node:fs/promises';
import {launch} from './browsers.mjs';
import {replay} from './replay.mjs';

const serverRequests=[];
const servers=[createServer(handle),createServer(handle)];
const browserResults=await Promise.allSettled(['chrome','firefox'].map(launch));
const browsers=browserResults.filter(r=>r.status==='fulfilled').map(r=>r.value);
const host=server=>'http://127.0.0.1:'+server.address().port;
function handle(req,res) {
  serverRequests.push({path:req.url,browser:/Firefox/.test(req.headers['user-agent'])?'Firefox':'Chrome',purpose:req.headers['sec-purpose']});
  res.setHeader('Content-Type','text/html');
  if(req.url.startsWith('/start-')) {
    const target=host(req.url==='/start-same'?servers[0]:servers[1])+'/destination-'+req.url.slice(7);
    return res.end('<!doctype html><title>Prefetch control</title><a href="'+target+'">Open destination</a><script type="speculationrules">'+JSON.stringify({
      prefetch:[{urls:[target],eagerness:'immediate'}],
    })+'</script>');
  }
  res.end('<!doctype html><title>Destination</title><p>Control response</p>');
}
try {
  if(browsers.length!==2) throw browserResults.find(r=>r.status==='rejected').reason;
  await Promise.all(servers.map(server=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))));
  const results=[];
  for(const kind of ['same','cross']) results.push(await replay({url:host(servers[0])+'/start-'+kind},browsers,1600));
  const [same,cross]=results.map(result=>result.targets[0]);
  const result={chrome:browsers[0].build,firefox:browsers[1].build,same,cross,serverRequests};
  await writeFile(process.argv[2] ?? 'control.json',JSON.stringify(result,null,2));
  assert.ok(same && cross,'Both fixtures should find and click their links');
  for(const control of [same,cross]) assert.equal(control.chrome.activation.state,'used');
  if(browsers[1].build.preferences['dom.speculation_rules.enabled']?.value && !browsers[1].build.preferences['dom.speculation_rules.prefetch.dry_run']?.value) {
    assert.equal(same.firefox.activation.state,'used','Enabled Firefox should activate the same-origin control');
  }
  console.log(JSON.stringify(results.map(r=>[r.url,r.coverage,r.targets.map(t=>[t.activationVerdict,t.geckoCause])])));
} finally {
  for(const server of servers) server.close();
  await Promise.allSettled(browsers.map(browser=>browser.stop()));
}
