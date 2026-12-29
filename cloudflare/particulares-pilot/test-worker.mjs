import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import sharp from 'sharp';

const run = promisify(execFile);
const remote = process.argv.includes('--r2-test');
const realImages = process.argv.includes('--images-real');
const artifact = process.env.CLARISA_WORKER_PILOT_ARTIFACT;
const endpoint = process.env.CLARISA_TEST_R2_ENDPOINT;
const ids = [1, 2, 3];
const prefix = `piloto-worker-particulares/${randomUUID()}`;
if (remote) {
  assert.equal(process.env.CLARISA_TEST_R2_BUCKET, 'clarisa-fotos-test');
  assert.match(endpoint ?? '', /^https:\/\/[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/);
  assert.equal(process.env.AWS_PROFILE, 'clarisa-r2-test');
  for (const key of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN']) assert.ok(!process.env[key]);
}
if (realImages) {
  assert.ok(remote, 'Images real requiere --r2-test.');
  assert.equal(process.env.CLARISA_IMAGES_QUOTA_VERIFIED, 'yes', 'Primero verifica la cuota de Cloudflare.');
  assert.equal(process.env.CLOUDFLARE_ACCOUNT_ID, new URL(endpoint).hostname.split('.')[0]);
  assert.ok(process.env.CLARISA_WRANGLER_MODULE, 'Indica el modulo de Wrangler autenticado.');
}

const directory = await mkdtemp(join(tmpdir(), 'clarisa-worker-photo-'));
const token = randomBytes(24).toString('hex');
const s3 = `s3://clarisa-fotos-test/${prefix}/`;
const aws = (...args) => run('aws', ['s3', ...args, '--endpoint-url', endpoint, '--region', 'auto', '--only-show-errors',
  ...(args[0] === 'cp' ? ['--no-progress'] : [])], {
  env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith('AWS_') || ['PATH', 'HOME', 'TMPDIR'].includes(key))),
  timeout: 25000
});
const localPath = (key) => join(directory, key);
async function stage(key, bytes, contentType) {
  if (!remote) return bytes;
  const path = localPath(key);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
  await aws('cp', path, s3 + key, '--content-type', contentType, '--storage-class', 'STANDARD');
  const copy = `${path}.from-r2`;
  await aws('cp', s3 + key, copy);
  const downloaded = await readFile(copy);
  assert.ok(downloaded.equals(bytes), `R2 altero ${key}`);
  return downloaded;
}

async function emulateDraw(request) {
  const form = await request.formData();
  const width = Number(form.get('width'));
  assert.ok([400, 1200].includes(width));
  const source = Buffer.from(await form.get('source').arrayBuffer());
  const mark = Buffer.from(await form.get('mark').arrayBuffer());
  const resized = await sharp(source).autoOrient().resize({ width, withoutEnlargement: true }).toBuffer({ resolveWithObject: true });
  const stamp = await sharp(mark).resize({ width: Math.min(Math.round(width * 0.42), resized.info.width - 20), withoutEnlargement: true })
    .png().toBuffer({ resolveWithObject: true });
  const jpeg = await sharp(resized.data).composite([{ input: stamp.data,
    top: resized.info.height - stamp.info.height - 10, left: resized.info.width - stamp.info.width - 10 }]).jpeg({ quality: 85 }).toBuffer();
  return new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg' } });
}

async function verifyMark(jpeg, source, maxWidth) {
  const marked = await sharp(jpeg).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = marked.info;
  assert.ok(width <= maxWidth);
  const resized = await sharp(source).autoOrient().resize({ width: maxWidth, withoutEnlargement: true }).removeAlpha().raw().toBuffer();
  assert.equal(marked.data.length, resized.length);
  let newRed = 0;
  const isRed = (bytes, i) => bytes[i] >= 135 && bytes[i + 1] <= 85 && bytes[i + 2] <= 110;
  for (let y = Math.max(0, height - Math.ceil(width * 0.15)); y < height; y++) {
    for (let x = Math.floor(width * 0.5); x < width; x++) {
      const i = (y * width + x) * channels;
      if (isRed(marked.data, i) && !isRed(resized, i)) newRed++;
    }
  }
  assert.ok(newRed >= 100, 'No se detecto la marca incrustada en los pixeles de la prueba');
}

let worker, imagesProxy, startedRemote = false;
try {
  const entry = realImages ? './worker.mjs' : './local-worker.mjs';
  const bundle = await build({ entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
    bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022' });
  if (realImages) {
    const { startRemoteProxySession } = await import(process.env.CLARISA_WRANGLER_MODULE);
    imagesProxy = await startRemoteProxySession({ IMAGES: { type: 'images', remote: true } }, {
      workerName: `clarisa-img-test-${randomUUID()}`
    });
    await imagesProxy.ready;
  }
  worker = new Miniflare(convertV4MiniflareOptions({ host: '127.0.0.1', port: 0, modules: true, script: bundle.outputFiles[0].text,
    compatibilityDate: '2026-12-01', bindings: { PILOT_TOKEN: token },
    r2Buckets: { PARTICULARES_TEST: 'particulares-worker-pilot-local' },
    ...(realImages ? { images: { binding: 'IMAGES', remoteProxyConnectionString: imagesProxy.remoteProxyConnectionString } }
      : { serviceBindings: { LOCAL_IMAGES: emulateDraw } }) }));
  const bucket = await worker.getR2Bucket('PARTICULARES_TEST');
  const request = (path, method = 'GET', authed = true) => worker.dispatchFetch(`https://particulares-pilot.test${path}`, {
    method, headers: authed ? { Authorization: `Bearer ${token}` } : {}
  });
  assert.equal((await request('/zip')).status, 409);
  const stamp = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="420" height="90">
    <rect width="420" height="90" rx="8" fill="#a6192b" fill-opacity="0.95"/>
    <text x="24" y="56" font-family="sans-serif" font-size="26" font-weight="bold" fill="white">CLARISA ROJAS / PRUEBA</text></svg>`)).png().toBuffer();
  startedRemote = remote;
  await bucket.put('assets/marca.png', await stage('assets/marca.png', stamp, 'image/png'));
  const sizes = [];
  const edited = new Map();
  for (const id of ids) {
    const source = await readFile(new URL(`../../private-gallery-demo/fixtures/final-${id}.jpg`, import.meta.url));
    const final = await sharp(source).resize({ width: 950, withoutEnlargement: true }).jpeg({ quality: 92 }).toBuffer();
    edited.set(id, final);
    await bucket.put(`original/${id}.jpg`, await stage(`original/${id}.jpg`, source, 'image/jpeg'));
    await bucket.put(`edited/${id}.jpg`, await stage(`edited/${id}.jpg`, final, 'image/jpeg'));
    const prepared = await request(`/prepare/${id}`, 'POST');
    assert.equal(prepared.status, 204, (await prepared.text()).slice(0, 600));
    for (const [variant, width] of [['thumb', 400], ['proof', 1200]]) {
      assert.equal((await request(`/${variant}/${id}`, 'GET', false)).status, 401);
      const response = await request(`/${variant}/${id}`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      const bytes = await stage(`${variant}/${id}.jpg`, Buffer.from(await response.arrayBuffer()), 'image/jpeg');
      await verifyMark(bytes, source, width);
      sizes.push(bytes.length);
    }
    assert.equal((await request(`/original/${id}`)).status, 404);
    console.log(`Foto ficticia ${id}: marca incrustada verificada en miniatura y prueba (${realImages ? 'Cloudflare Images real' : 'simulacion local'}).`);
  }
  assert.ok(sizes.every((bytes, i) => i % 2 === 1 || bytes < sizes[i + 1]));
  assert.equal((await request('/zip', 'GET', false)).status, 401);
  const response = await request('/zip');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/zip');
  const zip = await stage('entrega.zip', Buffer.from(await response.arrayBuffer()), 'application/zip');
  const archive = localPath('verified.zip');
  await writeFile(archive, zip);
  await run('/usr/bin/unzip', ['-tq', archive]);
  const { stdout } = await run('/usr/bin/unzip', ['-Z', '-1', archive]);
  assert.deepEqual(stdout.trim().split('\n'), ids.map((n) => `editada-${n}.jpg`));
  for (const id of ids) {
    const { stdout: bytes } = await run('/usr/bin/unzip', ['-p', archive, `editada-${id}.jpg`], { encoding: 'buffer' });
    assert.ok(bytes.equals(edited.get(id)), 'El ZIP no coincide con la editada');
  }
  if (remote) {
    const url = `${endpoint}/clarisa-fotos-test/${prefix}`;
    for (const key of ['original/1.jpg', 'proof/1.jpg', 'entrega.zip']) {
      const unsigned = await fetch(`${url}/${key}`, { redirect: 'error', signal: AbortSignal.timeout(10000) });
      assert.ok([400, 401, 403].includes(unsigned.status), `El objeto acepto acceso sin autenticar: ${unsigned.status}`);
      assert.doesNotMatch(unsigned.headers.get('content-type') ?? '', /image\/jpeg|application\/zip/);
      await unsigned.body?.cancel();
    }
    console.log('R2 privado: originales, pruebas y ZIP comprobados por lectura autenticada; acceso sin credenciales rechazado.');
  }
  if (artifact) await writeFile(artifact, zip, { mode: 0o600, flag: 'wx' });
  console.log(`ZIP integro (${zip.length} bytes): contiene exactamente las 3 editadas, sin originales ni pruebas.`);
} finally {
  try {
    if (worker) {
      await worker.dispose();
      console.log('Emulador de Workers cerrado.');
    }
  } finally {
    try {
      if (imagesProxy) await imagesProxy.dispose();
    } finally {
      try {
        if (startedRemote) { await aws('rm', s3, '--recursive'); console.log('Prefijo ficticio borrado de clarisa-fotos-test.'); }
      } finally { await rm(directory, { recursive: true, force: true }); }
    }
  }
}
