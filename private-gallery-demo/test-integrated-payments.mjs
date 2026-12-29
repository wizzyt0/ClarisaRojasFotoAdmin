import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fixtureJob, secondJob } from './panel-fixtures.mjs';

const job = `jobs/${fixtureJob}`;
const original = [1, 2, 3];
const extras = [4, 5, 6, 7, 8];
const allPhotos = [...original, ...extras];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, message) {
  for (let i = 0; i < 60; i += 1) {
    const result = await check();
    if (result) return result;
    await pause(650);
  }
  throw new Error(message);
}

export async function integratedPayments() {
  const e = process.env;
  assert.match(e.STRIPE_TEST_SECRET_KEY ?? '', /^(sk|rk)_test_[A-Za-z0-9]+$/);
  assert.match(e.STRIPE_TEST_PUBLISHABLE_KEY ?? '', /^pk_test_[A-Za-z0-9]+$/);
  assert.equal(e.CLARISA_TEST_R2_BUCKET, 'clarisa-fotos-test');
  assert.match(e.CLARISA_TEST_R2_ENDPOINT ?? '', /^https:\/\/[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/);
  assert.equal(e.AWS_PROFILE, 'clarisa-r2-test');
  assert.ok(!e.AWS_ACCESS_KEY_ID && !e.AWS_SECRET_ACCESS_KEY && !e.AWS_SESSION_TOKEN);
  let origin, workerDelivery;
  const notices = [];
  const relay = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const event = JSON.parse(body);
      const notice = { type: event.type, id: event.data?.object?.id, body,
        headers: { 'Content-Type': 'application/json', 'Stripe-Signature': req.headers['stripe-signature'] } };
      if (!origin) return res.writeHead(503).end();
      const response = await deliver(notice);
      notices.push({ ...notice, status: response.status });
      res.writeHead(response.status).end();
    } catch { res.writeHead(502).end(); }
  }).listen(0, '127.0.0.1');
  await once(relay, 'listening');
  const deliver = (notice) => workerDelivery ? workerDelivery(notice) : fetch(`${origin}/api/stripe-webhook`, {
    method: 'POST', headers: notice.headers, body: notice.body, signal: AbortSignal.timeout(15000)
  });
  const listener = spawn('stripe', ['listen', '--skip-update', '--color', 'off', '--events-from', '@self', '--events',
    'checkout.session.completed,refund.created,refund.updated', '--forward-to', `http://127.0.0.1:${relay.address().port}/stripe`],
  { env: { ...e, STRIPE_API_KEY: e.STRIPE_TEST_SECRET_KEY }, stdio: ['ignore', 'pipe', 'pipe'] });
  const close = async () => {
    if (listener.pid && listener.exitCode === null && listener.signalCode === null) {
      const exited = once(listener, 'exit');
      listener.kill();
      await exited;
    }
    relay.closeAllConnections();
    await new Promise((resolve) => relay.close(resolve));
  };
  try {
    const secret = await new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error('Stripe CLI no inicio')), 25000);
      const observe = (chunk) => {
        output = (output + chunk).slice(-8000);
        const match = output.match(/whsec_[A-Za-z0-9]+/);
        if (match && output.includes('Ready')) { clearTimeout(timer); resolve(match[0]); }
      };
      listener.stdout.on('data', observe);
      listener.stderr.on('data', observe);
      listener.once('error', (error) => { clearTimeout(timer); reject(error); });
      listener.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Stripe CLI termino: ${code}`)); });
    });
    return {
      env: { STRIPE_TEST_WEBHOOK_SECRET: secret, STRIPE_TEST_SECRET_KEY: e.STRIPE_TEST_SECRET_KEY,
        STRIPE_TEST_PUBLISHABLE_KEY: e.STRIPE_TEST_PUBLISHABLE_KEY, CLARISA_TEST_R2_ENDPOINT: e.CLARISA_TEST_R2_ENDPOINT,
        CLARISA_TEST_R2_BUCKET: e.CLARISA_TEST_R2_BUCKET },
      receiveAt: (url, worker) => { origin = url; workerDelivery = worker; },
      close,
      async verify({ owner, token, client, clientUsername, clientPassword, api, restart, dbDirectory, control, nativeProofKey }) {
        const staff = async () => assert.equal((await api(owner, 'staff-session', { token, jobId: fixtureJob })).status(), 200);
        const state = async () => (await api(owner, job, undefined, true)).json();
        const upload = async (kind, n) => {
          const data = await readFile(new URL(`fixtures/final-${n}.jpg`, import.meta.url));
          const response = await owner.request.post(`${origin}/api/${job}/upload/${kind}`, { data, timeout: 75000,
            headers: { Origin: origin, 'X-Gallery-Staff': '1', 'Content-Type': 'image/jpeg' } });
          assert.equal(response.status(), 200, `Subir ${kind} ${n}`);
        };
        await staff();
        for (const n of allPhotos.slice(1)) await upload('original', n);
        const thumb = await api(client.context, `${job}/thumb/1`);
        const preview = await api(client.context, `${job}/proof/1`);
        assert.equal(thumb.status(), 200);
        assert.equal(preview.status(), 200);
        assert.ok((await thumb.body()).length < (await preview.body()).length);
        const prefix = createHash('sha256').update(dbDirectory).digest('hex');
        const proofKey = nativeProofKey ? await nativeProofKey() : `galerias-particulares/${prefix}/${fixtureJob}/thumb/1.jpg`;
        if (nativeProofKey) {
          const type = execFileSync('aws', ['s3api', 'head-object', '--profile', 'clarisa-r2-test', '--region', 'auto',
            '--endpoint-url', e.CLARISA_TEST_R2_ENDPOINT, '--bucket', 'clarisa-fotos-test', '--key', proofKey,
            '--query', 'ContentType', '--output', 'text', '--no-cli-pager'], { encoding: 'utf8', timeout: 15000 }).trim();
          assert.equal(type, 'image/jpeg');
        }
        const unsigned = await fetch(`${e.CLARISA_TEST_R2_ENDPOINT}/clarisa-fotos-test/${proofKey}`,
          { redirect: 'error', signal: AbortSignal.timeout(10000) });
        assert.ok([400, 401, 403].includes(unsigned.status));
        await unsigned.body?.cancel();
        console.log('Chrome: roles validados con Supabase Auth; pruebas privadas en R2 y acceso cruzado bloqueado.');

        const page = client.page;
        const open = () => page.goto(`${origin}/galeria-particular/?job=${fixtureJob}`);
        await open();
        for (const n of original) await page.getByRole('checkbox', { name: `Foto ${n}`, exact: true }).check();
        await page.getByRole('button', { name: 'Confirmar selección', exact: true }).click();
        await page.getByText('Selección confirmada', { exact: true }).waitFor();
        await page.route('**/stripe-status', (route) => route.abort());
        const creating = page.waitForResponse((r) => r.url().endsWith('/stripe-checkout') && r.request().method() === 'POST');
        await page.getByRole('button', { name: 'Comprar 5 fotos extra', exact: true }).click();
        const checkout = await creating;
        assert.equal(checkout.status(), 200);
        const { orderId, clientSecret } = await checkout.json();
        const stripeSession = clientSecret.split('_secret_')[0];
        assert.match(stripeSession, /^cs_test_[A-Za-z0-9]+$/);
        assert.equal((await state()).additionalRemaining, 0);
        assert.equal((await api(client.context, `${job}/additional-selection`, { photos: [4] })).status(), 409);
        if (control) {
          await control('pause-purchases');
          assert.equal((await api(client.context, `${job}/stripe-checkout`, { quantity: 10 })).status(), 503);
          assert.equal((await api(client.context, `${job}/order`, { kind: 'extras', quantity: 10 })).status(), 503);
          assert.equal((await api(client.context, `${job}/proof/1`)).status(), 200);
          assert.deepEqual((await state()).orders.map(({ id, status }) => ({ id, status })), [{ id: orderId, status: 'pending' }]);
          const check = await client.context.newPage();
          await check.goto(`${origin}/galeria-particular/?job=${fixtureJob}`);
          await check.getByText('Las compras nuevas están en pausa.', { exact: true }).waitFor();
          assert.equal(await check.getByRole('button', { name: 'Comprar 5 fotos extra', exact: true }).count(), 0);
          await check.close();
          await page.bringToFront();
          await control('block-gallery');
          assert.equal((await client.context.request.get(`${origin}/galeria-particular/?job=${fixtureJob}`)).status(), 503);
          assert.equal((await owner.request.get(`${origin}/private-gallery-panel?job=${fixtureJob}`)).status(), 503);
          for (const asset of ['thumb/1', 'proof/1']) assert.equal((await api(client.context, `${job}/${asset}`)).status(), 503);
          if (origin.startsWith('https:')) {
            const ready = await fetch(`${origin}/health/ready`);
            assert.equal(ready.status, 200);
            assert.deepEqual(await ready.json(), { status: 'ready', purchasesPaused: true, galleryBlocked: true });
          }
          console.log('Compras pausadas y galeria bloqueada: pedido previo sigue pendiente, nuevas compras y pruebas rechazadas.');
        }
        await pay(page);
        const paidNotice = await until(() => notices.find((event) => event.id === stripeSession && event.type === 'checkout.session.completed' && event.status === 200),
          'No llego el webhook del pago de prueba');
        const checkoutRecord = await stripeRequest(`/checkout/sessions/${stripeSession}`, e.STRIPE_TEST_SECRET_KEY);
        assert.equal(checkoutRecord.livemode, false);
        assert.equal(checkoutRecord.amount_total, 5000);
        assert.equal(checkoutRecord.currency, 'mxn');
        assert.equal(checkoutRecord.client_reference_id, orderId);
        if (!control) assert.equal((await state()).orders.find((o) => o.id === orderId).status, 'confirmed');
        console.log('Webhook de Stripe de prueba: $50 MXN, cupo de 5 y las 3 originales intactas.');

        await page.goto('about:blank');
        await restart();
        if (control) {
          assert.equal((await api(client.context, `${job}/thumb/1`)).status(), 503);
          await control('unblock-gallery');
        }
        const resumed = nativeProofKey ? 200 : 401;
        assert.equal((await api(owner, job, undefined, true)).status(), resumed);
        assert.equal((await api(client.context, job)).status(), resumed);
        assert.deepEqual(await Promise.all([deliver(paidNotice), deliver(paidNotice)]).then((responses) => responses.map((r) => r.status)), [200, 200]);
        await staff();
        const recovered = await state();
        assert.equal(recovered.orders.find((o) => o.id === orderId).status, 'confirmed');
        assert.equal(recovered.additionalRemaining, 5);
        assert.deepEqual(recovered.selection, original);
        if (control) assert.equal(recovered.purchasesPaused, true);
        assert.equal((await api(client.context, 'session', { username: clientUsername, password: clientPassword })).status(), 200);
        assert.equal((await api(client.context, `jobs/${secondJob}/thumb/1`)).status(), 404);
        assert.equal((await api(client.context, `${job}/thumb/1`)).status(), 200);
        console.log('Reinicio: pago confirmado, cupo exacto tras dos reenvios y permisos de ambas sesiones revalidados.');

        await open();
        for (const n of extras) await page.getByRole('checkbox', { name: `Foto ${n}`, exact: true }).check();
        await page.getByRole('button', { name: 'Confirmar fotos adicionales', exact: true }).click();
        await until(async () => (await state()).additionalSelection.length === 5, 'No se confirmaron las cinco adicionales');
        assert.deepEqual((await state()).additionalSelection, extras);
        for (const n of allPhotos) await upload(`edited/${n}`, n);
        assert.equal((await api(owner, `${job}/deliver`, {}, true)).status(), 200);
        assert.equal((await api(client.context, `${job}/proof/1`)).status(), 404);
        assert.equal((await api(client.context, `${job}/stripe-checkout`, { quantity: 5 })).status(), control ? 503 : 409);
        const firstZip = await inspectZip(page, open, allPhotos);
        const oldLinks = await Promise.all(extras.map((n) => page.getByRole('link', { name: `Descargar foto ${n}`, exact: true }).getAttribute('href')));
        console.log('Entrega local: ZIP de 8 fotos descargado y verificado en Chrome.');

        if (control) {
          await control('block-gallery');
          for (const link of oldLinks) assert.equal((await client.context.request.get(origin + link)).status(), 503);
          assert.equal((await api(client.context, `${job}/final/1`)).status(), 503);
          assert.equal((await api(client.context, `${job}/zip`)).status(), 503);
          console.log('Bloqueo de privacidad aplicado tambien a enlaces previos de JPG y ZIP.');
        }

        const refund = await stripeRequest('/refunds', e.STRIPE_TEST_SECRET_KEY, new URLSearchParams({ payment_intent: checkoutRecord.payment_intent }));
        assert.equal(refund.status, 'succeeded');
        assert.equal(refund.amount, 5000);
        const refundedNotice = await until(() => notices.find((event) => event.id === refund.id && event.type.startsWith('refund.') && event.status === 200),
          'No llego el webhook de reembolso');
        assert.equal((await deliver(refundedNotice)).status, 200);
        if (control) await control('unblock-gallery');
        assert.equal((await state()).orders.find((o) => o.id === orderId).status, 'refunded');
        assert.equal((await state()).additionalRemaining, 0);
        for (const link of oldLinks) assert.equal((await client.context.request.get(origin + link)).status(), 404);
        const newZip = await inspectZip(page, open, original);
        for (const n of original) assert.equal(newZip.get(n), firstZip.get(n));
        if (control) {
          await control('resume-purchases');
          assert.equal((await state()).purchasesPaused, false);
          assert.equal((await api(client.context, `${job}/stripe-checkout`, { quantity: 5 })).status(), 409);
        }
        console.log('Reembolso: 5 enlaces bloqueados; ZIP nuevo con las 3 originales identicas.');
      }
    };
  } catch (error) {
    await close();
    throw error;
  }
}

async function stripeRequest(path, secret, body) {
  const response = await fetch(`https://api.stripe.com/v1${path}`, {
    method: body ? 'POST' : 'GET', body, redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${secret}`, 'Stripe-Version': '2026-12-16.endive' }
  });
  assert.ok(response.ok, `Stripe de prueba devolvio HTTP ${response.status}`);
  return response.json();
}

async function pay(page) {
  async function field(selector, fill, required = true) {
    for (let i = 0; i < (required ? 60 : 10); i += 1) {
      for (const frame of page.frames()) {
        const input = frame.locator(selector).first();
        try { if (await input.isVisible()) { await fill(input); return; } }
        catch (error) { if (!/detach|timeout/i.test(error.message)) throw error; }
      }
      await pause(300);
    }
    if (required) throw new Error(`Campo de prueba no disponible: ${selector}`);
  }
  const fill = (value) => (input) => input.fill(value, { timeout: 1800 });
  await field('input[type=email]', fill('piloto@example.com'), false);
  await field('input[autocomplete=cc-number],input[name=cardNumber]', fill('4242424242424242'));
  await field('input[autocomplete=cc-exp],input[name=cardExpiry]', fill('1230'));
  await field('input[autocomplete=cc-csc],input[name=cardCvc]', fill('123'), true);
  await field('input[autocomplete=cc-name],input[name=billingName]', fill('Cliente Ficticio'), false);
  await field('input[autocomplete=postal-code],input[name=billingPostalCode]', fill('80000'), false);
  await field('input[name=email],input[autocomplete=email],input[type=email]', fill('piloto@example.com'));
  await field('[data-testid=hosted-payment-submit-button]', (button) => button.press('Enter', { timeout: 2000 }));
}

async function inspectZip(page, open, expected) {
  await open();
  const waiting = page.waitForEvent('download', { timeout: 90000 });
  await page.getByRole('link', { name: 'Descargar ZIP', exact: true }).click();
  const download = await waiting;
  assert.equal(await download.failure(), null);
  const path = await download.path();
  execFileSync('/usr/bin/unzip', ['-tq', path]);
  const manifest = execFileSync('/usr/bin/unzip', ['-Z', '-1', path], { encoding: 'utf8' }).trim().split('\n').sort();
  assert.deepEqual(manifest, expected.map((n) => `final-${n}.jpg`).sort());
  return new Map(expected.map((n) => [n, createHash('sha256').update(execFileSync('/usr/bin/unzip', ['-p', path, `final-${n}.jpg`])).digest('hex')]));
}
