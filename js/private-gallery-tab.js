export function mountPrivateGallery(jobId, getToken, galleryOrigin = location.origin) {
  const section = document.querySelector('#privateGalleryTab');
  if (!section || section.childElementCount) return;
  const tab = document.createElement('button');
  tab.type = 'button';
  tab.className = 'btn';
  tab.textContent = 'Galer\u00eda privada';
  const galleryUrl = `${galleryOrigin}/private-gallery-panel?job=${encodeURIComponent(jobId)}`;
  const showDeposits = () => {
    const deposits = document.querySelector('[data-disclosure="deposits"]');
    if (!deposits) return;
    deposits.open = true;
    deposits.scrollIntoView({ block: 'start' });
    deposits.querySelector('summary')?.focus({ preventScroll: true });
  };
  if (galleryOrigin !== location.origin) {
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    status.hidden = true;
    let popup;
    window.addEventListener('message', async (event) => {
      if (!popup || event.source !== popup || event.origin !== galleryOrigin) return;
      if (event.data?.type === 'private-gallery-deposits') {
        window.focus();
        showDeposits();
      }
      if (event.data?.type === 'private-gallery-token') {
        const target = popup;
        const token = await getToken().catch(() => null);
        if (target === popup && !target.closed) target.postMessage({ type: 'private-gallery-auth', token }, galleryOrigin);
      }
    });
    tab.addEventListener('click', () => {
      popup = window.open(galleryUrl, '_blank', 'popup,width=1120,height=800');
      status.hidden = !!popup;
      status.textContent = popup ? '' : 'Permite las ventanas emergentes para abrir la galer\u00eda.';
    });
    section.append(tab, status);
    section.classList.remove('hidden');
    return;
  }
  tab.setAttribute('aria-expanded', 'false');
  tab.setAttribute('aria-controls', 'privateGalleryPanel');
  const panel = document.createElement('div');
  panel.id = 'privateGalleryPanel';
  panel.hidden = true;
  section.append(tab, panel);
  section.classList.remove('hidden');
  tab.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    tab.setAttribute('aria-expanded', String(!panel.hidden));
    if (panel.hidden || panel.childElementCount) return;
    const frame = document.createElement('iframe');
    frame.title = 'Galer\u00eda privada';
    frame.src = galleryUrl;
    frame.style.cssText = 'width:100%;height:680px;border:0';
    const onMessage = async (event) => {
      if (event.source !== frame.contentWindow || event.origin !== galleryOrigin) return;
      if (event.data?.type === 'private-gallery-height' && Number.isFinite(event.data.height)) {
        if (!panel.hidden && event.data.height > 0) frame.style.height = `${Math.min(12000, Math.max(320, event.data.height))}px`;
      }
      if (event.data?.type === 'private-gallery-deposits') showDeposits();
      if (event.data?.type === 'private-gallery-token') {
        const token = await getToken().catch(() => null);
        frame.contentWindow.postMessage({ type: 'private-gallery-auth', token }, galleryOrigin);
      }
    };
    window.addEventListener('message', onMessage);
    panel.append(frame);
  });
}
