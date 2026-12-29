const clientId = '10000000-0000-4000-8000-000000000001';
export const fixtureJob = '20000000-0000-4000-8000-000000000001';
export const secondJob = '20000000-0000-4000-8000-000000000002';
export const schoolJob = '20000000-0000-4000-8000-000000000003';
export const fixtureToken = 'clarisa-local-fixture-owner';
const client = { id: clientId, name: 'Cliente ficticio A', client_type: 'PHOTO_SESSION', is_active: true, school_profiles: [] };
const secondClient = { ...client, id: '10000000-0000-4000-8000-000000000002', name: 'Cliente ficticio B' };
const school = { ...client, id: '10000000-0000-4000-8000-000000000003', name: 'Escuela ficticia', client_type: 'SCHOOL_GRADUATION' };
const rows = [
  { id: fixtureJob, title: 'Sesion familiar ficticia', clients: client },
  { id: secondJob, title: 'Retratos ficticios', clients: secondClient },
  { id: schoolJob, title: 'Escuela ficticia', clients: school }
].map((row) => ({ ...row, client_id: row.clients.id, job_type: row.clients.client_type, status: 'CREATED', price: 500, event_type: 'Sesion', created_at: '2026-01-01' }));

export const authorizeFixture = async (authorization, id) => authorization === `Bearer ${fixtureToken}`
  ? rows.find((row) => row.id === id && row.job_type === 'PHOTO_SESSION') : null;

export const fixtureModule = localPanelModule({ jobs: rows, clients: [client, secondClient, school], staff_roles: [{ user_id: 'fixture-owner', role: 'owner' }], deposits: [{ id: 'existing-deposit', job_id: fixtureJob, amount: 250, deposit_date: '2026-01-01', notes: 'Abono ficticio en efectivo' }] });

export function localPanelModule(tables, readOnly = false, realAuth = false) {
  return `
${realAuth ? 'import { supabase as realAuth } from "/js/pilot-supabase-auth.js";' : ''}
const user = { id: 'fixture-owner' };
const tables = ${JSON.stringify(tables)};
const loadTables = ${realAuth ? `async () => {
  const {data:{session}} = await realAuth.auth.getSession();
  if (!session) return {};
  const response = await fetch('/api/staff-panel-data', {headers:{Authorization:'Bearer '+session.access_token}});
  if (!response.ok) throw new Error('Acceso del personal no autorizado.');
  return response.json();
}` : 'async () => tables'};
let signedIn = !sessionStorage.getItem('fixtureSignedOut');
export const supabase = {
  auth: ${realAuth ? `{ ...realAuth.auth, async signOut(options) {
    const result = await realAuth.auth.signOut(options);
    await fetch('/api/staff-signout', {method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    return result;
  } }` : `{
    getUser: async () => ({ data: { user: signedIn ? user : null } }),
    getSession: async () => ({ data: { session: signedIn ? { user, access_token: ${JSON.stringify(fixtureToken)} } : null } }),
    signInWithPassword: async () => { signedIn = true; sessionStorage.removeItem('fixtureSignedOut'); return { error: null }; },
    signOut: async () => { signedIn = false; sessionStorage.setItem('fixtureSignedOut', '1'); }
  }`},
  rpc: async () => ({ data: null, error: null }),
  from(table) {
    let filters = [], single = false, insert;
    const query = {
      select(){return query}, order(){return query}, limit(){return query},
      eq(key,value){filters.push(row=>row[key]===value);return query},
      in(key,values){filters.push(row=>values.includes(row[key]));return query},
      is(key,value){filters.push(row=>(row[key]??null)===value);return query},
      insert(value){insert=value;return query}, single(){single=true;return query}, maybeSingle(){return query.single()},
      then(resolve, reject) {
        return (async () => {
          if (insert && ${readOnly}) return {data:null,error:{message:'Los registros base de este piloto son de solo lectura.'}};
          const current = await loadTables();
          const items = current[table] ??= [];
          let matches = items.filter(row=>filters.every(filter=>filter(row)));
          if (insert) {
            matches = [insert].flat().map(row=>({...row,id:crypto.randomUUID()}));
            items.push(...matches);
          }
          return {data:single ? matches[0]??null : matches,error:null};
        })().catch(error=>({data:null,error})).then(resolve,reject);
      }
    };
    return query;
  }
};`;
}
