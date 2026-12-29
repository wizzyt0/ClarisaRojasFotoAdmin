import pg from 'pg';

export function stagingPostgres(connectionString) {
  const url = new URL(connectionString);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      url.pathname !== '/clarisa_particulares_staging' || url.search || url.hash) {
    throw new Error('Usa exclusivamente la base PostgreSQL local clarisa_particulares_staging.');
  }
  const pool = new pg.Pool({ connectionString, max: 4, connectionTimeoutMillis: 5000,
    statement_timeout: 10000, idle_in_transaction_session_timeout: 10000 });
  pool.on('error', () => { /* Idle connections are discarded by the pool. */ });
  return {
    query: (text, values) => pool.query(text, values),
    exec: (text) => pool.query(text),
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const result = await fn({ query: client.query.bind(client), exec: client.query.bind(client) });
        await client.query('commit');
        return result;
      } catch (error) {
        await client.query('rollback').catch(() => {});
        throw error;
      } finally { client.release(); }
    },
    async claimSingleWriter(onLost) {
      const client = await pool.connect();
      try {
        const { rows: [lock] } = await client.query('select pg_try_advisory_lock(196140801, 202601) as acquired');
        if (!lock.acquired) throw new Error('Ya hay un servidor activo para esta base de preproduccion.');
      } catch (error) {
        client.release();
        throw error;
      }
      client.on('error', onLost);
      return async () => {
        client.off('error', onLost);
        client.release(true);
      };
    },
    close: () => pool.end()
  };
}
