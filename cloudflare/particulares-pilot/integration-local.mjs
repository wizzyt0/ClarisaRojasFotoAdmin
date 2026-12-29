import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import sharp from 'sharp';

export async function startParticularesWorker(env, database, prepareEdited) {
  const endpoint = env.CLARISA_TEST_R2_ENDPOINT;
  if (env.CLARISA_TEST_R2_BUCKET !== 'clarisa-fotos-test' || !/^https:\/\/[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(endpoint ?? '') ||
      process.env.CLOUDFLARE_ACCOUNT_ID !== new URL(endpoint).hostname.split('.')[0] ||
      process.env.CLARISA_IMAGES_QUOTA_VERIFIED !== 'yes') throw new Error('Confirma la cuota y el bucket privado de prueba.');
  if (!/^whsec_[A-Za-z0-9]+$/.test(env.STRIPE_TEST_WEBHOOK_SECRET ?? '')) throw new Error('Falta la firma de Stripe de prueba.');
  const authOrigin = new URL(env.CLARISA_PILOT_GOTRUE_ORIGIN);
  if (authOrigin.hostname !== '127.0.0.1' || authOrigin.protocol !== 'http:') throw new Error('Requiere Supabase Auth local.');
  const secret = randomBytes(32).toString('hex');
  const entry = fileURLToPath(new URL('./integration-worker.mjs', import.meta.url));
  const { outputFiles: [script] } = await build({ entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'browser' });
  const { startRemoteProxySession } = await import(process.env.CLARISA_WRANGLER_MODULE);
  let engine, proxy, origin;
  const close = async () => {
    try { await engine?.dispose(); }
    finally { await proxy?.dispose(); }
  };
  try {
    proxy = await startRemoteProxySession({ IMAGES: { type: 'images', remote: true } }, { workerName: `clarisa-int-${randomUUID()}` });
    await proxy.ready;
    const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
    engine = new Miniflare(convertV4MiniflareOptions({
      host: '127.0.0.1', port: 0, modules: true, script: script.text, compatibilityDate: '2026-12-01',
      bindings: { INTERNAL_TOKEN: secret, STRIPE_WEBHOOK_SECRET: env.STRIPE_TEST_WEBHOOK_SECRET },
      images: { binding: 'IMAGES', remoteProxyConnectionString: proxy.remoteProxyConnectionString },
      r2Buckets: { MEDIA_ASSETS: 'particulares-local-assets' },
      serviceBindings: {
        AUTH_USER: (request) => fetch(new URL('/user', authOrigin), { redirect: 'error', signal: AbortSignal.timeout(7000),
          headers: { Authorization: request.headers.get('Authorization') ?? '' } }),
        GALLERY_DATA: async (request) => {
          const match = new URL(request.url).pathname.match(new RegExp(`^/staff/(${uuid})/(${uuid})$`, 'i'));
          if (!match || await database.staffRole(match[1]) !== 'owner') return new Response(null, { status: 403 });
          const job = await database.privateJob(match[2]);
          return job ? Response.json(job) : new Response(null, { status: 404 });
        },
        STRIPE_EVENTS: async (request) => {
          if (!origin) return new Response(null, { status: 503 });
          return fetch(`${origin}/api/stripe-webhook`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
            body: await request.arrayBuffer(), headers: { 'Stripe-Signature': request.headers.get('Stripe-Signature') ?? '',
              'X-Particulares-Internal': secret } });
        }
      }
    }));
    const assets = await engine.getR2Bucket('MEDIA_ASSETS');
    await assets.put('marca.png', await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="420" height="90">
      <rect width="420" height="90" rx="8" fill="#a6192b" fill-opacity="0.95"/>
      <text x="24" y="56" font-family="sans-serif" font-size="26" font-weight="bold" fill="white">CLARISA ROJAS / PRUEBA</text></svg>`)).png().toBuffer());
    const request = (path, options) => engine.dispatchFetch(`https://particulares.local${path}`, options);
    return {
      setPanelOrigin(value) { origin = value; },
      webhookKey: secret,
      webhook: ({ body, headers }) => request('/api/stripe-webhook', { method: 'POST', body, headers }),
      async authorize(authorization, jobId) {
        const response = await request(`/staff/${jobId}`, { headers: { Authorization: authorization, 'X-Particulares-Internal': secret } });
        if (response.ok) return response.json();
        await response.body?.cancel();
        if (response.status >= 500) throw new Error('La verificacion del personal no esta disponible.');
        return null;
      },
      async processImage(input, directory, edited) {
        if (edited) return prepareEdited(input, directory, true);
        const body = await readFile(input);
        for (const variant of ['thumb', 'preview']) {
          const response = await request(`/images/${variant}`, { method: 'POST', body,
            headers: { 'Content-Type': 'image/jpeg', 'X-Particulares-Internal': secret } });
          if (!response.ok) { await response.body?.cancel(); throw new Error(`Images del Worker: HTTP ${response.status}.`); }
          await writeFile(join(directory, `${variant}.jpg`), Buffer.from(await response.arrayBuffer()), { mode: 0o600 });
        }
      },
      close
    };
  } catch (error) { await close(); throw error; }
}
