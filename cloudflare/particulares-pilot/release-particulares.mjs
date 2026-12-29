import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../../js/config.js';

const { CLARISA_HYPERDRIVE_ID: id, CLOUDFLARE_ACCOUNT_ID: account, CLARISA_WRANGLER_MODULE: wrangler } = process.env;
assert.match(id ?? '', /^[a-f0-9]{32}$/);
assert.match(account ?? '', /^[a-f0-9]{32}$/);
assert.ok(wrangler);
assert.equal(SUPABASE_URL, 'https://yltpibylaybyicbmpvax.supabase.co');

const stage = await mkdtemp(join(tmpdir(), 'clarisa-release-'));
try {
  const assets = join(stage, 'assets');
  await mkdir(assets, { mode: 0o700 });
  for (const name of ['index.html', 'app.js', 'styles.css']) {
    await copyFile(new URL(`../../private-gallery-demo/${name}`, import.meta.url), join(assets, name));
  }
  const config = join(stage, 'wrangler.json');
  await writeFile(config, JSON.stringify({
    account_id: account,
    name: 'clarisa-particulares',
    main: fileURLToPath(new URL('./gallery-production.mjs', import.meta.url)),
    compatibility_date: '2026-12-01',
    compatibility_flags: ['nodejs_compat', 'fetch_redirect_error'],
    workers_dev: true,
    preview_urls: false,
    send_metrics: false,
    assets: { directory: assets, binding: 'ASSETS', run_worker_first: true, html_handling: 'none' },
    images: { binding: 'IMAGES' },
    hyperdrive: [{ binding: 'PARTICULARES_DB', id }],
    r2_buckets: [{ binding: 'GALLERY_FILES', bucket_name: 'clarisa-particulares' }],
    vars: { SUPABASE_URL, SUPABASE_PUBLIC_KEY: SUPABASE_ANON_KEY,
      PANEL_ORIGIN: 'https://admin.clarisarojasfoto.com', MEDIA_PREFIX: 'particulares' }
  }), { mode: 0o600 });
  const result = spawnSync(process.execPath, [wrangler, 'deploy', '--config', config,
    ...(process.argv.includes('--deploy') ? [] : ['--dry-run', '--outdir', join(stage, 'bundle')])],
  { cwd: stage, stdio: 'inherit', timeout: 120000,
    env: { HOME: process.env.HOME, PATH: process.env.PATH, TMPDIR: process.env.TMPDIR,
      CI: '1', WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_ACCOUNT_ID: account } });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally { await rm(stage, { recursive: true, force: true }); }
