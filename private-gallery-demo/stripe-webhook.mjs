import { createHmac, timingSafeEqual } from 'node:crypto';

export function stripeTestEvent(raw, header, secret, now = Date.now()) {
  if (typeof header !== 'string' || !/^whsec_[a-zA-Z0-9]+$/.test(secret ?? '')) return null;
  const signatures = header.split(',').map((part) => part.trim());
  const timestamps = signatures.filter((part) => /^t=\d{1,12}$/.test(part));
  if (timestamps.length !== 1) return null;
  const timestamp = timestamps[0].slice(2);
  if (Math.abs(Math.floor(now / 1000) - Number(timestamp)) > 300) return null;
  const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest();
  if (!signatures.some((part) => /^v1=[a-f0-9]{64}$/i.test(part) &&
    timingSafeEqual(Buffer.from(part.slice(3), 'hex'), expected))) return null;
  try {
    const event = JSON.parse(raw);
    return event?.object === 'event' && event.livemode === false ? event : null;
  } catch { return null; }
}
