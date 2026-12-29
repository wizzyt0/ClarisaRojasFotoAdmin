const login = document.querySelector('#login');
const workspace = document.querySelector('#workspace');
const logout = document.querySelector('#logout');
const status = document.querySelector('#status');
const passwordStep = document.querySelector('#password-step');
let actor;
let temporary;
let job;
let busy = false;
let checkout;
let stripeScript;
const panel = location.pathname === '/private-gallery-panel';
const panelOrigin = document.documentElement.dataset.panelOrigin || location.origin;
const panelHost = parent !== window ? parent : window.opener;
const portal = location.pathname === '/galeria-particular/';
const requestedJob = new URLSearchParams(location.search).get('job');
const forcedJob = ['familiar', 'retratos'].includes(requestedJob) || /^[0-9a-f-]{36}$/i.test(requestedJob ?? '') ? requestedJob : null;
let jobId = forcedJob;
const paymentLabels = { cash: 'Efectivo registrado', online: 'Simulado en l&iacute;nea' };
const orderLabels = { pending: 'Pago pendiente', confirmed: 'Pagado', refunded: 'Reembolsado' };
const defaultBundles = [5, 10, 20];

async function api(path, data) {
  const upload = data instanceof File;
  const headers = panel ? { 'X-Gallery-Staff': '1' } : {};
  if (data !== undefined) headers['Content-Type'] = upload ? 'image/jpeg' : 'application/json';
  const response = await fetch(`/api/${path}`, data === undefined ? { headers } : {
    method: 'POST', headers, body: upload ? data : JSON.stringify(data)
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}

const htmlText = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const staffQuery = panel ? '?staff=1' : '';

function orderLabel(order) {
  return order.kind === 'base' ? 'Pago de sesi&oacute;n' : `Paquete de ${extraLabel(order.quantity)}`;
}

function extraLabel(quantity) {
  return `${quantity} ${quantity === 1 ? 'foto' : 'fotos'} extra`;
}

function extraButton(quantity, label, primary = false) {
  return `<button ${primary ? 'class="primary"' : ''} data-command="${job.stripeEnabled ? 'stripe-checkout' : 'order'}" data-kind="extras" data-quantity="${quantity}">${label}</button>`;
}

function render() {
  login.hidden = panel || Boolean(actor);
  logout.hidden = panel || !actor;
  passwordStep.hidden = !temporary;
  workspace.hidden = !actor || !job || temporary;
  if (!actor || !job || temporary) {
    workspace.replaceChildren();
    return;
  }
  const admin = actor === 'admin';
  const endpoint = `/api/jobs/${jobId}`;
  const additional = job.additionalSelection ?? [];
  const remaining = job.additionalRemaining ?? 0;
  const pendingExtra = job.orders.some((order) => order.kind === 'extras' && order.status === 'pending');
  const canSetIncluded = Array.isArray(job.includedOptions) && (job.canEditIncluded ?? (!job.accessIssued && !job.delivered));
  const orderList = job.orders.filter((order) => Object.hasOwn(orderLabels, order.status)).map((order) => {
    const command = order.stripe ? 'stripe-status' : admin ? 'simulate-confirmation' : '';
    const action = command === 'stripe-status' ? 'Verificar con Stripe' : 'Simular confirmaci&oacute;n';
    const pending = order.status === 'pending';
    const verify = command && pending ? `<button data-command="${command}" data-order="${order.id}">${action}</button>` : '';
    const cancel = pending && order.kind === 'extras' ? `<button data-command="cancel-extra" data-order="${order.id}">Cancelar paquete</button>` : '';
    return `<li><span>${orderLabel(order)} &middot; <strong>${orderLabels[order.status]}</strong></span><div class="order-actions">${verify}${cancel}</div></li>`;
  }).join('');
  const extraButtons = !job.confirmed || Array.isArray(job.additionalSelection)
    ? job.bundles.map((quantity) => extraButton(quantity, job.confirmed ? `Comprar ${extraLabel(quantity)}` : `${job.stripeEnabled ? 'Probar Stripe:' : 'Simular compra de'} ${extraLabel(quantity)}`)).join('') : '';
  const proofs = job.proofs.map((photo) => {
    const image = `<img src="${endpoint}/${job.managed ? 'thumb' : 'proof'}/${photo}${staffQuery}" alt="Prueba ${photo} con marca de agua" width="506" height="506" loading="lazy">`;
    const original = job.selection.includes(photo);
    const added = additional.includes(photo);
    const photoStage = added ? (job.delivered ? 'Selecci&oacute;n adicional' : 'Adicional por editar')
      : original ? (job.confirmed ? 'Selecci&oacute;n original' : 'Borrador') : '';
    if (admin || job.confirmed && (original || added || !remaining)) {
      return `<figure class="photo">${image}<figcaption>Foto ${photo}${photoStage ? ` &middot; ${photoStage}` : ''}</figcaption>${job.managed && admin && !job.delivered && (original && job.confirmed || added) ? `<label class="photo-caption">${job.edited.includes(photo) ? 'Reemplazar editada' : 'Subir editada'} <input type="file" accept="image/jpeg" data-edit-photo="${photo}"></label>` : ''}</figure>`;
    }
    return `<figure class="photo photo-choice"><label>${image}<span class="photo-caption"><input type="checkbox" name="photos" value="${photo}" aria-label="Foto ${photo}" ${original ? 'checked' : ''}> Foto ${photo}</span></label><a class="photo-caption" href="${endpoint}/proof/${photo}" target="_blank" rel="noopener">Ampliar foto ${photo}</a></figure>`;
  }).join('');
  const finals = job.finals.map((photo) => `<figure class="photo"><img src="${endpoint}/final/${photo}${staffQuery}" alt="Foto editada ${photo}" width="506" height="506"><figcaption><a href="${endpoint}/final/${photo}?download=1${panel ? '&amp;staff=1' : ''}">Descargar foto ${photo}</a></figcaption></figure>`).join('');
  workspace.innerHTML = `
    <div class="page-head">
      <div><p class="eyebrow">${admin ? 'Administraci&oacute;n' : 'Mi galer&iacute;a'}</p><h1>${htmlText(job.name)}</h1></div>
      <span class="chip">${job.included === null ? 'Sin galer&iacute;a' : job.delivered ? 'Entregado' : job.confirmed ? 'Selecci&oacute;n confirmada' : 'En selecci&oacute;n'}</span>
    </div>
    ${admin ? `<div class="actions">${panel ? '' : `<label class="job-picker">Trabajo <select id="job-picker"><option value="familiar" ${jobId === 'familiar' ? 'selected' : ''}>Sesi&oacute;n familiar</option><option value="retratos" ${jobId === 'retratos' ? 'selected' : ''}>Retratos de estudio</option></select></label>`}${job.included !== null ? `<button type="button" data-command="issue-access">Generar acceso temporal</button>${panel ? '<button type="button" data-command="revoke-access">Revocar acceso</button>' : ''}` : ''}</div><output id="issued-access" hidden></output>
    <section class="band" aria-labelledby="gallery-settings"><h2 id="gallery-settings">${job.included === null ? 'Nueva galer&iacute;a' : 'Configuraci&oacute;n de galer&iacute;a'}</h2>
      ${canSetIncluded ? `<form id="gallery-setup" class="actions"><label for="included-photos">Fotos incluidas</label><select id="included-photos" name="included" required><option value="">Selecciona</option>${job.includedOptions.map((value) => `<option value="${value}" ${value === job.included ? 'selected' : ''}>${value}</option>`).join('')}</select><button class="primary" type="submit">${job.included === null ? 'Crear galer&iacute;a' : 'Guardar cupo'}</button></form>` : `<p>Fotos incluidas: <strong>${job.included}</strong></p>`}
      <p id="gallery-feedback" aria-live="polite"></p>
    </section>${panel && job.included !== null && !job.delivered ? '<label class="job-picker">Subir originales JPG <input id="gallery-originals" type="file" accept="image/jpeg" multiple></label>' : ''}` : ''}
    ${job.included !== null && !job.delivered ? `<section class="band" aria-labelledby="payments"><h2 id="payments">Pagos de prueba</h2>
      ${job.managed ? (admin ? '<button data-command="show-deposits">Ver abonos del trabajo</button>' : '') : `<p>Pago de la sesi&oacute;n: <strong>${paymentLabels[job.basePayment] || 'Sin confirmar'}</strong></p><div class="actions">${admin ? (!job.basePayment && !job.orders.some((order) => order.kind === 'base') ? '<button data-command="cash">Registrar efectivo</button>' : '') : job.purchasesPaused || job.basePayment || job.orders.some((order) => order.kind === 'base') ? '' : '<button data-command="order" data-kind="base">Simular pago de sesi&oacute;n</button>'}</div>`}
      ${job.purchasesPaused ? '<p>Las compras nuevas est&aacute;n en pausa.</p>' : !admin && extraButtons ? `<div class="extra-shop"><h3>Comprar fotos extra</h3><div class="actions">${extraButtons}</div></div>` : ''}
      ${orderList ? `<ul class="orders">${orderList}</ul>` : ''}
      <div id="stripe-checkout"></div>
    </section>` : ''}
    ${job.proofs.length ? `<section class="band" aria-labelledby="proofs"><div class="page-head"><div><h2 id="proofs">${job.delivered ? 'Archivo interno de pruebas' : 'Fotos de prueba'}</h2>${admin ? '' : `<p>Tu paquete incluye ${job.included} ${job.included === 1 ? 'foto' : 'fotos'}.</p>`}
      ${job.confirmed ? `<p>Selecci&oacute;n original: <strong>${job.selection.length}</strong> &middot; Adicionales confirmadas: <strong>${additional.length}</strong></p><p id="additional-counter" aria-live="polite">${!admin && remaining ? `Puedes elegir hasta ${remaining} fotos adicionales.` : !admin && pendingExtra ? 'Podr&aacute;s elegir m&aacute;s fotos cuando se confirme el pago.' : ''}</p>` : `<p id="counter" aria-live="polite">${job.selection.length} de ${job.limit} ediciones</p>`}</div></div>
      <div class="over-limit" id="over-limit" hidden><p id="extra-message" aria-live="polite"></p><div id="extra-suggestion" class="actions"></div><p class="payment-note" id="extra-payment-note" hidden>Tarjeta de cr&eacute;dito en modo de prueba. OXXO a&uacute;n no est&aacute; habilitado.</p></div>
      <div class="grid">${proofs}</div>
      <div class="actions">${admin ? (job.confirmed && !job.delivered ? `${additional.length ? '' : '<button data-command="reopen">Reabrir selecci&oacute;n</button>'}<button data-command="deliver" class="primary" ${pendingExtra ? 'disabled' : ''}>Publicar entrega ficticia</button>${pendingExtra ? '<span>Resuelve el pago extra pendiente antes de entregar.</span>' : ''}` : '') : (job.confirmed ? `${pendingExtra ? '<button data-command="refresh">Actualizar pagos y cupo</button>' : ''}${remaining ? '<button data-command="additional-selection" class="primary" disabled>Confirmar fotos adicionales</button>' : ''}` : '<button data-command="clear-selection">Borrar selecci&oacute;n</button><button data-command="selection">Guardar borrador</button><button data-command="selection" data-confirm="true" class="primary">Confirmar selecci&oacute;n</button>')}</div>
    </section>` : ''}
    ${job.delivered ? `<section class="band" aria-labelledby="finals"><div class="page-head"><h2 id="finals">Fotos editadas</h2><a class="primary link-button" href="${endpoint}/zip${staffQuery}">Descargar ZIP</a></div><div class="grid">${finals}</div></section>` : ''}`;
}

async function refresh(draft = null, { reconcilePayments = false } = {}) {
  checkout?.destroy();
  checkout = undefined;
  job = null;
  render();
  if (!actor || temporary) return;
  jobId ||= actor === 'cliente-b' ? 'retratos' : 'familiar';
  job = await api(`jobs/${jobId}`);
  if (reconcilePayments && !job.delivered) {
    const pending = job.orders.filter((order) => order.stripe && order.status === 'pending');
    const results = await Promise.allSettled(pending.map(({ id }) => api(`jobs/${jobId}/stripe-status`, { id })));
    if (results.some((result) => result.status === 'fulfilled' && result.value.confirmed)) {
      job = await api(`jobs/${jobId}`);
    }
  }
  job.bundles ??= defaultBundles;
  render();
  if (draft && (!job.confirmed || job.additionalRemaining > 0)) {
    for (const input of workspace.querySelectorAll('input[name=photos]')) input.checked = draft.includes(Number(input.value));
  }
  updateSelection();
}

async function run(fn) {
  if (busy) return;
  busy = true;
  status.textContent = '';
  try { await fn(); } catch (error) { status.textContent = error.message; }
  finally { busy = false; }
}

async function changeActor(credentials) {
  ({ actor, temporary } = await api('session', credentials));
  jobId = forcedJob;
  await refresh(null, { reconcilePayments: true });
}

function picks() {
  return [...workspace.querySelectorAll('input[name=photos]:checked')].map((input) => Number(input.value));
}

function updateSelection() {
  if (!job || actor === 'admin' || job.delivered) return;
  const count = picks().length;
  if (job.confirmed) {
    const remaining = job.additionalRemaining ?? 0;
    if (!remaining) return;
    workspace.querySelector('[data-command="additional-selection"]').disabled = !count || count > remaining;
    for (const input of workspace.querySelectorAll('input[name=photos]')) input.disabled = !input.checked && count >= remaining;
    workspace.querySelector('#additional-counter').textContent = count ? `${count} de ${remaining} fotos adicionales elegidas.` : `Puedes elegir hasta ${remaining} fotos adicionales.`;
    return;
  }
  const extra = count - job.limit;
  workspace.querySelector('#counter').textContent = `${count} de ${job.limit} ediciones`;
  workspace.querySelector('[data-confirm="true"]').disabled = extra > 0;
  workspace.querySelector('[data-command="selection"]:not([data-confirm])').disabled = extra > 0;
  const notice = workspace.querySelector('#over-limit');
  notice.hidden = extra < 0;
  const message = workspace.querySelector('#extra-message');
  const suggestion = workspace.querySelector('#extra-suggestion');
  const paymentNote = workspace.querySelector('#extra-payment-note');
  paymentNote.hidden = true;
  if (extra < 0) {
    message.textContent = '';
    suggestion.replaceChildren();
    return;
  }
  const quantity = job.bundles.find((bundle) => bundle >= Math.max(1, extra)) ?? job.bundles.at(-1);
  const pending = job.orders.some((order) => order.kind === 'extras' && order.status === 'pending' && order.quantity >= Math.max(1, extra));
  const included = job.included === 1 ? 'tu foto incluida' : `tus ${job.included} fotos incluidas`;
  const paidExtras = job.limit - job.included;
  const extras = paidExtras === 1 ? ' y tu foto extra' : paidExtras > 1 ? ` y tus ${paidExtras} fotos extra` : '';
  const overflow = extra === 1 ? ' Marcaste una foto m\u00e1s.' : extra > 1 ? ` Marcaste ${extra} fotos m\u00e1s.` : '';
  const next = pending ? 'Ya tienes un paquete extra pendiente de pago.' : job.purchasesPaused ? 'Las compras nuevas est\u00e1n en pausa.' : '\u00bfTe gust\u00f3 alguna otra foto? Puedes comprar un paquete adicional aqu\u00ed mismo.';
  message.textContent = `Ya elegiste ${included}${extras}.${overflow} ${next}`;
  suggestion.innerHTML = pending || job.purchasesPaused ? '' : extraButton(quantity, `Comprar ${extraLabel(quantity)} (prueba)`, true);
  paymentNote.hidden = pending || job.purchasesPaused;
}

document.querySelector('#admin-login').addEventListener('click', () => run(() => changeActor({ actor: 'admin' })));
document.querySelector('#customer-login').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const credentials = Object.fromEntries(new FormData(form));
  form.reset();
  run(() => changeActor(credentials));
});
document.querySelector('#password-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  form.reset();
  run(async () => { ({ actor, temporary } = await api('password', data)); await refresh(); });
});
logout.addEventListener('click', () => run(() => changeActor({ actor: null })));

workspace.addEventListener('submit', (event) => {
  if (event.target.id !== 'gallery-setup') return;
  event.preventDefault();
  const included = Number(new FormData(event.target).get('included'));
  run(async () => {
    const feedback = workspace.querySelector('#gallery-feedback');
    feedback.textContent = '';
    try { await api(`jobs/${jobId}/create-gallery`, { included }); }
    catch (error) {
      feedback.textContent = error.message;
      return;
    }
    await refresh();
    workspace.querySelector('#gallery-feedback').textContent = 'Fotos incluidas guardadas.';
  });
});

workspace.addEventListener('change', (event) => {
  if (event.target.id === 'gallery-originals' || event.target.dataset.editPhoto) {
    const input = event.target;
    const files = [...input.files];
    const destination = input.dataset.editPhoto ? `edited/${input.dataset.editPhoto}` : 'original';
    input.value = '';
    if (!files.length) return;
    run(async () => {
      for (const file of files) await api(`jobs/${jobId}/upload/${destination}`, file);
      await refresh();
      status.textContent = 'Fotos guardadas.';
    });
  } else if (event.target.id === 'job-picker') {
    jobId = event.target.value;
    run(refresh);
  } else if (event.target.name === 'photos') {
    updateSelection();
  }
});

workspace.addEventListener('click', (event) => {
  const control = event.target.closest('[data-command]');
  if (!control) return;
  const { command, kind, quantity, order, confirm } = control.dataset;
  if (command === 'show-deposits') {
    panelHost?.postMessage({ type: 'private-gallery-deposits' }, panelOrigin);
    return;
  }
  const payload = ['order', 'stripe-checkout'].includes(command) ? { kind, quantity: Number(quantity) || 0 }
    : ['simulate-confirmation', 'stripe-status', 'cancel-extra'].includes(command) ? { id: order }
    : command === 'clear-selection' ? { photos: [], confirm: false }
    : ['selection', 'additional-selection'].includes(command) ? { photos: picks(), confirm: confirm === 'true' } : {};
  run(async () => {
    const draft = actor !== 'admin' ? picks() : null;
    if (command === 'refresh') {
      await refresh(draft);
      return;
    }
    const result = await api(`jobs/${jobId}/${command === 'clear-selection' ? 'selection' : command}`, payload);
    if (command === 'issue-access') {
      const output = workspace.querySelector('#issued-access');
      output.textContent = `Usuario: ${result.username}\nContrase\u00f1a temporal: ${result.password}\nVence: ${new Date(result.expiresAt).toLocaleString('es-MX')}${panel ? `\nGaler\u00eda: ${location.origin}/galeria-particular/?job=${jobId}` : ''}`;
      output.hidden = false;
      return;
    }
    if (command === 'stripe-checkout') {
      await refresh(draft);
      await mountStripe(result);
      return;
    }
    if (['cancel-extra', 'order', 'stripe-status'].includes(command)) {
      await refresh(draft);
      if (command === 'cancel-extra') {
        status.textContent = 'Paquete quitado. Tu selecci\u00f3n no cambi\u00f3.';
        return;
      }
    } else {
      await refresh();
    }
    if (command === 'clear-selection') {
      status.textContent = 'Selecci\u00f3n borrada. Tus paquetes no cambiaron.';
      return;
    }
    if (command === 'additional-selection') {
      status.textContent = 'Fotos adicionales confirmadas. Tu selecci\u00f3n original no cambi\u00f3.';
      return;
    }
    status.textContent = command === 'order' || (command === 'stripe-status' && !result.confirmed)
      ? 'Pago de prueba pendiente. El cupo no ha cambiado.' : 'Cambio guardado en la prueba local.';
  });
});

async function mountStripe({ orderId, clientSecret, publishableKey }) {
  if (!stripeScript) {
    stripeScript = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://js.stripe.com/endive/stripe.js';
      script.onload = resolve;
      script.onerror = () => { stripeScript = undefined; reject(new Error('No se pudo cargar Stripe en modo de prueba.')); };
      document.head.append(script);
    });
  }
  await stripeScript;
  checkout?.destroy();
  checkout = await window.Stripe(publishableKey).createEmbeddedCheckoutPage({
    fetchClientSecret: async () => clientSecret,
    onComplete: () => run(async () => {
      const result = await api(`jobs/${jobId}/stripe-status`, { id: orderId });
      await refresh(picks());
      status.textContent = result.confirmed ? 'Stripe confirm\u00f3 el pago de prueba.' : 'Stripe a\u00fan no confirma el pago.';
    })
  });
  checkout.mount('#stripe-checkout');
}

if (portal) document.querySelector('#admin-login').hidden = true;
if (panel) {
  document.querySelector('header').hidden = true;
  if (parent !== window) {
    const resize = new ResizeObserver(() => parent.postMessage({ type: 'private-gallery-height', height: document.body.scrollHeight + 40 }, panelOrigin));
    resize.observe(document.querySelector('main'));
  }
  const onPanelAuth = (event) => {
    if (event.origin !== panelOrigin || event.source !== panelHost || event.data?.type !== 'private-gallery-auth') return;
    window.removeEventListener('message', onPanelAuth);
    run(async () => { ({ actor } = await api('staff-session', { token: event.data.token, jobId })); await refresh(null, { reconcilePayments: true }); });
  };
  window.addEventListener('message', onPanelAuth);
  panelHost?.postMessage({ type: 'private-gallery-token' }, panelOrigin);
} else {
  run(async () => { ({ actor, temporary } = await api('session')); await refresh(null, { reconcilePayments: true }); });
}
