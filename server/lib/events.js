// In-memory Server-Sent Events hub (single app instance; SQLite stays the source of truth).
const channels = new Map();
let total = 0;
// Each SSE stream holds an Apache proxy worker on the shared server, so keep the cap modest;
// browsers over the cap fall back to lightweight polling.
const MAX_TOTAL = Number(process.env.SSE_MAX || 120);
const MAX_PER_CHANNEL = MAX_TOTAL;

export function subscribe(key, req, res, initial) {
  const set = channels.get(key) || new Set();
  if (total >= MAX_TOTAL || set.size >= MAX_PER_CHANNEL) {
    res.status(503).set('Retry-After', '10').end();
    return;
  }
  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  res.write('retry: 3000\n\n');
  if (initial) res.write(`event: rev\ndata: ${JSON.stringify(initial)}\n\n`);
  set.add(res);
  channels.set(key, set);
  total++;
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(ping);
    set.delete(res);
    total--;
    if (!set.size) channels.delete(key);
  });
}

export function publish(key, data) {
  const set = channels.get(key);
  if (!set) return;
  const msg = `event: rev\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) res.write(msg);
}

export const stats = () => ({ channels: channels.size, connections: total });
