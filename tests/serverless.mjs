// Vercel serverless simulation test: import api/index.mjs with VERCEL=1 and
// drive it through the same ?__path= rewrites vercel.json performs.
// Verifies /healthz, registration, config (realtime=false), upload + fetch,
// and message posting/polling retrieval without WebSocket.
import http from 'node:http';
import fs from 'node:fs';

process.env.VERCEL = '1';
delete process.env.DATA_DIR;
delete process.env.UPLOAD_DIR;
process.env.ADMIN_EMAIL = 'admin@example.test';
fs.rmSync('/tmp/tokukama-connect', { recursive: true, force: true });

const { default: handler } = await import('../api/index.mjs');
const server = http.createServer(handler);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

let passed = 0, failed = 0;
const check = (name, cond) => { cond ? passed++ : failed++; console.log(`${cond ? '  ✓' : '  ✗'} ${name}`); };

// Simulate a vercel.json rewrite: /api/foo?x=1 -> /api/index?__path=/api/foo&x=1
function rewritten(path) {
  const u = new URL(path, 'http://localhost');
  const q = new URLSearchParams(u.search);
  q.set('__path', u.pathname);
  return `${base}/api/index?${q.toString()}`;
}
async function call(path, { method = 'GET', body, cookie } = {}) {
  const res = await fetch(rewritten(path), {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Connect-Client': '1', ...(cookie ? { Cookie: cookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
}

const health = await call('/healthz');
check('/healthz via rewrite', health.status === 200 && health.data.ok === true);

const cfg = await call('/api/config');
check('/api/config realtime=false on Vercel', cfg.status === 200 && cfg.data.realtime === false && cfg.data.ephemeralData === true);
check('/api/config maxUploadMb=3 on Vercel', cfg.data.maxUploadMb === 3);

const reg = await call('/api/auth/register', { method: 'POST', body: { username: 'vercel_admin', displayName: '管理人', email: 'admin@example.test', password: 'test-password-1' } });
check('register via serverless handler', reg.status < 300 && !!reg.cookie);
check('register response has no email', !JSON.stringify(reg.data).includes('admin@example.test'));

const me = await call('/api/me', { cookie: reg.cookie });
check('/api/me with session cookie', me.status === 200 && !!me.data.user);
check('official server auto-joined', Array.isArray(me.data.servers) && me.data.servers.length >= 1);

const up = await call('/api/upload', { method: 'POST', cookie: reg.cookie, body: { name: 'hello.txt', mime: 'text/plain', dataBase64: Buffer.from('hello vercel').toString('base64') } });
check('upload via serverless handler', up.status === 201 && String(up.data.url || '').startsWith('/uploads/'));
const fetched = await fetch(rewritten(up.data.url));
check('/uploads/* via rewrite serves file', fetched.status === 200 && (await fetched.text()) === 'hello vercel');

// Polling retrieval: post to official server's first channel, read it back.
const serverId = me.data.servers[0].id;
const detail = await call(`/api/servers/${serverId}`, { cookie: reg.cookie });
const channels = detail.data.channels || detail.data.server?.channels || [];
check('official server has channels', channels.length >= 1);
const channelId = channels[0].id;
const posted = await call(`/api/channels/${channelId}/messages`, { method: 'POST', cookie: reg.cookie, body: { content: 'ポーリング確認メッセージ' } });
check('message post via serverless handler', posted.status < 300);
const list = await call(`/api/channels/${channelId}/messages`, { cookie: reg.cookie });
const messages = list.data.messages || list.data;
check('message list (polling) returns posted message', Array.isArray(messages) && messages.some((m) => m.content === 'ポーリング確認メッセージ'));

check('data written under /tmp', fs.existsSync('/tmp/tokukama-connect/data/connect.db'));

server.close();
console.log(`\n結果: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
