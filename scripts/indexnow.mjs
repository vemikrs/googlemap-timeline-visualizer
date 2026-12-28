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
export const MARKER = 'indexnow-content-sha256.txt';
const ROOT = 'https://' + HOST + '/';
const KEY_LOCATION = ROOT + KEY + '.txt';
const FINGERPRINT_PATTERN = /^[a-f0-9]{64}$/;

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

function sourceFingerprint() {
  const files = execFileSync('git', ['ls-files', '-z'], {encoding:'utf8'}).split('\0')
    .filter(isContentPath);
  return computeFingerprint(files.map(path => ({path, bytes:readFileSync(path)})));
}

function readOptions() {
  return {redirect:'error', cache:'no-store', signal:AbortSignal.timeout(10000)};
}

async function readMarker(fetchImpl) {
  const markerURL = ROOT + MARKER + '?check=' + Date.now();
  const res = await fetchImpl(markerURL, readOptions());
  if (res.status === 404) return null;
  if (!res.ok) throw Error('Published fingerprint HTTP ' + res.status);
  const value = (await res.text()).trim();
  if (!FINGERPRINT_PATTERN.test(value)) throw Error('Invalid published fingerprint');
  return value;
}

export async function notificationNeeded(fingerprint, fetchImpl = fetch) {
  if (!FINGERPRINT_PATTERN.test(fingerprint)) throw Error('Invalid candidate fingerprint');
  return (await readMarker(fetchImpl)) !== fingerprint;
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
  if (!key.ok || (await key.text()).trim() !== KEY) throw Error('IndexNow key file not published or does not match');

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

export async function submitIndexNow(fingerprint, {fetchImpl=fetch, attempts=6, sleep=delay}={}) {
  if (!FINGERPRINT_PATTERN.test(fingerprint)) throw Error('Invalid candidate fingerprint');
  let visible = false;
  let markerError;
  for (let i=0; i<attempts; i++) {
    try {
      if (await readMarker(fetchImpl) === fingerprint) {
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

async function main() {
  const [command, fingerprint] = process.argv.slice(2);
  if (command === 'prepare') {
    const current = sourceFingerprint();
    if (readFileSync('dist/'+KEY+'.txt','utf8').trim() !== KEY) throw Error('Build is missing the IndexNow key');
    const changed = await notificationNeeded(current);
    writeFileSync('dist/'+MARKER, current+'\n');
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'fingerprint='+current+'\nnotify='+changed+'\n');
    console.log(changed ? 'IndexNow: new public content; notify after deployment' : 'IndexNow: unchanged public content; skip');
  } else if (command === 'submit') {
    const status = await submitIndexNow(fingerprint);
    console.log('IndexNow accepted '+ROOT+' (HTTP '+status+(status === 202 ? ', key verification pending' : '')+')');
  } else {
    throw Error('Usage: node scripts/indexnow.mjs prepare | submit <fingerprint>');
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error=>{
    console.error('IndexNow: '+error.message);
    process.exitCode=1;
  });
}
