import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from './gallery-worker.mjs';
import production, { postgresRpc } from './gallery-production.mjs';

test('production fails closed without its dedicated database binding', async () => {
  const response = await production.fetch(new Request('https://gallery.example/api/session'), {
    SUPABASE_URL: 'https://project-test.supabase.co', SUPABASE_PUBLIC_KEY: 'sb_publishable_fixture',
    SUPABASE_SERVICE_ROLE_KEY: 'not-a-fallback', PANEL_ORIGIN: 'https://admin.example', MEDIA_PREFIX: 'particulares'
  });
  assert.equal(response.status, 503);
});

test('production database adapter parameterizes calls and closes the connection on errors', async () => {
  let closed = 0;
  const action = 'example';
  const args = { username: "O'Hara" };
  const rpc = postgresRpc(() => ({
    async connect() {},
    async query(query) {
      assert.equal(query.text, 'select public.particulares_worker_rpc($1::text, $2::jsonb) as result');
      assert.deepEqual(query.values, [action, JSON.stringify(args)]);
      throw new Error('Database unavailable');
    },
    async end() { closed++; }
  }));
  await assert.rejects(rpc.fetch('https://unused.invalid', { body: JSON.stringify({ action, args }) }), /Database unavailable/);
  assert.equal(closed, 1);
});

test('hosted Supabase transport keeps the secret on server calls and uses the user token only for Auth', async (t) => {
  const requests = [];
  const user = '20000000-0000-4000-8000-000000000001';
  const job = '30000000-0000-4000-8000-000000000001';
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    assert.equal(target.origin, 'https://project-test.supabase.co');
    assert.equal(options.redirect, 'error');
    const headers = new Headers(options.headers);
    if (target.pathname === '/auth/v1/user') {
      assert.equal(headers.get('apikey'), 'sb_publishable_fixture');
      assert.equal(headers.get('Authorization'), 'Bearer owner.supabase.fixture');
      requests.push('auth');
      return Response.json({ id: user });
    }
    assert.equal(target.pathname, '/rest/v1/rpc/particulares_worker_rpc');
    assert.equal(headers.get('apikey'), 'sb_secret_fixture');
    assert.equal(headers.has('Authorization'), false);
    const { action, args } = JSON.parse(options.body);
    requests.push(action);
    if (action === 'controls') return Response.json({ galleryBlocked: false, purchasesPaused: false });
    assert.equal(action, 'staff');
    assert.equal(args.actor, user);
    assert.equal(args.job, job);
    assert.match(args.nextToken, /^[a-f0-9]{64}$/);
    return Response.json(true);
  });
  const response = await worker.fetch(new Request('https://gallery.example/api/staff-session', {
    method: 'POST', headers: { Origin: 'https://gallery.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'owner.supabase.fixture', jobId: job })
  }), { SUPABASE_URL: 'https://project-test.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_fixture',
    SUPABASE_PUBLIC_KEY: 'sb_publishable_fixture' }, {});
  assert.deepEqual(requests, ['controls', 'auth', 'staff']);
  assert.deepEqual(await response.json(), { actor: 'admin' });
  assert.match(response.headers.get('Set-Cookie'), /^gallery_staff=[a-f0-9]{64}; Path=\/; HttpOnly; Secure; SameSite=Strict;/);
});
