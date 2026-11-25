// Runs ON the main Sprite (as a Service). Proves: create worker, exec, read output,
// run a Service on it, reach its URL, wake it from warm via URL, checkpoint, destroy.
import { readFileSync } from 'node:fs';
import { SpritesClient } from '@fly/sprites';

const token = readFileSync('/home/sprite/.sprites-token', 'utf8').trim();
const client = new SpritesClient(token);
const NAME = 'collaudo-w1';
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
const step = async (label, fn) => {
  const s = Date.now();
  try { const r = await fn(); log(`OK   ${label} (${Date.now() - s} ms)`, r ?? ''); return r; }
  catch (e) { log(`FAIL ${label} (${Date.now() - s} ms)`, e?.message ?? e); throw e; }
};
const status = async () => (await client.getSprite(NAME)).status;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const drain = async (stream) => { const out = []; let ev; while ((ev = await stream.next())) out.push(ev.type); return out.join(','); };

try {
  // Return only safe fields: the Sprite object embeds the client, token included.
  const w = await client.createSprite(NAME, { labels: ['collaudo'], waitForCapacity: true });
  log('OK   createSprite', JSON.stringify({ name: w.name, status: w.status, url: w.url }));
  await step('exec uname + versions', async () => {
    const r = await w.execFile('bash', ['-lc', 'uname -n; claude --version; bun --version']);
    return JSON.stringify({ exit: r.exitCode, stdout: String(r.stdout).trim() });
  });
  await step('exec failing command surfaces exit code', async () => {
    const r = await w.execFile('bash', ['-lc', 'echo oops >&2; exit 3']).catch((e) => e);
    return JSON.stringify({ exit: r.exitCode, stderr: String(r.stderr ?? r.message).trim() });
  });
  await step('writeFile server.ts', () => w.filesystem('/home/sprite').writeFile('server.ts',
    'Bun.serve({ port: 8080, fetch: () => new Response("hi from worker " + Date.now()) });'));
  await step('createService web (httpPort 8080)', async () =>
    drain(await w.createService('web', { cmd: 'bun', args: ['/home/sprite/server.ts'], httpPort: 8080 }, '3s')));
  const info = await client.getSprite(NAME);
  const url = info.url;
  const hit = async () => { const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } }); return `${r.status} ${(await r.text()).slice(0, 60)}`; };
  await step(`fetch worker URL with bearer (${url})`, hit);
  await step('fetch worker URL without auth', async () => { const r = await fetch(url); return `${r.status}`; });
  await step('wait for worker to go warm', async () => {
    for (let i = 0; i < 40; i++) { const s = await status(); if (s !== 'running') return `${s} after ~${i * 5}s`; await sleep(5000); }
    return 'still running after 200s';
  });
  await step('fetch URL wakes warm worker', hit);
  await step('createCheckpoint', async () => drain(await w.createCheckpoint('from main')));
  await step('listCheckpoints', async () => (await w.listCheckpoints()).map((c) => c.id).join(','));
  await step('deleteSprite', () => client.deleteSprite(NAME));
  await step('worker gone', async () => (await client.listAllSprites('collaudo-w')).map((s) => s.name).join(',') || 'none left');
  log('ALL DONE');
} catch (e) {
  log('ABORTED', e?.stack ?? e);
  await client.deleteSprite(NAME).catch(() => {});
}
