// Connect 2.0 E2Eテスト: サーバーを一時データで起動し、主要フローを実際に検証する
// 実行: npm test （ビルド済み dist が無くてもAPIテストは動作）
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3210;
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = mkdtempSync(join(tmpdir(), 'tokukama-e2e-'));
let passed = 0, failed = 0;
const seenBodies = [];
function ok(cond, name) { if (cond) { passed++; console.log(`  ✓ ${name}`); } else { failed++; console.log(`  ✗ ${name}`); } }

const server = spawn('node', ['server/index.mjs'], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: join(tmp, 'data'), UPLOAD_DIR: join(tmp, 'uploads'), ADMIN_EMAIL: 'admin@test.local', PUBLIC_URL: BASE },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', d => serverLog += d);
server.stderr.on('data', d => serverLog += d);

async function waitHealth() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`${BASE}/healthz`); if (r.ok) return true; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  return false;
}
function client() {
  let cookie = '';
  return {
    get cookie() { return cookie; },
    async req(method, path, body) {
      const r = await fetch(BASE + path, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-Connect-Client': '1', ...(cookie ? { Cookie: cookie } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const setCookie = r.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0];
      const text = await r.text();
      seenBodies.push(text);
      let json = null; try { json = JSON.parse(text); } catch {}
      return { status: r.status, json, text };
    },
  };
}
const arr = (v) => Array.isArray(v) ? v : (v?.servers || v?.channels || v?.messages || v?.members || v?.announcements || v?.notifications || v?.dms || v?.friends || []);

try {
  ok(await waitHealth(), 'サーバー起動 + /healthz');
  const admin = client(), alice = client(), bob = client();

  let r = await admin.req('POST', '/api/auth/register', { username: 'siteadmin', displayName: '管理人', email: 'admin@test.local', password: 'password123' });
  ok(r.status < 300 && r.json?.user?.isSiteAdmin === true, 'ADMIN_EMAIL登録でサイト管理人になる');
  r = await alice.req('POST', '/api/auth/register', { username: 'alice', displayName: 'アリス', email: 'alice@test.local', password: 'password123' });
  ok(r.status < 300 && r.json?.user?.username === 'alice', 'ユーザー登録');
  const aliceId = r.json.user.id;
  r = await bob.req('POST', '/api/auth/register', { username: 'bob', displayName: 'ボブ', email: 'bob@test.local', password: 'password123' });
  ok(r.status < 300, '2人目登録');
  const bobId = r.json.user.id;

  r = await alice.req('GET', '/api/me');
  const myServers = arr(r.json?.servers ?? r.json);
  ok(myServers.some(s => (s.name || '').includes('公式')), '登録時にtokukama公式サーバーへ自動参加');
  const official = myServers.find(s => (s.name || '').includes('公式'));

  r = await alice.req('POST', '/api/servers', { name: 'テストサーバー', description: 'e2e', public: false, category: '雑談', tags: ['test'] });
  ok(r.status < 300, 'サーバー作成');
  const serverId = r.json?.server?.id || r.json?.id;
  const inviteCode = r.json?.server?.inviteCode || r.json?.inviteCode;
  ok(!!serverId && !!inviteCode, '招待コード発行');

  r = await bob.req('POST', `/api/servers/${serverId}/join`, {});
  ok(r.status >= 400, '非公開サーバーへの直接参加は拒否');
  r = await bob.req('POST', `/api/invite/${inviteCode}/join`, {});
  ok(r.status < 300, '招待リンクで参加');

  r = await alice.req('GET', `/api/servers/${serverId}`);
  const channels = arr(r.json?.channels ?? r.json);
  ok(channels.length > 0, '既定チャンネル自動作成');
  let textCh = channels.find(c => c.type === 'text') || channels[0];

  r = await alice.req('POST', `/api/servers/${serverId}/channels`, { name: 'e2eチャンネル', type: 'text', topic: 'テスト' });
  ok(r.status < 300, 'チャンネル作成');
  if (r.json?.channel?.id || r.json?.id) textCh = r.json.channel || r.json;

  // WebSocketでリアルタイム受信
  const wsMsgs = [];
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { Cookie: bob.cookie } });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); setTimeout(rej, 5000); });
  ws.on('message', d => { try { wsMsgs.push(JSON.parse(d.toString())); } catch {} });

  r = await alice.req('POST', `/api/channels/${textCh.id}/messages`, { content: 'こんにちは @bob **太字**テスト' });
  ok(r.status < 300, 'メッセージ送信');
  const msgId = r.json?.message?.id || r.json?.id;
  await new Promise(r2 => setTimeout(r2, 600));
  ok(wsMsgs.some(m => JSON.stringify(m).includes('こんにちは')), 'WebSocketでリアルタイム受信');
  ws.close();

  r = await bob.req('GET', `/api/channels/${textCh.id}/messages`);
  ok(arr(r.json?.messages ?? r.json).some(m => (m.content || '').includes('こんにちは')), 'メッセージ履歴取得');
  r = await bob.req('POST', `/api/messages/${msgId}/react`, { emoji: '👍' });
  ok(r.status < 300, 'リアクション');
  r = await bob.req('GET', '/api/notifications');
  ok(arr(r.json?.notifications ?? r.json).length > 0, 'メンション通知');

  // フレンド + DM
  r = await alice.req('POST', '/api/friends/request', { userId: bobId });
  ok(r.status < 300, 'フレンド申請');
  r = await bob.req('POST', `/api/friends/${aliceId}/accept`, {});
  ok(r.status < 300, 'フレンド承認');
  r = await alice.req('POST', '/api/dms', { userIds: [bobId] });
  ok(r.status < 300, 'DM作成');
  const dmId = r.json?.dm?.id || r.json?.id;
  r = await alice.req('POST', `/api/dms/${dmId}/messages`, { content: 'DMテスト' });
  ok(r.status < 300, 'DM送信');
  r = await bob.req('GET', `/api/dms/${dmId}/messages`);
  ok(arr(r.json?.messages ?? r.json).some(m => (m.content || '').includes('DMテスト')), 'DM受信');

  // アップロード
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
  r = await alice.req('POST', '/api/upload', { name: 'test.png', mime: 'image/png', dataBase64: png });
  ok(r.status < 300 && !!r.json?.url, 'ファイルアップロード');
  r = await alice.req('POST', '/api/upload', { name: 'evil.exe', mime: 'application/octet-stream', dataBase64: png });
  ok(r.status >= 400, '危険な拡張子は拒否');

  // アナウンス + 管理人昇格
  r = await alice.req('POST', '/api/admin/announcements', { title: '権限なし', body: 'x', kind: 'info', banner: true });
  ok(r.status >= 400, '一般ユーザーのアナウンス作成は拒否');
  r = await admin.req('POST', '/api/admin/announcements', { title: 'アップデートのお知らせ', body: '本日22時に更新します', kind: 'update', banner: true });
  ok(r.status < 300, '管理人がアナウンス作成');
  r = await alice.req('GET', '/api/announcements');
  ok(arr(r.json?.announcements ?? r.json).some(a => (a.title || '').includes('アップデート')), 'アナウンス表示');
  r = await admin.req('POST', `/api/admin/users/${aliceId}/site-admin`, { grant: true });
  ok(r.status < 300, '管理人を追加（昇格）');
  r = await alice.req('GET', '/api/admin/overview');
  ok(r.status < 300, '昇格後に管理APIが使える');
  r = await admin.req('POST', `/api/admin/users/${aliceId}/site-admin`, { grant: false });
  ok(r.status < 300, '管理人を降格');

  // 権限拒否: bobはチャンネル作成できない
  r = await bob.req('POST', `/api/servers/${serverId}/channels`, { name: '勝手チャンネル', type: 'text' });
  ok(r.status >= 400, '権限のないチャンネル作成は拒否');

  // フロント配信
  const home = await fetch(BASE + '/');
  const homeText = await home.text(); seenBodies.push(homeText);
  ok(home.status === 200 && homeText.includes('<div id="root">'), 'フロントエンド配信（dist）');

  // メールアドレス漏洩チェック
  const all = seenBodies.join('\n');
  ok(!all.includes('@test.local'), 'APIレスポンスにメールアドレスが含まれない');
  ok(!/"email"\s*:/.test(all), 'APIレスポンスにemailフィールドがない');
  ok(!serverLog.includes('@test.local'), 'サーバーログにメールアドレスが出ない');
} catch (e) {
  failed++; console.log('  ✗ 例外:', e.message);
} finally {
  server.kill('SIGTERM');
  await new Promise(r => setTimeout(r, 500));
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
}
console.log(`\n結果: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
