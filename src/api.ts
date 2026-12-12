// tokukama Connect API クライアント
export type Any = any;

/** Vercel等の静的ホスティング＋別ホストAPI構成用。未設定なら同一オリジン */
export const API_BASE: string = ((import.meta as Any).env?.VITE_API_BASE_URL || '').replace(/\/$/, '');

/** 相対URL（/uploads/... 等）をAPIホスト基準の絶対URLへ解決 */
export function resolveUrl(url?: string | null): string {
  if (!url) return '';
  if (/^(https?:|data:|blob:)/i.test(url)) return url;
  return API_BASE + (url.startsWith('/') ? url : '/' + url);
}

/** WebSocket接続先。VITE_API_BASE_URL があればそのホスト、無ければ同一オリジン */
export function wsUrl(path = '/ws'): string {
  if (API_BASE) return API_BASE.replace(/^http/i, 'ws') + path;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}${path}`;
}

export async function api(path: string, opts: { method?: string; body?: Any } = {}): Promise<Any> {
  const method = opts.method || (opts.body !== undefined ? 'POST' : 'GET');
  const headers: Record<string, string> = {};
  if (method !== 'GET') headers['X-Connect-Client'] = '1';
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  let res: Response;
  try {
    res = await fetch(API_BASE + path, { method, headers, body, credentials: 'include' });
  } catch {
    throw new Error('ネットワークに接続できません。接続を確認してください。');
  }
  const text = await res.text();
  let data: Any = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = { error: text }; }
  }
  if (!res.ok) {
    const err: Any = new Error(data?.error || `エラーが発生しました (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data ?? {};
}

export const get = (p: string) => api(p);
export const post = (p: string, body: Any = {}) => api(p, { method: 'POST', body });
export const patch = (p: string, body: Any) => api(p, { method: 'PATCH', body });
export const del = (p: string, body?: Any) => api(p, { method: 'DELETE', body });

export async function uploadFile(file: File): Promise<{ url: string; name: string; mime: string; size: number }> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const r = await post('/api/upload', { name: file.name, mime: file.type || 'application/octet-stream', dataBase64: btoa(binary) });
  // url は相対のまま保持し、表示時に resolveUrl で解決する（ホスト変更に追従）
  return r;
}

/** 配列レスポンスの形の揺れを吸収する */
export function asArray(data: Any, ...keys: string[]): Any[] {
  if (Array.isArray(data)) return data;
  for (const k of keys) if (Array.isArray(data?.[k])) return data[k];
  for (const k of ['items', 'results', 'data', 'list']) if (Array.isArray(data?.[k])) return data[k];
  return [];
}

export function fmtDate(v: Any): string {
  if (!v) return '';
  const d = new Date(typeof v === 'number' && v < 1e12 ? v * 1000 : v);
  if (isNaN(d.getTime())) return String(v);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return `今日 ${time}`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `昨日 ${time}`;
  return d.toLocaleDateString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric' }) + ' ' + time;
}
export function fmtDay(v: Any): string {
  if (!v) return '';
  const d = new Date(typeof v === 'number' && v < 1e12 ? v * 1000 : v);
  return isNaN(d.getTime()) ? String(v) : d.toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
export const uid = (u: Any) => u?.id ?? u?.userId;
export const uname = (u: Any) => u?.displayName || u?.username || u?.authorName || 'ユーザー';
export function memberUser(m: Any): Any { return m?.user ? { ...m.user, role: m.role, roles: m.roles, memberRole: m.memberRole } : m; }
