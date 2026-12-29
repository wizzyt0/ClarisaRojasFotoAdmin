import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createPanelServer } from './panel-server.mjs';
import { fixtureJob, secondJob, schoolJob, fixtureToken } from './panel-fixtures.mjs';
import { panelAuthorization } from './panel-auth.mjs';
import { openDatabasePilot } from './database-pilot.mjs';

assert.throws(() => panelAuthorization('https://example.supabase.co', 'key'), /local/);
const databaseDirectory = process.argv.includes('--database') ? await mkdtemp(join(tmpdir(), 'clarisa-panel-database-')) : null;
const databasePilot = databaseDirectory ? await openDatabasePilot(databaseDirectory) : null;
const server = (await createPanelServer({ fixtures: true, databasePilot, env: {} })).listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
const jobPath = `jobs/${fixtureJob}`;
let browser;
try {
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const owner = await browser.newContext();
  const customer = await browser.newContext();
  const send = (context, path, data, staff = false) => context.request.post(`${origin}/api/${path}`, { data, headers: { Origin: origin, ...(staff ? { 'X-Gallery-Staff': '1' } : {}) } });
  const state = (context, path, staff = false) => context.request.get(`${origin}/api/${path}`, { headers: staff ? { 'X-Gallery-Staff': '1' } : {} });
  assert.equal((await send(owner, 'session', { actor: 'admin' })).status(), 401);
  assert.equal((await send(owner, 'staff-session', { token: 'fake', jobId: fixtureJob })).status(), 403);
  assert.equal((await send(owner, 'staff-session', { token: fixtureToken, jobId: schoolJob })).status(), 403);

  const task = await owner.newPage();
  task.setDefaultTimeout(7000);
  const errors = [];
  task.on('pageerror', (error) => errors.push(error.message));
  task.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await task.goto(`${origin}/jobs.html`);
  await task.getByRole('row').filter({ hasText: 'Sesion familiar ficticia' }).getByRole('link', { name: 'Abrir', exact: true }).click();
  await task.getByRole('button', { name: 'Galería privada', exact: true }).click().catch(async (error) => {
    throw new Error(`${errors.join('; ')}\n${await task.locator('body').innerText()}`, { cause: error });
  });
  const frame = task.frameLocator('iframe[title="Galería privada"]');
  await frame.getByLabel('Fotos incluidas', { exact: true }).selectOption('3').catch(async (error) => {
    throw new Error(`${errors.join('; ')}\n${await frame.locator('body').innerText()}`, { cause: error });
  });
  await frame.getByRole('button', { name: 'Crear galería', exact: true }).click();
  await frame.getByRole('button', { name: 'Generar acceso temporal', exact: true }).waitFor();
  await task.locator('[data-disclosure="deposits"] > summary').click();
  assert.match(await task.locator('#depositsList').innerText(), /250\.00/);
  const upload = async (kind, bytes) => owner.request.post(`${origin}/api/${jobPath}/upload/${kind}`, {
    data: bytes, headers: { Origin: origin, 'Content-Type': 'image/jpeg', 'X-Gallery-Staff': '1' }, timeout: 75000
  });
  const fixture = (number) => readFile(new URL(`fixtures/final-${number}.jpg`, import.meta.url));
  const first = await fixture(1);
  await frame.getByLabel('Subir originales JPG').setInputFiles({ name: 'foto-ficticia.jpg', mimeType: 'image/jpeg', buffer: first });
  await frame.getByAltText('Prueba 1 con marca de agua').waitFor({ timeout: 75000 });
  for (let i = 2; i <= 8; i++) assert.equal((await upload('original', await fixture(i))).status(), 200);
  await frame.getByRole('button', { name: 'Generar acceso temporal' }).click();
  const output = frame.locator('#issued-access');
  await output.waitFor();
  const [, username, password] = (await output.textContent()).match(/Usuario: (\S+)\nContraseña temporal: (\S+)/);
  assert.equal((await send(customer, 'session', { username, password })).status(), 200);
  assert.equal((await state(customer, jobPath)).status(), 403);
  assert.equal((await send(customer, 'password', { password: 'Una-clave-local-para-prueba' })).status(), 200);
  assert.equal((await state(customer, `jobs/${secondJob}`)).status(), 404);
  assert.equal((await state(customer, `${jobPath}/original/1`)).status(), 404);
  const thumbnail = await state(customer, `${jobPath}/thumb/1`);
  const preview = await state(customer, `${jobPath}/proof/1`);
  assert.equal(thumbnail.status(), 200);
  assert.equal(preview.status(), 200);
  assert.notDeepEqual(await preview.body(), first);
  assert.ok((await thumbnail.body()).length < (await preview.body()).length);

  await send(customer, `${jobPath}/selection`, { photos: [1, 2, 3], confirm: true });
  for (const quantity of [1, 5, 10, 20]) assert.equal((await send(customer, `${jobPath}/order`, { kind: 'extras', quantity })).status(), 200);
  const orders = (await (await state(owner, jobPath, true)).json()).orders;
  assert.equal((await send(customer, `${jobPath}/additional-selection`, { photos: [4] })).status(), 409);
  for (const order of orders.filter((item) => item.quantity !== 5)) await send(customer, `${jobPath}/cancel-extra`, { id: order.id });
  const paid = orders.find((item) => item.quantity === 5);
  for (let i = 0; i < 2; i++) assert.equal((await send(owner, `${jobPath}/simulate-confirmation`, { id: paid.id }, true)).status(), 200);
  assert.equal((await (await state(customer, jobPath)).json()).additionalRemaining, 5);
  assert.equal((await send(customer, `${jobPath}/additional-selection`, { photos: [3, 4] })).status(), 409);
  assert.equal((await send(customer, `${jobPath}/additional-selection`, { photos: [4, 5, 6, 7, 8] })).status(), 200);
  const selected = await (await state(owner, jobPath, true)).json();
  assert.deepEqual(selected.selection, [1, 2, 3]);
  assert.deepEqual(selected.additionalSelection, [4, 5, 6, 7, 8]);
  assert.equal((await send(owner, `${jobPath}/deliver`, {}, true)).status(), 409);
  for (let i = 1; i <= 8; i++) assert.equal((await upload(`edited/${i}`, await fixture(i))).status(), 200);
  assert.equal((await send(owner, `${jobPath}/deliver`, {}, true)).status(), 200);
  assert.equal((await state(customer, `${jobPath}/proof/1`)).status(), 404);
  assert.equal((await state(customer, `${jobPath}/thumb/1`)).status(), 404);
  assert.equal((await send(customer, `${jobPath}/order`, { kind: 'extras', quantity: 1 })).status(), 409);
  const zip = await state(customer, `${jobPath}/zip`);
  assert.equal(zip.status(), 200);
  assert.ok((await zip.body()).includes('final-8.jpg'));
  assert.equal((await send(owner, `${jobPath}/revoke-access`, {}, true)).status(), 200);
  assert.equal((await state(customer, `${jobPath}/final/8`)).status(), 401);
  if (databasePilot) {
    const { rows: [stored] } = await databasePilot.db.query(`select g.state, o.status, o.quantity, j.client_id
      from private_gallery_pilot.galleries g join private_gallery_pilot.orders o on o.job_id = g.job_id
      join public.jobs j on j.id = g.job_id where g.job_id = $1 and o.status = 'confirmed'`, [fixtureJob]);
    assert.equal(stored.quantity, 5);
    assert.deepEqual(stored.state.selection, [1, 2, 3]);
    assert.deepEqual(stored.state.additionalSelection, [4, 5, 6, 7, 8]);
    assert.equal(stored.state.delivered, true);
    assert.equal((await databasePilot.db.query('select * from private_gallery_pilot.access where client_id = $1', [stored.client_id])).rows.length, 0);
    assert.equal((await databasePilot.db.query('select amount from public.deposits where job_id = $1', [fixtureJob])).rows[0].amount, '250.00');
  }
  console.log('OK: panel de Trabajos, abono existente, JPG privados, acceso revocable, 3 + 5 fotos, ZIP y cierre tras entrega.');
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  if (databasePilot) await databasePilot.db.close();
  if (databaseDirectory) await rm(databaseDirectory, { recursive: true, force: true });
}
