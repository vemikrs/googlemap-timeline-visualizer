#!/usr/bin/env node
/*
 * GitHub Pages production-only IndexNow integration for one canonical URL.
 * Ownership key is public by protocol; it is not a Bing Webmaster API secret.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

export const HOST = 'gmap-tlvr.vemi.jp';
export const KEY = 'bd4f5376920e9370a2e9d5b56745d1f8';
export const MARKER = 'indexnow-content.json';
export const RECEIPT_CONTEXT = 'indexnow/accepted';
const GITHUB_API = 'https://api.github.com/repos/vemikrs/googlemap-timeline-visualizer';
const ROOT = 'https://' + HOST + '/';
const KEY_LOCATION = ROOT + KEY + '.txt';
const FINGERPRINT_PATTERN = /^[a-f0-9]{64}$/;
const SHA_PATTERN = /^[a-f0-9]{40}$/;
const isState = value => value && FINGERPRINT_PATTERN.test(value.fingerprint) && SHA_PATTERN.test(value.generation);

export function isContentPath(path) {
  if (path === 'public/' + KEY + '.txt') return false;
  return path.startsWith('src/') || path.startsWith('public/') ||
    ['index.html', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
      'vite.config.ts', 'tsconfig.json', 'tsconfig.node.json', 'postcss.config.js',
      'tailwind.config.js', 'scripts/copy-libs.js'].includes(path);
}

// Source fingerprint deliberately excludes date-based build stamps, README,
// CI-only changes, and the ownership key. Includes the JS/CSS/content sources
// and resolved dependencies of the downloadable application.
export function computeFingerprint(entries) {
  const hash = createHash('sha256');
  for (const {path, bytes} of [...entries].sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) {
    // Each field is length-delimited to avoid concatenation ambiguity.
    hash.update(String(Buffer.byteLength(path)) + ':' + path);
    hash.update(String(bytes.length) + ':');
    hash.update(bytes);
  }
  return hash.digest('hex');
}

function sourceFingerprint(commit) {
  const args = commit ? ['ls-tree','-r','--name-only','-z',commit] : ['ls-files','-z'];
  const files = execFileSync('git',args,{encoding:'utf8'}).split('\0').filter(isContentPath);
  return computeFingerprint(files.map(path => ({
    path, bytes:commit ? execFileSync('git',['show',commit+':'+path],{maxBuffer:32*1024*1024}) : readFileSync(path)
  })));
}

function validateGeneration(state) {
  if (!isState(state)) throw Error('Invalid deployment generation');
  // Never trust an arbitrary commit from a public HTTP response. The generation
  // must be a commit in our checked-out deployment history with the same source.
  execFileSync('git',['merge-base','--is-ancestor',state.generation,'HEAD']);
  if (sourceFingerprint(state.generation)!==state.fingerprint) throw Error('Generation/source fingerprint mismatch');
}

function readOptions() {
  return {redirect:'error', cache:'no-store', signal:AbortSignal.timeout(10000)};
}

async function readMarker(fetchImpl) {
  const markerURL = ROOT + MARKER + '?check=' + Date.now();
  const res = await fetchImpl(markerURL, readOptions());
  if (res.status === 404) return null;
  if (!res.ok) throw Error('Published fingerprint HTTP ' + res.status);
  const value = await res.json();
  if (!isState(value)) throw Error('Invalid published fingerprint');
  return {fingerprint:value.fingerprint,generation:value.generation};
}

function githubHeaders(token) {
  if (!token) throw Error('Missing scoped GitHub token for IndexNow receipt');
  return {authorization:'Bearer '+token,accept:'application/vnd.github+json',
    'content-type':'application/json','x-github-api-version':'2022-11-28'};
}

async function hasReceipt(generation, token, fetchImpl) {
  if (!SHA_PATTERN.test(generation)) throw Error('Invalid receipt generation');
  const res = await fetchImpl(GITHUB_API+'/commits/'+generation+'/status',{
    ...readOptions(), headers:githubHeaders(token)
  });
  if (!res.ok) throw Error('IndexNow receipt read HTTP '+res.status);
  const value = await res.json();
  if (!Array.isArray(value.statuses)) throw Error('Invalid IndexNow receipt response');
  return value.statuses.some(status => status.context === RECEIPT_CONTEXT &&
    status.state === 'success' && /^IndexNow accepted HTTP (200|202)$/.test(status.description));
}

export async function recordAcceptance(generation, status, token, fetchImpl = fetch) {
  if (!SHA_PATTERN.test(generation) || ![200,202].includes(status)) throw Error('Invalid receipt generation/status');
  const res = await fetchImpl(GITHUB_API+'/statuses/'+generation,{
    ...readOptions(), method:'POST', headers:githubHeaders(token),
    body:JSON.stringify({state:'success',context:RECEIPT_CONTEXT,description:'IndexNow accepted HTTP '+status}),
  });
  if (res.status!==201) throw Error('IndexNow accepted but receipt write HTTP '+res.status);
  const value = await res.json();
  if (value.state!=='success' || value.context!==RECEIPT_CONTEXT) throw Error('IndexNow acceptance receipt not confirmed');
}

export async function planNotification(fingerprint, commit, {fetchImpl=fetch, token, validateGeneration:verify=validateGeneration}={}) {
  const candidate = {fingerprint,generation:commit};
  if (!isState(candidate)) throw Error('Invalid candidate fingerprint/generation');
  const previous = await readMarker(fetchImpl);
  if (previous?.fingerprint !== fingerprint) return {...candidate,notify:true};
  await verify(previous);
  return {...previous,notify:!(await hasReceipt(previous.generation,token,fetchImpl))};
}

function attrs(tag) {
  const result = {};
  for (const m of tag.matchAll(/\s([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    result[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4];
  }
  return result;
}

function disallowsIndex(value) {
  return /(?:^|[:\s,])(?:noindex|none)(?:$|[\s,])/i.test(value);
}

async function verifyPublicPage(fetchImpl) {
  const key = await fetchImpl(KEY_LOCATION, readOptions());
  if (!key.ok || !/^text\/plain(?:;|$)/i.test(key.headers.get('content-type')||'') || (await key.text()).trim() !== KEY) throw Error('IndexNow key file not published or does not match');

  const robotsFile = await fetchImpl(ROOT+'robots.txt',readOptions());
  if (!robotsFile.ok || !/^text\/plain(?:;|$)/i.test(robotsFile.headers.get('content-type')||'')) throw Error('robots.txt unavailable');
  const robotsText = (await robotsFile.text()).split(/\r?\n/).map(line=>line.split('#')[0].trim());
  if (!robotsText.some(line=>/^User-agent\s*:/i.test(line)) ||
      robotsText.some(line=>/^Disallow\s*:\s*(?:\/\**|\*+)\$?\s*$/i.test(line))) {
    throw Error('robots.txt does not permit the homepage');
  }

  const sitemap = await fetchImpl(ROOT + 'sitemap.xml', readOptions());
  if (!sitemap.ok) throw Error('Sitemap HTTP ' + sitemap.status);
  const xml = await sitemap.text();
  const urls = [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map(m=>m[1]);
  if (urls.length !== 1 || urls[0] !== ROOT) throw Error('Unexpected canonical sitemap URLs');

  const page = await fetchImpl(ROOT, readOptions());
  if (!page.ok || !/^text\/html(?:;|$)/i.test(page.headers.get('content-type') || '')) {
    throw Error('Homepage unavailable or not HTML (HTTP '+page.status+')');
  }
  if (disallowsIndex(page.headers.get('x-robots-tag') || '')) throw Error('Homepage has X-Robots-Tag noindex');
  const html = await page.text();
  const canonicals = [...html.matchAll(/<link\b[^>]*>/gi)].map(m=>attrs(m[0]))
    .filter(a=>a.rel?.toLowerCase().split(/\s+/).includes('canonical'));
  if (canonicals.length !== 1 || canonicals[0].href !== ROOT) throw Error('Homepage canonical URL mismatch');
  const robots = [...html.matchAll(/<meta\b[^>]*>/gi)].map(m=>attrs(m[0]))
    .filter(a=>['robots','bingbot'].includes(a.name?.toLowerCase()));
  if (robots.some(a=>disallowsIndex(a.content || ''))) throw Error('Homepage meta robots noindex');
}

export async function submitIndexNow(state, {fetchImpl=fetch, attempts=6, sleep=delay}={}) {
  if (!isState(state)) throw Error('Invalid candidate fingerprint/generation');
  let visible = false;
  let markerError;
  for (let i=0; i<attempts; i++) {
    try {
      const published=await readMarker(fetchImpl);
      if (published?.fingerprint===state.fingerprint && published.generation===state.generation) {
        visible = true;
        break;
      }
    } catch (error) {
      markerError = error;
    }
    if (i+1<attempts) await sleep(5000);
  }
  if (!visible) throw Error('Expected content fingerprint not visible' + (markerError ? ': '+markerError.message : ''));
  await verifyPublicPage(fetchImpl);
  const res = await fetchImpl('https://api.indexnow.org/indexnow', {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(15000),
    headers:{'content-type':'application/json; charset=utf-8'},
    body:JSON.stringify({host:HOST,key:KEY,keyLocation:KEY_LOCATION,urlList:[ROOT]}),
  });
  if (![200,202].includes(res.status)) throw Error('IndexNow HTTP '+res.status);
  return res.status;
}

export async function notifyAndRecord(state, token, {fetchImpl=fetch,...options}={}) {
  // The only credential-bearing requests are to the exact fixed GitHub API.
  if (!token) throw Error('Missing scoped GitHub token for IndexNow receipt');
  const status = await submitIndexNow(state,{fetchImpl,...options});
  console.log('IndexNow accepted '+ROOT+' (HTTP '+status+(status===202 ? ', key verification pending' : '')+')');
  await recordAcceptance(state.generation,status,token,fetchImpl);
  console.log('IndexNow acceptance receipt recorded for '+state.generation);
  return status;
}

async function main() {
  const [command, fingerprint, generation] = process.argv.slice(2);
  const token=process.env.INDEXNOW_GITHUB_TOKEN;
  if (command === 'prepare') {
    const current=sourceFingerprint();
    const commit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
    if (readFileSync('dist/'+KEY+'.txt','utf8').trim() !== KEY) throw Error('Build is missing the IndexNow key');
    const plan=await planNotification(current,commit,{token});
    const marker={fingerprint:plan.fingerprint,generation:plan.generation};
    writeFileSync('dist/'+MARKER,JSON.stringify(marker)+'\n');
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT,
      'fingerprint='+plan.fingerprint+'\ngeneration='+plan.generation+'\nnotify='+plan.notify+'\n');
    console.log(plan.notify ? 'IndexNow: no acceptance receipt for public content; notify after deployment' : 'IndexNow: unchanged public content already accepted; skip');
  } else if (command === 'submit') {
    const state={fingerprint,generation};
    validateGeneration(state);
    if (await hasReceipt(generation,token,fetch)) {
      console.log('IndexNow: generation already accepted; skip');
      return;
    }
    await notifyAndRecord(state,token);
  } else {
    throw Error('Usage: node scripts/indexnow.mjs prepare | submit <fingerprint> <generation>');
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error=>{
    console.error('IndexNow: '+error.message);
    process.exitCode=1;
  });
}
