import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { verifyLyricsPlayback } from './lyrics-browser.mjs';

const CAPTURE_DIR = process.env.AURA_CAPTURE_SCREENSHOTS_DIR || '';
if (CAPTURE_DIR) mkdirSync(CAPTURE_DIR, { recursive: true });

const CHROME_PATH = process.env.CHROME_PATH || (process.platform === 'win32'
  ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : '/usr/bin/google-chrome');
const DIST_DIR = path.resolve('dist');
if (!existsSync(path.join(DIST_DIR, 'index.html'))) throw new Error('Build the site with npm run build before running the browser suite.');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.json': 'application/json',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
};

function makeSilentWav(seconds = 4, sampleRate = 8000) {
  const numSamples = seconds * sampleRate;
  const buf = Buffer.alloc(44 + numSamples * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + numSamples * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(numSamples * 2, 40);
  for (let i = 0; i < numSamples; i++) {
    const val = Math.round(Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 1800);
    buf.writeInt16LE(val, 44 + i * 2);
  }
  return buf;
}

function sendFixtureFile(req, res, bytes, type) {
  const size = bytes.length;
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*' };
  let start = 0, end = size - 1;
  let status = 200;
  const rawRange = req.method === 'GET' ? req.headers.range?.trim() : undefined;
  // Serve single byte ranges. Clients that send other units or multipart requests can receive the full file.
  if (rawRange && /^bytes=/i.test(rawRange) && !rawRange.includes(',')) {
    const range = /^bytes=(\d*)-(\d*)$/i.exec(rawRange);
    if (range && (range[1] || range[2])) {
      start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      if (range[1] && range[2]) end = Math.min(end, Number(range[2]));
    } else {
      start = size;
    }
    if (start > end || start >= size) {
      res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + size, 'Content-Length': 0 }).end();
      return;
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  res.writeHead(status, { ...headers, 'Content-Length': end - start + 1 });
  res.end(req.method === 'HEAD' ? undefined : bytes.subarray(start, end + 1));
}

function startStaticServer() {
  const recordings = new Map();
  const fixtureErrors = [];
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath === '/youtube-player.html') {
        const html = readFileSync(path.join(DIST_DIR, 'youtube-player.html'), 'utf8')
          .replace('https://www.youtube.com/iframe_api', '/mock-youtube-api.js');
        sendFixtureFile(req, res, Buffer.from(html), MIME_TYPES['.html']);
        return;
      }
      if (urlPath === '/mock-youtube-api.js') {
        sendFixtureFile(req, res, readFileSync(new URL('./fixtures/youtube-player.js', import.meta.url)), MIME_TYPES['.js']);
        return;
      }
      if (urlPath === '/preview.wav') {
        fixtureErrors.push('The catalog player requested a preview');
        res.writeHead(410).end();
        return;
      }
      if (urlPath === '/mock-audio.wav') {
        const length = Number(new URL(req.url, 'http://localhost').searchParams.get('duration')) || 30;
        if (!Number.isInteger(length) || length < 1 || length > 300) {
          fixtureErrors.push('Invalid fixture duration');
          res.writeHead(400).end();
          return;
        }
        if (!recordings.has(length)) recordings.set(length, makeSilentWav(length));
        sendFixtureFile(req, res, recordings.get(length), 'audio/wav');
        return;
      }
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const fullPath = path.join(DIST_DIR, rel);
      const target = existsSync(fullPath) ? fullPath : path.join(DIST_DIR, 'index.html');
      const ext = path.extname(target);
      sendFixtureFile(req, res, readFileSync(target), MIME_TYPES[ext] || 'application/octet-stream');
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port, fixtureErrors });
    });
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
  }
  async connect() {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Chromium did not accept the test connection')), 12000);
      this.ws.addEventListener('open', () => { clearTimeout(timeout); resolve(); }, { once: true });
      this.ws.addEventListener('error', () => { clearTimeout(timeout); reject(new Error('Cannot connect to Chromium')); }, { once: true });
    });
    this.ws.addEventListener('close', () => {
      for (const { reject } of this.pending.values()) reject(new Error('Chromium closed the test session'));
      this.pending.clear();
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method && this.handlers.has(msg.method)) {
        for (const fn of this.handlers.get(msg.method)) fn(msg.params);
      }
    });
  }
  on(method, fn) {
    const list = this.handlers.get(method) || [];
    list.push(fn);
    this.handlers.set(method, list);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Timed out waiting for Chromium ' + method)); }, 15000);
      this.pending.set(id, {
        resolve(value) { clearTimeout(timer); resolve(value); },
        reject(error) { clearTimeout(timer); reject(error); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evalExpr(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Page eval error: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }
  async waitUntil(expression, description, timeout = 10000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await this.evalExpr('Boolean(' + expression + ')')) return;
      await delay(85);
    }
    throw new Error('Timed out waiting for ' + description);
  }
  close() {
    this.ws.close();
  }
}

async function waitForPage(profile, child, readLaunchError) {
  const deadline = Date.now() + 20000;
  const activePort = path.join(profile, 'DevToolsActivePort');
  while (Date.now() < deadline) {
    if (readLaunchError()) throw readLaunchError();
    if (child.exitCode !== null || child.signalCode) throw new Error('Chromium exited before opening its test session (' + (child.exitCode ?? child.signalCode) + ')');
    try {
      const port = Number(readFileSync(activePort, 'utf8').split(/\r?\n/, 1)[0]);
      if (Number.isInteger(port) && port > 0) {
        const response = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(800) });
        if (response.ok) {
          const pages = await response.json();
          const page = pages.find(target => target.type === 'page' && target.webSocketDebuggerUrl);
          if (page) return page;
        }
      }
    } catch {
      // Chrome creates this file after starting its isolated profile.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Timed out waiting for Chromium to publish its test page');
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const { server, port, fixtureErrors } = await startStaticServer();
const userDataDir = mkdtempSync(path.join(tmpdir(), 'aura-chrome-e2e-'));
const baseUrl = `http://127.0.0.1:${port}/`;

const chrome = spawn(
  CHROME_PATH,
  [
    ...(process.env.AURA_CHROME_DISPLAY === 'x11' ? ['--ozone-platform=x11', '--use-gl=angle', '--use-angle=gl'] : ['--headless=new']),
    ...(process.platform === 'win32' ? ['--disable-gpu'] : []),
    '--disable-background-networking',
    '--disable-component-update',
    '--no-first-run',
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--autoplay-policy=no-user-gesture-required',
    '--window-size=1440,900',
    'about:blank',
  ],
  { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }
);
let browserDiagnostics = '';
let launchError;
chrome.once('error', error => { launchError = error; });
chrome.stderr.on('data', chunk => { browserDiagnostics = (browserDiagnostics + chunk).slice(-10000); });

let client = null;
const pageErrors = [];
const consoleErrors = [];
const requestedUrls = [];

async function capturePage(filename) {
  if (!CAPTURE_DIR || !client) return;
  const shot = await client.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(CAPTURE_DIR, filename), Buffer.from(shot.data, 'base64'));
}

async function checkLyricStage(provider) {
  const layout = await client.evalExpr(`(() => {
    const stage = document.querySelector('.stage-workspace');
    const workspace = stage.getBoundingClientRect();
    const scene = stage.querySelector('.stage-scene').getBoundingClientRect();
    return {
      provider: stage.dataset.provider,
      video: !!document.querySelector('iframe, #aura-video-source, video'),
      fits: scene.width >= innerWidth - 1 && scene.height > 200 &&
        ['left', 'top', 'right', 'bottom'].every(edge => Math.abs(scene[edge] - workspace[edge]) < 1),
    };
  })()`);
  assert.deepEqual(layout, { provider, video: false, fits: true });
}

async function openSourcePlayer() {
  await client.waitUntil("document.querySelector('.stage-source-actions button')?.textContent === 'Open YouTube player'", 'source player choice');
  const position = await client.evalExpr(`(() => {
    const rect = document.querySelector('.stage-source-actions button').getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await client.send('Input.dispatchMouseEvent', { type, ...position, button: 'left', clickCount: 1 });
  }
  await client.waitUntil("document.querySelector('.stage-workspace')?.dataset.provider === 'youtube' && !document.querySelector('.stage-visual').hidden", 'external player starts the full recording');
  await client.send('Page.bringToFront');
}

async function seekCatalog(seconds) {
  await client.evalExpr(`(() => {
    const bar = document.querySelector('[data-aura-seekbar]');
    const r = bar.getBoundingClientRect();
    const fraction = ${seconds} / Number(bar.querySelector('input').max);
    bar.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + r.width * fraction }));
  })()`);
}

try {
  console.log('Starting isolated Chromium playback and layout checks');
  const pageTarget = await waitForPage(userDataDir, chrome, () => launchError);

  client = new CdpClient(pageTarget.webSocketDebuggerUrl);
  await client.connect();
  console.log('Chromium connected');

  await client.send('Page.enable');
  await client.send('Runtime.enable');
  await client.send('Log.enable');
  await client.send('Fetch.enable', { patterns: [{ urlPattern: 'https://*' }] });

  client.on('Runtime.exceptionThrown', (params) => {
    pageErrors.push(params.exceptionDetails?.text || 'Uncaught exception');
  });
  client.on('Log.entryAdded', (params) => {
    if (params.entry?.level === 'error') {
      consoleErrors.push(`${params.entry.text || 'Log error'}${params.entry.url ? ` :: ${params.entry.url}` : ''}`);
    }
  });
  client.on('Runtime.consoleAPICalled', (params) => {
    if (params.type === 'error') {
      const msg = (params.args || []).map((a) => a.value || a.description || '').join(' ');
      consoleErrors.push(msg || 'Console error');
    }
  });

  client.on('Fetch.requestPaused', async (ev) => {
    const { requestId, request } = ev;
    const url = request.url;
    requestedUrls.push(url);
    try {
      const respondJson = (obj) =>
        client.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: 200,
          responseHeaders: [
            { name: 'Content-Type', value: 'application/json' },
            { name: 'Access-Control-Allow-Origin', value: '*' },
          ],
          body: Buffer.from(JSON.stringify(obj)).toString('base64'),
        });

      if (url.includes('fonts.googleapis.com') || url.includes('fonts.gstatic.com')) {
        await client.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'text/css' }],
          body: '',
        });
      } else if (url.includes('itunes.apple.com')) {
        const parsed = new URL(url);
        const term = (parsed.searchParams.get('term') || '').toLowerCase();
        const country = parsed.searchParams.get('country') || 'US';

        let item = {
          trackId: 101,
          trackName: 'No Lie (feat. Dua Lipa)',
          artistName: 'Sean Paul',
          collectionName: 'Mad Love',
          trackTimeMillis: 221000,
        };
        if (term.includes('starboy')) {
          item = { trackId: 102, trackName: 'Starboy', artistName: 'The Weeknd', collectionName: 'Starboy', trackTimeMillis: 230000 };
        } else if (term.includes('unreleased studio test')) {
          item = { trackId: 8817, trackName: 'Unreleased Studio Test', artistName: 'Fixture Quartet', collectionName: 'Test Sessions', trackTimeMillis: 120000 };
        } else if (term.includes('kesariya')) {
          item = { trackId: 103, trackName: 'Kesariya', artistName: 'Pritam & Arijit Singh', collectionName: 'Brahmastra', trackTimeMillis: 268000 };
        } else if (term.includes('tum hi ho')) {
          item = { trackId: 202, trackName: 'Tum Hi Ho', artistName: 'Mithoon & Arijit Singh', collectionName: 'Aashiqui 2', trackTimeMillis: 262000 };
        } else if (term.includes('apna bana le')) {
          item = { trackId: 105, trackName: 'Apna Bana Le', artistName: 'Sachin-Jigar & Arijit Singh', collectionName: 'Bhediya', trackTimeMillis: 261000 };
        } else if (term.includes('chaleya')) {
          item = { trackId: 106, trackName: 'Chaleya', artistName: 'Anirudh & Arijit Singh', collectionName: 'Jawan', trackTimeMillis: 200000 };
        } else if (term.includes('raataan lambiyan')) {
          item = { trackId: 107, trackName: 'Raataan Lambiyan', artistName: 'Tanishk Bagchi & Jubin Nautiyal', collectionName: 'Shershaah', trackTimeMillis: 230000 };
        } else if (term.includes('husn')) {
          item =
            country === 'IN'
              ? { trackId: 108, trackName: 'Husn', artistName: 'Anuv Jain', collectionName: 'Husn - Single', trackTimeMillis: 217000 }
              : { trackId: 908, trackName: 'Jain Husn Anuv', artistName: 'Marshlemon', collectionName: 'Knockoff', trackTimeMillis: 103000 };
        }

        await respondJson({
          results: [
            {
              ...item,
              artworkUrl100: '',
              previewUrl: `${baseUrl}preview.wav`,
            },
          ],
        });
      } else if (url.includes('api.audius.co')) {
        await respondJson({ data: [] });
      } else if (url.includes('lrclib.net')) {
        if (url.includes('/api/search')) {
          const parsedLrc = new URL(url);
          const qText = `${parsedLrc.searchParams.get('q') || ''} ${parsedLrc.searchParams.get('track_name') || ''}`.toLowerCase();
          if (qText.includes('kesariya')) {
            await respondJson([
              {
                id: 303,
                trackName: 'Kesariya',
                artistName: 'Pritam, Arijit Singh',
                duration: 268,
                syncedLyrics:
                  '[00:14.00] Mujhko itna bataye koi\n[00:22.00] Kaise tujhse dil na lagaye koi\n[00:54.00] Kesariya tera ishq hai piya\n[01:32.00] Kesariya tera ishq hai piya\n[03:36.00] Chanda bhi deewana hai tera\n[03:42.00] Chanda bhi deewana hai tera\n[03:48.00] Chanda bhi deewana hai tera\n[03:54.00] Chanda bhi deewana hai tera',
              },
            ]);
          } else {
            await respondJson([]);
          }
        } else if (url.includes('/api/get')) {
          const parsedLrc = new URL(url);
          const tName = (parsedLrc.searchParams.get('track_name') || '').toLowerCase();
          if (tName.includes('kesariya')) {
            await client.send('Fetch.fulfillRequest', {
              requestId,
              responseCode: 404,
              responseHeaders: [
                { name: 'Content-Type', value: 'application/json' },
                { name: 'Access-Control-Allow-Origin', value: '*' },
              ],
              body: Buffer.from(JSON.stringify({ code: 404, name: 'TrackNotFound' })).toString('base64'),
            });
          } else if (tName.includes('tum hi ho')) {
            await respondJson({
              trackName: 'Tum Hi Ho',
              artistName: 'Arijit Singh',
              duration: 262,
              syncedLyrics:
                '[00:14.00] Hum tere bin ab reh nahi sakte\n[00:20.00] Tere bina kya wajood mera\n[00:46.00] Kyunki tum hi ho ab tum hi ho\n[00:52.00] Zindagi ab tum hi ho',
            });
          } else if (tName.includes('starboy')) {
            await respondJson({
              trackName: 'Starboy',
              artistName: 'The Weeknd',
              duration: 230,
              syncedLyrics:
                '[00:12.00] I am tryna put you in the worst mood\n[00:45.00] Look what you have done\n[00:48.00] I am a starboy',
            });
          } else {
            await respondJson({
              trackName: 'No Lie',
              artistName: 'Sean Paul & Dua Lipa',
              duration: 221,
              syncedLyrics:
                '[00:00.20] Feel your eyes they all over me\n[00:01.80] Don\'t be shy take control of me\n[00:03.60] Get the vibe it\'s gonna be lit tonight\n[00:50.00]<00:50.00>No <00:51.25>lie <00:52.10>we are shining bright tonight\n[00:53.00] No lie we are shining bright tonight',
            });
          }
        } else {
          await respondJson([]);
        }
      } else if (url.includes('api.piped.private.coffee')) {
        await respondJson({ items: [] });
      } else if (url.includes('saavn.sumit.co')) {
        const parsedSaavn = new URL(url);
        const q = (parsedSaavn.searchParams.get('query') || '').toLowerCase();
        if (q.includes('tum hi ho')) {
          await respondJson({
            success: true,
            data: {
              results: [
                {
                  id: 'sv-tumhiho',
                  name: 'Tum Hi Ho',
                  duration: 262,
                  playCount: 95000000,
                  album: { name: 'Aashiqui 2' },
                  artists: { primary: [{ name: 'Mithoon' }, { name: 'Arijit Singh' }] },
                  image: [{ quality: '500x500', url: '' }],
                  downloadUrl: [{ quality: '320kbps', url: `${baseUrl}mock-audio.wav?duration=262` }],
                },
              ],
            },
          });
        } else if (q.includes('kesariya')) {
          await respondJson({ success: true, data: { results: [{
            id: 'sv-kesariya', name: 'Kesariya', duration: 268,
            artists: { primary: [{ name: 'Pritam' }, { name: 'Arijit Singh' }] },
            downloadUrl: [{ quality: '320kbps', url: `${baseUrl}mock-audio.wav?duration=269` }],
          }] } });
        } else {
          await respondJson({ success: true, data: { results: [] } });
        }
      } else if (url.includes('api.lyrics.ovh')) {
        await respondJson({ lyrics: '' });
      } else {
        await client.send('Fetch.failRequest', { requestId, errorReason: 'Failed' });
      }
    } catch {
      // ignore if page navigated
    }
  });

  await client.send('Page.navigate', { url: baseUrl });
  await client.waitUntil("document.querySelector('.room-track') && document.querySelector('.hero-exhibit canvas')", 'home and playable catalog');
  console.log('Listening room loaded');

  // 0. Assert ZERO calls to dead Saavn/proxy endpoints and ZERO console errors on initial load!
  const deadCalls = requestedUrls.filter((u) =>
    /saavn\.sumit\.co|saavn\.dev|jiosaavn-api|allorigins\.win|cors\.lol|proxy\.cors\.dev|corsproxy\.io/i.test(u)
  );
  assert.deepEqual(deadCalls, [], `Dead/CORS-spamming endpoints were called on load: ${JSON.stringify(deadCalls)}`);
  assert.deepEqual(consoleErrors, [], `Expected zero console errors on initial load, got: ${JSON.stringify(consoleErrors)}`);

  // 1. Verify redesigned Home Screen, Verci x Lumn preset, NO Marshlemon knockoff, & NO top header clipping/overlap!
  for (const vp of [
    { width: 1440, height: 900 },
    { width: 1280, height: 720 },
  ]) {
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await delay(250);
    const homeHeaderTop = await client.evalExpr(`
      (() => {
        const hdr = document.querySelector('.room-header');
        return hdr ? hdr.getBoundingClientRect().top : -999;
      })()
    `);
    assert.ok(homeHeaderTop >= 0, `Home top header clipped at ${vp.width}x${vp.height}: top=${homeHeaderTop}`);

    // Open Studio on Home and verify NONE of the top-right navbar buttons are overlapped by StudioPopover!
    await client.evalExpr(`
      Array.from(document.querySelectorAll('button')).find(b => b.innerText.trim() === 'Studio')?.click();
    `);
    await delay(220);
    const navOverlapCheck = await client.evalExpr(`
      (() => {
        return ['.source-menu summary', '.room-studio', '.rail-bottom button'].map((selector) => {
          const btn = document.querySelector(selector);
          if (!btn) return { selector, ok: false, reason: 'missing' };
          const r = btn.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width * 0.5, r.top + r.height * 0.5);
          return { selector, ok: btn.contains(hit), top: r.top, bottom: r.bottom, hitTag: hit?.tagName || null };
        });
      })()
    `);
    for (const item of navOverlapCheck) {
      assert.equal(item.ok, true, `Home navbar button overlapped by Studio at ${vp.width}x${vp.height}: ${JSON.stringify(item)}`);
    }
    await client.evalExpr(`
      Array.from(document.querySelectorAll('button')).find(b => b.innerText.trim() === 'Studio')?.click();
    `);
    await delay(150);
  }

  // 1a. Mobile narrow viewport (390x844): single-row header, zero horizontal overflow, Studio button uncovered!
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await delay(200);
  await capturePage('home-mobile.png');
  await client.evalExpr(`
    Array.from(document.querySelectorAll('button')).find(b => b.innerText.trim() === 'Studio')?.click();
  `);
  await delay(200);
  const mobileLayoutCheck = await client.evalExpr(`
    (() => {
      const hdr = document.querySelector('.room-header');
      const studioBtn = Array.from(document.querySelectorAll('button')).find(b => b.innerText.trim() === 'Studio');
      const r = studioBtn?.getBoundingClientRect();
      const hit = r ? document.elementFromPoint(r.left + r.width * 0.5, r.top + r.height * 0.5) : null;
      return {
        headerHeight: hdr ? hdr.getBoundingClientRect().height : 999,
        scrollWidth: Math.max(document.documentElement.scrollWidth, document.querySelector('.listening-room').scrollWidth),
        studioClickable: Boolean(studioBtn && studioBtn.contains(hit)),
      };
    })()
  `);
  assert.ok(mobileLayoutCheck.headerHeight <= 56, `Mobile Home header must stay single-row: ${JSON.stringify(mobileLayoutCheck)}`);
  assert.ok(mobileLayoutCheck.scrollWidth <= 390, `Mobile Home must not overflow horizontally: ${JSON.stringify(mobileLayoutCheck)}`);
  assert.equal(mobileLayoutCheck.studioClickable, true, `Mobile Studio button overlapped: ${JSON.stringify(mobileLayoutCheck)}`);
  await client.evalExpr(`
    Array.from(document.querySelectorAll('button')).find(b => b.innerText.trim() === 'Studio')?.click();
  `);
  await delay(150);

  // Restore 1280x720 for Studio + Search layering checks
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 720,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await delay(200);

  const homeText = await client.evalExpr('document.body.innerText');
  await capturePage('home-screen.png');
  assert.ok(homeText.includes('AURA'), `Home should show AURA title: ${homeText}`);
  assert.ok(homeText.includes('Verci × Lumn'), `Home should show Verci × Lumn preset: ${homeText}`);
  assert.ok(/Listening room/i.test(homeText) && /Track library/i.test(homeText), 'Home must offer the 3D listening room and track library');
  assert.ok(homeText.includes('Husn') && homeText.includes('Anuv Jain'), 'Featured #8 should show authentic Husn by Anuv Jain');
  assert.ok(!/marshlemon|jain husn anuv/i.test(homeText), 'Featured grid must NOT contain Marshlemon knockoff');

  // Compare actual rendered pixels with reduced motion enabled. Each shape should be
  // distinct, and the same shape should stay still between frames.
  await client.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  // Read composited scene pixels. Chrome may release a WebGL drawing buffer after presenting it.
  const clip = await client.evalExpr(`(() => {
    const r = document.querySelector('.hero-exhibit canvas').getBoundingClientRect();
    return { x: r.x + r.width * .27, y: r.y + r.height * .21, width: r.width * .46, height: r.height * .49, scale: .5 };
  })()`);
  const sample = async () => (await client.send('Page.captureScreenshot', { format: 'png', clip })).data;
  await client.evalExpr("document.querySelector('.hero-exhibit canvas').style.opacity = '0'");
  const background = await sample();
  await client.evalExpr("document.querySelector('.hero-exhibit canvas').style.removeProperty('opacity')");
  const rendered = new Set([background]);
  for (const form of ['Knot', 'Ribbon', 'Bloom']) {
    await client.evalExpr(`Array.from(document.querySelectorAll('.hero-exhibit .form-switch button')).find(b => b.textContent === '${form}').click()`);
    await client.waitUntil(`document.querySelector('.hero-exhibit [aria-pressed="true"]')?.textContent === '${form}' &&
      document.querySelector('.hero-exhibit canvas')?.dataset.auraSculpture === '${form}'`, form + ' sculpture');
    const deadline = Date.now() + 6000;
    let previous = '', settled = false;
    while (Date.now() < deadline) {
      await delay(120);
      const pixels = await sample();
      if (pixels === previous && !rendered.has(pixels)) { rendered.add(pixels); settled = true; break; }
      previous = pixels;
    }
    assert.ok(settled, form + ' must paint a distinct, stationary sculpture with reduced motion');
  }
  console.log('Three reduced-motion sculptures verified with renderer:', await client.evalExpr("document.querySelector('.hero-exhibit canvas').dataset.sculptureRenderer"));
  await client.send('Emulation.setEmulatedMedia', { features: [] });

  const requestsBeforeDemo = requestedUrls.length;
  await client.evalExpr(`document.querySelector('.launch-demo').click()`);
  let demoSnapshot;
  for (let i = 0; i < 35; i++) {
    demoSnapshot = await client.evalExpr(`JSON.parse(localStorage.getItem('aura_companion_snapshot_v1') || 'null')`);
    if (demoSnapshot?.song.source === 'demo' && demoSnapshot.isPlaying && demoSnapshot.currentTime > 0.15) break;
    await delay(150);
  }
  assert.equal(demoSnapshot?.song.title, 'Phase Shift');
  assert.ok(demoSnapshot.isPlaying && demoSnapshot.currentTime > 0.15, 'Local demo audio clock must advance');
  assert.ok(demoSnapshot.song.duration > 16 && demoSnapshot.song.duration < 18, 'Demo duration must come from playable audio');
  assert.equal(demoSnapshot.sculptureForm, 'Bloom', 'Selected preview shape must reach the player and companion');
  assert.equal(demoSnapshot.blueprint.lyricStyle, 'sculpture');
  assert.equal(await client.evalExpr(`document.querySelector('.stage-sculpture-art canvas').dataset.auraSculpture`), 'Bloom');
  assert.deepEqual(requestedUrls.slice(requestsBeforeDemo).filter(u => /lrclib|lyrics\.ovh|saavn|itunes\.apple/i.test(u)), [], 'Demo playback should be self-contained');
  await client.evalExpr(`document.querySelector('.stage-shapes button').click()`);
  await delay(180);
  assert.equal(await client.evalExpr(`document.querySelector('.stage-sculpture-art canvas').dataset.auraSculpture`), 'Knot');
  await capturePage('sculpture-stage.png');
  await client.evalExpr(`document.querySelector('button[title="Back to Home"]').click()`);
  await delay(150);

  // 1b. Verify Studio sits ABOVE closed SearchBar & dimmed Featured cards, while open SearchBar dropdown sits ABOVE StudioPopover!
  await client.evalExpr(`
    Array.from(document.querySelectorAll('button')).find(b => b.innerText.trim() === 'Studio')?.click();
  `);
  await delay(200);
  const studioAboveClosedSearch = await client.evalExpr(`
    (() => {
      const studioPanel = document.querySelector('.studio-drawer');
      const inp = document.querySelector('input[placeholder*="Search any song"]');
      if (!studioPanel || !inp) return { ok: false, reason: 'missing' };
      const sr = studioPanel.getBoundingClientRect();
      const ir = inp.getBoundingClientRect();
      const panelHit = document.elementFromPoint(sr.left + 18, sr.top + 19);
      const searchHit = document.elementFromPoint(ir.left + 5, ir.top + ir.height * .5);
      return { ok: studioPanel.contains(panelHit) && inp.contains(searchHit) };
    })()
  `);
  assert.equal(studioAboveClosedSearch.ok, true, `Closed SearchBar poked above StudioPopover: ${JSON.stringify(studioAboveClosedSearch)}`);

  await client.evalExpr(`
    (() => {
      const inp = document.querySelector('input[placeholder*="Search any song"]');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(inp, 'No Lie');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('focus', { bubbles: true }));
    })()
  `);
  await delay(550);
  const homeZCheck = await client.evalExpr(`
    (() => {
      const inp = document.querySelector('input[placeholder*="Search any song"]');
      const dropdown = inp?.closest('.relative')?.querySelector('.oled-surface');
      const studioPanel = document.querySelector('.studio-drawer');
      if (!dropdown || !studioPanel) return { ok: false, reason: 'no-home-dropdown-or-studio' };
      const r = dropdown.getBoundingClientRect();
      const topEl = document.elementFromPoint(r.right - 20, r.top + 24);
      const sr = studioPanel.getBoundingClientRect();
      const lowerStudioHit = document.elementFromPoint(sr.right - 30, sr.bottom - 30);
      return {
        ok: dropdown.contains(topEl),
        studioStillAboveCards: studioPanel.contains(lowerStudioHit),
        topTag: topEl?.tagName || null,
      };
    })()
  `);
  assert.equal(homeZCheck.ok, true, `Home search dropdown overlapped by StudioPopover: ${JSON.stringify(homeZCheck)}`);
  assert.equal(homeZCheck.studioStillAboveCards, true, `Home cards jumped above StudioPopover when Search opened: ${JSON.stringify(homeZCheck)}`);
  await client.evalExpr(`
    Array.from(document.querySelectorAll('button')).find(b => b.innerText.trim() === 'Studio')?.click();
  `);
  await delay(150);

  await client.send('Emulation.clearDeviceMetricsOverride');
  await delay(150);

  // 2. Open Studio, switch to Audio & EQ, set Master Volume to 30%, reload, verify cookie persistence!
  await client.evalExpr(`
    Array.from(document.querySelectorAll('button')).find(b => b.innerText.trim() === 'Studio')?.click();
  `);
  await delay(250);
  await client.evalExpr(`
    Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Audio & EQ'))?.click();
  `);
  await delay(250);
  const sliderSetOk = await client.evalExpr(`
    (() => {
      const slider = document.querySelector('input[aria-label="Master Volume"]');
      if (!slider) return false;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(slider, '0.3');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      slider.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()
  `);
  assert.equal(sliderSetOk, true, 'Master Volume slider was not found');
  await delay(300);

  const cookieAfterSave = await client.evalExpr('document.cookie');
  assert.ok(cookieAfterSave.includes('aura_prefs_v1'), `Cookie aura_prefs_v1 must be set, got: ${cookieAfterSave}`);
  assert.ok(decodeURIComponent(cookieAfterSave).includes('"volume":0.3'), `Cookie must store volume:0.3, got: ${cookieAfterSave}`);

  // Reload page & verify 30% persisted!
  await client.send('Page.reload');
  await client.waitUntil("document.querySelector('.room-header') && document.querySelector('.room-track')", 'restored home and catalog');
  const reloadedHome = await client.evalExpr('document.body.innerText');
  assert.ok(/output volume\s*30%/i.test(reloadedHome), 'Output volume must remain 30% after reload');

  // 2b. Click Quick-Try chip -> start song -> click AURA back to Home -> verify dropdown does NOT re-open!
  await client.evalExpr(`
    Array.from(document.querySelectorAll('button')).find(b => b.innerText.trim() === 'Tum Hi Ho')?.click();
  `);
  await client.waitUntil("document.querySelector('[data-results-open=true] .oled-surface button')", 'quick search results');
  const quickPickOk = await client.evalExpr(`
    (() => {
      const inp = document.querySelector('input[placeholder*="Search any song"]');
      const dropdown = inp?.closest('.relative')?.querySelector('.oled-surface');
      const btn = dropdown?.querySelector('button');
      if (!btn) return false;
      btn.click();
      return true;
    })()
  `);
  assert.equal(quickPickOk, true, 'Quick-try chip should open search results and allow starting song');
  await client.waitUntil("document.querySelector('button[title=\"Back to Home\"]')", 'selected search result');
  await client.evalExpr(`
    document.querySelector('button[title="Back to Home"]')?.click();
  `);
  await client.waitUntil("document.querySelector('.room-track')", 'return from search to the home catalog');
  const backHomeDropdownCount = await client.evalExpr(`
    (() => {
      const inp = document.querySelector('input[placeholder*="Search any song"]');
      const dropdown = inp?.closest('.relative')?.querySelector('.oled-surface');
      return { value: inp?.value || '', hasDropdown: Boolean(dropdown) };
    })()
  `);
  assert.equal(backHomeDropdownCount.hasDropdown, false, `Returning to Home via AURA must NOT reopen search dropdown: ${JSON.stringify(backHomeDropdownCount)}`);
  assert.equal(backHomeDropdownCount.value, '', 'Search input should be clean after returning Home via AURA');

  // 3. Click first featured Play Instantly track card -> verify playing stage mounts, lyrics display immediately, Apple UI mode renders, and Lyrics Drawer does NOT auto-open!
  const clickedSong = await client.evalExpr(`
    (() => {
      const btn = Array.from(document.querySelectorAll('.room-track')).find(b => /no lie|tum hi ho/i.test(b.innerText));
      if (!btn) return false;
      btn.click();
      return true;
    })()
  `);
  assert.equal(clickedSong, true, 'Could not find featured song card button to click');
  const playerTargets = async () => (await client.send('Target.getTargets')).targetInfos
    .filter(target => target.type === 'page' && target.url === baseUrl + 'youtube-player.html');
  await client.waitUntil("!!document.querySelector('button[aria-label=\"Open YouTube player\"]')", 'audio-only providers exhausted');
  assert.equal((await playerTargets()).length, 0, 'The source window is opt-in');
  await openSourcePlayer();
  assert.equal((await playerTargets()).length, 1);
  await client.waitUntil("Number(document.querySelector('[aria-label=\"Seek playback\"]')?.max) > 30 && !document.querySelector('.stage-visual')?.hidden", 'first full catalog track');
  await checkLyricStage('youtube');

  const onPlayingStage = await client.evalExpr(`Boolean(document.querySelector('button[title*="Lyrics Timeline"]'))`);
  assert.equal(onPlayingStage, true, 'Expected Playing Stage dock to be mounted');

  const playingBody = await client.evalExpr('document.body.innerText');
  assert.ok(!playingBody.includes('Lyrics & Sync'), 'Lyrics drawer MUST NOT auto-open and block the stage');
  assert.ok(
    /no lie|feel your eyes|next lyric up/i.test(playingBody),
    `Expected visible lyrics or upcoming preview, got: ${playingBody}`
  );
  await capturePage('stage-catalog-desktop.png');
  await client.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 640, deviceScaleFactor: 1, mobile: true });
  await checkLyricStage('youtube');
  await capturePage('stage-catalog-mobile.png');
  await client.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await client.evalExpr(`
    document.querySelector('.stage-worlds summary').click();
    Array.from(document.querySelectorAll('.stage-worlds button')).find(b => b.textContent.trim() === 'Sculpture').click();
    document.querySelector('button[aria-label="Pause"]').click();
  `);
  await client.waitUntil("document.querySelector('button[aria-label=\"Play\"]')", 'pause external playback from AURA');
  await seekCatalog(50.5);
  await client.waitUntil("document.querySelector('[data-current-word]')?.textContent === 'No'", 'highlight the word at the seek position');
  await client.evalExpr(`document.querySelector('button[aria-label="Play"]').click()`);
  await client.waitUntil("document.querySelector('[data-current-word]')?.textContent === 'lie'", 'advance on the external player word boundary');

  // 4. Switch visual worlds (Fisheye, Constellation, Cyber) and verify Cyber preserves the EXACT canvas DOM node across auto-advance rollover!
  for (const worldLabel of ['Fisheye', 'Constellation', 'Cyber']) {
    await client.evalExpr(`
      document.querySelector('.stage-worlds summary').click();
      Array.from(document.querySelectorAll('.stage-worlds button')).find(b => b.textContent.trim() === '${worldLabel}')?.click();
    `);
    await delay(180);
    if (worldLabel === 'Constellation' || worldLabel === 'Cyber') {
      const hasStageCanvas = await client.evalExpr(`Boolean(document.querySelector('canvas[data-aura-stage-canvas="true"]'))`);
      assert.equal(hasStageCanvas, true, `Expected stage canvas to stay mounted in ${worldLabel}`);
    }
  }

  // Record the exact Cyber canvas DOM element reference before Next -> Starboy and ended -> Kesariya!
  const recordedCanvas = await client.evalExpr(`
    (() => {
      window.__cyberCanvasEl = document.querySelector('canvas[data-aura-stage-canvas="true"]');
      return Boolean(window.__cyberCanvasEl);
    })()
  `);
  assert.equal(recordedCanvas, true, 'Expected Cyber stage canvas to exist before rollover');

  // Trigger Next while in Cyber and verify exact same canvas element stays mounted and Cyber does NOT revert to Apple UI!
  await client.evalExpr(`
    (() => {
      const btn = document.querySelector('button[title="Next"]');
      btn?.click();
    })()
  `);
  await delay(80);
  const rolloverCanvas = await client.evalExpr(`document.querySelector('canvas[data-aura-stage-canvas="true"]') === window.__cyberCanvasEl`);
  assert.equal(rolloverCanvas, true, 'Exact stage canvas node must remain continuously mounted during Next rollover in Cyber');
  await client.waitUntil("document.querySelector('.stage-track-name strong')?.textContent.toLowerCase().includes('starboy') && !document.querySelector('.stage-visual')?.hidden", 'full Starboy rollover');
  const afterRolloverCheck = await client.evalExpr(`
    (() => {
      const sameCanvas = document.querySelector('canvas[data-aura-stage-canvas="true"]') === window.__cyberCanvasEl;
      const cyberBtn = Array.from(document.querySelectorAll('.stage-worlds button')).find(b => b.textContent.trim() === 'Cyber');
      const cyberActive = cyberBtn?.getAttribute('aria-pressed') === 'true';
      return { sameCanvas, cyberActive };
    })()
  `);
  assert.equal(afterRolloverCheck.sameCanvas, true, 'Exact stage canvas node must remain mounted after Next in Cyber');
  assert.equal(afterRolloverCheck.cyberActive, true, 'Cyber must NOT revert to Apple UI after Next');
  assert.equal((await playerTargets()).length, 1, 'Consecutive YouTube tracks reuse the open player');
  await seekCatalog(60);
  await client.waitUntil("Number(document.querySelector('[aria-label=\"Seek playback\"]').value) >= 59", 'seek a minute into the recording');
  await client.send('Target.closeTarget', { targetId: (await playerTargets())[0].targetId });
  await openSourcePlayer();
  await client.waitUntil("Number(document.querySelector('[aria-label=\"Seek playback\"]').value) >= 59", 'reopen at the previous playhead');

  // Also test genuine HTMLAudioElement 'ended' auto-advance rollover onto Kesariya (3rd featured song) via seek near end of mock-audio.wav!
  await client.evalExpr(`
    (() => {
      const bar = document.querySelector('[data-aura-seekbar="true"]');
      if (bar) {
        const r = bar.getBoundingClientRect();
        const duration = Number(bar.querySelector('input').max);
        bar.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + r.width * (1 - .3 / duration), clientY: r.top + r.height * .5 }));
      }
    })()
  `);
  await client.waitUntil("document.querySelector('.stage-track-name strong')?.textContent.includes('Kesariya') && Number(document.querySelector('[aria-label=\"Seek playback\"]')?.max) === 269", 'natural track end to advance to Kesariya');
  const afterAutoEnded = await client.evalExpr(`
    (() => {
      const sameCanvas = document.querySelector('canvas[data-aura-stage-canvas="true"]') === window.__cyberCanvasEl;
      const cyberBtn = Array.from(document.querySelectorAll('.stage-worlds button')).find(b => b.textContent.trim() === 'Cyber');
      const cyberActive = cyberBtn?.getAttribute('aria-pressed') === 'true';
      const text = document.body.innerText;
      return { sameCanvas, cyberActive, text };
    })()
  `);
  assert.equal(afterAutoEnded.sameCanvas, true, 'Exact stage canvas node must remain mounted after audio ended auto-advance in Cyber');
  assert.equal(afterAutoEnded.cyberActive, true, 'Cyber must NOT revert to Apple UI after audio ended auto-advance');
  assert.ok(afterAutoEnded.text.includes('Kesariya'), `Expected ended rollover to advance to Kesariya, got: ${afterAutoEnded.text}`);
  assert.ok(
    await client.evalExpr(`document.querySelector('.stage-source-tag')?.textContent === 'Full' && +document.querySelector('[aria-label="Seek playback"]').max === 269`),
    'Kesariya must use the full recording and its measured duration'
  );
  await checkLyricStage('saavn');
  assert.equal((await playerTargets()).length, 0, 'Native playback closes the external player');
  assert.equal(
    requestedUrls.some((u) => u.includes('lrclib.net/api/get') && u.toLowerCase().includes('kesariya')),
    false,
    'Kesariya matched via /api/search must NOT call /api/get (avoids 404 console spam)'
  );

  // Switch back to Apple UI for final check
  await client.evalExpr(`
    document.querySelector('.stage-worlds summary').click();
    Array.from(document.querySelectorAll('.stage-worlds button')).find(b => b.textContent.trim() === 'Apple UI')?.click();
  `);
  await delay(220);

  // 4b. Verify zero per-frame root CSS var thrash + active GPU leaf-ref Lumn edge lighting!
  const edgePerfCheck = await client.evalExpr(`
    (() => {
      const rootChild = document.querySelector('#root')?.firstElementChild;
      const rim = document.querySelector('.aura-edge-rim');
      const beat = document.querySelector('.aura-edge-beat-flash');
      const bloom = document.querySelector('.aura-edge-bloom');
      const lumnCanvas = document.querySelector('canvas[data-aura-lumn-canvas="true"]');
      let redrawPixels = 0;
      if (lumnCanvas && typeof lumnCanvas.__auraRedraw === 'function') {
        lumnCanvas.__auraRedraw();
        const probe = document.createElement('canvas');
        probe.width = 160;
        probe.height = 160;
        const pctx = probe.getContext('2d');
        if (pctx) {
          pctx.drawImage(lumnCanvas, 0, 0, 160, 160);
          const d = pctx.getImageData(0, 0, 160, 10).data;
          for (let i = 3; i < d.length; i += 4) if (d[i] > 5) redrawPixels++;
        }
      }
      return {
        hasLegacyGlowVar: Boolean(rootChild?.style?.getPropertyValue('--aura-glow-alpha')),
        hasLegacyPulseVar: Boolean(rootChild?.style?.getPropertyValue('--aura-pulse-alpha')),
        hasFilmGrain: Boolean(document.querySelector('.aura-film-grain')),
        hasLumnCanvas: Boolean(lumnCanvas && lumnCanvas.width > 0 && lumnCanvas.height > 0),
        hasRedrawHook: Boolean(lumnCanvas && typeof lumnCanvas.__auraRedraw === 'function'),
        redrawPixels,
        rimOpacity: rim?.style?.opacity || '',
        beatOpacity: beat?.style?.opacity || '',
        bloomOpacity: bloom?.style?.opacity || '',
      };
    })()
  `);
  assert.equal(edgePerfCheck.hasLegacyGlowVar, false, `Legacy root --aura-glow-alpha must NOT be mutated per frame: ${JSON.stringify(edgePerfCheck)}`);
  assert.equal(edgePerfCheck.hasLegacyPulseVar, false, `Legacy root --aura-pulse-alpha must NOT be mutated per frame: ${JSON.stringify(edgePerfCheck)}`);
  assert.equal(edgePerfCheck.hasFilmGrain, false, 'Heavy SVG feTurbulence .aura-film-grain must be removed');
  assert.equal(edgePerfCheck.hasLumnCanvas, true, `GPU LumnEdgeCanvas must be mounted and sized: ${JSON.stringify(edgePerfCheck)}`);
  assert.equal(edgePerfCheck.hasRedrawHook, true, `LumnEdgeCanvas must expose __auraRedraw for clip export: ${JSON.stringify(edgePerfCheck)}`);
  assert.ok(edgePerfCheck.redrawPixels > 500, `LumnEdgeCanvas __auraRedraw must populate pixels: ${JSON.stringify(edgePerfCheck)}`);
  assert.ok(parseFloat(edgePerfCheck.rimOpacity) > 0.4, `Leaf .aura-edge-rim must be actively driven via inline opacity: ${JSON.stringify(edgePerfCheck)}`);
  assert.ok(edgePerfCheck.beatOpacity !== '', `Leaf .aura-edge-beat-flash must be wired to rAF: ${JSON.stringify(edgePerfCheck)}`);

  // 4b-mobile. Verify Playing Stage top bar fits 360x640 mobile without clipping the Studio button!
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 360,
    height: 640,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await delay(200);
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 80, y: 360 });
  await delay(150);
  const mobileStageTopCheck = await client.evalExpr(`
    (() => {
      const btn = document.querySelector('button[title="Open AURA Studio"]');
      const r = btn?.getBoundingClientRect();
      const hit = r ? document.elementFromPoint(r.left + r.width * 0.5, r.top + r.height * 0.5) : null;
      return {
        inViewport: Boolean(r && r.left >= 0 && r.right <= 360),
        clickable: Boolean(btn && btn.contains(hit)),
        right: r?.right ?? null,
      };
    })()
  `);
  assert.equal(mobileStageTopCheck.inViewport, true, `Mobile Playing Stage Studio button clipped off-screen: ${JSON.stringify(mobileStageTopCheck)}`);
  assert.equal(mobileStageTopCheck.clickable, true, `Mobile Playing Stage Studio button not clickable: ${JSON.stringify(mobileStageTopCheck)}`);
  await checkLyricStage('saavn');
  await capturePage('stage-mobile.png');
  await client.send('Emulation.clearDeviceMetricsOverride');
  await delay(200);

  await capturePage('stage-apple-ui.png');

  // 4c. Open Lyrics Timeline Drawer -> verify coarse -5s/+5s, Replay, and tap-to-seek controls!
  const openedDrawerBtn = await client.evalExpr(`
    (() => {
      const btn = document.querySelector('button[title*="Lyrics Timeline"]');
      if (!btn) return false;
      btn.click();
      return true;
    })()
  `);
  assert.equal(openedDrawerBtn, true, 'Dock must surface Lyrics Timeline Drawer button');
  await delay(250);
  const drawerSyncControls = await client.evalExpr(`
    (() => {
      const text = document.body.innerText;
      return {
        hasCoarseMinus: text.includes('-5s'),
        hasCoarsePlus: text.includes('+5s'),
        hasReplay: text.includes('Replay'),
        hasKesariyaLine: text.includes('Kesariya tera ishq hai piya'),
      };
    })()
  `);
  assert.equal(drawerSyncControls.hasCoarseMinus, true, `Expected -5s coarse sync button: ${JSON.stringify(drawerSyncControls)}`);
  assert.equal(drawerSyncControls.hasCoarsePlus, true, `Expected +5s coarse sync button: ${JSON.stringify(drawerSyncControls)}`);
  assert.equal(drawerSyncControls.hasReplay, true, `Expected Replay button in sync drawer: ${JSON.stringify(drawerSyncControls)}`);
  assert.equal(drawerSyncControls.hasKesariyaLine, true, `Expected Kesariya lyrics in drawer: ${JSON.stringify(drawerSyncControls)}`);

  // Click Replay in drawer (restarts full track cleanly at 0:00 without running past 8s mock wav)
  await client.evalExpr(`
    (() => {
      const btn = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Replay'));
      btn?.click();
    })()
  `);
  await delay(220);

  // 5. With Lyrics Drawer already open, type in compact SearchBar -> verify Search dropdown is ON TOP of drawer (zero overlap!)
  await client.evalExpr(`
    const inp = document.querySelector('input[placeholder*="Search song"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(inp, 'Tum Hi Ho');
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('focus', { bubbles: true }));
  `);
  await delay(650);

  const zCheck = await client.evalExpr(`
    (() => {
      const inp = document.querySelector('input[placeholder*="Search song"]');
      const dropdown = inp?.closest('.relative')?.querySelector('.oled-surface');
      if (!dropdown) return { ok: false, reason: 'no-dropdown' };
      const r = dropdown.getBoundingClientRect();
      const topEl = document.elementFromPoint(r.left + r.width * 0.5, r.top + 24);
      return {
        ok: dropdown.contains(topEl),
        dropdownTop: r.top,
        topTag: topEl?.tagName || null,
      };
    })()
  `);
  assert.equal(zCheck.ok, true, `Search dropdown was overlapped! ${JSON.stringify(zCheck)}`);

  // 6. Test Companion Screen (?mode=companion) loads synced dark floating card from snapshot!
  await client.send('Page.navigate', { url: `${baseUrl}?mode=companion` });
  await client.waitUntil("document.body?.innerText.includes('Mujhko itna bataye koi')", 'synchronized companion lyrics');
  const compText = await client.evalExpr('document.body.innerText');
  assert.ok(
    compText.includes('Kesariya') && compText.includes('Mujhko itna bataye koi'),
    `Companion screen failed to render synced Kesariya snapshot: ${compText}`
  );
  await capturePage('companion-screen.png');

  await verifyLyricsPlayback({ client, baseUrl, delay, capturePage });
  assert.deepEqual(fixtureErrors, []);
  assert.deepEqual(pageErrors, [], `Unexpected page runtime errors: ${JSON.stringify(pageErrors)}`);
  assert.deepEqual(consoleErrors, [], `Unexpected console errors during session: ${JSON.stringify(consoleErrors)}`);
  console.log('E2E_BROWSER_PASS: All real Chromium checks succeeded with 0 console errors & 0 runtime exceptions!');
} catch (error) {
  if (CAPTURE_DIR) {
    let page = null;
    if (client?.ws.readyState === WebSocket.OPEN) {
      try {
        page = await client.evalExpr(`({ title: document.title, path: location.pathname, viewport: [innerWidth, innerHeight],
          renderer: document.querySelector('[data-sculpture-renderer]')?.dataset.sculptureRenderer,
          body: document.body?.innerText.slice(0, 3500) })`);
        await capturePage('failure.png');
      } catch { /* Startup and closed-tab failures can have no page to capture. */ }
    }
    writeFileSync(path.join(CAPTURE_DIR, 'failure.json'), JSON.stringify({
      error: error.stack || String(error), page, fixtureErrors, pageErrors, consoleErrors, chromium: browserDiagnostics,
    }, null, 2));
  }
  if (browserDiagnostics) console.error(browserDiagnostics.trim());
  throw error;
} finally {
  try {
    client?.close();
  } catch {
    // ignore
  }
  try {
    chrome.kill('SIGKILL');
  } catch {
    // ignore
  }
  server.close();
  server.closeAllConnections();
  try {
    if (path.dirname(path.resolve(userDataDir)) === path.resolve(tmpdir()) && path.basename(userDataDir).startsWith('aura-chrome-e2e-')) {
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    }
  } catch {
    // ignore locked chrome files on windows
  }
}
