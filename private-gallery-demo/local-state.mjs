import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

export function readLocalGalleryState(path) {
  if (!path) return null;
  try {
    const state = JSON.parse(readFileSync(path, 'utf8'));
    if (state.version !== 1 || !state.jobs || !Array.isArray(state.credentials)) {
      throw new Error('Archivo de estado local de galeria invalido.');
    }
    return state;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export function writeLocalGalleryState(path, jobs, credentials) {
  if (!path) return;
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const data = JSON.stringify({ version: 1, jobs, credentials }, (key, value) =>
      key === 'updating' || key === 'uploading' ? undefined : value);
    writeFileSync(temporary, data, { mode: 0o600, flag: 'wx', flush: true });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}
