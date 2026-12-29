import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCustomerAccess } from './customer-access.mjs';
import { createStripeTest } from './stripe-test.mjs';
import { makeDemoServer } from './server.mjs';
import { setGalleryControl } from './gallery-controls.mjs';

let time = Date.now();
const access = createCustomerAccess(() => time);
const expired = access.issue('cliente-test');
time += 24 * 60 * 60 * 1000;
assert.equal(access.login(expired.username, expired.password), null);

assert.throws(() => createStripeTest({ secret: 'sk_live_example', publishableKey: 'pk_test_example' }), /modo de prueba/);
const byId = new Map();
const refundById = new Map();
const prices = [5000, 9000, 16000, 1500];
const stripe = createStripeTest({ secret: 'sk_test_fixture', publishableKey: 'pk_test_fixture', fetchStripe: async (url, init) => {
  assert.equal(new URL(url).origin, 'https://api.stripe.com');
  assert.equal(init.headers.Authorization, 'Bearer sk_test_fixture');
  if (new URL(url).pathname.startsWith('/v1/refunds/')) return Response.json(refundById.get(new URL(url).pathname.split('/').pop()));
  if (url.endsWith('/expire')) {
    assert.equal(init.method, 'POST');
    const session = byId.get(url.split('/').at(-2));
    if (session.status !== 'open') return Response.json({}, { status: 400 });
    session.status = 'expired';
    return Response.json(session);
  }
  if (init.method === 'POST') {
    const orderId = init.body.get('client_reference_id');
    assert.equal(init.body.get('payment_intent_data[metadata][gallery_order_id]'), orderId);
    assert.equal(init.headers['Idempotency-Key'], orderId);
    assert.equal(init.body.get('ui_mode'), 'embedded_page');
    assert.equal(init.body.get('allowed_payment_method_types[0]'), 'card');
    assert.equal(init.body.has('payment_method_types[0]'), false);
    assert.equal(init.body.get('line_items[0][price_data][currency]'), 'mxn');
    const amount = Number(init.body.get('line_items[0][price_data][unit_amount]'));
    assert.ok(prices.includes(amount));
    const session = { id: `cs_test_fixture${byId.size + 1}`, livemode: false, client_reference_id: orderId, client_secret: 'fake-client-secret',
      mode: 'payment', status: 'open', payment_status: 'unpaid', currency: 'mxn', amount_total: amount };
    byId.set(session.id, session);
    return Response.json(session);
  }
  return Response.json(byId.get(url.split('/').pop()));
} });

const stripeWebhookSecret = 'whsec_fixture';
const directory = await mkdtemp(join(tmpdir(), 'clarisa-test-restart-'));
const stateFile = join(directory, 'gallery.json');
const controlsFile = join(directory, 'controls.json');
async function start() {
  const server = makeDemoServer({ stripe, stripeWebhookSecret, stateFile, controlsFile }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}
function stop(server) {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(resolve));
}
let server = await start();
const origin = () => `http://127.0.0.1:${server.address().port}`;
const request = (path, body, cookie) => fetch(origin() + path, { method: body ? 'POST' : 'GET', headers: { Origin: origin(), 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) }, body: body && JSON.stringify(body) });
const token = (response) => response.headers.get('set-cookie').split(';')[0];
const base = '/api/jobs/familiar';
function webhook(session, { age = 0, invalid = false, live = false, type = 'checkout.session.completed' } = {}) {
  const body = JSON.stringify({ object: 'event', type, livemode: live,
    data: { object: { ...session, object: 'checkout.session' } } });
  const timestamp = Math.floor(Date.now() / 1000) - age;
  const signature = invalid ? '0'.repeat(64) : createHmac('sha256', stripeWebhookSecret).update(`${timestamp}.${body}`).digest('hex');
  return fetch(`${origin()}/api/stripe-webhook`, { method: 'POST', headers: { 'Stripe-Signature': `t=${timestamp},v1=${signature}` }, body });
}
try {
  assert.equal((await request('/', null)).status, 503);
  setGalleryControl(controlsFile, 'unblock-gallery');
  setGalleryControl(controlsFile, 'resume-purchases');
  let admin = token(await request('/api/session', { actor: 'admin' }));
  assert.equal((await request(`${base}/create-gallery`, { included: 3 }, admin)).status, 200);
  const { username, password } = await (await request(`${base}/issue-access`, {}, admin)).json();
  const temporary = token(await request('/api/session', { username, password }));
  let client = token(await request('/api/password', { password: 'Password-nuevo-solo-demo' }, temporary));
  assert.equal((await request(`${base}/selection`, { photos: [1, 2, 3], confirm: true }, client)).status, 200);
  let limit = 3;
  for (const quantity of [5, 10, 20, 1]) {
    const purchase = await request(`${base}/stripe-checkout`, { quantity }, client);
    assert.equal(purchase.status, 200);
    const { orderId } = await purchase.json();
    assert.equal((await request(`${base}/simulate-confirmation`, { id: orderId }, admin)).status, 409);
    const poll = () => request(`${base}/stripe-status`, { id: orderId }, client).then((res) => res.json());
    assert.equal((await poll()).confirmed, false);
    assert.equal((await (await request(base, null, client)).json()).limit, limit);
    if (quantity === 5) {
      const state = await (await request(base, null, admin)).json();
      assert.equal(state.orders[0].status, 'pending');
      assert.equal(state.additionalRemaining, 0);
      assert.equal((await request(`${base}/additional-selection`, { photos: [4] }, client)).status, 409);
      setGalleryControl(controlsFile, 'pause-purchases');
      assert.equal((await request(`${base}/stripe-checkout`, { quantity: 10 }, client)).status, 503);
      assert.equal((await request(`${base}/order`, { kind: 'extras', quantity: 10 }, client)).status, 503);
      assert.equal((await request(`${base}/proof/1`, null, client)).status, 200);
      assert.equal((await (await request(base, null, client)).json()).purchasesPaused, true);
    }
    const session = [...byId.values()].find((item) => item.client_reference_id === orderId);
    const amount = session.amount_total;
    Object.assign(session, { status: 'complete', payment_status: 'paid', amount_total: amount - 1 });
    if (quantity === 5) assert.equal((await webhook(session)).status, 503);
    assert.equal((await poll()).confirmed, false);
    session.amount_total = amount;
    if (quantity === 5) {
      assert.equal((await webhook(session, { invalid: true })).status, 400);
      assert.equal((await webhook(session, { age: 301 })).status, 400);
      assert.equal((await webhook(session, { live: true })).status, 400);
      assert.equal((await (await request(base, null, client)).json()).limit, limit);
      setGalleryControl(controlsFile, 'block-gallery');
      assert.equal((await request(`${base}/proof/1`, null, client)).status, 503);
      assert.equal((await request(base, null, admin)).status, 503);
      assert.deepEqual((await Promise.all([webhook(session), webhook(session)])).map((res) => res.status), [200, 200]);
      setGalleryControl(controlsFile, 'unblock-gallery');
      assert.equal((await (await request(base, null, client)).json()).purchasesPaused, true);
      setGalleryControl(controlsFile, 'resume-purchases');
      assert.equal((await (await request(base, null, client)).json()).limit, limit + 5);
    }
    assert.equal((await poll()).confirmed, true);
    assert.equal((await poll()).confirmed, true);
    assert.equal((await request(`${base}/cancel-extra`, { id: orderId }, client)).status, 409);
    limit += quantity;
    const updated = await (await request(base, null, client)).json();
    assert.equal(updated.limit, limit);
    assert.deepEqual(updated.selection, [1, 2, 3]);
    if (quantity === 5) {
      assert.equal(updated.additionalRemaining, 5);
      assert.equal((await request(`${base}/additional-selection`, { photos: [4, 5, 6, 7, 8, 9] }, client)).status, 409);
      assert.equal((await request(`${base}/additional-selection`, { photos: [3, 4] }, client)).status, 409);
      assert.equal((await request(`${base}/additional-selection`, { photos: [4, 4] }, client)).status, 409);
      assert.equal((await request(`${base}/additional-selection`, { photos: [4, 5, 6, 7, 8] }, client)).status, 200);
      assert.equal((await request(`${base}/additional-selection`, { photos: [4] }, client)).status, 409);
      const adminView = await (await request(base, null, admin)).json();
      assert.deepEqual(adminView.selection, [1, 2, 3]);
      assert.deepEqual(adminView.additionalSelection, [4, 5, 6, 7, 8]);
      assert.equal(adminView.additionalRemaining, 0);
    }
  }
  assert.deepEqual([...byId.values()].map((session) => session.amount_total), prices);
  const mistaken = await (await request(`${base}/stripe-checkout`, { quantity: 10 }, client)).json();
  const session = [...byId.values()].find((item) => item.client_reference_id === mistaken.orderId);
  assert.equal((await request(`${base}/cancel-extra`, { id: mistaken.orderId }, client)).status, 200);
  assert.equal(session.status, 'expired');
  const result = await (await request(base, null, client)).json();
  assert.ok(!result.orders.some((order) => order.id === mistaken.orderId));
  assert.equal(result.limit, limit);
  await stop(server);
  server = await start();
  assert.equal((await request(base, null, client)).status, 401);
  const firstPayment = byId.values().next().value;
  assert.equal((await webhook(firstPayment)).status, 200);
  assert.equal((await webhook(firstPayment)).status, 200);
  admin = token(await request('/api/session', { actor: 'admin' }));
  client = token(await request('/api/session', { username, password: 'Password-nuevo-solo-demo' }));
  const recovered = await (await request(base, null, client)).json();
  assert.equal(recovered.limit, limit);
  assert.equal(recovered.orders.find((order) => order.id === firstPayment.client_reference_id).status, 'confirmed');
  assert.deepEqual(recovered.selection, [1, 2, 3]);
  assert.deepEqual(recovered.additionalSelection, [4, 5, 6, 7, 8]);
  assert.equal((await request(`${base}/deliver`, {}, admin)).status, 200);
  const delivered = await (await request(base, null, client)).json();
  assert.deepEqual(delivered.finals, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(delivered.proofs, []);
  assert.equal((await request(`${base}/stripe-checkout`, { quantity: 5 }, client)).status, 409);
  assert.equal((await request(`${base}/final/4?download=1`, null, client)).status, 200);
  setGalleryControl(controlsFile, 'block-gallery');
  assert.equal((await request(`${base}/final/4?download=1`, null, client)).status, 503);
  assert.equal((await request(`${base}/zip`, null, client)).status, 503);
  firstPayment.payment_intent = 'pi_delivered';
  const deliveredRefund = { id: 're_delivered', object: 'refund', amount: 5000, currency: 'mxn', status: 'succeeded',
    payment_intent: { id: 'pi_delivered', livemode: false, metadata: { gallery_order_id: firstPayment.client_reference_id } } };
  refundById.set(deliveredRefund.id, deliveredRefund);
  assert.equal((await webhook(deliveredRefund, { type: 'refund.created' })).status, 200);
  assert.equal((await webhook(deliveredRefund, { type: 'refund.updated' })).status, 200);
  setGalleryControl(controlsFile, 'unblock-gallery');
  assert.equal((await webhook(firstPayment)).status, 200);
  const adjustedDelivery = await (await request(base, null, client)).json();
  assert.equal(adjustedDelivery.delivered, true);
  assert.deepEqual(adjustedDelivery.selection, [1, 2, 3]);
  assert.deepEqual(adjustedDelivery.finals, [1, 2, 3]);
  assert.equal((await request(`${base}/final/4?download=1`, null, client)).status, 404);
  assert.equal((await request(`${base}/final/1?download=1`, null, client)).status, 200);
  const zip = await request(`${base}/zip`, null, client);
  assert.equal(zip.status, 200);
  const archive = Buffer.from(await zip.arrayBuffer());
  assert.ok([1, 2, 3].every((n) => archive.includes(`final-${n}.jpg`)));
  assert.ok([4, 5, 6, 7, 8].every((n) => !archive.includes(`final-${n}.jpg`)));
  const refundJob = '/api/jobs/retratos';
  assert.equal((await request(`${refundJob}/create-gallery`, { included: 3 }, admin)).status, 200);
  const other = await (await request(`${refundJob}/issue-access`, {}, admin)).json();
  const otherTemporary = token(await request('/api/session', other));
  const otherClient = token(await request('/api/password', { password: 'Otra-clave-solo-demo' }, otherTemporary));
  assert.equal((await request(`${refundJob}/selection`, { photos: [1, 2, 3], confirm: true }, otherClient)).status, 200);
  const { orderId: refundOrder } = await (await request(`${refundJob}/stripe-checkout`, { quantity: 5 }, otherClient)).json();
  const refundSession = [...byId.values()].find((item) => item.client_reference_id === refundOrder);
  Object.assign(refundSession, { payment_intent: 'pi_fixture', status: 'complete', payment_status: 'paid' });
  assert.equal((await webhook(refundSession)).status, 200);
  assert.equal((await (await request(refundJob, null, otherClient)).json()).additionalRemaining, 5);
  const refund = { id: 're_fixture', object: 'refund', amount: 5000, currency: 'mxn', status: 'pending',
    payment_intent: { id: 'pi_fixture', livemode: false, metadata: { gallery_order_id: refundOrder } } };
  refundById.set(refund.id, refund);
  assert.equal((await webhook(refund, { type: 'refund.created' })).status, 200);
  assert.equal((await (await request(refundJob, null, otherClient)).json()).additionalRemaining, 5);
  refund.status = 'succeeded';
  refund.amount = 2500;
  assert.equal((await webhook(refund, { type: 'refund.updated' })).status, 200);
  assert.equal((await (await request(refundJob, null, otherClient)).json()).additionalRemaining, 5);
  const { orderId: retainedOrder } = await (await request(`${refundJob}/stripe-checkout`, { quantity: 1 }, otherClient)).json();
  const retainedPayment = [...byId.values()].find((item) => item.client_reference_id === retainedOrder);
  Object.assign(retainedPayment, { payment_intent: 'pi_retained', status: 'complete', payment_status: 'paid' });
  assert.equal((await webhook(retainedPayment)).status, 200);
  assert.equal((await request(`${refundJob}/additional-selection`, { photos: [4, 5, 6, 7, 8, 9] }, otherClient)).status, 200);
  refund.amount = 5000;
  assert.deepEqual((await Promise.all([webhook(refund, { type: 'refund.updated' }), webhook(refund, { type: 'refund.updated' })])).map((res) => res.status), [200, 200]);
  assert.equal((await webhook(refundSession)).status, 200);
  const refunded = await (await request(refundJob, null, otherClient)).json();
  assert.equal(refunded.limit, 4);
  assert.equal(refunded.additionalRemaining, 0);
  assert.equal(refunded.orders[0].status, 'refunded');
  assert.deepEqual(refunded.selection, [1, 2, 3]);
  assert.deepEqual(refunded.additionalSelection, [9]);
  assert.equal((await request(`${refundJob}/additional-selection`, { photos: [4] }, otherClient)).status, 409);
  console.log('OK: Stripe simulado, webhook firmado, 3 originales + 5 nuevas, pagos pendientes y duplicados, cierre de compras tras la entrega.');
} finally {
  await stop(server);
  await rm(directory, { recursive: true, force: true });
}
