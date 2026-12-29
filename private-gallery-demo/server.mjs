import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { createReadStream } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createCustomerAccess } from './customer-access.mjs';
import { createStripeTest } from './stripe-test.mjs';
import { stripeTestEvent } from './stripe-webhook.mjs';
import { readGalleryControls } from './gallery-controls.mjs';
import { readLocalGalleryState, writeLocalGalleryState } from './local-state.mjs';
import { uuid } from './panel-auth.mjs';
import { storePhoto } from './private-storage.mjs';

const exec = promisify(execFile);
const file = (name) => fileURLToPath(new URL(name, import.meta.url));
const photoIds = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const bundles = [1, 5, 10, 20];
const includedOptions = Array.from({ length: 50 }, (_, index) => index + 1);
const customerSessionSeconds = 8 * 60 * 60;
const staffSessionSeconds = 60 * 60;

function activeSession(sessions, token) {
  const session = sessions.get(token);
  if (session?.expiresAt > Date.now()) return session;
  sessions.delete(token);
  return null;
}

function issueSession(sessions, identity, maxAge) {
  for (const token of sessions.keys()) activeSession(sessions, token);
  const token = randomUUID();
  sessions.set(token, { ...identity, expiresAt: Date.now() + maxAge * 1000 });
  return token;
}

function newJob(owner, name) {
  return { owner, name, included: null, selection: [], additionalSelection: [], additionalOrders: {}, confirmed: false, delivered: false, basePayment: null, orders: [] };
}

function allocateAdditional(job, photos, previous = {}) {
  const used = new Map();
  for (const id of Object.values(previous)) used.set(id, (used.get(id) ?? 0) + 1);
  const slots = job.orders.filter((order) => order.kind === 'extras' && order.status === 'confirmed')
    .flatMap((order) => Array(Math.max(0, order.quantity - (used.get(order.id) ?? 0))).fill(order.id))
    .slice(Math.max(0, job.selection.length - job.included));
  return Object.fromEntries(photos.slice(0, slots.length).map((photo, index) => [photo, slots[index]]));
}

function additionalOrders(job) {
  // Older local snapshots did not track which package covered each photo.
  return job.additionalOrders ?? allocateAdditional(job, job.additionalSelection);
}

export function makeDemoServer({ stripe = null, stripeWebhookSecret = '', stateFile = '', stateStore = null,
  initialState = null, controlsFile = '', panel = null, tls = null, monitoring = null } = {}) {
  const controls = () => readGalleryControls(controlsFile);
  const sessions = new Map();
  const staffSessions = new Map();
  const saved = initialState ?? readLocalGalleryState(stateFile);
  const access = createCustomerAccess(Date.now, saved?.credentials);
  const jobs = Object.assign(Object.create(null), saved?.jobs ?? {
    familiar: newJob('cliente-a', 'Sesi\u00f3n familiar'), retratos: newJob('cliente-b', 'Retratos de estudio')
  });
  const persist = () => {
    if (stateStore) return stateStore.save(jobs, access.snapshot());
    if (stateFile) writeLocalGalleryState(stateFile, jobs, access.snapshot());
  };
  const orderWrites = new Map();
  async function persistOrder(order, rollback) {
    const write = Promise.resolve().then(persist);
    orderWrites.set(order.id, write);
    try { await write; } catch (error) { rollback(); throw error; }
    finally { orderWrites.delete(order.id); }
  }
  async function reconcileStripeOrder(order) {
    if (order.status === 'pending' && !order.updating && await stripe.paid(order) && order.status === 'pending' && !order.updating) {
      order.status = 'confirmed';
      await persistOrder(order, () => { order.status = 'pending'; });
    }
    await orderWrites.get(order.id);
    return order.status === 'confirmed';
  }
  const handler = async (req, res) => {
    const send = (status, body, type = 'application/json; charset=utf-8') => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin' });
      res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
    };
    const fail = (status, error) => send(status, { error });
    const blocked = () => fail(503, 'La galer\u00eda no est\u00e1 disponible por el momento.');
    try {
      const port = req.socket.localPort;
      const origin = `${tls ? 'https' : 'http'}://127.0.0.1:${port}`;
      const secureCookie = tls ? '; Secure' : '';
      if (req.headers.host !== `127.0.0.1:${port}`) return fail(403, 'Usa la direccion local de la prueba.');
      const url = new URL(req.url, origin);
      const path = url.pathname;
      if (tls) res.setHeader('Strict-Transport-Security', 'max-age=86400');
      if (monitoring && req.method === 'GET' && path === '/health/live') return send(200, { status: 'alive' });
      if (monitoring && req.method === 'GET' && path === '/health/ready') {
        const ready = await monitoring.ready().catch(() => false);
        return send(ready ? 200 : 503, { status: ready ? 'ready' : 'unavailable', ...(await monitoring.controls?.() ?? controls()) });
      }
      if (await panel?.staffAuth?.http(req, path, origin, send)) return;
      if (panel?.nativePreview && /^\/(?:private-gallery-panel|galeria-particular\/?|app\.js|styles\.css|api\/(?:jobs(?:\/.*)?|session|password|staff-session|staff-signout|stripe-webhook))$/.test(path)) {
        const forwardHeaders = new Headers();
        for (const [name, value] of Object.entries(req.headers)) {
          if (!['host', 'connection', 'transfer-encoding', 'content-length'].includes(name) && typeof value === 'string') {
            forwardHeaders.set(name, value);
          }
        }
        const result = await panel.nativePreview.fetch(url.href, { method: req.method, headers: forwardHeaders,
          ...(req.method === 'POST' ? { body: Readable.toWeb(req), duplex: 'half' } : {}) });
        res.writeHead(result.status, Object.fromEntries(result.headers));
        if (result.body) await pipeline(Readable.fromWeb(result.body), res);
        else res.end();
        return;
      }
      if (req.method === 'POST' && path === '/api/stripe-webhook') {
        if (panel?.webhookKey && req.headers['x-particulares-internal'] !== panel.webhookKey) return fail(403, 'Usa la entrada de webhook del Worker de prueba.');
        let eventType = 'unverified';
        if (monitoring) res.once('finish', () => monitoring.record({ event: 'stripe_webhook', type: eventType, status: res.statusCode }));
        if (!stripe || !stripeWebhookSecret) return fail(404, 'Webhook de prueba no configurado.');
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 512 * 1024) return fail(413, 'Evento demasiado grande.');
          chunks.push(chunk);
        }
        const event = stripeTestEvent(Buffer.concat(chunks), req.headers['stripe-signature'], stripeWebhookSecret);
        if (!event) return fail(400, 'Evento de prueba o firma invalida.');
        eventType = ['checkout.session.completed', 'refund.created', 'refund.updated'].includes(event.type) ? event.type : 'other';
        if (event.type === 'checkout.session.completed') {
          const checkout = event.data?.object;
          if (checkout?.object === 'checkout.session' && checkout.livemode === false && checkout.payment_status === 'paid') {
            const order = Object.values(jobs).flatMap((job) => job.orders).find((candidate) =>
              candidate.stripeAttempt && candidate.stripeSession && candidate.stripeSession === checkout.id && candidate.id === checkout.client_reference_id);
            if (order) {
              await orderWrites.get(order.id);
              if (!['canceled', 'refunded'].includes(order.status) && !await reconcileStripeOrder(order)) return fail(503, 'Stripe aun no confirma el pedido.');
            }
          }
        } else if (['refund.created', 'refund.updated'].includes(event.type)) {
          const refund = await stripe.refund(event.data?.object?.id);
          const matches = (candidate) => candidate.stripeAttempt && candidate.stripeSession && candidate.id === refund.orderId;
          const job = refund && Object.values(jobs).find((candidate) => candidate.orders.some(matches));
          const order = job && job.orders.find(matches);
          if (order) await orderWrites.get(order.id);
          const refundable = () => order && ['pending', 'confirmed'].includes(order.status);
          if (refundable() && await stripe.fullyRefunded(order, refund) && refundable()) {
            const previous = order.status;
            const previousPhotos = job.additionalSelection;
            const previousOrders = job.additionalOrders;
            const previousEdited = job.edited;
            const allocations = additionalOrders(job);
            const removed = new Set(job.additionalSelection.filter((photo) => allocations[photo] === order.id));
            job.additionalSelection = job.additionalSelection.filter((photo) => !removed.has(photo));
            job.additionalOrders = Object.fromEntries(job.additionalSelection.filter((photo) => allocations[photo])
              .map((photo) => [photo, allocations[photo]]));
            if (job.edited) job.edited = job.edited.filter((photo) => !removed.has(photo));
            order.status = 'refunded';
            await persistOrder(order, () => {
              order.status = previous;
              job.additionalSelection = previousPhotos;
              job.additionalOrders = previousOrders;
              job.edited = previousEdited;
            });
          }
          if (order) await orderWrites.get(order.id);
        }
        return send(200, { received: true });
      }
      const galleryPage = (!panel && path === '/') || /^\/(?:private-gallery-panel|galeria-particular)\/?$/.test(path);
      if (galleryPage) res.setHeader('Content-Security-Policy', `frame-ancestors ${path === '/private-gallery-panel' ? "'self'" : "'none'"}`);
      const galleryRequest = /^\/api\/(?:jobs(?:\/|$)|session$|staff-session$|password$)/.test(path);
      if ((galleryPage || galleryRequest) && controls().galleryBlocked) {
        if (galleryPage) return send(503, '<!doctype html><html lang="es"><meta charset="utf-8"><title>Galer&iacute;a no disponible</title><main><h1>La galer&iacute;a no est&aacute; disponible por el momento.</h1></main></html>', 'text/html; charset=utf-8');
        return blocked();
      }
      if (req.method === 'GET' && (['/app.js', '/styles.css'].includes(path) || path === '/' && !panel || panel && ['/private-gallery-panel', '/galeria-particular/'].includes(path))) {
        const [name, type] = path === '/app.js' ? ['app.js', 'text/javascript'] : path === '/styles.css' ? ['styles.css', 'text/css'] : ['index.html', 'text/html'];
        return send(200, await readFile(file(name)), `${type}; charset=utf-8`);
      }
      if (panel && req.method === 'GET' && await panel.serve?.(path, send)) return;
      if (!['GET', 'POST'].includes(req.method)) return fail(405, 'Metodo no permitido.');
      const cookie = (req.headers.cookie || '').match(/(?:^|;\s*)gallery_demo=([a-f0-9-]+)/)?.[1];
      const session = activeSession(sessions, cookie);
      const staffCookie = (req.headers.cookie || '').match(/(?:^|;\s*)gallery_staff=([a-f0-9-]+)/)?.[1];
      const staff = activeSession(staffSessions, staffCookie);
      const staffRequest = panel && (req.headers['x-gallery-staff'] === '1' || url.searchParams.get('staff') === '1');
      const actor = staffRequest ? (staff ? 'admin' : null) : session?.actor;
      const admin = actor === 'admin';
      const startSession = (next) => {
        sessions.delete(cookie);
        if (!next) {
          res.setHeader('Set-Cookie', `gallery_demo=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureCookie}`);
          return send(200, { actor: null });
        }
        const token = issueSession(sessions, next, customerSessionSeconds);
        res.setHeader('Set-Cookie', `gallery_demo=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${customerSessionSeconds}${secureCookie}`);
        return send(200, { actor: next.actor, temporary: Boolean(next.temporary) });
      };
      let data = {};
      if (req.method === 'POST') {
        const upload = panel && /\/upload\/(original|edited\/[1-9][0-9]*)$/.test(path);
        if (req.headers.origin !== origin || req.headers['content-type'] !== (upload ? 'image/jpeg' : 'application/json')) return fail(403, 'Solicitud fuera de la prueba local.');
        if (!upload) {
          let raw = '';
          for await (const chunk of req) {
            raw += chunk;
            if (raw.length > 4096) return fail(413, 'Solicitud demasiado grande.');
          }
          try { data = JSON.parse(raw); } catch { return fail(400, 'Solicitud invalida.'); }
          if (!data || typeof data !== 'object' || Array.isArray(data)) return fail(400, 'Solicitud invalida.');
        }
      }
      if (panel && req.method === 'POST' && path === '/api/staff-session') {
        const token = typeof data.token === 'string' ? `Bearer ${data.token}` : '';
        const jobId = data.jobId;
        if (typeof jobId !== 'string' || !uuid.test(jobId) || !await panel.authorize(token, jobId)) return fail(403, 'Acceso de administracion no autorizado.');
        staffSessions.delete(staffCookie);
        const sid = issueSession(staffSessions, { token, jobId }, staffSessionSeconds);
        res.setHeader('Set-Cookie', `gallery_staff=${sid}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${staffSessionSeconds}${secureCookie}`);
        return send(200, { actor: 'admin' });
      }
      if (panel && req.method === 'POST' && path === '/api/staff-signout') {
        staffSessions.delete(staffCookie);
        res.setHeader('Set-Cookie', `gallery_staff=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureCookie}`);
        return send(200, { ok: true });
      }
      if (req.method === 'POST' && path === '/api/session') {
        if (data.actor === null) return startSession(null);
        if (data.actor === 'admin' && !panel) return startSession({ actor: 'admin' });
        const customer = access.login(data.username, data.password);
        await persist();
        return customer ? startSession(customer) : fail(401, 'Credenciales invalidas, usadas, vencidas o bloqueadas.');
      }
      if (req.method === 'GET' && path === '/api/session') return send(200, { actor: actor || null, temporary: Boolean(session?.temporary) });
      if (req.method === 'POST' && path === '/api/password' && session?.temporary) {
        if (!access.change(session.username, data.password)) return fail(400, 'Usa una contrasena nueva de 12 a 128 caracteres o solicita otro acceso.');
        await persist();
        return startSession({ ...session, temporary: false });
      }
      if (!actor) return fail(401, 'Elige una cuenta ficticia para entrar.');
      if (!staffRequest && session?.temporary) return fail(403, 'Cambia la contrasena temporal antes de abrir la galeria.');
      const match = path.match(/^\/api\/jobs\/([a-z0-9-]+)(?:\/(.*))?$/i);
      if (!match) return fail(404, 'No encontrado.');
      const [, id, action] = match;
      if (panel) {
        if (!uuid.test(id)) return fail(404, 'Galeria no encontrada.');
        if (admin) {
          const row = staff?.jobId === id ? await panel.authorize(staff.token, id) : null;
          if (!row || jobs[id] && jobs[id].owner !== row.client_id) return fail(403, 'Acceso de administracion no autorizado.');
          jobs[id] ??= { ...newJob(row.client_id, row.title), photos: [], edited: [], uploading: false };
        }
      } else if (!['familiar', 'retratos'].includes(id)) return fail(404, 'No encontrado.');
      const job = jobs[id];
      if (!job || !admin && actor !== job.owner) return fail(404, 'Galeria no encontrada.');
      const { galleryBlocked, purchasesPaused } = controls();
      if (galleryBlocked) return blocked();
      if (req.method === 'POST' && purchasesPaused && ['order', 'stripe-checkout'].includes(action)) {
        return fail(503, 'Las compras nuevas est\u00e1n en pausa.');
      }
      const available = panel ? job.photos : photoIds;
      if (panel && req.method === 'POST' && action === 'revoke-access' && admin) {
        access.revoke(job.owner);
        await persist();
        for (const [token, existing] of sessions) if (existing.actor === job.owner) sessions.delete(token);
        return send(200, { ok: true });
      }
      const paidExtras = job.orders.reduce((total, order) => total + (order.status === 'confirmed' ? order.quantity : 0), 0);
      const finalPhotos = [...job.selection, ...job.additionalSelection];
      const canDownloadFinal = (photo) => job.delivered && (job.selection.includes(photo) || job.additionalSelection.includes(photo));
      const extraCapacity = (included) => paidExtras - Math.max(0, job.selection.length - included) - job.additionalSelection.length;
      const additionalRemaining = job.confirmed ? Math.max(0, extraCapacity(job.included)) : 0;
      if (req.method === 'POST' && action === 'create-gallery' && admin) {
        if (job.delivered) return fail(409, 'La entrega ya est\u00e1 publicada.');
        if (!includedOptions.includes(data.included)) return fail(400, 'Elige una cantidad de fotos incluidas.');
        if (job.additionalSelection.length && extraCapacity(data.included) < 0) {
          return fail(409, 'El nuevo cupo no cubre las fotos adicionales ya confirmadas.');
        }
        if (job.confirmed && data.included + paidExtras < finalPhotos.length) {
          return fail(409, 'El nuevo cupo no cubre las fotos confirmadas. Reabre la selecci\u00f3n antes de reducirlo.');
        }
        job.included = data.included;
        await persist();
        return send(200, { ok: true });
      }
      if (req.method === 'POST' && action === 'issue-access' && admin) {
        if (job.included === null) return fail(409, 'Primero crea la galeria y define las fotos incluidas.');
        for (const [token, existing] of sessions) if (existing.actor === job.owner) sessions.delete(token);
        const issued = access.issue(job.owner);
        await persist();
        return send(200, issued);
      }
      const limit = (job.included ?? 0) + paidExtras;
      if (req.method === 'GET' && !action) {
        return send(200, { name: job.name, included: job.included, includedOptions: admin ? includedOptions : undefined,
          canEditIncluded: admin && !job.delivered, bundles, limit, selection: job.selection,
          additionalSelection: job.additionalSelection, additionalRemaining,
          confirmed: job.confirmed, delivered: job.delivered, basePayment: job.basePayment, stripeEnabled: !!stripe, purchasesPaused,
          orders: job.orders.filter((order) => order.status !== 'canceled').map(({ id: orderId, kind, quantity, status, stripeAttempt }) => ({ id: orderId, kind, quantity, status, stripe: !!stripeAttempt })),
          managed: Boolean(panel), edited: admin && panel ? job.edited : [],
          proofs: job.included !== null && (admin || !job.delivered) ? available : [], finals: job.delivered ? finalPhotos : [] });
      }
      if (job.included === null) return fail(409, 'La galeria todavia no se ha creado.');
      if (panel && req.method === 'POST' && action?.startsWith('upload/')) {
        if (!admin) return fail(403, 'Solo el personal autorizado puede subir fotos.');
        if (job.delivered || job.uploading) return fail(409, 'No se puede subir una foto en este momento.');
        const edited = action.startsWith('upload/edited/');
        const photo = edited ? Number(action.split('/').at(-1)) : (job.photos.at(-1) ?? 0) + 1;
        if (edited ? !job.confirmed || !finalPhotos.includes(photo) : action !== 'upload/original' || job.photos.length >= 150) return fail(400, 'Foto no valida para este trabajo.');
        job.uploading = true;
        try {
          const chunks = [];
          let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > 12 * 1024 * 1024) return fail(413, 'El JPG debe pesar menos de 12 MB.');
            chunks.push(chunk);
          }
          const bytes = Buffer.concat(chunks);
          if (bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255) return fail(400, 'Selecciona un JPG valido.');
          await storePhoto(panel.storage, id, photo, bytes, edited);
          if (edited) { if (!job.edited.includes(photo)) job.edited.push(photo); }
          else job.photos.push(photo);
          await persist();
          return send(200, { id: photo });
        } finally { job.uploading = false; }
      }
      if (req.method === 'GET') {
        const image = action?.match(/^(proof|thumb|final)\/([1-9][0-9]*)$/);
        if (image && available.includes(Number(image[2]))) {
          const [, kind, photo] = image;
          if (kind !== 'final' && job.delivered && !admin) return fail(404, 'Pruebas retiradas.');
          if (kind === 'final' && !canDownloadFinal(Number(photo))) return fail(404, 'Foto no disponible.');
          const bytes = panel ? await panel.storage.read(`${id}/${{ proof: 'preview', thumb: 'thumb', final: 'edited' }[kind]}/${photo}.jpg`) : await readFile(file(`fixtures/${kind === 'thumb' ? 'proof' : kind}-${photo}.jpg`));
          if (controls().galleryBlocked) return blocked();
          if (kind === 'final') {
            if (!canDownloadFinal(Number(photo))) return fail(404, 'Foto no disponible.');
            if (url.searchParams.has('download')) res.setHeader('Content-Disposition', `attachment; filename="editada-${photo}.jpg"`);
          }
          return send(200, bytes, 'image/jpeg');
        }
        if (action === 'zip' && job.delivered) {
          const directory = await mkdtemp(join(tmpdir(), 'clarisa-delivery-'));
          try {
            if (panel) for (const photo of finalPhotos) await writeFile(join(directory, `final-${photo}.jpg`), await panel.storage.read(`${id}/edited/${photo}.jpg`));
            const files = finalPhotos.map((photo) => panel ? join(directory, `final-${photo}.jpg`) : file(`fixtures/final-${photo}.jpg`));
            const archive = join(directory, 'entrega.zip');
            await exec('zip', ['-q', '-j', archive, ...files]);
            if (controls().galleryBlocked) return blocked();
            if (panel && !admin && sessions.get(cookie) !== session) return fail(401, 'Acceso revocado.');
            if (finalPhotos.some((photo) => !canDownloadFinal(photo))) return fail(409, 'La entrega cambio. Vuelve a descargar el ZIP.');
            res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="entrega-demo.zip"', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
            await pipeline(createReadStream(archive), res);
            return;
          } finally { await rm(directory, { recursive: true, force: true }); }
        }
        return fail(404, 'Archivo no disponible.');
      }
      if (action === 'stripe-status' && stripe) {
        const order = job.orders.find((candidate) => candidate.id === data.id && candidate.stripeSession);
        if (!order) return fail(404, 'Pago de prueba no encontrado.');
        return send(200, { confirmed: await reconcileStripeOrder(order) });
      }
      if (action === 'cancel-extra') {
        const order = job.orders.find((candidate) => candidate.id === data.id && candidate.kind === 'extras');
        if (!order) return fail(404, 'Paquete extra no encontrado.');
        if (order.status === 'canceled') return send(200, { ok: true });
        if (order.status !== 'pending') return fail(409, 'No puedes cancelar un paquete ya pagado desde aqui.');
        if (order.updating) return fail(409, 'Espera a que termine el cambio en Stripe e intenta de nuevo.');
        if (order.stripeAttempt) {
          if (!stripe) return fail(409, 'Stripe debe verificar la cancelacion.');
          order.updating = true;
          try {
            // Recover the same checkout after an uncertain response; do not cancel an unknown session locally.
            order.stripeSession ||= (await stripe.create(order)).id;
            if (!await stripe.expire(order)) return fail(409, 'Stripe no permite cancelar este pago. Verifica su estado.');
          } catch {
            return fail(409, 'Stripe no confirmo la cancelacion. Verifica el estado antes de volver a intentar.');
          } finally {
            order.updating = false;
          }
        }
        order.status = 'canceled';
        await persist();
        return send(200, { ok: true });
      }
      if (job.delivered) return fail(409, 'La entrega ya esta publicada.');
      if (action === 'selection' && !admin) {
        if (job.confirmed) return fail(409, 'La seleccion esta confirmada.');
        if (!Array.isArray(data.photos) || !data.photos.every((photo) => available.includes(photo))) return fail(400, 'Seleccion invalida.');
        const selected = [...new Set(data.photos)];
        if (selected.length > limit) return fail(409, 'La seleccion supera tu cupo confirmado.');
        if (data.confirm === true && !selected.length) return fail(400, 'Elige al menos una foto.');
        job.selection = selected;
        job.confirmed = data.confirm === true;
      } else if (action === 'additional-selection' && !admin) {
        if (!job.confirmed) return fail(409, 'Primero confirma tu selecci\u00f3n original.');
        if (!Array.isArray(data.photos) || !data.photos.length || !data.photos.every((photo) => available.includes(photo))) return fail(400, 'Elige fotos adicionales v\u00e1lidas.');
        const selected = new Set(data.photos);
        if (selected.size !== data.photos.length || data.photos.some((photo) => finalPhotos.includes(photo))) {
          return fail(409, 'Cada foto solo se puede confirmar una vez.');
        }
        if (selected.size > additionalRemaining) return fail(409, 'No tienes suficientes ediciones extra pagadas.');
        const allocated = additionalOrders(job);
        const added = allocateAdditional(job, [...selected], allocated);
        if (Object.keys(added).length !== selected.size) return fail(409, 'No tienes suficientes ediciones extra pagadas.');
        job.additionalOrders = { ...allocated, ...added };
        job.additionalSelection.push(...selected);
      } else if (action === 'order' && !admin) {
        if (panel && data.kind === 'base') return fail(409, 'Registra el abono de la sesion en el panel.');
        if (data.kind !== 'base' && (data.kind !== 'extras' || !bundles.includes(data.quantity))) return fail(400, 'Paquete no disponible.');
        if (data.kind === 'base' && (job.basePayment || job.orders.some((order) => order.kind === 'base'))) return fail(409, 'La sesion ya tiene un pago registrado o pendiente.');
        if (stripe && data.kind === 'extras') return fail(409, 'Usa Stripe en modo de prueba para los extras.');
        job.orders.push({ id: randomUUID(), kind: data.kind, quantity: data.kind === 'extras' ? data.quantity : 0, status: 'pending' });
      } else if (action === 'stripe-checkout' && stripe && !admin) {
        if (!bundles.includes(data.quantity)) return fail(409, 'Paquete no disponible.');
        let order = job.orders.find((candidate) => candidate.quantity === data.quantity && candidate.status === 'pending' && candidate.stripeAttempt);
        if (!order) {
          order = { id: randomUUID(), kind: 'extras', quantity: data.quantity, status: 'pending', stripeAttempt: true };
          job.orders.push(order);
        }
        if (order.updating) return fail(409, 'Ya hay un cambio pendiente para este paquete.');
        order.updating = true;
        let checkout;
        try {
          await persist();
          checkout = await stripe.create(order);
          order.stripeSession = checkout.id;
          if (typeof checkout.client_secret !== 'string') return fail(502, 'Stripe no devolvio un formulario de prueba.');
          await persist();
        } finally { order.updating = false; }
        return send(200, { orderId: order.id, clientSecret: checkout.client_secret, publishableKey: stripe.publishableKey });
      } else if (action === 'simulate-confirmation' && admin) {
        const order = job.orders.find((candidate) => candidate.id === data.id);
        if (!order) return fail(404, 'Pago no encontrado.');
        if (order.stripeAttempt) return fail(409, 'Solo Stripe puede confirmar esta orden de prueba.');
        if (order.status === 'canceled') return fail(409, 'El paquete esta cancelado.');
        if (order.kind === 'base' && job.basePayment === 'cash') return fail(409, 'La sesion ya se registro en efectivo.');
        order.status = 'confirmed';
        if (order.kind === 'base') job.basePayment = 'online';
      } else if (action === 'cash' && admin) {
        if (panel) return fail(409, 'Usa el registro de abonos del trabajo.');
        if (job.basePayment === 'online' || job.orders.some((order) => order.kind === 'base' && order.status === 'pending')) return fail(409, 'La sesion tiene un pago en linea registrado o pendiente.');
        job.basePayment = 'cash';
      } else if (action === 'reopen' && admin) {
        if (job.additionalSelection.length) return fail(409, 'La selecci\u00f3n original se conserva porque ya hay fotos adicionales confirmadas.');
        job.confirmed = false;
      } else if (action === 'deliver' && admin) {
        if (!job.confirmed) return fail(409, 'Primero debe confirmarse la seleccion.');
        if (panel && (job.uploading || finalPhotos.some((photo) => !job.edited.includes(photo)))) return fail(409, 'Sube la imagen editada de cada foto confirmada antes de entregar.');
        if (job.orders.some((order) => order.kind === 'extras' && order.status === 'pending')) {
          return fail(409, 'Resuelve el pago extra pendiente antes de publicar la entrega.');
        }
        job.delivered = true;
      } else {
        return fail(403, 'Accion no permitida para esta cuenta.');
      }
      await persist();
      return send(200, { ok: true });
    } catch {
      if (res.headersSent || res.destroyed) { res.destroy(); return; }
      return fail(500, 'No se pudo completar la prueba local.');
    }
  };
  return tls ? createSecureServer(tls, handler) : createServer(handler);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3417);
  const stripe = createStripeTest({ secret: process.env.STRIPE_TEST_SECRET_KEY, publishableKey: process.env.STRIPE_TEST_PUBLISHABLE_KEY });
  makeDemoServer({ stripe, stripeWebhookSecret: process.env.STRIPE_TEST_WEBHOOK_SECRET,
    stateFile: process.env.CLARISA_LOCAL_GALLERY_STATE_FILE, controlsFile: process.env.CLARISA_LOCAL_GALLERY_CONTROLS_FILE
  }).listen(port, '127.0.0.1', () => console.log(`Demo local: http://127.0.0.1:${port}/`));
}
