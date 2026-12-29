import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const chrome = process.env.CHROME_PATH;
assert.ok(chrome, 'Indica la ruta a Chrome.');
const panel = 'https://admin.clarisarojasfoto.com';
const worker = 'https://clarisa-particulares.mudjkdriver.workers.dev';
const fictitious = '10000000-0000-4000-8000-000000000001';
const browser = await chromium.launch({ executablePath: chrome, headless: true });
try {
  const publicPage = await browser.newPage();
  for (const path of ['/galeria-particular/', `/api/jobs/${fictitious}/zip`, '/index.html']) {
    const response = await publicPage.goto(worker + path);
    assert.equal(response.status(), 503);
    assert.match(response.headers()['cache-control'], /no-store/);
    assert.deepEqual(await response.json(), { error: 'La galeria no esta disponible por el momento.' });
  }
  console.log('Chrome: el Worker publicado bloquea la galeria, los assets y las descargas en Supabase real.');
  await publicPage.close();

  // Exercise the browser handoff without signing in to production or sending a real token.
  const context = await browser.newContext();
  await context.route(`${panel}/preview-panel-only`, (route) => route.fulfill({ contentType: 'text/html', body: `
    <section id="privateGalleryTab" class="hidden"></section>
    <script type="module">
      import { mountPrivateGallery } from '/preview-gallery-tab.js';
      mountPrivateGallery('${fictitious}', async () => 'fictitious-staff-token', '${worker}');
    </script>` }));
  const module = await readFile(new URL('../../js/private-gallery-tab.js', import.meta.url), 'utf8');
  await context.route(`${panel}/preview-gallery-tab.js`, (route) => route.fulfill({ contentType: 'text/javascript', body: module }));
  await context.route(`${worker}/private-gallery-panel?job=*`, (route) => route.fulfill({ contentType: 'text/html', body: `
    <p id="result">Esperando</p>
    <script>
      window.addEventListener('message', (event) => {
        if (event.source === window.opener && event.origin === '${panel}' && event.data?.type === 'private-gallery-auth'
          && event.data.token === 'fictitious-staff-token') document.querySelector('#result').textContent = 'Identidad recibida';
      });
      window.opener.postMessage({type:'private-gallery-token'}, '${panel}');
    </script>` }));
  const page = await context.newPage();
  await page.goto(`${panel}/preview-panel-only`);
  const waiting = page.waitForEvent('popup');
  await page.getByRole('button', { name: /Galer.a privada/ }).click();
  const popup = await waiting;
  await popup.getByText('Identidad recibida').waitFor();
  assert.equal(popup.url(), `${worker}/private-gallery-panel?job=${fictitious}`);
  console.log('Chrome: el panel abre la ventana de Particulares y transmite la sesion solo al origen previsto, sin ponerla en la URL.');
} finally { await browser.close(); }
