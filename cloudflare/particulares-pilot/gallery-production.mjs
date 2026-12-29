import pg from 'pg';
import gallery from './gallery-worker.mjs';

export function postgresRpc(makeClient) {
  return {
    async fetch(_url, { body }) {
      const { action, args } = JSON.parse(body);
      const client = makeClient();
      try {
        await client.connect();
        const { rows: [row] } = await client.query({
          text: 'select public.particulares_worker_rpc($1::text, $2::jsonb) as result',
          values: [action, JSON.stringify(args)]
        });
        return Response.json(row.result);
      } finally { await client.end(); }
    }
  };
}

export default {
  fetch(request, env, ctx) {
    const db = env.PARTICULARES_DB?.connectionString;
    if (!db || !/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(env.SUPABASE_URL ?? '') ||
      !env.SUPABASE_PUBLIC_KEY || !env.PANEL_ORIGIN || !env.MEDIA_PREFIX) {
      return Response.json({ error: 'La galeria no esta configurada.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
    return gallery.fetch(request, {
      ...env,
      FORCE_PURCHASES_PAUSED: 'yes',
      PARTICULARES_RPC: postgresRpc(() => new pg.Client({ connectionString: db, connectionTimeoutMillis: 5000, query_timeout: 10000 }))
    }, ctx);
  }
};
