import { mkdir, readFile } from 'node:fs/promises';
import { databaseGalleryState } from './database-state.mjs';
import { fixtureJob, secondJob, fixtureToken, localPanelModule } from './panel-fixtures.mjs';

const clientA = '10000000-0000-4000-8000-000000000001';
const clientB = '10000000-0000-4000-8000-000000000002';
const readSQL = (name) => readFile(new URL(`../sql/${name}`, import.meta.url), 'utf8');

export async function prepareDatabasePilot(db) {
    const { rows: [base] } = await db.query("select to_regclass('public.jobs') as jobs");
    if (!base.jobs) {
      const schema = (await readSQL('schema.sql')).replace(/^create extension if not exists pgcrypto;\s*/, '');
      await db.transaction(async (tx) => {
        await tx.exec(schema);
        await tx.query(`insert into public.clients(id, client_type, name, phone) values
          ($1, 'PHOTO_SESSION', 'Cliente ficticio A', '0000000000'),
          ($2, 'PHOTO_SESSION', 'Cliente ficticio B', '0000000000')`, [clientA, clientB]);
        await tx.query(`insert into public.jobs(id, client_id, job_type, title, event_type, price, approval_token) values
          ($1, $2, 'PHOTO_SESSION', 'Sesion familiar ficticia', 'Sesion', 500, 'pilot-a'),
          ($3, $4, 'PHOTO_SESSION', 'Retratos ficticios', 'Sesion', 300, 'pilot-b')`, [fixtureJob, clientA, secondJob, clientB]);
        await tx.query(`insert into public.deposits(job_id, amount, deposit_date, notes)
          values ($1, 250, '2026-01-01', 'Abono ficticio en efectivo')`, [fixtureJob]);
      });
    }
    await db.exec(await readSQL('private-gallery-pilot.sql'));
}

export async function openDatabasePilot(directory) {
  const { PGlite } = await import('@electric-sql/pglite');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const db = new PGlite(directory);
  try {
    await prepareDatabasePilot(db);
  } catch (error) {
    await db.close();
    throw error;
  }
  return databasePilot(db, directory);
}

export function databasePilot(db, directory) {
  async function privateJob(id) {
      const { rows } = await db.query(`select id, client_id, title, job_type from private_gallery_pilot.particular_jobs
        where id = $1`, [id]);
      return rows[0] ?? null;
  }
  async function tables(staffId, role) {
      const staff_roles = [{ user_id: staffId, role }];
      if (role !== 'owner') return { staff_roles };
      const { rows: clients } = await db.query('select * from private_gallery_pilot.particular_clients');
      const { rows: jobs } = await db.query(`select j.*, j.event_date::text as event_date, j.delivery_date::text as delivery_date
        from private_gallery_pilot.particular_jobs j`);
      const { rows: deposits } = await db.query(`select d.*, d.deposit_date::text as deposit_date from private_gallery_pilot.particular_deposits d`);
      return {
        clients, jobs: jobs.map((job) => ({ ...job, clients: clients.find((client) => client.id === job.client_id) })), deposits,
        staff_roles
      };
  }
  return {
    db, directory, stateStore: databaseGalleryState(db), privateJob, tables,
    async staffRole(id) {
      const { rows } = await db.query('select role from private_gallery_pilot.staff_roles where user_id = $1', [id]);
      return rows[0]?.role ?? null;
    },
    async authorize(authorization, id) {
      return authorization === `Bearer ${fixtureToken}` ? privateJob(id) : null;
    },
    async module() { return localPanelModule(await tables('fixture-owner', 'owner'), true); }
  };
}
