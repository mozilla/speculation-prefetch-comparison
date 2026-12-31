import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readdir, open, stat, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

export const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, {once: true});
    socket.addEventListener('error', reject, {once: true});
  });
  let id = 0;
  const pending = new Map();
  const observers = new Set();
  socket.addEventListener('message', ({data}) => {
    const message = JSON.parse(data);
    if (message.method && !message.id) {
      for (const observer of observers) observer(message);
      return;
    }
    const handler = pending.get(message.id);
    if (handler) handler(message);
  });
  return {
    call(method, params = {}, sessionId) {
      const requestId = ++id;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(requestId);
          reject(new Error(method + ' timed out'));
        }, 14_000);
        pending.set(requestId, message => {
          clearTimeout(timer);
          pending.delete(requestId);
          if (message.error) reject(new Error(method + ': ' + (message.error.message ?? message.message)));
          else resolve(message.result);
        });
        socket.send(JSON.stringify({id: requestId, method, params, sessionId}));
      });
    },
    observe(fn) {
      observers.add(fn);
      return () => observers.delete(fn);
    },
    close: () => socket.close(),
  };
}

async function unusedPort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const {port} = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function firefoxBuild(rpc) {
  await rpc.call('session.new', {capabilities: {alwaysMatch: {acceptInsecureCerts: false}}});
  const {contexts} = await rpc.call('browsingContext.getTree', {'moz:scope':'chrome',maxDepth:0});
  const {result} = await rpc.call('script.evaluate', {
    target: {context:contexts[0].context}, awaitPromise:false,
    expression: `JSON.stringify((() => {
      const prefs=Services.prefs;
      const defaults=prefs.getDefaultBranch('');
      const extra=['dom.performance.deliverytype.enabled','browser.opaqueResponseBlocking','browser.opaqueResponseBlocking.javascriptValidator','network.prefetch-next','network.http.speculative-parallel-limit','network.dns.disablePrefetch','remote.prefs.recommended'];
      const keys=[...new Set([...prefs.getChildList('dom.speculation_rules.'),...extra])].sort();
      function value(branch,key) {
        switch(branch.getPrefType(key)) {
          case 128: return branch.getBoolPref(key,null);
          case 64: return branch.getIntPref(key,null);
          case 32: return branch.getStringPref(key,null);
          default: return null;
        }
      }
      return {
        version:Services.appinfo.version, id:Services.appinfo.appBuildID,
        preferences:Object.fromEntries(keys.map(key=>[key,{value:value(prefs,key),default:value(defaults,key),user:prefs.prefHasUserValue(key)}])),
      };
    })())`,
  });
  if (!result?.value) throw Error('Could not read Firefox build and measurement preferences');
  return JSON.parse(result.value);
}

async function logOffsets(profile) {
  const files = (await readdir(profile)).filter(file=>file.startsWith('network.log') && file.endsWith('.moz_log'));
  return Object.fromEntries(await Promise.all(files.map(async file=>[file,(await stat(join(profile,file))).size])));
}

async function readLogs(profile, offsets) {
  const sizes = await logOffsets(profile);
  const chunks=await Promise.all(Object.entries(sizes).map(async ([file,size])=>{
    const start=offsets[file] ?? 0;
    if(size<=start) return '';
    const handle=await open(join(profile,file),'r');
    try {
      const buffer=Buffer.alloc(size-start);
      const {bytesRead}=await handle.read(buffer,0,buffer.length,start);
      return buffer.toString('utf8',0,bytesRead);
    } finally {
      await handle.close();
    }
  }));
  return chunks.join('\n').split('\n').filter(Boolean).sort().join('\n');
}

function withoutGeckoLog(env) {
  const {MOZ_LOG, MOZ_LOG_MODULES, MOZ_LOG_FILE, NSPR_LOG_MODULES, NSPR_LOG_FILE, ...rest} = env;
  return rest;
}

export async function launch(engine, {disableSpeculation = false, geckoLog = true, cleanTiming = false} = {}) {
  const chrome = engine === 'chrome';
  const profile = await mkdtemp(join(tmpdir(), 'speculation-scan-'));
  const port = await unusedPort();
  const log = join(profile, 'network.log');
  if (chrome && disableSpeculation) {
    await mkdir(join(profile, 'Default'));
    await writeFile(join(profile, 'Default', 'Preferences'), JSON.stringify({net:{network_prediction_options:2}}));
  }
  if (!chrome && (disableSpeculation || cleanTiming)) {
    const prefs = {
      ...(disableSpeculation && {'dom.speculation_rules.enabled':false}),
      ...(cleanTiming && {'extensions.enabledScopes':1, 'extensions.installDistroAddons':false,
        'extensions.systemAddon.update.enabled':false, 'xpinstall.enabled':false}),
    };
    await writeFile(join(profile, 'user.js'), Object.entries(prefs)
      .map(([name,value])=>`user_pref(${JSON.stringify(name)}, ${value});`).join('\n')+'\n');
  }
  const binary = chrome
    ? process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : process.env.FIREFOX_BIN ?? '/Applications/Firefox Nightly.app/Contents/MacOS/firefox';
  const args = chrome
    ? ['--headless', '--window-size=1380,970', '--no-first-run', '--no-default-browser-check', '--user-data-dir=' + profile]
    : ['--headless', '--width=1380', '--height=970', '--profile', profile, '--no-remote', '--remote-allow-system-access'];
  if (chrome && cleanTiming) {
    args.push('--disable-extensions','--disable-component-extensions-with-background-pages');
    if (process.platform === 'darwin') args.push('--use-mock-keychain');
  }
  const child = spawn(binary, [...args, '--remote-debugging-port=' + port, 'about:blank'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: chrome ? process.env : {...geckoLog ? process.env : withoutGeckoLog(process.env), MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1',
      ...geckoLog && {MOZ_LOG: 'timestamp,sync,SpeculationRules:5,ORB:5', MOZ_LOG_FILE: log}},
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
  child.on('error', error => { stderr += error.message; });
  let rpc;
  async function stop() {
    rpc?.close();
    if (process.env.KEEP_SCAN_PROFILES) console.error('Browser profile:', profile);
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
      if (!process.env.KEEP_SCAN_PROFILES) await rm(profile, {recursive: true, force: true});
      return;
    }
    child.kill();
    await Promise.race([new Promise(resolve => child.once('exit', resolve)), wait(4000)]);
    if (!process.env.KEEP_SCAN_PROFILES) await rm(profile, {recursive: true, force: true});
  }
  try {
    for (let i = 0; i < 80; i++) {
      if (child.exitCode !== null) break;
      try {
        const version = chrome && await fetch('http://127.0.0.1:' + port + '/json/version').then(r => r.json());
        rpc = await connect(chrome ? version.webSocketDebuggerUrl : 'ws://127.0.0.1:' + port + '/session');
        break;
      } catch {
        await wait(250);
      }
    }
    if (!rpc) throw new Error(engine + ' did not start: ' + stderr);
    const build = chrome ? await rpc.call('Browser.getVersion')
      : await firefoxBuild(rpc);
    if (cleanTiming) await verifyCleanProfile(chrome, rpc);
    const version = build.version ?? build.product;
    if (!chrome) await rpc.call('session.subscribe', {
      events: ['network.beforeRequestSent', 'network.responseStarted', 'network.responseCompleted', 'network.fetchError', 'log.entryAdded', 'script.message'],
    });
    return {engine, rpc, version, build, stop, profile,
      logOffsets: () => logOffsets(profile),
      readLogs: offsets => readLogs(profile, offsets),
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function verifyCleanProfile(chrome, rpc) {
  if (chrome) {
    const {targetInfos} = await rpc.call('Target.getTargets');
    if (targetInfos.some(target=>target.url.startsWith('chrome-extension:'))) throw Error('Chrome started an extension');
    return;
  }
  const {contexts} = await rpc.call('browsingContext.getTree', {'moz:scope':'chrome',maxDepth:0});
  const {result} = await rpc.call('script.evaluate', {
    target:{context:contexts[0].context},awaitPromise:true,
    expression:`(async () => {
      const {AddonManager}=ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
      const extensions=await AddonManager.getAddonsByTypes(['extension']);
      return extensions.every(addon=>!addon.isActive || addon.isBuiltin || addon.isSystem);
    })()`,
  });
  if (result?.value !== true) throw Error('Could not verify a clean Firefox timing profile');
}

const clickChannel = 'prefetchTimingClick';
const clickListener = `send => document.addEventListener('click', event => {
  const anchor = event.composedPath().find(node => node?.matches?.('a[href],area[href]'));
  send(JSON.stringify({href: anchor?.href ?? null, trusted: event.isTrusted, at: performance.timeOrigin + event.timeStamp}));
}, {capture: true, once: true})`;

export async function tab(browser, {prerender = false} = {}) {
  const {rpc} = browser;
  if (browser.engine === 'chrome') {
    const {browserContextId} = await rpc.call('Target.createBrowserContext');
    const {targetId} = await rpc.call('Target.createTarget', {url: 'about:blank', browserContextId, forTab:prerender});
    const {sessionId:root} = await rpc.call('Target.attachToTarget', {targetId, flatten: true});
    let sessionId = prerender ? null : root;
    const call = (method, params) => rpc.call(method, params, sessionId);
    const events = [];
    const sessions = new Map();
    const unobserve = rpc.observe(event => {
      if (event.sessionId === root && prerender) {
        const {targetInfo,sessionId:child} = event.params;
        if (event.method === 'Target.attachedToTarget' && targetInfo.type === 'page') {
          sessions.set(targetInfo.targetId, child);
          if (!targetInfo.subtype) sessionId = child;
        }
        if (event.method === 'Target.targetInfoChanged' && !targetInfo.subtype && sessions.has(targetInfo.targetId)) {
          sessionId = sessions.get(targetInfo.targetId);
        }
      }
      if (event.sessionId === sessionId) events.push(event);
    });
    if (prerender) {
      await rpc.call('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true},root);
      if (!sessionId) throw new Error('Chrome page session unavailable');
    }
    await Promise.all(['Page.enable','Network.enable','Preload.enable'].map(method => call(method)));
    await call('Emulation.setDeviceMetricsOverride', {width: 1365, height: 900, deviceScaleFactor: 1, mobile: false});
    return {
      events,
      candidateAnchor: async backendNodeId => {
        let objectId;
        try {
          const {object} = await call('DOM.resolveNode', {backendNodeId});
          objectId = object.objectId;
          if (!objectId) return;
          const {result} = await call('Runtime.callFunctionOn', {
            objectId, functionDeclaration: `function() {
              const anchor = this.closest('a[href],area[href]');
              if (!anchor) return null;
              return (anchor.getAttribute('aria-label') || anchor.textContent.trim() || anchor.querySelector('img')?.alt || '').replace(/\\s+/g, ' ').trim();
            }`, returnByValue: true,
          });
          return result.value;
        } catch {
          return undefined;
        } finally {
          if (objectId) await call('Runtime.releaseObject', {objectId}).catch(() => {});
        }
      },
      navigate: async url => {
        const result = await call('Page.navigate', {url});
        if (result.errorText) throw new Error(result.errorText);
        return result;
      },
      evaluate: async expression => {
        const result = await call('Runtime.evaluate', {expression, returnByValue: true});
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
        return result.result.value;
      },
      input: async (kind, x, y) => call('Input.dispatchMouseEvent',
        {type: {move:'mouseMoved', down:'mousePressed', up:'mouseReleased'}[kind], x, y,
          button: kind === 'move' ? 'none' : 'left', clickCount: kind === 'move' ? 0 : 1}),
      watchClick: async () => {
        await call('Runtime.addBinding', {name: clickChannel});
        await call('Runtime.evaluate', {expression: '(' + clickListener + ')(payload => ' + clickChannel + '(payload))'});
      },
      clicks: () => events.filter(({method, params}) => method === 'Runtime.bindingCalled' && params.name === clickChannel)
        .map(({params}) => JSON.parse(params.payload)),
      close: async () => {
        unobserve();
        await rpc.call('Target.disposeBrowserContext', {browserContextId});
      },
    };
  }
  const {userContext} = await rpc.call('browser.createUserContext');
  const {context} = await rpc.call('browsingContext.create', {type: 'tab', userContext, background: false});
  const events = [];
  const unobserve = rpc.observe(event => {
    if (event.params.context === context || event.params.source?.context === context || event.params.context == null) {
      events.push(event);
    }
  });
  await rpc.call('browsingContext.setViewport', {context, viewport: {width: 1365, height: 900}});
  return {
    events,
    context,
    navigate: url => rpc.call('browsingContext.navigate', {context, url, wait: 'none'}),
    evaluate: async expression => {
      const result = await rpc.call('script.evaluate', {expression, target: {context}, awaitPromise: false});
      if (result.type !== 'success') throw new Error(result.exceptionDetails?.text ?? 'Firefox script failed');
      return result.result.value;
    },
    input: (kind, x, y) => rpc.call('input.performActions', {context, actions: [{
      type: 'pointer', id: 'mouse', parameters: {pointerType: 'mouse'}, actions: [
        kind === 'move' ? {type: 'pointerMove', x, y, duration: 0} : {type: kind === 'down' ? 'pointerDown' : 'pointerUp', button: 0},
      ],
    }]}),
    watchClick: () => rpc.call('script.callFunction', {functionDeclaration: clickListener, target: {context}, awaitPromise: false,
      arguments: [{type: 'channel', value: {channel: clickChannel}}]}),
    clicks: () => events.filter(({method, params}) => method === 'script.message' && params.channel === clickChannel &&
      params.source.context === context).map(({params}) => JSON.parse(params.data.value)),
    close: async () => {
      unobserve();
      await rpc.call('browser.removeUserContext', {userContext});
    },
  };
}
