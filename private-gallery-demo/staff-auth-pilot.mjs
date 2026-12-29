import { uuid } from './panel-auth.mjs';

export function localStaffAuth(origin, database) {
  const url = new URL(origin);
  if (!['127.0.0.1', 'localhost'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol) || url.origin !== origin) {
    throw new Error('Supabase Auth del piloto debe estar en localhost.');
  }
  const upstream = (path, init) => fetch(`${origin}${path}`, { ...init, redirect: 'error', signal: AbortSignal.timeout(7000) });
  async function staff(authorization) {
    if (!/^Bearer [A-Za-z0-9._-]{12,4096}$/i.test(authorization ?? '')) return null;
    const response = await upstream('/user', { headers: { Authorization: authorization } });
    if (!response.ok) return null;
    const { id } = await response.json();
    if (!uuid.test(id ?? '')) return null;
    const role = await database.staffRole(id);
    return role ? { id, role } : null;
  }
  return {
    async authorize(authorization, id) {
      if (!uuid.test(id) || (await staff(authorization))?.role !== 'owner') return null;
      return database.privateJob(id);
    },
    async http(req, path, requestOrigin, send) {
      if (path === '/api/staff-panel-data' && req.method === 'GET') {
        const user = await staff(req.headers.authorization);
        if (!user) send(403, { error: 'Acceso del personal no autorizado.' });
        else send(200, await database.tables(user.id, user.role));
        return true;
      }
      if (!path.startsWith('/auth/v1/')) return false;
      const resource = path.slice('/auth/v1'.length);
      const routes = { '/token': 'POST', '/user': 'GET', '/logout': 'POST' };
      if (routes[resource] !== req.method || req.method === 'POST' && req.headers.origin !== requestOrigin) {
        send(403, { error: 'Ruta Auth fuera del piloto.' });
        return true;
      }
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 8192) { send(413, { error: 'Solicitud Auth demasiado grande.' }); return true; }
        chunks.push(chunk);
      }
      const { search } = new URL(req.url, requestOrigin);
      const response = await upstream(`${resource}${search}`, {
        method: req.method, body: length ? Buffer.concat(chunks) : undefined,
        headers: {
          ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
          ...(length ? { 'Content-Type': 'application/json' } : {})
        }
      });
      const result = await response.text();
      send(response.status, result ? JSON.parse(result) : null);
      return true;
    }
  };
}
