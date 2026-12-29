import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../../js/config.js';

const { CLARISA_WRANGLER_MODULE: wrangler, CLARISA_HYPERDRIVE_ID: id, CHROME_PATH: chrome } = process.env;
assert.ok(wrangler && chrome, 'Indica Wrangler y Chrome.');
assert.match(id ?? '', /^[a-f0-9]{32}$/);
assert.match(process.env.CLOUDFLARE_ACCOUNT_ID ?? '', /^[a-f0-9]{32}$/);
const directory = await mkdtemp(join(tmpdir(), 'clarisa-locked-worker-'));
let processWorker, browser;
try {
  const config = join(directory, 'wrangler.json');
  await writeFile(config, JSON.stringify({
    name: `clarisa-lock-${randomUUID()}`,
    main: fileURLToPath(new URL('./gallery-production.mjs', import.meta.url)),
    compatibility_date: '2026-12-01', compatibility_flags: ['nodejs_compat', 'fetch_redirect_error'],
    account_id: process.env.CLOUDFLARE_ACCOUNT_ID, workers_dev: false, preview_urls: false, send_metrics: false,
    hyperdrive: [{ binding: 'PARTICULARES_DB', id, remote: true }],
    vars: { SUPABASE_URL, SUPABASE_PUBLIC_KEY: SUPABASE_ANON_KEY,
      PANEL_ORIGIN: 'https://admin.clarisarojasfoto.com', MEDIA_PREFIX: 'particulares-lock-check' }
  }), { mode: 0o600 });
  processWorker = spawn(process.execPath, [wrangler, 'dev', '--config', config, '--ip', '127.0.0.1', '--port', '0'],
    { cwd: directory, detached: true, env: {
      HOME: process.env.HOME, PATH: process.env.PATH, TMPDIR: process.env.TMPDIR,
      CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID, WRANGLER_SEND_METRICS: 'false', CI: '1', NO_COLOR: '1'
    } });
  const origin = await new Promise((resolve, reject) => {
    let log = '';
    const timeout = setTimeout(() => reject(new Error('Wrangler no inicio la prueba local a tiempo.')), 45000);
    for (const stream of [processWorker.stdout, processWorker.stderr]) stream.on('data', (chunk) => {
      log = (log + chunk).slice(-4000);
      const url = log.match(/Ready on (http:\/\/127\.0\.0\.1:[1-9][0-9]*)/i)?.[1];
      if (url) { clearTimeout(timeout); resolve(url); }
    });
    processWorker.once('error', (error) => { clearTimeout(timeout); reject(error); });
    processWorker.once('exit', (code) => {
      clearTimeout(timeout);
      if (!/Ready on/.test(log)) console.error(log.replace(/[a-f0-9]{32}/g, '<id>'));
      reject(new Error(`Wrangler termino con codigo ${code}.`));
    });
  });
  browser = await chromium.launch({ executablePath: chrome, headless: true });
  const page = await browser.newPage();
  const result = await page.goto(`${origin}/galeria-particular/`);
  assert.equal(result.status(), 503);
  assert.deepEqual(await result.json(), { error: 'La galeria no esta disponible por el momento.' });
  console.log('Chrome: el Worker confirmo el bloqueo configurado en Supabase real a traves de Hyperdrive.');
} finally {
  try { await browser?.close(); } finally {
    if (processWorker?.pid && processWorker.exitCode === null && processWorker.signalCode === null) {
      const exited = once(processWorker, 'exit');
      process.kill(-processWorker.pid, 'SIGTERM');
      await exited;
    }
    await rm(directory, { recursive: true, force: true });
  }
}
