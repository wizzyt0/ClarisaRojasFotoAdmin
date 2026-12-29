import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function readGalleryControls(path) {
  if (!path) return { purchasesPaused: false, galleryBlocked: false };
  try {
    const { purchasesPaused, galleryBlocked } = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof purchasesPaused === 'boolean' && typeof galleryBlocked === 'boolean') return { purchasesPaused, galleryBlocked };
  } catch { /* A missing or invalid configured file must not reopen the portal. */ }
  return { purchasesPaused: true, galleryBlocked: true };
}

export function setGalleryControl(path, command) {
  if (!path) throw new Error('Configura CLARISA_LOCAL_GALLERY_CONTROLS_FILE con una ruta privada.');
  const state = readGalleryControls(path);
  if (command === 'status') return state;
  switch (command) {
    case 'pause-purchases': state.purchasesPaused = true; break;
    case 'resume-purchases': state.purchasesPaused = false; break;
    case 'block-gallery': state.galleryBlocked = true; break;
    case 'unblock-gallery': state.galleryBlocked = false; break;
    default: throw new Error('Usa status, pause-purchases, resume-purchases, block-gallery o unblock-gallery.');
  }
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600, flag: 'wx', flush: true });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
  return state;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { console.log(setGalleryControl(process.env.CLARISA_LOCAL_GALLERY_CONTROLS_FILE, process.argv[2])); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
