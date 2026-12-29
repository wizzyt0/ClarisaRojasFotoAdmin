import { ZipWriter } from '@zip.js/zip.js/lib/zip-core-writer.js';

const sampleIds = [1, 2, 3];
const variants = { thumb: 400, proof: 1200 };
const privateHeaders = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };

export async function renderWithImages({ image, mark, width, images }) {
  const result = await images.input(image).transform({ width, fit: 'scale-down' })
    .draw(images.input(mark).transform({ width: Math.round(width * 0.42), fit: 'scale-down' }), { bottom: 10, right: 10 })
    .output({ format: 'image/jpeg', quality: 85 });
  return result.response();
}

export function zipResponse(bucket, waitUntil, entries = sampleIds.map((id) => [`editada-${id}.jpg`, `edited/${id}.jpg`]), authorize = async () => true) {
  const { readable, writable } = new TransformStream();
  const output = writable.getWriter();
  // Keep control of the outer stream so failure cannot look like a complete ZIP.
  const writer = new ZipWriter(new WritableStream({ write: (chunk) => output.write(chunk) }), { useWebWorkers: false, bufferedWrite: false });
  waitUntil((async () => {
    try {
      for (const [filename, key] of entries) {
        if (!await authorize()) throw new Error('Acceso revocado.');
        const file = await bucket.get(key);
        if (!file) throw new Error('Entrega incompleta.');
        await writer.add(filename, { readable: file.body, size: file.size }, { level: 0 });
      }
      await writer.close();
      await output.close();
    } catch (error) {
      await output.abort(error).catch(() => {});
    }
  })());
  return new Response(readable, { headers: { ...privateHeaders, 'Content-Type': 'application/zip',
    'Content-Disposition': 'attachment; filename="particulares-piloto.zip"' } });
}

export async function boundedImage(stream, limit = 3 * 1024 * 1024) {
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

// This is a test-only worker: a disposable token and fixed, fictitious object IDs.
export function createPilot(render = renderWithImages) {
  return {
    async fetch(request, env, ctx) {
      const { pathname } = new URL(request.url);
      if (!env.PILOT_TOKEN || request.headers.get('Authorization') !== `Bearer ${env.PILOT_TOKEN}`) {
        return new Response('Acceso no autorizado.', { status: 401, headers: privateHeaders });
      }
      const objects = env.PARTICULARES_TEST;
      const prepare = pathname.match(/^\/prepare\/([1-3])$/);
      if (request.method === 'POST' && prepare) {
        const [, id] = prepare;
        for (const [variant, width] of Object.entries(variants)) {
          const [original, mark] = await Promise.all([objects.get(`original/${id}.jpg`), objects.get('assets/marca.png')]);
          if (!original || !mark) return new Response('Muestra no encontrada.', { status: 404, headers: privateHeaders });
          const result = await render({ image: original.body, mark: mark.body, width, images: env.IMAGES, localImages: env.LOCAL_IMAGES });
          if (!result.ok || !result.body || result.headers.get('Content-Type') !== 'image/jpeg') {
            return new Response('No se genero la prueba.', { status: 502, headers: privateHeaders });
          }
          const bytes = await boundedImage(result.body);
          if (!bytes?.length) return new Response('La prueba excede el limite.', { status: 502, headers: privateHeaders });
          await objects.put(`${variant}/${id}.jpg`, bytes, { httpMetadata: { contentType: 'image/jpeg' } });
        }
        return new Response(null, { status: 204, headers: privateHeaders });
      }
      const sample = pathname.match(/^\/(thumb|proof)\/([1-3])$/);
      if (request.method === 'GET' && sample) {
        const object = await objects.get(`${sample[1]}/${sample[2]}.jpg`);
        if (object) return new Response(object.body, { headers: { ...privateHeaders, 'Content-Type': 'image/jpeg' } });
      }
      if (request.method === 'GET' && pathname === '/zip') {
        for (const id of sampleIds) {
          if (!await objects.head(`edited/${id}.jpg`)) {
            return new Response('Entrega incompleta.', { status: 409, headers: privateHeaders });
          }
        }
        return zipResponse(objects, ctx.waitUntil.bind(ctx));
      }
      return new Response('No encontrado.', { status: 404, headers: privateHeaders });
    }
  };
}

export default createPilot();
