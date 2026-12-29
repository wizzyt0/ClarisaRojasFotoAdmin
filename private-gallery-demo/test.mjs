import assert from 'node:assert/strict';
import { once } from 'node:events';
import { makeDemoServer } from './server.mjs';

const server = makeDemoServer();
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
const request = (path, cookie, body) => fetch(origin + path, {
  method: body === undefined ? 'GET' : 'POST',
  headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { Origin: origin, 'Content-Type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body)
});
async function login(actor) {
  const response = await request('/api/session', null, { actor });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}
const base = '/api/jobs/familiar';
const longPassword = 'Contrasena-local-para-prueba!';
async function customer(admin, job) {
  const issued = await request(`${job}/issue-access`, admin, {});
  assert.equal(issued.status, 200);
  const { username, password } = await issued.json();
  assert.match(username, /^CR-[0-9A-F]+$/);
  const auth = await request('/api/session', null, { username, password });
  assert.equal(auth.status, 200);
  assert.equal((await auth.json()).temporary, true);
  const temporary = auth.headers.get('set-cookie').split(';')[0];
  assert.equal((await request(job, temporary)).status, 403);
  assert.equal((await request('/api/session', null, { username, password })).status, 401);
  assert.equal((await request('/api/password', temporary, { password })).status, 400);
  const changed = await request('/api/password', temporary, { password: longPassword });
  assert.equal(changed.status, 200);
  assert.equal((await request(job, temporary)).status, 401);
  return changed.headers.get('set-cookie').split(';')[0];
}

try {
  const admin = await login('admin');
  assert.equal((await request(base, admin)).status, 200);
  assert.equal((await request(`${base}/issue-access`, admin, {})).status, 409);
  assert.equal((await request(`${base}/create-gallery`, admin, { included: 0 })).status, 400);
  assert.equal((await request(`${base}/create-gallery`, admin, { included: 2 })).status, 200);
  assert.equal((await request('/api/jobs/retratos/create-gallery', admin, { included: 5 })).status, 200);
  assert.equal((await request('/api/session', null, { actor: 'cliente-a' })).status, 401);
  const a = await customer(admin, base);
  const b = await customer(admin, '/api/jobs/retratos');
  assert.equal((await request(`${base}/create-gallery`, admin, { included: 5 })).status, 200);
  assert.equal((await (await request(base, a)).json()).limit, 5);
  assert.equal((await request(`${base}/create-gallery`, admin, { included: 2 })).status, 200);
  assert.equal((await request(`${base}/create-gallery`, a, { included: 5 })).status, 403);
  const otherGallery = await (await request('/api/jobs/retratos', b)).json();
  assert.equal(otherGallery.included, 5);
  assert.equal(otherGallery.limit, 5);
  assert.equal((await request('/api/jobs/retratos/selection', b, { photos: [1, 2, 3, 4, 5, 6], confirm: true })).status, 409);
  assert.equal((await request('/api/jobs/retratos/selection', b, { photos: [1, 2, 3, 4, 5], confirm: true })).status, 200);
  assert.equal((await request('/api/jobs/retratos/create-gallery', admin, { included: 4 })).status, 409);
  assert.equal((await request('/api/jobs/retratos/reopen', admin, {})).status, 200);
  assert.equal((await request('/api/jobs/retratos/create-gallery', admin, { included: 4 })).status, 200);
  const reopened = await (await request('/api/jobs/retratos', b)).json();
  assert.equal(reopened.limit, 4);
  assert.deepEqual(reopened.selection, [1, 2, 3, 4, 5]);
  assert.equal((await request(`${base}/proof/1`)).status, 401);
  assert.equal((await request(base, b)).status, 404);
  assert.equal((await request(`${base}/proof/1`, b)).status, 404);
  assert.equal((await request('/api/jobs/retratos', a)).status, 404);
  assert.equal((await request('/api/jobs/retratos', b)).status, 200);
  assert.equal((await request(`${base}/issue-access`, a, {})).status, 403);
  assert.equal((await request(`${base}/final/1`, a)).status, 404);
  assert.equal((await request(`${base}/zip`, a)).status, 404);
  const proof = await request(`${base}/proof/1`, a);
  assert.equal(proof.status, 200);
  assert.equal(proof.headers.get('cache-control'), 'private, no-store');
  const proofBytes = Buffer.from(await proof.arrayBuffer());
  assert.equal((await request('/fixtures/final-1.jpg', a)).status, 404);
  assert.equal((await request(`${base}/cash`, a, {})).status, 403);
  assert.equal((await request(`${base}/cash`, admin, {})).status, 200);
  assert.equal((await request(`${base}/order`, a, { kind: 'base' })).status, 409);
  assert.equal((await request(`${base}/order`, a, { kind: 'extras', quantity: 3 })).status, 400);
  assert.equal((await request(`${base}/selection`, a, { photos: [1, 2], confirm: false })).status, 200);
  assert.equal((await request(`${base}/order`, a, { kind: 'extras', quantity: 10 })).status, 200);
  const mistaken = (await (await request(base, a)).json()).orders[0].id;
  assert.equal((await request(`${base}/cancel-extra`, b, { id: mistaken })).status, 404);
  assert.equal((await request(`${base}/cancel-extra`, a, { id: mistaken })).status, 200);
  assert.equal((await request(`${base}/cancel-extra`, a, { id: mistaken })).status, 200);
  assert.equal((await request(`${base}/simulate-confirmation`, admin, { id: mistaken })).status, 409);
  const canceled = await (await request(base, a)).json();
  assert.equal(canceled.limit, 2);
  assert.deepEqual(canceled.selection, [1, 2]);
  assert.equal(canceled.orders.length, 0);
  assert.equal((await request(`${base}/selection`, a, { photos: [], confirm: false })).status, 200);
  assert.deepEqual((await (await request(base, a)).json()).selection, []);
  assert.equal((await request(`${base}/order`, a, { kind: 'extras', quantity: 5 })).status, 200);
  const pending = await (await request(base, a)).json();
  assert.equal(pending.limit, 2);
  const orderId = pending.orders.find((order) => order.status === 'pending').id;
  assert.equal((await request(`${base}/selection`, a, { photos: [1, 2, 3], confirm: true })).status, 409);
  assert.equal((await request(`${base}/simulate-confirmation`, a, { id: orderId })).status, 403);
  assert.equal((await request(`${base}/simulate-confirmation`, admin, { id: orderId })).status, 200);
  assert.equal((await request(`${base}/simulate-confirmation`, admin, { id: orderId })).status, 200);
  assert.equal((await (await request(base, a)).json()).limit, 7);
  assert.equal((await request(`${base}/cancel-extra`, admin, { id: orderId })).status, 409);
  assert.equal((await request(`${base}/selection`, a, { photos: [1, 2, 2, 3], confirm: true })).status, 200);
  assert.equal((await request(`${base}/selection`, a, { photos: [4], confirm: true })).status, 409);
  assert.equal((await request(`${base}/deliver`, admin, {})).status, 200);
  assert.equal((await request(`${base}/create-gallery`, admin, { included: 4 })).status, 409);
  assert.equal((await request(`${base}/proof/1`, a)).status, 404);
  assert.equal((await request(`${base}/proof/1`, admin)).status, 200);
  assert.deepEqual((await (await request(base, a)).json()).finals, [1, 2, 3]);
  const final = await request(`${base}/final/1?download=1`, a);
  assert.equal(final.status, 200);
  assert.match(final.headers.get('content-disposition'), /attachment/);
  assert.notDeepEqual(Buffer.from(await final.arrayBuffer()), proofBytes);
  assert.equal((await request(`${base}/final/4`, a)).status, 404);
  assert.equal((await request(`${base}/final/1`, b)).status, 404);
  assert.equal((await request(`${base}/zip`, b)).status, 404);
  const zip = await request(`${base}/zip`, a);
  assert.equal(zip.status, 200);
  const archive = Buffer.from(await zip.arrayBuffer());
  assert.equal(archive.subarray(0, 2).toString(), 'PK');
  assert.ok(archive.includes('final-1.jpg') && archive.includes('final-2.jpg') && archive.includes('final-3.jpg'));
  assert.ok(!archive.includes('final-4.jpg'));
  const other = '/api/jobs/retratos';
  assert.equal((await request(`${other}/order`, b, { kind: 'base' })).status, 200);
  const baseOrder = (await (await request(other, b)).json()).orders[0].id;
  assert.equal((await request(`${other}/simulate-confirmation`, admin, { id: baseOrder })).status, 200);
  assert.equal((await (await request(other, b)).json()).basePayment, 'online');
  const rotated = await customer(admin, other);
  assert.equal((await request(other, b)).status, 401);
  assert.equal((await request(other, rotated)).status, 200);
  console.log('OK: credenciales temporales de un solo uso, rotacion, acceso por cliente, pago pendiente e idempotente, retiro de pruebas y entrega ZIP.');
} finally {
  server.close();
}
