export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function panelAuthorization(origin, key, request = fetch) {
  const url = new URL(origin);
  if (!['127.0.0.1', 'localhost'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol) || url.origin !== origin || !key) {
    throw new Error('Usa exclusivamente Supabase local para esta integracion.');
  }
  async function get(path, token) {
    const response = await request(`${origin}${path}`, {
      headers: { apikey: key, Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(5000)
    });
    return response.ok ? response.json() : null;
  }
  return async (authorization, jobId) => {
    const token = authorization?.match(/^Bearer ([A-Za-z0-9._-]{12,4096})$/i)?.[1];
    if (!token || !uuid.test(jobId)) return null;
    const user = await get('/auth/v1/user', token);
    if (!uuid.test(user?.id ?? '')) return null;
    const roles = await get(`/rest/v1/staff_roles?select=role&user_id=eq.${user.id}`, token);
    if (roles?.[0]?.role !== 'owner') return null;
    const jobs = await get(`/rest/v1/jobs?select=id,title,client_id,job_type&id=eq.${jobId}`, token);
    const job = jobs?.[0];
    return job?.id === jobId && job.job_type === 'PHOTO_SESSION' && uuid.test(job.client_id) ? job : null;
  };
}
