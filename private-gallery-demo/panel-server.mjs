import { readFile, mkdtemp } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { makeDemoServer } from './server.mjs';
import { panelAuthorization } from './panel-auth.mjs';
import { authorizeFixture, fixtureModule, fixtureJob, localPanelModule } from './panel-fixtures.mjs';
import { localStaffAuth } from './staff-auth-pilot.mjs';
import { privateStorage } from './private-storage.mjs';
import { createStripeTest } from './stripe-test.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
export async function createPanelServer({ fixtures = false, databasePilot = null, env = process.env, processImage, browserAuth, tls, monitoring, galleryWorker, nativePreview } = {}) {
  const staffAuth = databasePilot && env.CLARISA_PILOT_GOTRUE_ORIGIN ? localStaffAuth(env.CLARISA_PILOT_GOTRUE_ORIGIN, databasePilot) : null;
  if (databasePilot && !fixtures && !staffAuth) throw new Error('Configura Supabase Auth local o usa el modo ficticio del piloto.');
  const authorize = galleryWorker?.authorize ?? staffAuth?.authorize ?? databasePilot?.authorize ?? (fixtures ? authorizeFixture : panelAuthorization(env.CLARISA_LOCAL_SUPABASE_URL, env.CLARISA_LOCAL_SUPABASE_ANON_KEY));
  const stateFile = !databasePilot && env.CLARISA_LOCAL_GALLERY_STATE_FILE ? resolve(env.CLARISA_LOCAL_GALLERY_STATE_FILE) : '';
  const storagePath = databasePilot?.directory ?? stateFile;
  const directory = storagePath ? `${storagePath}.photos` : await mkdtemp(join(tmpdir(), 'clarisa-gallery-store-'));
  const runId = storagePath ? createHash('sha256').update(storagePath).digest('hex') : undefined;
  const storage = privateStorage({ directory, runId, endpoint: env.CLARISA_TEST_R2_ENDPOINT, bucket: env.CLARISA_TEST_R2_BUCKET, processImage: galleryWorker?.processImage ?? processImage });
  const stripe = createStripeTest({ secret: env.STRIPE_TEST_SECRET_KEY, publishableKey: env.STRIPE_TEST_PUBLISHABLE_KEY });
  const stateStore = nativePreview ? null : databasePilot?.stateStore;
  const initialState = stateStore ? await stateStore.load() : null;
  return makeDemoServer({ stripe, stateFile, stateStore, initialState, stripeWebhookSecret: env.STRIPE_TEST_WEBHOOK_SECRET,
    controlsFile: env.CLARISA_LOCAL_GALLERY_CONTROLS_FILE, tls, monitoring, panel: { authorize, storage, staffAuth, nativePreview, webhookKey: galleryWorker?.webhookKey, async serve(path, send) {
    if ((fixtures || staffAuth) && path === '/js/supabase.js') {
      send(200, staffAuth ? localPanelModule({}, true, true) : databasePilot ? await databasePilot.module() : fixtureModule, 'text/javascript; charset=utf-8');
      return true;
    }
    if (staffAuth && path === '/js/pilot-supabase-auth.js') {
      send(200, browserAuth ?? await readFile(join(root, 'js/supabase.js')), 'text/javascript; charset=utf-8');
      return true;
    }
    if (path === '/js/config.js') {
      const local = fixtures ? '' : env.CLARISA_LOCAL_SUPABASE_URL;
      send(200, `export const SUPABASE_URL=${staffAuth ? 'location.origin' : JSON.stringify(local)};export const SUPABASE_ANON_KEY=${JSON.stringify(staffAuth ? 'local-pilot-public' : fixtures ? '' : env.CLARISA_LOCAL_SUPABASE_ANON_KEY)}; export const APP_CONFIG={appName:'Clarisa Local',appUrl:location.origin,defaultCountryCode:'52',currency:'MXN',locale:'es-MX',r2WorkerUrl:location.origin,privateGalleryEnabled:true};`, 'text/javascript; charset=utf-8');
      return true;
    }
    if (path === '/') {
      send(200, await readFile(join(root, fixtures ? 'jobs.html' : 'index.html')), 'text/html; charset=utf-8');
      return true;
    }
    if (!/^\/(?:[a-z][a-z0-9-]*\.html|js\/[a-z][a-z0-9-]*\.js|css\/[a-z][a-z0-9-]*\.css)$/.test(path)) return false;
    const data = await readFile(join(root, path)).catch(() => null);
    if (!data) return false;
    send(200, data, `${path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html'}; charset=utf-8`);
    return true;
  } } });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const authMode = process.argv.includes('--database-auth');
  const databaseMode = authMode || process.argv.includes('--database-fixtures');
  const fixtures = !authMode && (databaseMode || process.argv.includes('--fixtures'));
  if (databaseMode && !process.env.CLARISA_LOCAL_GALLERY_DB_DIR) throw new Error('Configura CLARISA_LOCAL_GALLERY_DB_DIR en un directorio privado local.');
  const databasePilot = databaseMode ? await (await import('./database-pilot.mjs')).openDatabasePilot(resolve(process.env.CLARISA_LOCAL_GALLERY_DB_DIR)) : null;
  const port = Number(process.env.PORT || 3423);
  const server = await createPanelServer({ fixtures, databasePilot });
  if (databasePilot) server.on('close', () => { void databasePilot.db.close(); });
  server.listen(port, '127.0.0.1', () => console.log(`Panel local: http://127.0.0.1:${port}/${fixtures ? `job-detail.html?id=${fixtureJob}` : ''}`));
}
