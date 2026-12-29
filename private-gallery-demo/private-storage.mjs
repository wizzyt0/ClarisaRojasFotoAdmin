import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const processor = fileURLToPath(new URL('./bake-fixtures.swift', import.meta.url));
const keyPattern = /^[0-9a-f-]{36}\/(original|preview|thumb|edited)\/[1-9][0-9]*\.jpg$/i;
const awsEnvironment = () => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith('AWS_') ||
    ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY'].includes(key))),
  AWS_EC2_METADATA_DISABLED: 'true'
});

export function privateStorage({ directory, endpoint, bucket, runId = randomUUID(), processImage }) {
  const remote = Boolean(endpoint || bucket);
  if (remote && (!/^https:\/\/[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(endpoint ?? '') || !/^clarisa-[a-z0-9-]+-test$/.test(bucket ?? ''))) {
    throw new Error('R2 requiere un endpoint R2 y un bucket de pruebas separado clarisa-*-test.');
  }
  const object = (key) => {
    if (!keyPattern.test(key)) throw new Error('Ruta de foto no valida.');
    return remote ? `s3://${bucket}/galerias-particulares/${runId}/${key}` : join(directory, key);
  };
  const aws = (...args) => exec('aws', ['s3', 'cp', ...args, '--endpoint-url', endpoint, '--region', 'auto', '--no-progress', '--only-show-errors'],
    { encoding: 'buffer', timeout: 30000, maxBuffer: 16 * 1024 * 1024, env: awsEnvironment() });
  return {
    remote, processImage,
    async write(key, filename) {
      const path = object(key);
      if (remote) await aws(filename, path, '--content-type', 'image/jpeg', '--storage-class', 'STANDARD');
      else {
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        await writeFile(path, await readFile(filename), { mode: 0o600 });
      }
    },
    async read(key) {
      const path = object(key);
      return remote ? (await aws(path, '-')).stdout : readFile(path);
    }
  };
}

export async function storePhoto(storage, jobId, id, bytes, edited) {
  // Decode locally and bake both proof sizes before making either visible.
  const directory = await mkdtemp(join(tmpdir(), 'clarisa-gallery-photo-'));
  try {
    const input = join(directory, 'input.jpg');
    await writeFile(input, bytes, { mode: 0o600 });
    if (storage.processImage) await storage.processImage(input, directory, edited);
    else await exec('swift', ['-module-cache-path', join(tmpdir(), 'clarisa-gallery-swift'), processor, input, directory, 'single', edited ? 'edited' : 'proof'], { timeout: 60000 });
    const variants = edited ? ['edited'] : ['original', 'preview', 'thumb'];
    for (const variant of variants) {
      await storage.write(`${jobId}/${variant}/${id}.jpg`, variant === 'original' ? input : join(directory, `${variant}.jpg`));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
