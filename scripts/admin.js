// Admin CLI: node scripts/admin.js <command> [--flags]
//   create-user  --email a@b.com --name "Pat Smith" [--password X] [--tenant redbirds] [--role owner|admin] [--platform]
//   reset-password --email a@b.com [--password X]
//   list-tenants
//   outbox [--limit 20]
import { openDb } from '../server/db.js';
import { hashPassword } from '../server/lib/auth.js';
import { randomToken, nowIso } from '../server/lib/util.js';

const [cmd, ...rest] = process.argv.slice(2);
const args = {};
for (let i = 0; i < rest.length; i++) {
  if (!rest[i].startsWith('--')) continue;
  const key = rest[i].slice(2);
  args[key] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
}

const db = openDb();
const genPassword = () => `${randomToken(9)}`;

try {
  if (cmd === 'create-user') {
    if (!args.email) throw new Error('--email required');
    const password = typeof args.password === 'string' ? args.password : genPassword();
    const hash = await hashPassword(password);
    let user = db.get('SELECT * FROM users WHERE email = ?', args.email);
    if (user) {
      db.run('UPDATE users SET password_hash = ?, is_platform_admin = MAX(is_platform_admin, ?) WHERE id = ?', hash, args.platform ? 1 : 0, user.id);
    } else {
      const r = db.run('INSERT INTO users(email, name, password_hash, email_verified_at, is_platform_admin) VALUES (?,?,?,?,?)',
        args.email, args.name || args.email.split('@')[0], hash, nowIso(), args.platform ? 1 : 0);
      user = { id: r.id };
    }
    if (args.tenant) {
      const t = db.get('SELECT id FROM tenants WHERE slug = ?', args.tenant);
      if (!t) throw new Error(`tenant ${args.tenant} not found`);
      db.run('INSERT OR REPLACE INTO memberships(user_id, tenant_id, role) VALUES (?,?,?)', user.id, t.id, args.role === 'admin' ? 'admin' : 'owner');
    }
    console.log(`User ready: ${args.email}\nPassword: ${password}`);
  } else if (cmd === 'reset-password') {
    const password = typeof args.password === 'string' ? args.password : genPassword();
    const n = db.run('UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL WHERE email = ?', await hashPassword(password), args.email).changes;
    if (!n) throw new Error('user not found');
    db.run('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ?)', args.email);
    console.log(`Password for ${args.email}: ${password}`);
  } else if (cmd === 'list-tenants') {
    console.table(db.all('SELECT id, slug, name, status, created_at FROM tenants'));
  } else if (cmd === 'outbox') {
    console.table(db.all('SELECT id, to_email, subject, status, created_at FROM email_outbox ORDER BY id DESC LIMIT ?', Number(args.limit || 20)));
  } else {
    console.log('Commands: create-user, reset-password, list-tenants, outbox');
  }
} catch (err) {
  console.error('Error:', err.message);
  process.exitCode = 1;
} finally {
  db.close();
}
