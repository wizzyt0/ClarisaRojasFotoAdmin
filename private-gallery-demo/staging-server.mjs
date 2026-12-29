import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, isAbsolute } from 'node:path';
import { build } from 'esbuild';
import { createPanelServer } from './panel-server.mjs';
import { databasePilot } from './database-pilot.mjs';
import { stagingPostgres } from './staging-postgres.mjs';
import { portableJpeg } from './portable-images.mjs';

let browserBundle;
function buildBrowserAuth() {
  return browserBundle ??= build({
    stdin: { resolveDir: dirname(fileURLToPath(import.meta.url)), contents: `
      import { createClient } from '@supabase/supabase-js';
      const client = createClient(location.origin, 'local-pilot-public');
      export const supabase = { auth: {
        getSession: () => client.auth.getSession(),
        getUser: () => client.auth.getUser(),
        signInWithPassword: (data) => client.auth.signInWithPassword(data),
        signOut: (options) => client.auth.signOut(options)
      } };
    ` },
    bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022', minify: true
  }).then(({ outputFiles }) => outputFiles[0].text);
}

export async function startStaging(env, { record = (event) => console.log(JSON.stringify(event)), workerImages = false, nativePrefix } = {}) {
  for (const key of ['CLARISA_STAGING_POSTGRES_URL', 'CLARISA_PILOT_GOTRUE_ORIGIN', 'CLARISA_LOCAL_GALLERY_CONTROLS_FILE',
    'CLARISA_STAGING_DATA_DIR', 'CLARISA_TEST_R2_ENDPOINT', 'STRIPE_TEST_SECRET_KEY', 'STRIPE_TEST_PUBLISHABLE_KEY', 'STRIPE_TEST_WEBHOOK_SECRET']) {
    if (!env[key]) throw new Error(`Falta ${key} para la preproduccion.`);
  }
  if (env.CLARISA_TEST_R2_BUCKET !== 'clarisa-fotos-test' || !/^whsec_[A-Za-z0-9]+$/.test(env.STRIPE_TEST_WEBHOOK_SECRET) ||
      !isAbsolute(env.CLARISA_LOCAL_GALLERY_CONTROLS_FILE) || !isAbsolute(env.CLARISA_STAGING_DATA_DIR)) {
    throw new Error('Preproduccion requiere R2 dedicado de prueba, webhook de prueba y rutas locales absolutas.');
  }
  if (process.env.AWS_PROFILE !== 'clarisa-r2-test' || process.env.AWS_ACCESS_KEY_ID ||
    process.env.AWS_SECRET_ACCESS_KEY || process.env.AWS_SESSION_TOKEN) {
    throw new Error('Inicia con el perfil AWS clarisa-r2-test, sin credenciales AWS globales.');
  }
  const certPath = env.CLARISA_STAGING_TLS_CERT;
  const keyPath = env.CLARISA_STAGING_TLS_KEY;
  if (Boolean(certPath) !== Boolean(keyPath) || certPath && (!isAbsolute(certPath) || !isAbsolute(keyPath))) {
    throw new Error('Configura certificado y llave TLS mediante dos rutas absolutas privadas.');
  }
  const tls = certPath ? { cert: await readFile(certPath), key: await readFile(keyPath), minVersion: 'TLSv1.2' } : null;
  const db = stagingPostgres(env.CLARISA_STAGING_POSTGRES_URL);
  let server, release, galleryWorker, nativePreview;
  const close = async () => {
    if (server?.listening) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    try { await (nativePreview ?? galleryWorker)?.close(); }
    finally {
      try { await release?.(); }
      finally { await db.close(); }
    }
  };
  try {
    let databaseLost = false;
    if (!nativePrefix) release = await db.claimSingleWriter(() => {
      databaseLost = true;
      server?.closeAllConnections();
      server?.close();
    });
    const database = databasePilot(db, env.CLARISA_STAGING_DATA_DIR);
    if (nativePrefix) {
      const { startGalleryPreview } = await import('../cloudflare/particulares-pilot/gallery-preview.mjs');
      nativePreview = await startGalleryPreview(env, database, nativePrefix);
    } else if (workerImages) {
      const { startParticularesWorker } = await import('../cloudflare/particulares-pilot/integration-local.mjs');
      galleryWorker = await startParticularesWorker(env, database, portableJpeg);
    }
    const monitoring = {
      record: (event) => record({ ...event, at: new Date().toISOString() }),
      ...(nativePrefix ? { async controls() {
        const { rows: [row] } = await db.query("select public.particulares_worker_rpc('controls','{}') as data");
        return row.data;
      } } : {}),
      async ready() {
        const auth = new URL(env.CLARISA_PILOT_GOTRUE_ORIGIN);
        await db.query('select 1');
        const response = await fetch(new URL('/health', auth), { redirect: 'error', signal: AbortSignal.timeout(3000) });
        await response.body?.cancel();
        return response.ok && !databaseLost;
      }
    };
    server = await createPanelServer({ databasePilot: database, env, processImage: portableJpeg, browserAuth: await buildBrowserAuth(), tls, monitoring, galleryWorker, nativePreview });
    if (databaseLost) throw new Error('Se perdio el bloqueo de la base de preproduccion.');
    server.listen(Number(env.PORT ?? 3423), '127.0.0.1');
    await once(server, 'listening');
    const origin = `${tls ? 'https' : 'http'}://127.0.0.1:${server.address().port}`;
    galleryWorker?.setPanelOrigin(origin);
    return { server, close, origin, galleryWorker };
  } catch (error) { await close(); throw error; }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const staging = await startStaging(process.env);
  console.log(`Preproduccion local: ${staging.origin}/`);
  const stop = async () => { await staging.close(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
