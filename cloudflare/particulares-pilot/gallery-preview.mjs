// Local transport for integration tests. All business logic is in the Worker and SQL.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import sharp from 'sharp';

export async function startGalleryPreview(env, database, mediaPrefix) {
  const endpoint = env.CLARISA_TEST_R2_ENDPOINT;
  if (process.env.CLARISA_IMAGES_QUOTA_VERIFIED !== 'yes' || env.CLARISA_TEST_R2_BUCKET !== 'clarisa-fotos-test'
    || !/^https:\/\/[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(endpoint ?? '')
    || process.env.CLOUDFLARE_ACCOUNT_ID !== new URL(endpoint).hostname.split('.')[0] || !/^particulares-worker-test\/[a-f0-9]{64}$/.test(mediaPrefix)) {
    throw new Error('Solo se admite la cuenta y cuota verificadas con clarisa-fotos-test.');
  }
  const auth = new URL(env.CLARISA_PILOT_GOTRUE_ORIGIN);
  if (auth.protocol !== 'http:' || auth.hostname !== '127.0.0.1') throw new Error('Solo se admite Auth local en esta prueba.');
  const { startRemoteProxySession } = await import(process.env.CLARISA_WRANGLER_MODULE);
  let proxy, runtime;
  const close = async () => {
    try { await runtime?.dispose(); }
    finally { await proxy?.dispose(); }
  };
  try {
    const entry = fileURLToPath(new URL('./gallery-worker.mjs', import.meta.url));
    const { outputFiles: [script] } = await build({ entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'browser' });
    proxy = await startRemoteProxySession({
      IMAGES: { type: 'images', remote: true },
      GALLERY_FILES: { type: 'r2_bucket', bucket_name: 'clarisa-fotos-test', remote: true }
    }, { workerName: `clarisa-v2-${randomUUID()}` });
    await proxy.ready;
    const remoteProxyConnectionString = proxy.remoteProxyConnectionString;
    runtime = new Miniflare(convertV4MiniflareOptions({
      host: '127.0.0.1', port: 0, modules: true, script: script.text, compatibilityDate: '2026-12-01',
      compatibilityFlags: ['fetch_redirect_error'],
      bindings: { MEDIA_PREFIX: mediaPrefix, PILOT_DIAGNOSTICS: 'yes', STRIPE_WEBHOOK_SECRET: env.STRIPE_TEST_WEBHOOK_SECRET,
        STRIPE_TEST_SECRET_KEY: env.STRIPE_TEST_SECRET_KEY, STRIPE_TEST_PUBLISHABLE_KEY: env.STRIPE_TEST_PUBLISHABLE_KEY },
      images: { binding: 'IMAGES', remoteProxyConnectionString },
      r2Buckets: { GALLERY_FILES: { id: 'clarisa-fotos-test', remoteProxyConnectionString } },
      serviceBindings: {
        PARTICULARES_RPC: async (request) => {
          try {
            const { action, args } = await request.json();
            const { rows: [row] } = await database.db.query('select public.particulares_worker_rpc($1,$2::jsonb) as data', [action, JSON.stringify(args)]);
            return Response.json(row.data);
          } catch (error) {
            console.error(`RPC preview: ${error.code ?? 'error'} ${error.message}`);
            return new Response(null, { status: 503 });
          }
        },
        AUTH_USER: (request) => fetch(new URL('/user', auth), { redirect: 'error', signal: AbortSignal.timeout(7000),
          headers: { Authorization: request.headers.get('Authorization') ?? '' } }),
        ASSETS: async (request) => {
          const path = new URL(request.url).pathname;
          const mime = { '/index.html': 'text/html', '/app.js': 'text/javascript', '/styles.css': 'text/css' }[path];
          if (!mime) return new Response(null, { status: 404 });
          return new Response(await readFile(new URL(`../../private-gallery-demo${path}`, import.meta.url)), { headers: { 'Content-Type': `${mime}; charset=utf-8` } });
        }
      }
    }));
    const mark = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="420" height="90">
      <rect width="420" height="90" rx="8" fill="#a6192b" fill-opacity="0.95"/>
      <text x="24" y="56" font-family="sans-serif" font-size="26" font-weight="bold" fill="white">CLARISA ROJAS / PRUEBA</text></svg>`)).png().toBuffer();
    const bucket = await runtime.getR2Bucket('GALLERY_FILES');
    await bucket.put(`${mediaPrefix}/marca.png`, mark, { storageClass: 'Standard' });
    return { fetch: (url, init) => runtime.dispatchFetch(url, init), close };
  } catch (error) { await close(); throw error; }
}
