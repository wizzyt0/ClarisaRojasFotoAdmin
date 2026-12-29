import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import worker from './integration-worker.mjs';

const jobId = '11111111-1111-1111-1111-111111111111';
const userId = '22222222-2222-2222-2222-222222222222';
const clientId = '33333333-3333-3333-3333-333333333333';
const dispatch = (path, options, env) => worker.fetch(new Request(`https://test.invalid${path}`, options), env);

test('staff route needs internal access, verified identity and a Particulares job', async () => {
  const route = `/staff/${jobId}`;
  const job = { id: jobId, client_id: clientId, job_type: 'PHOTO_SESSION', title: 'Ficticio' };
  let calls = 0, row = job;
  const env = {
    INTERNAL_TOKEN: 'internal-test',
    AUTH_USER: { fetch: async (_, options) => {
      calls++;
      return options.headers.Authorization === 'Bearer accepted.token'
        ? Response.json({ id: userId }) : new Response(null, { status: 401 });
    } },
    GALLERY_DATA: { fetch: async (url) => {
      assert.equal(new URL(url).pathname, `/staff/${userId}/${jobId}`);
      return Response.json(row);
    } }
  };
  assert.equal((await dispatch(route, { headers: { Authorization: 'Bearer accepted.token' } }, env)).status, 404);
  assert.equal(calls, 0);
  const internal = (token) => ({ headers: { 'X-Particulares-Internal': 'internal-test', Authorization: `Bearer ${token}` } });
  assert.equal((await dispatch(route, internal('rejected.token'), env)).status, 403);
  assert.deepEqual(await (await dispatch(route, internal('accepted.token'), env)).json(), job);
  row = { ...job, job_type: 'SCHOOL' };
  assert.equal((await dispatch(route, internal('accepted.token'), env)).status, 403);
});

test('webhook preserves signed bytes, rejects modified or stale events and propagates retry status', async () => {
  const secret = 'whsec_fixture';
  const body = '{ "object":"event", "livemode":false }\n';
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = (time, value) => `t=${time},v1=${createHmac('sha256', secret).update(`${time}.${value}`).digest('hex')}`;
  let forwarded = 0;
  const env = {
    STRIPE_WEBHOOK_SECRET: secret,
    STRIPE_EVENTS: { async fetch(url, init) {
      forwarded++;
      assert.equal(url, 'https://stripe-events.internal/test');
      assert.equal(new TextDecoder().decode(init.body), body);
      assert.equal(init.headers['Stripe-Signature'], signature(timestamp, body));
      return new Response(null, { status: 503 });
    } }
  };
  const post = (value, header) => dispatch('/api/stripe-webhook', { method: 'POST', body: value, headers: { 'Stripe-Signature': header } }, env);
  assert.equal((await post(body.trim(), signature(timestamp, body))).status, 400);
  assert.equal((await post(body, signature(timestamp - 301, body))).status, 400);
  assert.equal((await post('x'.repeat(512 * 1024 + 1), signature(timestamp, body))).status, 413);
  assert.equal(forwarded, 0);
  assert.equal((await post(body, signature(timestamp, body))).status, 503);
  assert.equal(forwarded, 1);
});
