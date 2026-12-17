// Pull sandbox tester feedback into the workspace (for review by you or an AI assistant) and mark items resolved.
//   node scripts/feedback.js pull [--status open|new|triaged|done|wontfix|all]   -> feedback/FEEDBACK.md + feedback/feedback.json
//   node scripts/feedback.js resolve <id> [<id>...] [--status done|wontfix|triaged] [--note "Fixed in …"]
// Remote sandbox: set SANDBOX_URL and SANDBOX_FEEDBACK_TOKEN (e.g. in .env). Otherwise reads the local sandbox DB (DATA_DIR, default data-sandbox/).
import fs from 'node:fs';
import path from 'node:path';

const [cmd, ...rest] = process.argv.slice(2);
const args = { _: [] };
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) args[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
  else args._.push(rest[i]);
}
const status = typeof args.status === 'string' ? args.status : cmd === 'resolve' ? 'done' : 'open';
const remote = process.env.SANDBOX_URL && process.env.SANDBOX_FEEDBACK_TOKEN ? process.env.SANDBOX_URL.replace(/\/+$/, '') : null;

async function http(p, opts = {}) {
  const res = await fetch(`${remote}/api/sandbox${p}`, {
    ...opts, headers: { Authorization: `Bearer ${process.env.SANDBOX_FEEDBACK_TOKEN}`, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.headers.get('content-type')?.includes('json') ? res.json() : res.text();
}

let local = null;
async function lib() {
  if (local) return local;
  process.env.SANDBOX_MODE = '1';
  process.env.DATA_DIR = process.env.SANDBOX_DATA_DIR || 'data-sandbox';
  const { openDb } = await import('../server/db.js');
  const sb = await import('../server/lib/sandbox.js');
  local = { db: openDb(), ...sb };
  return local;
}

try {
  if (cmd === 'pull') {
    let md;
    let items;
    if (remote) {
      md = await http(`/feedback.md?status=${encodeURIComponent(status)}`);
      items = (await http(`/feedback?status=${encodeURIComponent(status)}`)).feedback;
    } else {
      const l = await lib();
      items = l.listFeedback(l.db, { status });
      md = l.feedbackMarkdown(items, { status });
    }
    const dir = path.resolve(import.meta.dirname, '..', 'feedback');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'FEEDBACK.md'), md);
    fs.writeFileSync(path.join(dir, 'feedback.json'), JSON.stringify(items, null, 2));
    console.log(`${items.length} ${status} item(s) from ${remote || 'local sandbox DB'} -> feedback/FEEDBACK.md`);
  } else if (cmd === 'resolve') {
    const ids = args._.map(Number).filter((n) => Number.isInteger(n) && n > 0);
    if (!ids.length) throw new Error('give one or more feedback ids');
    const body = { status, ...(typeof args.note === 'string' ? { note: args.note } : {}) };
    for (const id of ids) {
      if (remote) await http(`/feedback/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
      else { const l = await lib(); l.updateFeedback(l.db, id, body); }
      console.log(`#${id} -> ${status}`);
    }
  } else {
    console.log('Commands: pull [--status open|all|...], resolve <id...> [--status done|wontfix|triaged] [--note "..."]');
  }
} catch (err) {
  console.error('Error:', err.message);
  process.exitCode = 1;
} finally {
  local?.db.close();
}
