import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const day = 24 * 60 * 60 * 1000;
const digest = (password, salt) => scryptSync(password, salt, 64);
const validPassword = (value) => typeof value === 'string' && value.length >= 12 && value.length <= 128;

export function createCustomerAccess(now = Date.now, saved = []) {
  const credentials = new Map(saved.map(([username, entry]) => [username, {
    ...entry, salt: Buffer.from(entry.salt, 'hex'), hash: Buffer.from(entry.hash, 'hex')
  }]));
  return {
    snapshot() {
      return [...credentials].map(([username, entry]) => [username, {
        ...entry, salt: entry.salt.toString('hex'), hash: entry.hash.toString('hex')
      }]);
    },
    revoke(actor) {
      for (const [username, entry] of credentials) if (entry.actor === actor) credentials.delete(username);
    },
    issue(actor) {
      const username = [...credentials].find(([, entry]) => entry.actor === actor)?.[0]
        || `CR-${randomBytes(6).toString('hex').toUpperCase()}`;
      const password = randomBytes(18).toString('base64url');
      const salt = randomBytes(16);
      const expiresAt = now() + day;
      credentials.set(username, { actor, salt, hash: digest(password, salt), expiresAt, temporary: true, used: false, failures: 0 });
      return { username, password, expiresAt };
    },
    login(username, password) {
      if (typeof username !== 'string' || !validPassword(password)) return null;
      const key = username.trim().toUpperCase();
      const entry = credentials.get(key);
      if (!entry || entry.failures >= 5 || (entry.temporary && (entry.used || entry.expiresAt <= now()))) return null;
      if (!timingSafeEqual(entry.hash, digest(password, entry.salt))) {
        entry.failures++;
        return null;
      }
      entry.failures = 0;
      if (entry.temporary) entry.used = true;
      return { username: key, actor: entry.actor, temporary: entry.temporary };
    },
    change(username, password) {
      const entry = credentials.get(username);
      if (!entry?.temporary || !entry.used || entry.expiresAt <= now() || !validPassword(password)
        || timingSafeEqual(entry.hash, digest(password, entry.salt))) return false;
      entry.salt = randomBytes(16);
      entry.hash = digest(password, entry.salt);
      entry.temporary = false;
      return true;
    }
  };
}
