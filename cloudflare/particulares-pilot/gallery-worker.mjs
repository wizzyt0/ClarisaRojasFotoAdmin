import { createStripeTest } from '../../private-gallery-demo/stripe-test.mjs';
import { signedTestEvent } from './integration-worker.mjs';
import { boundedImage, renderWithImages, zipResponse } from './worker.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const bundles = [1, 5, 10, 20];
const includedOptions = Array.from({ length: 50 }, (_, i) => i + 1);
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const json = (body, status = 200, extra = {}) => Response.json(body, { status, headers: { ...headers, ...extra } });
const fail = (status, error) => json({ error }, status);
const random = (size) => BufferlessHex(crypto.getRandomValues(new Uint8Array(size)));
function BufferlessHex(bytes) { return Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, '0')).join(''); }
async function hash(token) {
  return token ? BufferlessHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))) : null;
}
const all = (g) => [...g.selection, ...g.additionalSelection];
const paid = (g) => g.orders.filter((o) => o.status === 'confirmed');
const capacity = (g) => paid(g).reduce((n, o) => n + o.quantity, 0) - Math.max(0, g.selection.length - g.included) - g.additionalSelection.length;
const available = (g) => Object.keys(g.photos).map(Number);
const keyFor = (env, job, file, kind) => `${env.MEDIA_PREFIX || 'particulares'}/${job}/${file}/${kind}.jpg`;
const cookie = (name, token, seconds) => `${name}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${seconds}`;
const readCookie = (request, name) => request.headers.get('Cookie')?.match(new RegExp(`(?:^|;\\s*)${name}=([a-f0-9]{64})(?:;|$)`))?.[1];

function supabase(env) {
  const origin = env.SUPABASE_URL && new URL(env.SUPABASE_URL);
  if (!env.PARTICULARES_RPC && (!origin || origin.protocol !== 'https:' || !origin.hostname.endsWith('.supabase.co') || !env.SUPABASE_SERVICE_ROLE_KEY)) {
    throw new Error('Supabase de prueba no configurado.');
  }
  return {
    async rpc(action, args = {}) {
      const init = { method: 'POST', body: JSON.stringify({ action, args }),
        headers: { 'Content-Type': 'application/json' }, redirect: 'error' };
      const response = env.PARTICULARES_RPC ? await env.PARTICULARES_RPC.fetch('https://supabase.internal/rpc', init)
        : await fetch(new URL('/rest/v1/rpc/particulares_worker_rpc', origin), { ...init, signal: AbortSignal.timeout(8000),
          headers: { ...init.headers, apikey: env.SUPABASE_SERVICE_ROLE_KEY, ...(!env.SUPABASE_SERVICE_ROLE_KEY.startsWith('sb_secret_')
            ? { Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` } : {}) } });
      if (!response.ok) { await response.body?.cancel(); throw new Error('Supabase RPC no disponible.'); }
      return response.json();
    },
    async user(token) {
      if (typeof token !== 'string' || !/^[A-Za-z0-9._-]{12,4096}$/.test(token)) return null;
      const authorization = { Authorization: `Bearer ${token}` };
      const response = env.AUTH_USER ? await env.AUTH_USER.fetch('https://auth.internal/user', { headers: authorization })
        : await fetch(new URL('/auth/v1/user', origin), { redirect: 'error', signal: AbortSignal.timeout(7000),
          headers: { ...authorization, apikey: env.SUPABASE_PUBLIC_KEY } });
      if (!response.ok) { await response.body?.cancel(); return null; }
      const { id } = await response.json();
      return uuid.test(id ?? '') ? id : null;
    }
  };
}

async function webhook(request, env, stripe, rpc) {
  if (!stripe || !env.STRIPE_WEBHOOK_SECRET) return fail(503, 'Webhook de prueba no configurado.');
  const bytes = request.body && await boundedImage(request.body, 512 * 1024);
  if (request.body && bytes === null) return fail(413, 'Evento demasiado grande.');
  if (!bytes || !await signedTestEvent(bytes, request.headers.get('Stripe-Signature'), env.STRIPE_WEBHOOK_SECRET)) return fail(400, 'Firma invalida.');
  const { type, data } = JSON.parse(new TextDecoder().decode(bytes));
  const object = data?.object;
  const checkout = type === 'checkout.session.completed' && object?.object === 'checkout.session' && object.livemode === false && object.payment_status === 'paid';
  const refund = ['refund.created', 'refund.updated'].includes(type) ? await stripe.refund(object?.id) : null;
  const orderId = checkout ? object.client_reference_id : refund?.orderId;
  if (!uuid.test(orderId ?? '')) return json({ received: true });
  for (let attempt = 0; attempt < 6; attempt++) {
    const current = await rpc('event', { order: orderId });
    const g = current?.state;
    const order = g?.orders.find((candidate) => candidate.id === orderId);
    if (!order || ['canceled', 'refunded'].includes(order.status) || checkout && order.stripeSession !== object.id) {
      return json({ received: true });
    }
    if (checkout) {
      if (order.status === 'confirmed') return json({ received: true });
      if (!await stripe.paid(order)) return fail(503, 'Stripe aun no confirma el pedido.');
      order.status = 'confirmed';
    } else {
      if (!await stripe.fullyRefunded(order, refund)) return json({ received: true });
      order.status = 'refunded';
      g.additionalSelection = g.additionalSelection.filter((photo) => {
        if (g.additionalOrders[photo] !== order.id) return true;
        delete g.additionalOrders[photo];
        delete g.edited[photo];
        return false;
      });
    }
    if (await rpc('settle', { job: current.id, state: g, revision: current.revision })) return json({ received: true });
  }
  return fail(503, 'El pedido cambio. Stripe debe reintentar.');
}

async function upload(request, env, job, action, current, save) {
  const g = current.state;
  const edited = action.startsWith('upload/edited/');
  const photo = edited ? Number(action.split('/').at(-1)) : Math.max(0, ...available(g)) + 1;
  if (g.delivered || (edited ? !g.confirmed || !all(g).includes(photo) : photo > 150)) return fail(409, 'Foto no disponible para subir.');
  const bytes = request.body && await boundedImage(request.body, 12 * 1024 * 1024);
  if (!bytes) return fail(413, 'El JPG debe pesar menos de 12 MB.');
  if (bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255) return fail(400, 'Selecciona un JPG valido.');
  const asset = crypto.randomUUID();
  const bucket = env.GALLERY_FILES;
  const written = [];
  let saved, commitAttempted = false;
  const put = async (kind, data) => {
    const key = keyFor(env, job, asset, kind);
    written.push(key);
    await bucket.put(key, data, { storageClass: 'Standard', httpMetadata: { contentType: 'image/jpeg' } });
  };
  const transformed = async (result, kind, limit) => {
    if (!result.ok || !result.body || result.headers.get('Content-Type') !== 'image/jpeg') throw new Error('Imagen invalida.');
    const data = await boundedImage(result.body, limit);
    if (!data?.length) throw new Error('Imagen demasiado grande.');
    await put(kind, data);
  };
  try {
    if (edited) {
      const result = await env.IMAGES.input(new Blob([bytes]).stream()).transform({ width: 4000, height: 4000, fit: 'scale-down' })
        .output({ format: 'image/jpeg', quality: 94 });
      await transformed(result.response(), 'edited', 12 * 1024 * 1024);
      g.edited[photo] = asset;
    } else {
      for (const [kind, width] of [['thumb', 400], ['preview', 1200]]) {
        const mark = await bucket.get(`${env.MEDIA_PREFIX || 'particulares'}/marca.png`);
        if (!mark) throw new Error('Falta la marca de agua.');
        await transformed(await renderWithImages({ image: new Blob([bytes]).stream(), mark: mark.body, width, images: env.IMAGES }), kind, 3 * 1024 * 1024);
      }
      await put('original', bytes);
      g.photos[photo] = asset;
    }
    commitAttempted = true;
    saved = await save(current);
    return saved ? json({ id: photo }) : fail(409, 'La galeria cambio. Intenta de nuevo.');
  } finally { if ((!commitAttempted || saved === false) && written.length) await bucket.delete(written); }
}

export default {
  async fetch(request, env, ctx) {
    try {
      const url = new URL(request.url);
      const path = url.pathname;
      const { rpc, user } = supabase(env);
      const stripe = createStripeTest({ secret: env.STRIPE_TEST_SECRET_KEY, publishableKey: env.STRIPE_TEST_PUBLISHABLE_KEY });
      if (path === '/api/stripe-webhook' && request.method === 'POST') return await webhook(request, env, stripe, rpc);
      const flags = await rpc('controls');
      if (!flags || flags.galleryBlocked) return fail(503, 'La galeria no esta disponible por el momento.');
      const purchasesPaused = flags.purchasesPaused || env.FORCE_PURCHASES_PAUSED === 'yes';
      if (request.method === 'GET' && ['/private-gallery-panel', '/galeria-particular/', '/app.js', '/styles.css'].includes(path)) {
        const page = !path.includes('.');
        const response = await env.ASSETS.fetch(new URL(page ? '/index.html' : path, url));
        const out = new Headers(response.headers);
        for (const [k, v] of Object.entries(headers)) out.set(k, v);
        if (page) {
          const parent = new URL(env.PANEL_ORIGIN ?? url.origin).origin;
          if (!/^https:\/\//.test(parent)) return fail(503, 'Panel no configurado.');
          out.set('Content-Security-Policy', `frame-ancestors ${path === '/private-gallery-panel' ? parent : "'none'"}`);
          const html = (await response.text()).replace('<html lang="es-MX">', `<html lang="es-MX" data-panel-origin="${parent}">`);
          out.delete('Content-Length');
          return new Response(html, { status: response.status, headers: out });
        }
        return new Response(response.body, { status: response.status, headers: out });
      }
      const isStaff = request.headers.get('X-Gallery-Staff') === '1' || url.searchParams.get('staff') === '1' || path.startsWith('/api/staff-');
      const name = isStaff ? 'gallery_staff' : 'gallery_demo';
      const token = await hash(readCookie(request, name));
      let data = {};
      const imageAction = /\/upload\/(original|edited\/[1-9][0-9]*)$/.test(path);
      if (request.method === 'POST') {
        if (request.headers.get('Origin') !== url.origin || request.headers.get('Content-Type') !== (imageAction ? 'image/jpeg' : 'application/json')) {
          return fail(403, 'Solicitud fuera de la galeria.');
        }
        if (!imageAction) {
          const bytes = request.body && await boundedImage(request.body, 8192);
          if (!bytes) return fail(413, 'Solicitud demasiado grande.');
          try { data = JSON.parse(new TextDecoder().decode(bytes)); } catch { return fail(400, 'Solicitud invalida.'); }
          if (!data || typeof data !== 'object' || Array.isArray(data)) return fail(400, 'Solicitud invalida.');
        }
      } else if (request.method !== 'GET') return fail(405, 'Metodo no permitido.');
      if (request.method === 'POST' && ['/api/session', '/api/staff-session', '/api/staff-signout', '/api/password'].includes(path)) {
        if (path === '/api/staff-signout' || path === '/api/session' && data.actor === null) {
          await rpc('signout', { token });
          return json({ actor: null }, 200, { 'Set-Cookie': cookie(name, '', 0) });
        }
        const next = random(32);
        const params = { token, nextToken: await hash(next) };
        const staff = path === '/api/staff-session';
        if (staff) {
          const actor = await user(data.token);
          if (!actor || !uuid.test(data.jobId ?? '') || !await rpc('staff', { ...params, actor, job: data.jobId })) return fail(403, 'Acceso de administracion no autorizado.');
          return json({ actor: 'admin' }, 200, { 'Set-Cookie': cookie(name, next, 3600) });
        }
        const isPassword = path === '/api/password';
        if (isStaff || typeof data.password !== 'string' || !isPassword && (typeof data.username !== 'string' || data.username.length > 32)) {
          return fail(401, 'Credenciales invalidas.');
        }
        const result = await rpc(isPassword ? 'password' : 'login', { ...params, username: data.username, password: data.password });
        return result ? json(result, 200, { 'Set-Cookie': cookie(name, next, 28800) })
          : fail(isPassword ? 400 : 401, 'Credenciales invalidas, usadas, vencidas o bloqueadas.');
      }
      const session = token && await rpc('session', { token });
      if (path === '/api/session' && request.method === 'GET') return json({ actor: session ? isStaff ? 'admin' : session.actor : null, temporary: !!session?.temporary });
      if (!session) return fail(401, 'Entra a tu galeria.');
      if (session.temporary) return fail(403, 'Cambia la contrasena temporal antes de abrir la galeria.');
      const match = path.match(/^\/api\/jobs\/([0-9a-f-]+)(?:\/(.*))?$/i);
      if (!match || !uuid.test(match[1])) return fail(404, 'Galeria no encontrada.');
      const [, job, action] = match;
      const load = () => rpc('load', { token, job });
      const save = (row, purchase = false) => rpc('save', { token, job, revision: row.revision, state: row.state, purchase });
      const current = await load();
      if (!current) return fail(404, 'Galeria no encontrada.');
      const { state: g, staff } = current;
      const remaining = g.confirmed ? Math.max(0, capacity(g)) : 0;
      if (request.method === 'GET') {
        if (!action) return json({ name: current.title, included: g.included, includedOptions: staff ? includedOptions : undefined,
          canEditIncluded: staff && !g.delivered, bundles, limit: (g.included ?? 0) + (g.confirmed ? paid(g).reduce((n, o) => n + o.quantity, 0) : 0),
          selection: g.selection, additionalSelection: g.additionalSelection, additionalRemaining: remaining,
          confirmed: g.confirmed, delivered: g.delivered, stripeEnabled: !!stripe, purchasesPaused,
          orders: g.orders.filter((o) => o.status !== 'canceled').map(({ id, quantity, status }) => ({ id, kind: 'extras', quantity, status, stripe: true })),
          managed: true, edited: staff ? Object.keys(g.edited).map(Number) : [],
          proofs: g.included !== null && (staff || !g.delivered) ? available(g) : [], finals: g.delivered ? all(g) : [] });
        const unchanged = async () => (await load())?.revision === current.revision;
        const photo = action.match(/^(thumb|proof|final)\/([1-9][0-9]*)$/);
        if (photo) {
          const [, kind, id] = photo;
          const file = kind === 'final' ? g.delivered && all(g).includes(Number(id)) && g.edited[id]
            : (staff || !g.delivered) && g.included !== null && g.photos[id];
          if (!file) return fail(404, 'Foto no disponible.');
          const image = await env.GALLERY_FILES.get(keyFor(env, job, file, { proof: 'preview', thumb: 'thumb', final: 'edited' }[kind]));
          if (!image || !await unchanged()) { await image?.body?.cancel(); return fail(404, 'Foto no disponible.'); }
          return new Response(image.body, { headers: { ...headers, 'Content-Type': 'image/jpeg',
            ...(kind === 'final' && url.searchParams.has('download') ? { 'Content-Disposition': `attachment; filename="editada-${id}.jpg"` } : {}) } });
        }
        if (action === 'zip' && g.delivered && all(g).length) {
          const entries = all(g).map((id) => [`final-${id}.jpg`, keyFor(env, job, g.edited[id], 'edited')]);
          for (const [, key] of entries) if (!await env.GALLERY_FILES.head(key)) return fail(409, 'Entrega incompleta.');
          if (!await unchanged()) return fail(409, 'La entrega cambio. Vuelve a descargar.');
          return zipResponse(env.GALLERY_FILES, ctx.waitUntil.bind(ctx), entries, unchanged);
        }
        return fail(404, 'Archivo no disponible.');
      }
      if (action === 'create-gallery' && staff) {
        if (g.delivered || !includedOptions.includes(data.included) || (g.confirmed && data.included < g.selection.length)) {
          return fail(409, 'El nuevo cupo no cubre la seleccion o la entrega ya esta publicada.');
        }
        g.included = data.included;
      } else if (action === 'issue-access' && staff) {
        if (g.included === null) return fail(409, 'Primero crea la galeria.');
        const password = random(18);
        const result = await rpc('issue', { token, job, password, username: `CR-${random(6).toUpperCase()}` });
        return result ? json({ ...result, password }) : fail(409, 'No se pudo generar el acceso.');
      } else if (action === 'revoke-access' && staff) {
        return await rpc('revoke', { token, job }) ? json({ ok: true }) : fail(403, 'Acceso no autorizado.');
      } else {
        if (g.included === null) return fail(409, 'La galeria todavia no se ha creado.');
        if (action === 'stripe-status' && stripe) {
          const order = g.orders.find((o) => o.id === data.id);
          if (!order) return fail(404, 'Pago no encontrado.');
          if (order.status === 'pending' && order.stripeSession && await stripe.paid(order)) {
            order.status = 'confirmed';
            if (!await save(current)) return json({ confirmed: (await load())?.state.orders.some((o) => o.id === order.id && o.status === 'confirmed') ?? false });
          }
          return json({ confirmed: order.status === 'confirmed' });
        }
        if (action === 'cancel-extra' && !staff && stripe) {
          const order = g.orders.find((o) => o.id === data.id);
          if (!order) return fail(404, 'Pago no encontrado.');
          if (order.status === 'canceled') return json({ ok: true });
          if (order.status !== 'pending') return fail(409, 'El pago no se puede cancelar.');
          order.stripeSession ||= (await stripe.create(order)).id;
          if (!await stripe.expire(order)) return fail(409, 'Stripe no permite cancelar este pago.');
          order.status = 'canceled';
        } else {
          if (purchasesPaused && ['stripe-checkout', 'order'].includes(action)) return fail(503, 'Las compras nuevas estan en pausa.');
          if (g.delivered) return fail(409, 'La entrega ya esta publicada.');
          if (imageAction) return staff ? await upload(request, env, job, action, current, save) : fail(403, 'Acceso no autorizado.');
          if (action === 'stripe-checkout' && !staff && stripe) {
            if (!bundles.includes(data.quantity)) return fail(400, 'Paquete no disponible.');
            let order = g.orders.find((o) => o.quantity === data.quantity && o.status === 'pending');
            if (!order) {
              order = { id: crypto.randomUUID(), quantity: data.quantity, status: 'pending' };
              g.orders.push(order);
              if (!await save(current, true)) return fail(409, 'El pedido cambio. Intenta de nuevo.');
            }
            // Stripe retries use the stored order ID, rather than creating a second checkout.
            const checkout = await stripe.create(order);
            if (typeof checkout.client_secret !== 'string' || !checkout.client_secret.startsWith(`${checkout.id}_secret_`)) {
              return fail(502, 'Stripe no devolvio un formulario de prueba.');
            }
            for (let attempt = 0; attempt < 5; attempt++) {
              const row = await load();
              const stored = row?.state.orders.find((o) => o.id === order.id && o.status === 'pending');
              if (!stored) return fail(409, 'El pedido ya no esta pendiente.');
              stored.stripeSession = checkout.id;
              if (await save(row)) return json({ orderId: order.id, clientSecret: checkout.client_secret, publishableKey: stripe.publishableKey });
            }
            return fail(503, 'El pedido cambio. Intenta de nuevo.');
          }
          if (action === 'selection' && !staff) {
            if (!Array.isArray(data.photos) || !data.photos.every((photo) => Number.isSafeInteger(photo) && g.photos[photo])) return fail(400, 'Seleccion invalida.');
            const photos = [...new Set(data.photos)];
            if (g.confirmed || photos.length > g.included || data.confirm === true && !photos.length) return fail(409, 'La seleccion supera tu cupo o ya esta confirmada.');
            g.selection = photos;
            g.confirmed = data.confirm === true;
          } else if (action === 'additional-selection' && !staff) {
            if (!g.confirmed || !Array.isArray(data.photos) || !data.photos.length || data.photos.length > remaining
                || new Set(data.photos).size !== data.photos.length || data.photos.some((n) => !Number.isSafeInteger(n) || !g.photos[n] || all(g).includes(n))) {
              return fail(409, 'No tienes cupo suficiente o la seleccion no es valida.');
            }
            const slots = paid(g).flatMap((o) => Array(o.quantity - Object.values(g.additionalOrders).filter((id) => id === o.id).length).fill(o.id));
            data.photos.forEach((p, i) => { g.additionalOrders[p] = slots[i]; g.additionalSelection.push(p); });
          } else if (action === 'reopen' && staff && !g.additionalSelection.length) {
            g.confirmed = false;
          } else if (action === 'deliver' && staff) {
            if (!g.confirmed || !all(g).length || all(g).some((p) => !g.edited[p]) || g.orders.some((o) => o.status === 'pending')) {
              return fail(409, 'Completa la seleccion, las fotos editadas y los pagos pendientes.');
            }
            g.delivered = true;
          } else return fail(403, 'Accion no permitida.');
        }
      }
      return await save(current) ? json({ ok: true }) : fail(409, 'La galeria cambio. Intenta de nuevo.');
    } catch (error) {
      if (env.PILOT_DIAGNOSTICS === 'yes') console.error(error.name, error.message);
      return fail(503, 'No se pudo completar la solicitud.');
    }
  }
};
