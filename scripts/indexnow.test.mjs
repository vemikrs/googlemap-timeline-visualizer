import test from 'node:test';
import assert from 'node:assert/strict';
import { computeFingerprint, isContentPath, notificationNeeded, submitIndexNow, HOST, KEY, MARKER } from './indexnow.mjs';

const fingerprint = 'a'.repeat(64);
const oldFingerprint = 'b'.repeat(64);
const root = 'https://' + HOST + '/';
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

test('same published content is never sent again', async () => {
  assert.equal(await notificationNeeded(fingerprint, async () => response(fingerprint+'\n')), false);
});

test('new content or first deployment of the marker is sent', async () => {
  assert.equal(await notificationNeeded(fingerprint, async () => response(oldFingerprint)), true);
  assert.equal(await notificationNeeded(fingerprint, async () => response('missing',404)), true);
});

test('unavailable or invalid deployed marker fails closed', async () => {
  await assert.rejects(() => notificationNeeded(fingerprint, async () => response('blocked',403)));
  await assert.rejects(() => notificationNeeded(fingerprint, async () => response('<html>fallback</html>')));
});

const mock = ({ marker=fingerprint, key=KEY, rootResponse=page, sitemap='<urlset><url><loc>'+root+'</loc></url></urlset>', postStatus=200 } = {}) => {
  const posts = [];
  const fetch = async (url, init={}) => {
    const parsed = new URL(url);
    if (parsed.host === 'api.indexnow.org') {
      posts.push({ parsed, init });
      return response('',postStatus);
    }
    assert.equal(parsed.host,HOST);
    if (parsed.pathname === '/' + MARKER) return response(marker);
    if (parsed.pathname === '/' + KEY + '.txt') return response(key,200,{'content-type':'text/plain'});
    if (parsed.pathname === '/sitemap.xml') return response(sitemap,200,{'content-type':'application/xml'});
    if (parsed.pathname === '/') return rootResponse();
    throw Error('Unexpected URL ' + url);
  };
  return {posts, fetch};
};

test('one POST contains only the canonical public homepage after HTTPS verification', async () => {
  const {posts,fetch}=mock();
  assert.equal(await submitIndexNow(fingerprint, {fetchImpl:fetch}), 200);
  assert.equal(posts.length,1);
  assert.equal(posts[0].parsed.href,'https://api.indexnow.org/indexnow');
  assert.equal(posts[0].init.method,'POST');
  assert.deepEqual(JSON.parse(posts[0].init.body), {host:HOST,key:KEY,keyLocation:root+KEY+'.txt',urlList:[root]});
});

test('202 acceptance is distinguished from confirmed key verification', async () => {
  assert.equal(await submitIndexNow(fingerprint,{fetchImpl:mock({postStatus:202}).fetch}),202);
});

test('stale deploy/content, invalid key and noindex cannot trigger submission', async () => {
  for (const opts of [
    {marker:oldFingerprint},
    {key:'wrong'},
    {sitemap:'<urlset><url><loc>https://invalid.example/</loc></url></urlset>'},
    {rootResponse:() => response(html.replace('index, follow','noindex'),200,{'content-type':'text/html'})},
    {rootResponse:() => response(html,200,{'content-type':'text/html','X-Robots-Tag':'noindex'})},
    {rootResponse:() => response(html.replace(root,'https://invalid.example/'),200,{'content-type':'text/html'})},
    {rootResponse:() => response('error',403)}
  ]) {
    const {posts,fetch}=mock(opts);
    await assert.rejects(()=>submitIndexNow(fingerprint,{fetchImpl:fetch,attempts:2,sleep:async()=>{}}));
    assert.equal(posts.length,0);
  }
});

test('IndexNow refusal is surfaced, not treated as accepted', async () => {
  await assert.rejects(()=>submitIndexNow(fingerprint,{fetchImpl:mock({postStatus:429}).fetch}),/429/);
});

test('post-deploy gate tolerates CDN propagation of the exact fingerprint', async () => {
  const {posts,fetch}=mock();
  let markerCalls=0;
  const delayed=async (url, init) => {
    if (new URL(url).pathname === '/' + MARKER && ++markerCalls === 1) return response(oldFingerprint);
    return fetch(url, init);
  };
  assert.equal(await submitIndexNow(fingerprint,{fetchImpl:delayed,attempts:2,sleep:async()=>{}}),200);
  assert.equal(posts.length,1);
});
