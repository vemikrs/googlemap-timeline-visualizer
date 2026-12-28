import test from 'node:test';
import assert from 'node:assert/strict';
import { computeFingerprint, isContentPath, planNotification, recordAcceptance, notifyAndRecord, submitIndexNow, HOST, KEY, MARKER, RECEIPT_CONTEXT } from './indexnow.mjs';

const fingerprint = 'a'.repeat(64);
const oldFingerprint = 'b'.repeat(64);
const root = 'https://' + HOST + '/';
const generation = 'c'.repeat(40);
const nextGeneration = 'd'.repeat(40);
const state = {fingerprint, generation};
const githubToken = 'test-token-only';
const githubAPI = 'https://api.github.com/repos/vemikrs/googlemap-timeline-visualizer';
const response = (body, status = 200, headers = {}) => new Response(body, { status, headers });
const html = '<html><head><link href="' + root + '" rel="canonical"><meta name="robots" content="index, follow"></head></html>';
const page = () => response(html, 200, { 'content-type': 'text/html; charset=utf-8' });

test('fingerprint is stable regardless of source entry order, and changes with content', () => {
  const files = [{path:'src/App.tsx',bytes:Buffer.from('A')},{path:'index.html',bytes:Buffer.from('B')}];
  assert.equal(computeFingerprint(files), computeFingerprint([...files].reverse()));
  assert.notEqual(computeFingerprint(files), computeFingerprint([{ ...files[0], bytes:Buffer.from('C') }, files[1]]));
  assert.match(computeFingerprint(files), /^[a-f0-9]{64}$/);
});

test('only deployable source content/config drives the fingerprint, not CI or tests', () => {
  for (const filename of ['index.html','src/App.tsx','public/icon.jpg','vite.config.ts','pnpm-lock.yaml','scripts/copy-libs.js','tsconfig.json']) assert.equal(isContentPath(filename), true, filename);
  for (const filename of ['README.md','.github/workflows/deploy.yml','scripts/indexnow.mjs','e2e/app.spec.ts','public/' + KEY + '.txt']) assert.equal(isContentPath(filename), false, filename);
});

test('unchanged content is skipped only after a durable accepted receipt', async () => {
  const calls=[];
  const fetch=async (url,init) => {
    calls.push({url,init});
    if (url.startsWith(root)) return response(JSON.stringify(state));
    return response(JSON.stringify({statuses:[{context:RECEIPT_CONTEXT,state:'success',description:'IndexNow accepted HTTP 200'}]}));
  };
  const result=await planNotification(fingerprint,nextGeneration,{fetchImpl:fetch,token:githubToken,validateGeneration:async g=>assert.deepEqual(g,state)});
  assert.deepEqual(result,{...state,notify:false});
  assert.equal(calls[0].init.headers?.authorization,undefined);
  assert.equal(calls[1].url,githubAPI+'/commits/'+generation+'/status');
  assert.equal(calls[1].init.headers.authorization,'Bearer '+githubToken);
});

test('unchanged content with absent receipt retries same generation (including failed POST)', async () => {
  const fetch=async url=>url.startsWith(root)
    ? response(JSON.stringify(state))
    : response(JSON.stringify({statuses:[]}));
  const result=await planNotification(fingerprint,nextGeneration,{fetchImpl:fetch,token:githubToken,validateGeneration:async()=>{}});
  assert.deepEqual(result,{...state,notify:true});
});

test('changed, reverted, or initial content receives a new generation', async () => {
  const oldState={fingerprint:oldFingerprint,generation};
  for (const res of [()=>response(JSON.stringify(oldState)),()=>response('missing',404)]) {
    const result=await planNotification(fingerprint,nextGeneration,{fetchImpl:async()=>res(),token:githubToken,validateGeneration:async()=>{}});
    assert.deepEqual(result,{fingerprint,generation:nextGeneration,notify:true});
  }
});

test('unavailable/invalid marker or repository generation fails closed', async () => {
  const options={token:githubToken,validateGeneration:async()=>{throw Error('not a repository ancestor')}};
  for (const res of [()=>response('blocked',403),()=>response('<html>fallback</html>'),()=>response(JSON.stringify(state))]){
    await assert.rejects(()=>planNotification(fingerprint,nextGeneration,{...options,fetchImpl:async()=>res()}));
  }
});

test('receipt is recorded only to fixed same-repo GitHub status and never contains IndexNow key', async () => {
  const calls=[];
  const fetch=async (url,init={})=>{calls.push({url,init}); return response(JSON.stringify({state:'success',context:RECEIPT_CONTEXT}),201)};
  await recordAcceptance(generation,200,githubToken,fetch);
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,githubAPI+'/statuses/'+generation);
  assert.deepEqual(JSON.parse(calls[0].init.body),{state:'success',context:RECEIPT_CONTEXT,description:'IndexNow accepted HTTP 200'});
  assert.equal(calls[0].init.headers.authorization,'Bearer '+githubToken);
  await assert.rejects(()=>recordAcceptance('../anything',200,githubToken,fetch));
  await assert.rejects(()=>recordAcceptance(generation,429,githubToken,fetch));
  assert.equal(calls.length,1);
});

const mock = ({ marker=state, key=KEY, keyType='text/plain', robots='User-agent: *\nAllow: /', rootResponse=page, sitemap='<urlset><url><loc>'+root+'</loc></url></urlset>', postStatus=200 } = {}) => {
  const posts = [];
  const fetch = async (url, init={}) => {
    const parsed = new URL(url);
    if (parsed.host === 'api.indexnow.org') {
      posts.push({ parsed, init });
      return response('',postStatus);
    }
    assert.equal(parsed.host,HOST);
    if (parsed.pathname === '/' + MARKER) return response(JSON.stringify(marker));
    if (parsed.pathname === '/' + KEY + '.txt') return response(key,200,{'content-type':keyType});
    if (parsed.pathname === '/robots.txt') return response(robots,200,{'content-type':'text/plain'});
    if (parsed.pathname === '/sitemap.xml') return response(sitemap,200,{'content-type':'application/xml'});
    if (parsed.pathname === '/') return rootResponse();
    throw Error('Unexpected URL ' + url);
  };
  return {posts, fetch};
};

test('one POST contains only the canonical public homepage after HTTPS verification', async () => {
  const {posts,fetch}=mock();
  assert.equal(await submitIndexNow(state, {fetchImpl:fetch}), 200);
  assert.equal(posts.length,1);
  assert.equal(posts[0].parsed.href,'https://api.indexnow.org/indexnow');
  assert.equal(posts[0].init.method,'POST');
  assert.deepEqual(JSON.parse(posts[0].init.body), {host:HOST,key:KEY,keyLocation:root+KEY+'.txt',urlList:[root]});
});

test('202 acceptance is distinguished from confirmed key verification', async () => {
  assert.equal(await submitIndexNow(state,{fetchImpl:mock({postStatus:202}).fetch}),202);
});

test('stale deploy/content, invalid key and noindex cannot trigger submission', async () => {
  for (const opts of [
    {marker:{fingerprint:oldFingerprint,generation}},
    {marker:{fingerprint,generation:nextGeneration}},
    {key:'wrong'},
    {keyType:'text/html'},
    {robots:'User-agent: *\nDisallow: /'},
    {robots:'User-agent: bingbot\nDisallow: /*'},
    {sitemap:'<urlset><url><loc>https://invalid.example/</loc></url></urlset>'},
    {rootResponse:() => response(html.replace('index, follow','noindex'),200,{'content-type':'text/html'})},
    {rootResponse:() => response(html,200,{'content-type':'text/html','X-Robots-Tag':'noindex'})},
    {rootResponse:() => response(html.replace(root,'https://invalid.example/'),200,{'content-type':'text/html'})},
    {rootResponse:() => response('error',403)}
  ]) {
    const {posts,fetch}=mock(opts);
    await assert.rejects(()=>submitIndexNow(state,{fetchImpl:fetch,attempts:2,sleep:async()=>{}}));
    assert.equal(posts.length,0);
  }
});

test('IndexNow refusal is surfaced, not treated as accepted', async () => {
  await assert.rejects(()=>submitIndexNow(state,{fetchImpl:mock({postStatus:429}).fetch}),/429/);
});

test('post-deploy gate tolerates CDN propagation of the exact fingerprint', async () => {
  const {posts,fetch}=mock();
  let markerCalls=0;
  const delayed=async (url, init) => {
    if (new URL(url).pathname === '/' + MARKER && ++markerCalls === 1) return response(JSON.stringify({fingerprint:oldFingerprint,generation}));
    return fetch(url, init);
  };
  assert.equal(await submitIndexNow(state,{fetchImpl:delayed,attempts:2,sleep:async()=>{}}),200);
  assert.equal(posts.length,1);
});

test('failed POST creates no receipt; next unchanged deployment retries, success records it', async () => {
  let accepted = false;
  let shouldFail = true;
  const calls=[];
  const {fetch:publicFetch}=mock();
  const fetch=async(url,init={})=>{
    const host=new URL(url).host;
    calls.push({host,init});
    if (host==='api.indexnow.org') return response('',shouldFail?429:200);
    if (host==='api.github.com') {
      assert.equal(init.headers.authorization,'Bearer '+githubToken);
      if (init.method==='POST'){
        accepted=true;
        return response(JSON.stringify({state:'success',context:RECEIPT_CONTEXT}),201);
      }
      return response(JSON.stringify({statuses:accepted?[{context:RECEIPT_CONTEXT,state:'success',description:'IndexNow accepted HTTP 200'}]:[]}));
    }
    return publicFetch(url,init);
  };
  await assert.rejects(()=>notifyAndRecord(state,githubToken,{fetchImpl:fetch}),/429/);
  assert.equal(accepted,false);
  const options={fetchImpl:fetch,token:githubToken,validateGeneration:async()=>{}};
  assert.deepEqual(await planNotification(fingerprint,nextGeneration,options),{...state,notify:true});
  shouldFail=false;
  await notifyAndRecord(state,githubToken,{fetchImpl:fetch});
  assert.equal(accepted,true);
  assert.deepEqual(await planNotification(fingerprint,nextGeneration,options),{...state,notify:false});
  for(const call of calls.filter(c=>c.host!=='api.github.com')) assert.equal(call.init.headers?.authorization,undefined);
});
