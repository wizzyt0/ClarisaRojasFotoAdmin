const amounts = new Map([[1, 1500], [5, 5000], [10, 9000], [20, 16000]]);
const sessions = 'https://api.stripe.com/v1/checkout/sessions';
const refunds = 'https://api.stripe.com/v1/refunds';

export function createStripeTest({ secret = '', publishableKey = '', fetchStripe = fetch } = {}) {
  if (!secret && !publishableKey) return null;
  if (!/^(?:sk|rk)_test_[a-zA-Z0-9]+$/.test(secret) || !/^pk_test_[a-zA-Z0-9]+$/.test(publishableKey)) {
    throw new Error('Solo se admiten claves de Stripe en modo de prueba.');
  }
  async function request(url, init = {}, idPattern = /^cs_test_[a-zA-Z0-9]+$/, requireTestMode = true) {
    const response = await fetchStripe(url, {
      ...init, redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: { ...init.headers, Authorization: `Bearer ${secret}`, 'Stripe-Version': '2026-12-16.endive' }
    });
    const result = await response.json();
    if (!response.ok || (requireTestMode ? result.livemode !== false : result.livemode === true) || !idPattern.test(result.id)) {
      throw new Error('Stripe no devolvio un objeto valido de prueba.');
    }
    return result;
  }
  const paidSession = (order, session) => session.id === order.stripeSession && session.client_reference_id === order.id
    && session.mode === 'payment' && session.status === 'complete' && session.payment_status === 'paid'
    && session.currency === 'mxn' && session.amount_total === amounts.get(order.quantity);
  return {
    publishableKey,
    async create(order) {
      const amount = amounts.get(order.quantity);
      if (!amount) throw new Error('Paquete invalido.');
      const body = new URLSearchParams({
        mode: 'payment', ui_mode: 'embedded_page', redirect_on_completion: 'never',
        client_reference_id: order.id, 'allowed_payment_method_types[0]': 'card',
        'payment_intent_data[metadata][gallery_order_id]': order.id,
        'line_items[0][price_data][currency]': 'mxn', 'line_items[0][price_data][unit_amount]': String(amount),
        'line_items[0][price_data][product_data][name]': `PRUEBA: ${order.quantity} ${order.quantity === 1 ? 'foto' : 'fotos'} extra`, 'line_items[0][quantity]': '1'
      });
      return request(sessions, { method: 'POST', headers: { 'Idempotency-Key': order.id }, body });
    },
    async paid(order) {
      if (!/^cs_test_[a-zA-Z0-9]+$/.test(order.stripeSession)) return false;
      const session = await request(`${sessions}/${order.stripeSession}`);
      return paidSession(order, session);
    },
    async refund(refundId) {
      const pattern = /^re_[a-zA-Z0-9]+$/;
      if (typeof refundId !== 'string' || !pattern.test(refundId)) return null;
      const refund = await request(`${refunds}/${refundId}?expand%5B%5D=payment_intent`, {}, pattern, false);
      const intent = refund.payment_intent;
      if (refund.id !== refundId || refund.object !== 'refund' || refund.status !== 'succeeded' || refund.currency !== 'mxn'
        || intent?.livemode !== false || !/^pi_[a-zA-Z0-9]+$/.test(intent.id)) return null;
      return { orderId: intent.metadata?.gallery_order_id, intent: intent.id, amount: refund.amount };
    },
    async fullyRefunded(order, refund) {
      if (!/^cs_test_[a-zA-Z0-9]+$/.test(order.stripeSession) || refund.amount !== amounts.get(order.quantity)) return false;
      const session = await request(`${sessions}/${order.stripeSession}`);
      return paidSession(order, session) && session.payment_intent === refund.intent;
    },
    async expire(order) {
      if (!/^cs_test_[a-zA-Z0-9]+$/.test(order.stripeSession)) return false;
      const url = `${sessions}/${order.stripeSession}`;
      const matches = (session) => session.id === order.stripeSession && session.client_reference_id === order.id
        && session.payment_status === 'unpaid';
      const session = await request(url);
      if (!matches(session)) return false;
      if (session.status === 'expired') return true;
      if (session.status !== 'open') return false;
      const expired = await request(`${url}/expire`, { method: 'POST' });
      return matches(expired) && expired.status === 'expired';
    }
  };
}
