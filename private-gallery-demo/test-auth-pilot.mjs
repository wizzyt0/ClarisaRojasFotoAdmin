import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';
import { databasePilot, openDatabasePilot, prepareDatabasePilot } from './database-pilot.mjs';
import { createPanelServer } from './panel-server.mjs';
import { fixtureJob, secondJob, fixtureToken } from './panel-fixtures.mjs';
import { setGalleryControl } from './gallery-controls.mjs';

const run = promisify(execFile);
const { CLARISA_PILOT_GOTRUE_BIN: authBinary, CLARISA_PILOT_GOTRUE_MIGRATIONS: migrations,
  CLARISA_PILOT_POSTGRES_BIN: pgBin, CHROME_PATH: chrome } = process.env;
if (!authBinary || !migrations || !pgBin) throw new Error('Configura los binarios locales de Supabase Auth y PostgreSQL para la prueba.');

async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

const directory = await mkdtemp('/private/tmp/clarisa-auth-');
const controlsFile = process.argv.includes('--controls') ? join(directory, 'gallery-controls.json') : '';
const useStaging = process.argv.includes('--staging');
const useHttps = process.argv.includes('--https');
const workerImages = process.argv.includes('--worker');
const native = process.argv.includes('--worker-native');
const nativePrefix = native ? `particulares-worker-test/${createHash('sha256').update(directory).digest('hex')}` : undefined;
if ((workerImages || native) && !useStaging) throw new Error('Usa --worker o --worker-native con --staging.');
const monitoring = [];
const { CLARISA_STAGING_TLS_CERT: certPath, CLARISA_STAGING_TLS_KEY: keyPath } = process.env;
if (useHttps && (!useStaging || !certPath || !keyPath || !process.env.NODE_EXTRA_CA_CERTS)) {
  throw new Error('Usa --https con --staging, un certificado local de prueba y NODE_EXTRA_CA_CERTS.');
}
const pgData = join(directory, 'pg');
const pg = (binary, args) => run(join(pgBin, binary), args, { timeout: 45000 });
const pgPort = await freePort();
const authPort = await freePort();
const authOrigin = `http://127.0.0.1:${authPort}`;
const password = randomBytes(24).toString('hex');
const jwtSecret = randomBytes(40).toString('hex');
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const payload = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ role: 'service_role', exp: Math.floor(Date.now() / 1000) + 600 })}`;
const serviceToken = `${payload}.${createHmac('sha256', jwtSecret).update(payload).digest('base64url')}`;
let auth, database, server, browser, payments, started = false;
let staging, stagingUrl, dbOwner;
const stopPanel = async () => {
  if (!server) return;
  if (staging) await staging.close();
  else { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
  server = undefined;
  staging = undefined;
};
try {
  await pg('initdb', ['-D', pgData, '-U', 'postgres', '--auth-local=trust', '--auth-host=scram-sha-256', '--locale=C', '-E', 'UTF8']);
  await pg('pg_ctl', ['-D', pgData, '-l', join(directory, 'pg.log'), '-o', `-h 127.0.0.1 -p ${pgPort} -k ${directory}`, '-w', 'start']);
  started = true;
  const sql = (statement) => pg('psql', ['-h', directory, '-p', String(pgPort), '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', statement]);
  await sql(`create role pilot_auth login password '${password}'; create schema auth authorization pilot_auth;
    alter role pilot_auth set search_path to auth, public; grant create on database postgres to pilot_auth`);
  auth = spawn(authBinary, [], { stdio: ['ignore', 'pipe', 'pipe'], env: {
    PATH: process.env.PATH, API_EXTERNAL_URL: authOrigin, GOTRUE_SITE_URL: authOrigin,
    GOTRUE_API_HOST: '127.0.0.1', PORT: String(authPort), GOTRUE_DB_DRIVER: 'postgres', DB_NAMESPACE: 'auth',
    GOTRUE_DB_MIGRATIONS_PATH: migrations, DATABASE_URL: `postgres://pilot_auth:${password}@127.0.0.1:${pgPort}/postgres?sslmode=disable`,
    GOTRUE_JWT_SECRET: jwtSecret, GOTRUE_JWT_AUD: 'authenticated', GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated',
    GOTRUE_JWT_ADMIN_ROLES: 'service_role', GOTRUE_DISABLE_SIGNUP: 'true',
    GOTRUE_EXTERNAL_EMAIL_ENABLED: 'true', GOTRUE_MAILER_AUTOCONFIRM: 'true'
  } });
  let authLog = '';
  for (const stream of [auth.stdout, auth.stderr]) stream.on('data', (chunk) => { authLog = (authLog + chunk).slice(-3500); });
  let available = false;
  for (let tries = 0; tries < 100 && auth.exitCode === null; tries += 1) {
    available = await fetch(`${authOrigin}/health`).then((r) => r.ok, () => false);
    if (available) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.ok(available, `Supabase Auth local no inicio: ${authLog.replaceAll(password, '[omitido]').replaceAll(jwtSecret, '[omitido]')}`);
  if (useStaging) {
    assert.ok(process.argv.includes('--integrated') && controlsFile, 'Usa --staging con --integrated --controls.');
    const migrationPassword = randomBytes(24).toString('hex');
    const appPassword = randomBytes(24).toString('hex');
    await sql(`create role pilot_migration login password '${migrationPassword}'; create role pilot_particulares login password '${appPassword}'`);
    await sql('create database clarisa_particulares_staging owner pilot_migration');
    const { stagingPostgres } = await import('./staging-postgres.mjs');
    const databaseUrl = (role, secret) => `postgres://${role}:${secret}@127.0.0.1:${pgPort}/clarisa_particulares_staging`;
    stagingUrl = databaseUrl('pilot_particulares', appPassword);
    const migrator = stagingPostgres(databaseUrl('pilot_migration', migrationPassword));
    dbOwner = migrator;
    database = databasePilot(migrator, join(directory, 'business-db'));
    await prepareDatabasePilot(migrator);
    await migrator.exec(`revoke create on schema public from public;
      grant usage on schema private_gallery_pilot to pilot_particulares;
      grant select on private_gallery_pilot.particular_clients, private_gallery_pilot.particular_jobs,
        private_gallery_pilot.particular_deposits, private_gallery_pilot.staff_roles to pilot_particulares;
      grant select, insert, update on private_gallery_pilot.galleries, private_gallery_pilot.orders to pilot_particulares;
      grant select, insert, update, delete on private_gallery_pilot.access to pilot_particulares;`);
    if (native) {
      await sql('create role anon; create role authenticated; create role service_role');
      await migrator.exec('create table public.staff_roles(user_id uuid primary key, role text not null)');
      await migrator.exec(await readFile(new URL('../sql/particulares-worker-preview.sql', import.meta.url), 'utf8'));
      await migrator.exec('grant execute on function public.particulares_worker_rpc(text,jsonb) to pilot_particulares');
      const { rows: [permissions] } = await migrator.query(`select has_function_privilege('anon','public.particulares_worker_rpc(text,jsonb)','EXECUTE') as anon,
        has_function_privilege('authenticated','public.particulares_worker_rpc(text,jsonb)','EXECUTE') as authenticated`);
      assert.deepEqual(permissions, { anon: false, authenticated: false });
      await migrator.exec('update particulares_worker.controls set purchases_paused = false, gallery_blocked = false');
    }
    const limited = stagingPostgres(stagingUrl);
    try {
      const { rows: [permissions] } = await limited.query(`select
        has_table_privilege(current_user,'public.clients','SELECT') as clients,
        has_table_privilege(current_user,'public.jobs','UPDATE') as jobs,
        has_table_privilege(current_user,'public.deposits','INSERT') as deposits,
        has_table_privilege(current_user,'private_gallery_pilot.staff_roles','UPDATE') as roles`);
      assert.deepEqual(permissions, { clients: false, jobs: false, deposits: false, roles: false });
      assert.equal((await limited.query('select count(*)::int as count from private_gallery_pilot.particular_jobs')).rows[0].count, 2);
      console.log('PostgreSQL real: cuenta de ejecucion sin acceso directo a clientes ni permiso para cambiar trabajos, abonos o roles.');
    } finally { await limited.close(); }
  } else database = await openDatabasePilot(join(directory, 'business-db'));
  async function createStaff(role) {
    const credentials = { email: `${role}@example.com`, password: randomBytes(20).toString('base64url') };
    const response = await fetch(`${authOrigin}/admin/users`, {
      method: 'POST', headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...credentials, email_confirm: true })
    });
    assert.ok(response.ok, `No se pudo crear cuenta ficticia: HTTP ${response.status}`);
    const { id } = await response.json();
    await database.db.query('insert into private_gallery_pilot.staff_roles (user_id, role) values ($1,$2)', [id, role]);
    if (native) await dbOwner.query('insert into public.staff_roles (user_id, role) values ($1,$2)', [id, role]);
    return credentials;
  }
  const ownerCredentials = await createStaff('owner');
  const editorCredentials = await createStaff('editor');
  if (process.argv.includes('--integrated')) payments = await (await import('./test-integrated-payments.mjs')).integratedPayments();
  if (controlsFile) {
    assert.ok(payments, 'Usa --controls junto con --integrated.');
    setGalleryControl(controlsFile, 'unblock-gallery');
    setGalleryControl(controlsFile, 'resume-purchases');
  }
  const startPanel = async (port) => {
    const env = { CLARISA_PILOT_GOTRUE_ORIGIN: authOrigin, CLARISA_LOCAL_GALLERY_CONTROLS_FILE: controlsFile, ...payments?.env };
    if (useStaging) {
      const { startStaging } = await import('./staging-server.mjs');
      staging = await startStaging({ ...env, PORT: port, CLARISA_STAGING_POSTGRES_URL: stagingUrl, CLARISA_STAGING_DATA_DIR: database.directory,
        CLARISA_STAGING_TLS_CERT: useHttps ? certPath : undefined, CLARISA_STAGING_TLS_KEY: useHttps ? keyPath : undefined },
      { record: (event) => monitoring.push(event), workerImages, nativePrefix });
      return staging.server;
    }
    const panel = (await createPanelServer({ databasePilot: database, env })).listen(port, '127.0.0.1');
    await once(panel, 'listening');
    return panel;
  };
  server = await startPanel(0);
  const panelPort = server.address().port;
  const origin = staging?.origin ?? `http://127.0.0.1:${server.address().port}`;
  payments?.receiveAt(origin, staging?.galleryWorker?.webhook);
  if (workerImages) {
    const direct = await fetch(`${origin}/api/stripe-webhook`, { method: 'POST', body: '{}' });
    assert.equal(direct.status, 403);
    assert.equal((await staging.galleryWorker.webhook({ body: '{}', headers: {} })).status, 400);
    const liveBody = '{"object":"event","livemode":true}';
    const time = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', payments.env.STRIPE_TEST_WEBHOOK_SECRET).update(`${time}.${liveBody}`).digest('hex');
    const liveEvent = await staging.galleryWorker.webhook({ body: liveBody, headers: { 'Stripe-Signature': `t=${time},v1=${signature}` } });
    assert.equal(liveEvent.status, 400);
    console.log('Worker: rechaza eventos sin firma, eventos en vivo y llamadas que saltan la entrada del webhook.');
  }
  let chromeTlsArgs;
  if (native) {
    const send = (body, signature) => fetch(`${origin}/api/stripe-webhook`, {
      method: 'POST', body, headers: { 'Stripe-Signature': signature }
    });
    assert.equal((await send('{}', '')).status, 400);
    const body = '{"object":"event","livemode":true}';
    const time = Math.floor(Date.now() / 1000);
    const digest = createHmac('sha256', payments.env.STRIPE_TEST_WEBHOOK_SECRET).update(`${time}.${body}`).digest('hex');
    assert.equal((await send(body, `t=${time},v1=${digest}`)).status, 400);
    console.log('Worker nativo: firma ausente y evento en vivo rechazados; RPC inaccesible a roles del navegador.');
  }
  if (useHttps) {
    const publicKey = new X509Certificate(await readFile(certPath)).publicKey.export({ type: 'spki', format: 'der' });
    const fingerprint = createHash('sha256').update(publicKey).digest('base64');
    chromeTlsArgs = [`--ignore-certificate-errors-spki-list=${fingerprint}`];
    const live = await fetch(`${origin}/health/live`);
    assert.equal(live.status, 200);
    assert.equal((await live.json()).status, 'alive');
    const ready = await fetch(`${origin}/health/ready`);
    assert.equal(ready.status, 200);
    assert.equal((await ready.json()).status, 'ready');
    console.log('HTTPS local verificado con certificado de prueba; monitoreo detecta Auth y PostgreSQL activos.');
  }
  browser = await chromium.launch({ headless: !process.argv.includes('--headed'), ...(chrome ? { executablePath: chrome } : {}),
    ...(chromeTlsArgs ? { args: chromeTlsArgs } : {}) });
  const fixture = await readFile(new URL('fixtures/final-1.jpg', import.meta.url));
  const owner = await browser.newContext();
  const editor = await browser.newContext();
  async function signIn(context, credentials, landing) {
    const page = await context.newPage();
    await page.goto(origin);
    await page.getByLabel('Correo').fill(credentials.email);
    await page.getByLabel('Contraseña').fill(credentials.password);
    const tokenResponse = page.waitForResponse((response) => response.url().includes('/auth/v1/token?grant_type=password'));
    await page.locator('#loginForm button[type=submit]').click();
    const response = await tokenResponse;
    assert.equal(response.status(), 200);
    await page.waitForURL(`**/${landing}`);
    const token = await page.evaluate(async () => {
      const { supabase } = await import('/js/pilot-supabase-auth.js');
      return (await supabase.auth.getSession()).data.session?.access_token;
    });
    assert.ok(token, 'No se guardo la sesion del personal.');
    return { page, token };
  }
  const ownerLogin = await signIn(owner, ownerCredentials, 'dashboard.html');
  const editorLogin = await signIn(editor, editorCredentials, 'editor-tasks.html');
  const api = (context, path, data, staff = false) => {
    const headers = { Origin: origin, ...(staff ? { 'X-Gallery-Staff': '1' } : {}) };
    return data === undefined ? context.request.get(`${origin}/api/${path}`, { headers }) :
      context.request.post(`${origin}/api/${path}`, { headers, data });
  };
  assert.equal((await api(editor, 'staff-session', { token: editorLogin.token, jobId: fixtureJob })).status(), 403);
  assert.equal((await api(editor, 'staff-session', { token: fixtureToken, jobId: fixtureJob })).status(), 403);
  assert.equal((await api(editor, `jobs/${fixtureJob}/create-gallery`, { included: 5 }, true)).status(), 401);
  assert.equal((await editor.request.get(`${origin}/api/staff-panel-data`, { headers: { Authorization: `Bearer ${editorLogin.token}` } })).status(), 200);
  const editorTables = await (await editor.request.get(`${origin}/api/staff-panel-data`, { headers: { Authorization: `Bearer ${editorLogin.token}` } })).json();
  assert.deepEqual(Object.keys(editorTables), ['staff_roles']);
  await editorLogin.page.goto(`${origin}/job-detail.html?id=${fixtureJob}`);
  await editorLogin.page.waitForURL('**/editor-tasks.html');
  assert.equal(await editorLogin.page.getByRole('button', { name: 'Galería privada' }).count(), 0);
  const secondOwner = await browser.newContext();
  assert.equal((await api(secondOwner, 'staff-panel-data')).status(), 403);

  const admits = [];
  for (const [id, title] of [[fixtureJob, 'Sesion familiar ficticia'], [secondJob, 'Retratos ficticios']]) {
    const task = ownerLogin.page;
    await task.goto(`${origin}/jobs.html`);
    await task.getByRole('row').filter({ hasText: title }).getByRole('link', { name: 'Abrir', exact: true }).click();
    await task.getByRole('button', { name: 'Galería privada', exact: true }).click();
    const gallery = task.frameLocator('iframe[title="Galería privada"]');
    await gallery.getByLabel('Fotos incluidas', { exact: true }).selectOption('3');
    await gallery.getByRole('button', { name: 'Crear galería' }).click();
    await gallery.getByLabel('Subir originales JPG').setInputFiles({ name: 'ficticia.jpg', mimeType: 'image/jpeg', buffer: fixture });
    await gallery.getByAltText('Prueba 1 con marca de agua').waitFor();
    await gallery.getByRole('button', { name: 'Generar acceso temporal' }).click();
    const output = gallery.locator('#issued-access');
    await output.waitFor();
    const [, username, temporary] = (await output.textContent()).match(/Usuario: (\S+)\nContraseña temporal: (\S+)/);
    admits.push({ id, title, username, temporary });
  }
  const clients = await Promise.all(admits.map(async ({ id, title, username, temporary }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${origin}/galeria-particular/?job=${id}`);
    await page.getByLabel('Usuario').fill(username);
    await page.getByLabel('Contraseña', { exact: true }).fill(temporary);
    await page.getByRole('button', { name: 'Entrar a mi galería' }).click();
    await page.getByLabel('Nueva contraseña', { exact: true }).fill('Ficticia-solo-para-Chrome-2026');
    await page.getByRole('button', { name: 'Guardar y ver galería' }).click();
    await page.getByRole('heading', { name: title }).waitFor();
    return { context, page, id };
  }));
  for (const [index, { context, page, id }] of clients.entries()) {
    const other = clients[1 - index].id;
    assert.equal((await api(context, `jobs/${id}/thumb/1`)).status(), 200);
    assert.equal((await api(context, `jobs/${other}`)).status(), 404);
    assert.equal((await api(context, `jobs/${other}/thumb/1`)).status(), 404);
    assert.equal((await api(context, `jobs/${id}/create-gallery`, { included: 5 })).status(), 403);
    await page.goto(`${origin}/galeria-particular/?job=${other}`);
    await page.getByText('Galeria no encontrada.', { exact: true }).waitFor();
  }
  if (native) {
    const replay = await browser.newContext();
    try {
      assert.equal((await api(replay, 'session', { username: admits[0].username, password: admits[0].temporary })).status(), 401);
    } finally { await replay.close(); }
  }
  if (payments) {
    if (useHttps) {
      assert.equal((await owner.cookies(origin)).find((cookie) => cookie.name === 'gallery_staff')?.secure, true);
      assert.equal((await clients[0].context.cookies(origin)).find((cookie) => cookie.name === 'gallery_demo')?.secure, true);
    }
    await payments.verify({ owner, token: ownerLogin.token, client: clients[0], clientUsername: admits[0].username,
      clientPassword: 'Ficticia-solo-para-Chrome-2026', api, dbDirectory: database.directory,
      control: native ? async (command) => {
        const toggle = { 'pause-purchases': ['purchases_paused', true], 'resume-purchases': ['purchases_paused', false],
          'block-gallery': ['gallery_blocked', true], 'unblock-gallery': ['gallery_blocked', false] }[command];
        assert.ok(toggle);
        await dbOwner.query(`update particulares_worker.controls set ${toggle[0]} = $1`, [toggle[1]]);
      } : controlsFile ? (command) => setGalleryControl(controlsFile, command) : null,
      nativeProofKey: native ? async () => {
        const { rows: [r] } = await dbOwner.query("select state->'photos'->>'1' as asset from particulares_worker.gallery where job_id = $1", [fixtureJob]);
        return `${nativePrefix}/${fixtureJob}/${r.asset}/thumb.jpg`;
      } : undefined,
      async restart() {
        await stopPanel();
        if (!useStaging) {
          await database.db.close();
          database = await openDatabasePilot(join(directory, 'business-db'));
        }
        server = await startPanel(panelPort);
        payments.receiveAt(origin, staging?.galleryWorker?.webhook);
      }
    });
  }
  if (native) {
    const job = `jobs/${fixtureJob}`;
    assert.equal((await api(clients[0].context, `${job}/zip`)).status(), 200);
    assert.equal((await api(owner, `${job}/revoke-access`, {}, true)).status(), 200);
    assert.equal((await api(clients[0].context, `${job}/zip`)).status(), 401);
    assert.equal((await api(clients[1].context, `jobs/${secondJob}/thumb/1`)).status(), 200);
    console.log('Supabase: contrasena temporal de un solo uso y revocacion efectiva sobre un enlace ZIP previo, sin afectar al otro cliente.');
  }
  await ownerLogin.page.locator('[data-logout]').click();
  await ownerLogin.page.waitForURL('**/index.html');
  assert.equal((await api(owner, `jobs/${secondJob}/create-gallery`, { included: 5 }, true)).status(), 401);
  if (useStaging) {
    const backup = join(directory, 'backup.dump');
    const connection = ['-h', directory, '-p', String(pgPort), '-U', 'postgres'];
    await pg('pg_dump', [...connection, '-d', 'clarisa_particulares_staging', '-Fc', '-f', backup]);
    await sql('create database clarisa_particulares_restore');
    await pg('pg_restore', [...connection, '-d', 'clarisa_particulares_restore', '--exit-on-error', backup]);
    const restored = await pg('psql', [...connection, '-d', 'clarisa_particulares_restore', '-At', '-v', 'ON_ERROR_STOP=1', '-c',
      native ? "select (o->>'status') || ':' || (o->>'quantity') from particulares_worker.gallery cross join jsonb_array_elements(state->'orders') o where o->>'status' = 'refunded'"
        : "select status || ':' || quantity from private_gallery_pilot.orders where status = 'refunded'"]);
    assert.equal(restored.stdout.trim(), 'refunded:5');
    console.log('Respaldo PostgreSQL restaurado en una base separada: pedido reembolsado de 5 fotos intacto.');
  }
  if (useHttps) {
    const invalid = workerImages ? await staging.galleryWorker.webhook({ body: '{}', headers: {} })
      : await fetch(`${origin}/api/stripe-webhook`, { method: 'POST', body: '{}' });
    assert.equal(invalid.status, 400);
    if (!native) {
      for (const type of ['checkout.session.completed', 'refund.created']) {
        assert.ok(monitoring.some((event) => event.event === 'stripe_webhook' && event.type === type && event.status === 200));
      }
      if (!workerImages) assert.ok(monitoring.some((event) => event.event === 'stripe_webhook' && event.type === 'unverified' && event.status === 400));
      assert.ok(monitoring.every((event) => Object.keys(event).sort().join(',') === 'at,event,status,type'));
    }
    const exit = once(auth, 'exit');
    auth.kill();
    await exit;
    assert.equal((await fetch(`${origin}/health/ready`)).status, 503);
    assert.equal((await fetch(`${origin}/health/live`)).status, 200);
    console.log(native ? 'Monitoreo de prueba: Auth caido marca 503 sin apagar el Worker.'
      : 'Monitoreo: avisos validos e invalidos registrados sin datos privados; Auth caido marca 503 sin apagar el servidor.');
  }
  console.log('OK: Supabase Auth local real; solo la administradora gestiona y los dos clientes solo ven su propia galeria.');
} finally {
  const cleanupErrors = [];
  const cleanup = async (task) => { try { await task(); } catch (error) { cleanupErrors.push(error); } };
  await cleanup(() => browser?.close());
  await cleanup(() => payments?.close());
  await cleanup(stopPanel);
  await cleanup(() => database?.db.close());
  await cleanup(async () => {
    if (auth && auth.exitCode === null && auth.signalCode === null) { const done = once(auth, 'exit'); auth.kill(); await done; }
  });
  await cleanup(() => started && pg('pg_ctl', ['-D', pgData, '-m', 'fast', '-w', 'stop']));
  await cleanup(async () => {
    if ((workerImages || native) && payments && database) {
      const prefix = nativePrefix || `galerias-particulares/${createHash('sha256').update(database.directory).digest('hex')}`;
      await run('aws', ['s3', 'rm', `s3://clarisa-fotos-test/${prefix}/`, '--recursive',
        '--endpoint-url', payments.env.CLARISA_TEST_R2_ENDPOINT, '--region', 'auto', '--only-show-errors'], { timeout: 30000 });
      console.log('Fotos ficticias eliminadas del bucket de pruebas.');
    }
  });
  await cleanup(() => rm(directory, { recursive: true, force: true }));
  if (cleanupErrors.length) throw new AggregateError(cleanupErrors, 'No se completo la limpieza del piloto.');
}
