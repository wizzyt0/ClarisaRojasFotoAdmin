import { boundedImage, renderWithImages } from './worker.mjs';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const empty = (status) => new Response(null, { status, headers });
const encode = new TextEncoder();

export async function signedTestEvent(bytes, signature, secret) {
  if (!/^whsec_[A-Za-z0-9]+$/.test(secret ?? '')) return false;
  const parts = (signature ?? '').split(',').map((part) => part.trim());
  const times = parts.filter((part) => part.startsWith('t='));
  if (times.length !== 1 || !/^t=\d{1,12}$/.test(times[0])) return false;
  const time = times[0].slice(2);
  if (Math.abs(Date.now() / 1000 - Number(time)) > 300) return false;
  const prefix = encode.encode(`${time}.`);
  const signed = new Uint8Array(prefix.length + bytes.length);
  signed.set(prefix);
  signed.set(bytes, prefix.length);
  const key = await crypto.subtle.importKey('raw', encode.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  for (const part of parts) {
    if (!/^v1=[a-f0-9]{64}$/i.test(part)) continue;
    const digest = Uint8Array.from(part.slice(3).match(/../g), (pair) => parseInt(pair, 16));
    if (!await crypto.subtle.verify('HMAC', key, digest, signed)) continue;
    try {
      const event = JSON.parse(new TextDecoder().decode(bytes));
      return event?.object === 'event' && event.livemode === false;
    } catch { return false; }
  }
  return false;
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    try {
      if (request.method === 'POST' && pathname === '/api/stripe-webhook') {
        if (!env.STRIPE_WEBHOOK_SECRET || !env.STRIPE_EVENTS) return empty(503);
        const bytes = request.body && await boundedImage(request.body, 512 * 1024);
        if (bytes === null && request.body) return empty(413);
        const signature = request.headers.get('Stripe-Signature');
        if (!bytes?.length || !await signedTestEvent(bytes, signature, env.STRIPE_WEBHOOK_SECRET)) return empty(400);
        return env.STRIPE_EVENTS.fetch('https://stripe-events.internal/test', {
          method: 'POST', body: bytes, headers: { 'Stripe-Signature': signature }
        });
      }
      if (!env.INTERNAL_TOKEN || request.headers.get('X-Particulares-Internal') !== env.INTERNAL_TOKEN) return empty(404);
      const jobId = pathname.match(/^\/staff\/([a-f0-9-]+)$/i)?.[1];
      if (request.method === 'GET' && uuid.test(jobId ?? '')) {
        const authorization = request.headers.get('Authorization') ?? '';
        if (!/^Bearer [A-Za-z0-9._-]{12,4096}$/i.test(authorization)) return empty(403);
        const auth = await env.AUTH_USER.fetch('https://auth.internal/user', { headers: { Authorization: authorization } });
        if (!auth.ok) {
          await auth.body?.cancel();
          return empty(auth.status >= 500 ? 503 : 403);
        }
        const { id } = await auth.json();
        if (!uuid.test(id ?? '')) return empty(403);
        const data = await env.GALLERY_DATA.fetch(`https://gallery-data.internal/staff/${id}/${jobId}`);
        if (!data.ok) {
          await data.body?.cancel();
          return empty(data.status >= 500 ? 503 : 403);
        }
        const job = await data.json();
        if (job.id !== jobId || job.job_type !== 'PHOTO_SESSION' || !uuid.test(job.client_id ?? '')) return empty(403);
        return Response.json(job, { headers });
      }
      const width = pathname === '/images/thumb' ? 400 : pathname === '/images/preview' ? 1200 : 0;
      if (request.method !== 'POST' || !width) return empty(404);
      if (!request.body || request.headers.get('Content-Type') !== 'image/jpeg') return empty(400);
      const image = await boundedImage(request.body, 12 * 1024 * 1024);
      if (!image) return empty(413);
      if (image[0] !== 255 || image[1] !== 216 || image[2] !== 255) return empty(400);
      const mark = await env.MEDIA_ASSETS.get('marca.png');
      if (!mark || !env.IMAGES) return empty(503);
      const result = await renderWithImages({ image: new Blob([image]).stream(), mark: mark.body, width, images: env.IMAGES });
      if (!result.ok || result.headers.get('Content-Type') !== 'image/jpeg' || !result.body) return empty(502);
      const bytes = await boundedImage(result.body);
      if (!bytes?.length) return empty(502);
      return new Response(bytes, { headers: { ...headers, 'Content-Type': 'image/jpeg' } });
    } catch {
      return empty(503);
    }
  }
};
