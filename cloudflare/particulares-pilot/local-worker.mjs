import { createPilot } from './worker.mjs';

// Local substitute for the Images draw operation, which workerd does not emulate.
export default createPilot(({ image, mark, width, localImages }) => {
  const body = new FormData();
  return Promise.all([new Response(image).blob(), new Response(mark).blob()]).then(([source, watermark]) => {
    body.set('source', source);
    body.set('mark', watermark);
    body.set('width', String(width));
    return localImages.fetch('http://local-images.invalid/', { method: 'POST', body });
  });
});
