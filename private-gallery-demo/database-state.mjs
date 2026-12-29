export function databaseGalleryState(db) {
  let writing = Promise.resolve();
  return {
    async load() {
      const { rows: galleries } = await db.query(`
        select g.job_id, j.client_id, j.title, g.state
        from private_gallery_pilot.galleries g join private_gallery_pilot.particular_jobs j on j.id = g.job_id`);
      const jobs = Object.assign(Object.create(null), Object.fromEntries(galleries.map(({ job_id, client_id, title, state }) =>
        [job_id, { ...state, owner: client_id, name: title, orders: [] }])));
      const { rows: orders } = await db.query(`
        select job_id, id, kind, quantity, status, stripe_attempt, stripe_session
        from private_gallery_pilot.orders order by job_id, position`);
      for (const { job_id, stripe_attempt, stripe_session, ...order } of orders) {
        jobs[job_id]?.orders.push({ ...order, stripeAttempt: stripe_attempt, stripeSession: stripe_session });
      }
      const { rows: access } = await db.query('select username, client_id, credential from private_gallery_pilot.access');
      return { jobs, credentials: access.map(({ username, client_id, credential }) => [username, { ...credential, actor: client_id }]) };
    },
    async save(jobs, credentials) {
      const galleries = [], orders = [];
      for (const [job_id, { owner, name, orders: items, uploading, ...state }] of Object.entries(jobs)) {
        galleries.push({ job_id, owner, state });
        items.forEach((order, position) => orders.push({ job_id, id: order.id, kind: order.kind, quantity: order.quantity, status: order.status,
          stripe_attempt: Boolean(order.stripeAttempt), stripe_session: order.stripeSession ?? null, position }));
      }
      const access = credentials.map(([username, { actor, ...credential }]) => ({ username, client_id: actor, credential }));
      const params = [JSON.stringify(galleries), JSON.stringify(orders), JSON.stringify(access)];
      const write = writing.then(() => db.transaction(async (tx) => {
        const result = await tx.query(`
          insert into private_gallery_pilot.galleries (job_id, state)
          select p.job_id, p.state from jsonb_to_recordset($1::jsonb) p(job_id uuid, owner uuid, state jsonb)
          join private_gallery_pilot.particular_jobs j on j.id = p.job_id and j.client_id = p.owner
          on conflict (job_id) do update set state = excluded.state returning job_id`, [params[0]]);
        if (result.rows.length !== galleries.length) throw new Error('Trabajo particular no autorizado para persistir.');
        await tx.query(`
          insert into private_gallery_pilot.orders (id, job_id, kind, quantity, status, stripe_attempt, stripe_session, position)
          select id, job_id, kind, quantity, status, stripe_attempt, stripe_session, position
          from jsonb_to_recordset($1::jsonb) p(id uuid, job_id uuid, kind text, quantity int, status text,
            stripe_attempt boolean, stripe_session text, position int)
          on conflict (id) do update set status = excluded.status, stripe_session = excluded.stripe_session`, [params[1]]);
        await tx.query(`delete from private_gallery_pilot.access a where not exists
          (select 1 from jsonb_to_recordset($1::jsonb) p(username text, client_id uuid) where p.username = a.username)`, [params[2]]);
        await tx.query(`insert into private_gallery_pilot.access (username, client_id, credential)
          select username, client_id, credential from jsonb_to_recordset($1::jsonb) p(username text, client_id uuid, credential jsonb)
          on conflict (username) do update set credential = excluded.credential`, [params[2]]);
      }));
      writing = write.catch(() => {});
      await write;
    }
  };
}
