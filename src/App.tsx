import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, get, post, patch, del, uploadFile, asArray, fmtDate, fmtDay, uid, uname, memberUser, API_BASE, resolveUrl, wsUrl } from './api';

type Any = any;
const Ctx = createContext<Any>(null);
const useApp = () => useContext(Ctx);

/* ---------- Markdown（自前サニタイズ） ---------- */
function esc(s: string) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
export function renderMarkdown(src: string): string {
  const blocks: string[] = [];
  let t = String(src || '').replace(/```(\w*)\n?([\s\S]*?)```/g, (_m, _l, code) => {
    blocks.push(`<pre><code>${esc(code.replace(/\n$/, ''))}</code></pre>`);
    return `\u0001${blocks.length - 1}\u0001`;
  });
  t = esc(t);
  t = t.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  t = t.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  t = t.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  t = t.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  t = t.replace(/@([A-Za-z0-9_.\-]{2,32})/g, '<span class="mention">@$1</span>');
  const lines = t.split('\n');
  let html = '', inUl = false, inOl = false;
  const closeLists = () => { if (inUl) { html += '</ul>'; inUl = false; } if (inOl) { html += '</ol>'; inOl = false; } };
  for (const line of lines) {
    const ph = line.trim().match(/^\u0001(\d+)\u0001$/);
    if (ph) { closeLists(); html += blocks[Number(ph[1])]; continue; }
    if (/^#{1,3}\s/.test(line)) { closeLists(); const lv = line.match(/^#+/)![0].length; html += `<div style="font-weight:800;font-size:${1.35 - lv * 0.12}em">${line.replace(/^#+\s/, '')}</div>`; continue; }
    if (/^&gt;\s?/.test(line)) { closeLists(); html += `<blockquote>${line.replace(/^&gt;\s?/, '')}</blockquote>`; continue; }
    if (/^[-*]\s/.test(line)) { if (!inUl) { closeLists(); html += '<ul>'; inUl = true; } html += `<li>${line.replace(/^[-*]\s/, '')}</li>`; continue; }
    if (/^\d+[.)]\s/.test(line)) { if (!inOl) { closeLists(); html += '<ol>'; inOl = true; } html += `<li>${line.replace(/^\d+[.)]\s/, '')}</li>`; continue; }
    closeLists();
    if (line.trim()) html += `<div>${line}</div>`;
  }
  closeLists();
  return html;
}
const Md = ({ text, className = '' }: Any) => <div className={`md break-words ${className}`} dangerouslySetInnerHTML={{ __html: renderMarkdown(text || '') }} />;

/* ---------- 共通部品 ---------- */
function Logo({ size = 40 }: Any) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" aria-label="tokukama Connect">
      <defs><linearGradient id="lg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#8b7cf6" /><stop offset="1" stopColor="#00c2a8" /></linearGradient></defs>
      <rect width="512" height="512" rx="112" fill="url(#lg)" />
      <circle cx="176" cy="200" r="62" fill="#fff" /><circle cx="336" cy="200" r="62" fill="#fff" opacity=".82" />
      <path d="M116 392c24-72 84-108 140-108s116 36 140 108" fill="none" stroke="#fff" strokeWidth="52" strokeLinecap="round" />
    </svg>
  );
}
const STATUS_COLOR: Any = { online: '#23a55a', idle: '#f5a524', dnd: '#e5484d', invisible: '#80848e', offline: '#80848e' };
const STATUS_LABEL: Any = { online: 'オンライン', idle: '退席中', dnd: '取り込み中', invisible: 'オフライン表示', offline: 'オフライン' };
function Avatar({ user, size = 40, showStatus = false, onClick }: Any) {
  const name = uname(user);
  const st = user?.online === false ? 'offline' : (user?.status || 'online');
  return (
    <button type="button" onClick={onClick} className="relative flex-none rounded-full" style={{ width: size, height: size, cursor: onClick ? 'pointer' : 'default', background: 'transparent', border: 'none', padding: 0 }} title={name}>
      {user?.avatarUrl
        ? <img src={resolveUrl(user.avatarUrl)} alt={name} className="rounded-full object-cover w-full h-full" />
        : <span className="rounded-full w-full h-full flex items-center justify-center font-bold text-white" style={{ background: user?.color || 'var(--accent)', fontSize: size * 0.42 }}>{name.slice(0, 1).toUpperCase()}</span>}
      {showStatus && <span className="absolute bottom-0 right-0 rounded-full border-2" style={{ width: size * 0.32, height: size * 0.32, background: STATUS_COLOR[st] || '#80848e', borderColor: 'var(--bg2)' }} />}
    </button>
  );
}
function Modal({ title, onClose, children, wide }: Any) {
  return (
    <div className="modal-overlay fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" style={{ background: 'rgba(0,0,0,.6)' }} onClick={onClose}>
      <div className="card modal-panel w-full max-h-[92dvh] overflow-y-auto rounded-b-none sm:rounded-b-2xl" style={{ maxWidth: wide ? 860 : 520, background: 'var(--bg2)' }} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 sticky top-0 z-10" style={{ background: 'var(--bg2)', borderBottom: '1px solid var(--border)' }}>
          <h2 className="font-bold text-lg">{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="閉じる">✕</button>
        </div>
        <div className="px-5 py-4">{children}</div>
      </div>
    </div>
  );
}
const Empty = ({ icon = '🌱', title, sub }: Any) => (
  <div className="flex flex-col items-center justify-center py-14 px-6 text-center gap-2">
    <div className="text-5xl">{icon}</div><div className="font-bold">{title}</div>
    {sub && <div className="text-sm" style={{ color: 'var(--muted)' }}>{sub}</div>}
  </div>
);
const Loading = ({ label = '読み込み中…' }: Any) => (
  <div className="flex flex-col items-center justify-center py-16 gap-3"><div className="spinner" /><div className="text-sm" style={{ color: 'var(--muted)' }}>{label}</div></div>
);
function Confirm({ title, body, danger, onOk, onClose }: Any) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      <p className="text-sm mb-5" style={{ color: 'var(--muted)' }}>{body}</p>
      <div className="flex justify-end gap-2">
        <button className="btn btn-ghost" onClick={onClose}>キャンセル</button>
        <button className={`btn ${danger ? 'btn-danger' : 'btn-accent'}`} disabled={busy} onClick={async () => { setBusy(true); try { await onOk(); onClose(); } finally { setBusy(false); } }}>{busy ? '処理中…' : '実行する'}</button>
      </div>
    </Modal>
  );
}
function useLoad(fn: () => Promise<Any>, deps: Any[] = []) {
  const [data, setData] = useState<Any>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    setLoading(true);
    try { setData(await fn()); setErr(''); } catch (e: Any) { setErr(e.message); }
    setLoading(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { reload(); }, [reload]);
  return { data, err, loading, reload, setData };
}
async function pickUpload(toast: Any, accept = 'image/*'): Promise<Any | null> {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = accept;
    inp.onchange = async () => {
      const f = inp.files?.[0];
      if (!f) return resolve(null);
      try { resolve(await uploadFile(f)); } catch (e: Any) { toast(e.message, 'error'); resolve(null); }
    };
    inp.click();
  });
}

/* ---------- 認証 ---------- */
function Auth({ config, onAuthed, inviteCode }: Any) {
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>('login');
  const [form, setForm] = useState<Any>({});
  const [err, setErr] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: Any) => setForm({ ...form, [k]: e.target.value });
  const submit = async (e: Any) => {
    e.preventDefault(); setErr(''); setInfo(''); setBusy(true);
    try {
      if (mode === 'login') { const r = await post('/api/auth/login', { emailOrUsername: form.id, password: form.password }); onAuthed(r.user); }
      else if (mode === 'register') { const r = await post('/api/auth/register', { username: form.username, displayName: form.displayName || form.username, email: form.email, password: form.password }); onAuthed(r.user); }
      else { const r = await post('/api/auth/forgot', { email: form.email }); setInfo(r.message || '登録済みの場合は、パスワード再設定の案内を送信しました。'); }
    } catch (ex: Any) { setErr(ex.message); }
    setBusy(false);
  };
  return (
    <div className="auth-bg min-h-dvh flex items-center justify-center p-4" style={{ background: 'radial-gradient(1000px 600px at 20% 0%, color-mix(in srgb, var(--accent) 35%, transparent), transparent), radial-gradient(800px 500px at 90% 100%, color-mix(in srgb, var(--accent2) 28%, transparent), transparent), var(--bg)' }}>
      <div className="w-full max-w-md auth-card">
        <div className="flex flex-col items-center mb-6 gap-2">
          <span className="auth-logo"><Logo size={72} /></span>
          <h1 className="text-3xl font-black tracking-tight">tokukama <span style={{ color: 'var(--accent2)' }}>Connect</span></h1>
          <p className="text-sm" style={{ color: 'var(--muted)' }}>サーバー、チャット、通話でつながるコミュニティ</p>
          {inviteCode && <div className="chip" style={{ color: 'var(--text)' }}>🎟️ 招待リンクから参加しようとしています。ログイン後に確認画面が表示されます。</div>}
        </div>
        <form onSubmit={submit} className="card p-6 flex flex-col gap-4" style={{ background: 'var(--bg2)' }}>
          <h2 className="font-bold text-xl text-center">{mode === 'login' ? 'おかえりなさい' : mode === 'register' ? 'アカウントを作成' : 'パスワード再設定'}</h2>
          {err && <div className="rounded-lg px-3 py-2 text-sm" style={{ background: 'color-mix(in srgb, var(--danger) 18%, transparent)', color: 'var(--danger)' }}>{err}</div>}
          {info && <div className="rounded-lg px-3 py-2 text-sm" style={{ background: 'color-mix(in srgb, var(--accent2) 18%, transparent)' }}>{info}</div>}
          {mode === 'register' && (<>
            <div><label className="lbl">表示名</label><input className="input" value={form.displayName || ''} onChange={set('displayName')} placeholder="みんなに見える名前" /></div>
            <div><label className="lbl">ユーザー名（英数 _ . - 3〜24文字）</label><input className="input" required value={form.username || ''} onChange={set('username')} pattern="[A-Za-z0-9_.\-]{3,24}" placeholder="your_name" autoComplete="username" /></div>
          </>)}
          {mode === 'login'
            ? <div><label className="lbl">メールアドレスまたはユーザー名</label><input className="input" required value={form.id || ''} onChange={set('id')} autoComplete="username" /></div>
            : <div><label className="lbl">メールアドレス（公開されません）</label><input className="input" required type="email" value={form.email || ''} onChange={set('email')} autoComplete="email" /></div>}
          {mode !== 'forgot' && <div><label className="lbl">パスワード</label><input className="input" required type="password" value={form.password || ''} onChange={set('password')} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={mode === 'register' ? 8 : undefined} /></div>}
          <button className="btn btn-accent w-full py-3" disabled={busy}>{busy ? '処理中…' : mode === 'login' ? 'ログイン' : mode === 'register' ? '登録してはじめる' : '再設定メールを送信'}</button>
          {mode === 'forgot' && !config?.smtpEnabled && <p className="text-xs text-center" style={{ color: 'var(--warn)' }}>メール送信（SMTP）が未設定のため、現在パスワード再設定メールは送信できません。</p>}
          {mode !== 'forgot' && (
            <button type="button" className="btn btn-ghost w-full" disabled={!config?.googleEnabled}
              title={config?.googleEnabled ? '' : 'Googleログインは未設定です（GOOGLE_CLIENT_ID / SECRET が必要）'}
              onClick={() => { window.location.href = API_BASE + '/api/auth/google'; }}>
              <span className="font-black">G</span> Googleで{mode === 'login' ? 'ログイン' : '登録'}
            </button>
          )}
          {mode !== 'forgot' && !config?.googleEnabled && <p className="text-xs text-center -mt-2" style={{ color: 'var(--muted)' }}>Googleログインは未設定のため利用できません。</p>}
          <div className="text-sm text-center" style={{ color: 'var(--muted)' }}>
            {mode === 'login' && <>アカウントがありませんか？ <button type="button" className="font-bold" style={{ color: 'var(--accent2)' }} onClick={() => setMode('register')}>登録</button><br /><button type="button" className="mt-1" style={{ color: 'var(--accent2)' }} onClick={() => setMode('forgot')}>パスワードを忘れた場合</button></>}
            {mode === 'register' && <>すでにアカウントをお持ちですか？ <button type="button" className="font-bold" style={{ color: 'var(--accent2)' }} onClick={() => setMode('login')}>ログイン</button></>}
            {mode === 'forgot' && <button type="button" className="font-bold" style={{ color: 'var(--accent2)' }} onClick={() => setMode('login')}>ログインに戻る</button>}
          </div>
        </form>
      </div>
    </div>
  );
}

/* ---------- プロフィール ---------- */
function ProfileModal({ user, onClose }: Any) {
  const app = useApp();
  const isSelf = uid(user) === uid(app.me);
  const isFriend = app.friends.some((f: Any) => uid(f) === uid(user));
  const act = async (fn: () => Promise<Any>, msg: string) => {
    try { await fn(); app.toast(msg); app.refreshMe(); } catch (e: Any) { app.toast(e.message, 'error'); }
  };
  return (
    <Modal title="プロフィール" onClose={onClose}>
      <div className="rounded-xl h-24 mb-0 overflow-hidden" style={{ background: user.bannerUrl ? undefined : `linear-gradient(120deg, ${user.color || 'var(--accent)'}, var(--accent2))` }}>
        {user.bannerUrl && <img src={resolveUrl(user.bannerUrl)} alt="" className="w-full h-full object-cover" />}
      </div>
      <div className="-mt-10 px-2"><Avatar user={user} size={80} showStatus /></div>
      <div className="px-2 mt-2">
        <div className="font-black text-xl" style={{ color: user.color || undefined }}>{uname(user)}{user.isSiteAdmin && <span className="chip ml-2" style={{ color: 'var(--accent2)' }}>サイト管理人</span>}</div>
        <div className="text-sm" style={{ color: 'var(--muted)' }}>@{user.username} ・ {STATUS_LABEL[user.online === false ? 'offline' : user.status] || ''}{user.customStatus ? ` ・ ${user.customStatus}` : ''}</div>
        {user.bio && <p className="mt-3 text-sm whitespace-pre-wrap">{user.bio}</p>}
        {user.link && <a className="text-sm break-all" style={{ color: 'var(--accent2)' }} href={user.link.startsWith('http') ? user.link : 'https://' + user.link} target="_blank" rel="noreferrer">{user.link}</a>}
        {user.createdAt && <div className="text-xs mt-3" style={{ color: 'var(--muted)' }}>登録日: {fmtDate(user.createdAt)}</div>}
        {!isSelf && (
          <div className="flex flex-wrap gap-2 mt-5">
            {!isFriend && <button className="btn btn-accent btn-sm" onClick={() => act(() => post('/api/friends/request', { userId: uid(user) }), 'フレンド申請を送りました')}>フレンド申請</button>}
            {isFriend && <span className="chip">フレンドです</span>}
            <button className="btn btn-ghost btn-sm" onClick={async () => { try { const r = await post('/api/dms', { userIds: [uid(user)] }); onClose(); app.openDm(r.dm || r); app.refreshMe(); } catch (e: Any) { app.toast(e.message, 'error'); } }}>DMを送る</button>
            <button className="btn btn-ghost btn-sm" onClick={() => act(() => post(`/api/mutes/${uid(user)}`), 'ミュート状態を切り替えました')}>ミュート切替</button>
            <button className="btn btn-danger btn-sm" onClick={() => act(() => post(`/api/blocks/${uid(user)}`), 'ブロック状態を切り替えました')}>ブロック切替</button>
          </div>
        )}
      </div>
    </Modal>
  );
}

/* ---------- チャット ---------- */
const EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🔥', '🎉', '👏', '🙏', '💯', '🤔', '👀'];
function Attachment({ att }: Any) {
  if (!att) return null;
  const url = resolveUrl(att.url || att);
  const mime = att.mime || '';
  const name = att.name || decodeURIComponent(url.split('/').pop() || 'ファイル');
  if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/i.test(url))
    return <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={name} className="rounded-lg max-w-full sm:max-w-md max-h-80 object-contain mt-1" loading="lazy" /></a>;
  if (mime.startsWith('video/') || /\.(mp4|webm|mov)$/i.test(url))
    return <video src={url} controls className="rounded-lg max-w-full sm:max-w-md max-h-80 mt-1" />;
  if (mime.startsWith('audio/') || /\.(mp3|wav|ogg|m4a)$/i.test(url))
    return <audio src={url} controls className="mt-1 w-full max-w-md" />;
  return <a href={url} target="_blank" rel="noreferrer" className="card flex items-center gap-3 px-3 py-2 mt-1 max-w-md" style={{ background: 'var(--bg3)' }}><span className="text-2xl">📎</span><span className="min-w-0"><span className="block truncate text-sm font-semibold">{name}</span>{att.size ? <span className="text-xs" style={{ color: 'var(--muted)' }}>{(att.size / 1024).toFixed(1)} KB</span> : null}</span></a>;
}
function PollView({ msg, reload }: Any) {
  const app = useApp();
  const poll = msg.poll;
  if (!poll) return null;
  const options = (poll.options || []).map((o: Any) => typeof o === 'string' ? { text: o, votes: 0 } : { text: o.text ?? o.label ?? '', votes: o.votes ?? o.count ?? (o.voterIds?.length || 0), voted: o.voted ?? o.me });
  const total = options.reduce((a: number, o: Any) => a + (o.votes || 0), 0);
  const myVotes: Any[] = poll.myVotes || poll.votedIndexes || [];
  return (
    <div className="card p-3 mt-1 max-w-md" style={{ background: 'var(--bg3)' }}>
      <div className="font-bold text-sm">📊 {poll.question}</div>
      <div className="flex flex-col gap-2 mt-2">
        {options.map((o: Any, i: number) => {
          const pct = total ? Math.round((o.votes / total) * 100) : 0;
          const mine = o.voted || myVotes.includes(i);
          return (
            <button key={i} className="relative text-left rounded-lg px-3 py-2 overflow-hidden text-sm" style={{ border: `1px solid ${mine ? 'var(--accent)' : 'var(--border)'}`, background: 'var(--bg2)' }}
              onClick={async () => { try { await post(`/api/messages/${msg.id}/vote`, { optionIndex: i }); reload?.(); } catch (e: Any) { app.toast(e.message, 'error'); } }}>
              <span className="absolute inset-y-0 left-0" style={{ width: pct + '%', background: 'color-mix(in srgb, var(--accent) 28%, transparent)' }} />
              <span className="relative flex justify-between gap-2"><span>{mine ? '✅ ' : ''}{o.text}</span><span style={{ color: 'var(--muted)' }}>{o.votes}票・{pct}%</span></span>
            </button>
          );
        })}
      </div>
      <div className="text-xs mt-2" style={{ color: 'var(--muted)' }}>{total}票{poll.multiple ? '・複数選択可' : ''}{poll.anonymous ? '・匿名' : ''}{poll.endsAt ? `・締切 ${fmtDay(poll.endsAt)}` : ''}</div>
    </div>
  );
}
function MessageItem({ msg, onReply, reload, canManage, customEmojis }: Any) {
  const app = useApp();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(msg.content || '');
  const [showEmoji, setShowEmoji] = useState(false);
  const [report, setReport] = useState<null | string>(null);
  const author = msg.author || msg.user || (msg.authorId ? { id: msg.authorId, username: msg.authorName, displayName: msg.authorName } : null);
  const isSystem = !author || msg.authorName === '自動応答' || msg.system;
  const mine = author && uid(author) === uid(app.me);
  const reactions = asArray(msg.reactions, 'reactions');
  const run = async (fn: () => Promise<Any>, ok?: string) => { try { await fn(); if (ok) app.toast(ok); reload?.(); } catch (e: Any) { app.toast(e.message, 'error'); } };
  return (
    <div className="msg-row msg-in relative px-3 sm:px-4 py-2 flex gap-3">
      {isSystem
        ? <div className="flex-none w-10 h-10 rounded-full flex items-center justify-center text-lg" style={{ background: 'var(--bg3)' }}>🤖</div>
        : <Avatar user={author} size={40} onClick={() => app.setProfile(author)} />}
      <div className="min-w-0 flex-1">
        {msg.replyTo && <div className="text-xs truncate mb-0.5" style={{ color: 'var(--muted)' }}>↩️ {uname(msg.replyTo.author || msg.replyTo.user || {})}: {msg.replyTo.content || '（添付）'}</div>}
        <div className="flex items-baseline gap-2 flex-wrap">
          <button className="font-bold text-sm" style={{ color: author?.color || undefined }} onClick={() => author && app.setProfile(author)}>{isSystem ? (msg.authorName || '自動応答') : uname(author)}</button>
          {author?.isSiteAdmin && <span className="chip" style={{ color: 'var(--accent2)' }}>管理人</span>}
          <span className="text-xs" style={{ color: 'var(--muted)' }}>{fmtDate(msg.createdAt)}{msg.editedAt ? '（編集済み）' : ''}</span>
          {msg.pinned && <span className="text-xs">📌 ピン留め</span>}
        </div>
        {editing ? (
          <div className="flex gap-2 mt-1">
            <textarea className="input" rows={2} value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); run(async () => { await patch(`/api/messages/${msg.id}`, { content: draft }); setEditing(false); }); } if (e.key === 'Escape') setEditing(false); }} />
            <div className="flex flex-col gap-1">
              <button className="btn btn-accent btn-sm" onClick={() => run(async () => { await patch(`/api/messages/${msg.id}`, { content: draft }); setEditing(false); })}>保存</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setEditing(false)}>取消</button>
            </div>
          </div>
        ) : (
          <>
            {msg.content && <Md text={msg.content} className="text-[15px] leading-relaxed" />}
            <Attachment att={msg.attachment} />
            <PollView msg={msg} reload={reload} />
          </>
        )}
        {reactions.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mt-1.5">
            {reactions.map((r: Any, i: number) => (
              <button key={i} className="chip reaction-chip" style={{ padding: '.25rem .6rem', fontSize: '.85rem', border: `1px solid ${r.me || r.reacted ? 'var(--accent)' : 'transparent'}`, background: r.me || r.reacted ? 'color-mix(in srgb, var(--accent) 25%, transparent)' : 'var(--bg3)', color: 'var(--text)' }}
                onClick={() => run(() => post(`/api/messages/${msg.id}/react`, { emoji: r.emoji }))}>
                {String(r.emoji).startsWith('http') || String(r.emoji).startsWith('/') ? <img src={resolveUrl(r.emoji)} alt="" className="w-5 h-5 inline" /> : r.emoji} {r.count ?? r.userIds?.length ?? ''}
              </button>
            ))}
          </div>
        )}
        {showEmoji && (
          <div className="card pop-in inline-flex flex-wrap gap-1 p-2 mt-2" style={{ background: 'var(--bg3)' }}>
            {EMOJIS.map((e) => <button key={e} className="icon-btn emoji-btn text-xl" onClick={() => { setShowEmoji(false); run(() => post(`/api/messages/${msg.id}/react`, { emoji: e })); }}>{e}</button>)}
            {(customEmojis || []).map((e: Any) => <button key={e.id} className="icon-btn" title={e.name} onClick={() => { setShowEmoji(false); run(() => post(`/api/messages/${msg.id}/react`, { emoji: e.url })); }}><img src={resolveUrl(e.url)} alt={e.name} className="w-6 h-6" /></button>)}
          </div>
        )}
      </div>
      <div className="msg-actions absolute right-3 -top-3 flex rounded-lg overflow-hidden" style={{ background: 'var(--bg3)', border: '1px solid var(--border)' }}>
        <button className="icon-btn" title="リアクション" onClick={() => setShowEmoji(!showEmoji)}>😊</button>
        <button className="icon-btn" title="返信" onClick={() => onReply?.(msg)}>↩️</button>
        {(canManage || mine) && <button className="icon-btn" title="ピン留め切替" onClick={() => run(() => post(`/api/messages/${msg.id}/pin`), 'ピン留めを切り替えました')}>📌</button>}
        {mine && <button className="icon-btn" title="編集" onClick={() => { setDraft(msg.content || ''); setEditing(true); }}>✏️</button>}
        {(mine || canManage) && <button className="icon-btn" title="削除" onClick={() => { if (confirm('このメッセージを削除しますか？')) run(() => del(`/api/messages/${msg.id}`), '削除しました'); }}>🗑️</button>}
        {!mine && <button className="icon-btn" title="通報" onClick={() => setReport('')}>🚩</button>}
      </div>
      {report !== null && (
        <Modal title="メッセージを通報" onClose={() => setReport(null)}>
          <label className="lbl">通報理由</label>
          <textarea className="input" rows={3} value={report} onChange={(e) => setReport(e.target.value)} placeholder="理由を入力してください" />
          <div className="flex justify-end gap-2 mt-4">
            <button className="btn btn-ghost" onClick={() => setReport(null)}>キャンセル</button>
            <button className="btn btn-danger" disabled={!report.trim()} onClick={() => run(async () => { await post(`/api/messages/${msg.id}/report`, { reason: report }); setReport(null); }, '通報しました')}>通報する</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function ChatView({ channel, dm, server, members, canManage, customEmojis }: Any) {
  const app = useApp();
  const [messages, setMessages] = useState<Any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<Any>(null);
  const [attachment, setAttachment] = useState<Any>(null);
  const [uploading, setUploading] = useState(false);
  const [typingUsers, setTypingUsers] = useState<Any[]>([]);
  const [pollOpen, setPollOpen] = useState(false);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const typingSent = useRef(0);
  const base = dm ? `/api/dms/${dm.id}/messages` : `/api/channels/${channel.id}/messages`;
  const load = useCallback(async () => {
    try {
      const r = await get(base);
      setMessages(asArray(r, 'messages'));
      setErr('');
    } catch (e: Any) { setErr(e.message); }
    setLoading(false);
  }, [base]);
  useEffect(() => { setLoading(true); setMessages([]); load(); }, [load]);
  // Polling fallback when WebSocket is unavailable (e.g. Vercel serverless):
  // merge the latest page into current messages so other users' posts,
  // edits and reactions appear without a reload. Inactive while WS is up.
  const polling = app.wsDown && !app.wsConnected;
  useEffect(() => {
    if (!polling) return;
    let stopped = false;
    let inFlight = false;
    const tick = async () => {
      if (stopped || inFlight || document.hidden) return;
      inFlight = true;
      try {
        const r = await get(base);
        const fresh = asArray(r, 'messages');
        if (!stopped && fresh.length) {
          setMessages((prev) => {
            const byId = new Map(fresh.map((m: Any) => [m.id, m]));
            const merged = prev.map((m) => byId.has(m.id) ? { ...m, ...byId.get(m.id) } : m);
            for (const m of fresh) if (!prev.some((p) => p.id === m.id)) merged.push(m);
            return merged;
          });
          setErr('');
        }
      } catch { /* keep showing current messages; next tick retries */ }
      inFlight = false;
    };
    const timer = setInterval(tick, 3000);
    return () => { stopped = true; clearInterval(timer); };
  }, [polling, base]);
  useEffect(() => { const el = scrollRef.current; if (el) el.scrollTop = el.scrollHeight; }, [messages.length, channel?.id, dm?.id]);
  useEffect(() => {
    const handler = (ev: Any) => {
      const d = ev.detail;
      const match = (m: Any) => dm ? (m.dmId === dm.id || m.dm_id === dm.id) : (m.channelId === channel.id || m.channel_id === channel.id);
      if (d.type === 'message' && d.message && match(d.message)) {
        setMessages((prev) => prev.some((m) => m.id === d.message.id) ? prev : [...prev, d.message]);
      } else if (d.type === 'message:update' && d.message) {
        setMessages((prev) => prev.map((m) => m.id === d.message.id ? { ...m, ...d.message } : m));
      } else if (d.type === 'message:delete') {
        const id = d.messageId ?? d.id ?? d.message?.id;
        setMessages((prev) => prev.filter((m) => m.id !== id));
      } else if (d.type === 'typing' && ((dm && d.dmId === dm.id) || (channel && d.channelId === channel.id)) && uid(d.user) !== uid(app.me)) {
        setTypingUsers((prev) => [...prev.filter((u) => uid(u) !== uid(d.user)), d.user]);
        setTimeout(() => setTypingUsers((prev) => prev.filter((u) => uid(u) !== uid(d.user))), 3500);
      }
    };
    window.addEventListener('connect-ws', handler);
    return () => window.removeEventListener('connect-ws', handler);
  }, [channel?.id, dm?.id, app.me]);
  const send = async () => {
    if (!text.trim() && !attachment) return;
    const body: Any = { content: text.trim() };
    if (replyTo) body.replyToId = replyTo.id;
    if (attachment) body.attachment = attachment;
    setText(''); setReplyTo(null); setAttachment(null);
    try {
      const r = await post(base, body);
      const m = r.message || r;
      if (m?.id) setMessages((prev) => prev.some((x) => x.id === m.id) ? prev : [...prev, m]);
      else load();
    } catch (e: Any) { app.toast(e.message, 'error'); setText(body.content); }
  };
  const onType = (v: string) => {
    setText(v);
    const now = Date.now();
    if (now - typingSent.current > 2500) {
      typingSent.current = now;
      app.wsSend({ type: 'typing', channelId: channel?.id, dmId: dm?.id });
    }
  };
  const mentionMatch = text.match(/@([A-Za-z0-9_.\-]*)$/);
  const mentionCandidates = mentionMatch
    ? (members || app.friends || []).map(memberUser).filter((u: Any) => u.username && u.username.toLowerCase().includes(mentionMatch[1].toLowerCase()) && uid(u) !== uid(app.me)).slice(0, 6)
    : [];
  const loadOlder = async () => {
    if (!messages.length) return;
    try {
      const r = await get(`${base}?before=${encodeURIComponent(messages[0].id)}`);
      const older = asArray(r, 'messages');
      if (older.length) setMessages((prev) => [...older.filter((m: Any) => !prev.some((p) => p.id === m.id)), ...prev]);
      else app.toast('これ以上古いメッセージはありません');
    } catch (e: Any) { app.toast(e.message, 'error'); }
  };
  const shown = pinnedOnly ? messages.filter((m) => m.pinned) : messages;
  const title = dm ? (dm.name || (dm.users || dm.members || []).map((u: Any) => uname(memberUser(u))).filter((n: string) => n !== uname(app.me)).join(', ') || 'DM') : channel.name;
  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center gap-2 px-3 sm:px-4 py-2.5 flex-none" style={{ borderBottom: '1px solid var(--border)', background: 'var(--bg2)' }}>
        <button className="icon-btn sm:hidden" onClick={() => app.backToList()} aria-label="戻る">←</button>
        <span className="font-bold truncate">{dm ? '💬 ' : channel.type === 'announce' ? '📣 ' : channel.type === 'forum' ? '🧵 ' : channel.type === 'media' ? '🖼️ ' : '# '}{title}</span>
        {channel?.topic && <span className="text-sm truncate hidden md:inline" style={{ color: 'var(--muted)' }}>{channel.topic}</span>}
        {polling && <span className="chip" title="この環境ではWebSocketが使えないため、数秒ごとのポーリングで更新しています。入力中表示と通話は利用できません。">🔄 ポーリング更新中</span>}
        <span className="flex-1" />
        <button className="icon-btn" title="ピン留めのみ表示" onClick={() => setPinnedOnly(!pinnedOnly)} style={{ color: pinnedOnly ? 'var(--accent2)' : undefined }}>📌</button>
        {server && <button className="icon-btn" title="サーバー内検索" onClick={() => setSearchOpen(true)}>🔍</button>}
        <button className="icon-btn" title="AIアシスタント（明示的に開いた時のみ）" onClick={() => app.setAiOpen(true)}>✨</button>
        {server && <button className="icon-btn lg:hidden" title="メンバー" onClick={() => app.setMembersOpen(!app.membersOpen)}>👥</button>}
      </div>
      <div ref={scrollRef} className="flex-1 overflow-y-auto py-3 min-h-0">
        {loading ? <Loading /> : err ? <Empty icon="⚠️" title="読み込めませんでした" sub={err} /> : shown.length === 0
          ? <Empty icon="💬" title={pinnedOnly ? 'ピン留めされたメッセージはありません' : 'まだメッセージがありません'} sub={pinnedOnly ? '' : '最初のメッセージを送ってみましょう'} />
          : <>
              {!pinnedOnly && <div className="text-center pb-2"><button className="btn btn-ghost btn-sm" onClick={loadOlder}>過去のメッセージを読み込む</button></div>}
              {shown.map((m) => <MessageItem key={m.id} msg={m} onReply={setReplyTo} reload={load} canManage={canManage} customEmojis={customEmojis} />)}
            </>}
      </div>
      <div className="px-3 sm:px-4 pb-3 flex-none relative">
        <div className="h-5 text-xs" style={{ color: 'var(--muted)' }}>
          {typingUsers.length > 0 && <span>{typingUsers.map((u) => uname(u)).join('、')} が入力中<span className="typing-dots" aria-hidden="true"><i /><i /><i /></span></span>}
        </div>
        {replyTo && (
          <div className="flex items-center gap-2 text-sm rounded-t-lg px-3 py-1.5" style={{ background: 'var(--bg3)', color: 'var(--muted)' }}>
            <span className="truncate flex-1">↩️ {uname(replyTo.author || replyTo.user || {})} へ返信: {replyTo.content || '（添付）'}</span>
            <button className="icon-btn" onClick={() => setReplyTo(null)}>✕</button>
          </div>
        )}
        {attachment && (
          <div className="flex items-center gap-2 text-sm rounded-lg px-3 py-2 mb-1" style={{ background: 'var(--bg3)' }}>
            <span className="truncate flex-1">📎 {attachment.name}</span>
            <button className="icon-btn" onClick={() => setAttachment(null)}>✕</button>
          </div>
        )}
        {mentionCandidates.length > 0 && (
          <div className="card pop-in absolute left-4 bottom-full mb-1 p-1 z-20 w-64" style={{ background: 'var(--bg3)' }}>
            {mentionCandidates.map((u: Any) => (
              <button key={uid(u)} className="navitem" onClick={() => setText(text.replace(/@[A-Za-z0-9_.\-]*$/, '@' + u.username + ' '))}>
                <Avatar user={u} size={26} /><span className="truncate">{uname(u)} <span style={{ color: 'var(--muted)' }}>@{u.username}</span></span>
              </button>
            ))}
          </div>
        )}
        {emojiOpen && (
          <div className="card pop-in absolute right-4 bottom-full mb-1 p-2 z-20 flex flex-wrap gap-1 max-w-xs" style={{ background: 'var(--bg3)' }}>
            {EMOJIS.concat(['😀', '😎', '🥳', '😴', '🫡', '💪', '🌸', '⭐']).map((e) => <button key={e} className="icon-btn emoji-btn text-xl" onClick={() => setText(text + e)}>{e}</button>)}
            {(customEmojis || []).map((e: Any) => <button key={e.id} className="icon-btn" title={e.name} onClick={() => setText(text + ` :${e.name}: `)}><img src={resolveUrl(e.url)} alt={e.name} className="w-6 h-6" /></button>)}
          </div>
        )}
        <div className="composer flex items-end gap-1.5 rounded-xl px-2 py-1.5" style={{ background: 'var(--bg3)', border: '1px solid var(--border)' }}>
          <button className="icon-btn" title={`ファイルを添付（最大${app.config?.maxUploadMb || 25}MB）`} disabled={uploading} onClick={async () => {
            setUploading(true);
            const r = await pickUpload(app.toast, '*/*');
            setUploading(false);
            if (r) setAttachment({ url: r.url, name: r.name, mime: r.mime, size: r.size });
          }}>{uploading ? '⏳' : '➕'}</button>
          <button className="icon-btn" title="投票を作成" onClick={() => setPollOpen(true)}>📊</button>
          <textarea className="flex-1 bg-transparent outline-none resize-none py-1.5 text-[15px] max-h-36" rows={1}
            placeholder={`${dm ? title : '#' + title} へメッセージを送信（Markdown対応）`} value={text}
            onChange={(e) => onType(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !(e.nativeEvent as Any).isComposing) { e.preventDefault(); send(); } }} />
          <button className="icon-btn" title="絵文字" onClick={() => setEmojiOpen(!emojiOpen)}>😊</button>
          <button className="btn btn-accent btn-sm" disabled={!text.trim() && !attachment} onClick={send}>送信</button>
        </div>
      </div>
      {pollOpen && <PollCreate onClose={() => setPollOpen(false)} onCreate={async (poll: Any) => {
        const r = await post(base, { content: '', poll });
        const m = r.message || r;
        if (m?.id) setMessages((prev) => [...prev, m]); else load();
      }} />}
      {searchOpen && server && <SearchModal server={server} onClose={() => setSearchOpen(false)} />}
    </div>
  );
}
function PollCreate({ onClose, onCreate }: Any) {
  const app = useApp();
  const [q, setQ] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [multiple, setMultiple] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [endsAt, setEndsAt] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="投票を作成" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <div><label className="lbl">質問</label><input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="例: 次のイベントはいつがいい？" /></div>
        {options.map((o, i) => (
          <div key={i} className="flex gap-2">
            <input className="input" value={o} placeholder={`選択肢 ${i + 1}`} onChange={(e) => setOptions(options.map((x, j) => j === i ? e.target.value : x))} />
            {options.length > 2 && <button className="icon-btn" onClick={() => setOptions(options.filter((_, j) => j !== i))}>✕</button>}
          </div>
        ))}
        {options.length < 10 && <button className="btn btn-ghost btn-sm self-start" onClick={() => setOptions([...options, ''])}>＋ 選択肢を追加</button>}
        <label className="flex gap-2 items-center text-sm"><input type="checkbox" checked={multiple} onChange={(e) => setMultiple(e.target.checked)} /> 複数選択を許可</label>
        <label className="flex gap-2 items-center text-sm"><input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} /> 匿名投票</label>
        <div><label className="lbl">締切（任意）</label><input className="input" type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} /></div>
        <div className="flex justify-end gap-2">
          <button className="btn btn-ghost" onClick={onClose}>キャンセル</button>
          <button className="btn btn-accent" disabled={busy || !q.trim() || options.filter((o) => o.trim()).length < 2} onClick={async () => {
            setBusy(true);
            try { await onCreate({ question: q.trim(), options: options.filter((o) => o.trim()), multiple, anonymous, endsAt: endsAt ? new Date(endsAt).toISOString() : undefined }); onClose(); }
            catch (e: Any) { app.toast(e.message, 'error'); }
            setBusy(false);
          }}>投票を投稿</button>
        </div>
      </div>
    </Modal>
  );
}
function SearchModal({ server, onClose }: Any) {
  const app = useApp();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Any[] | null>(null);
  const [busy, setBusy] = useState(false);
  const search = async () => {
    if (!q.trim()) return;
    setBusy(true);
    try { const r = await get(`/api/servers/${server.id}/search?q=${encodeURIComponent(q)}`); setResults(asArray(r, 'messages', 'results')); }
    catch (e: Any) { app.toast(e.message, 'error'); }
    setBusy(false);
  };
  return (
    <Modal title={`「${server.name}」内を検索`} onClose={onClose} wide>
      <div className="flex gap-2">
        <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="キーワード" autoFocus onKeyDown={(e) => e.key === 'Enter' && search()} />
        <button className="btn btn-accent" disabled={busy} onClick={search}>検索</button>
      </div>
      <div className="mt-4">
        {busy ? <Loading /> : results === null ? <Empty icon="🔍" title="キーワードを入力してください" />
          : results.length === 0 ? <Empty icon="🔍" title="見つかりませんでした" />
          : results.map((m) => (
            <div key={m.id} className="py-2" style={{ borderBottom: '1px solid var(--border)' }}>
              <div className="text-xs" style={{ color: 'var(--muted)' }}>{uname(m.author || m.user || {})} ・ {fmtDate(m.createdAt)}{m.channelName ? ` ・ #${m.channelName}` : ''}</div>
              <Md text={m.content || ''} className="text-sm" />
            </div>
          ))}
      </div>
    </Modal>
  );
}

/* ---------- ホーム / Discover / 掲示板 / イベント / 募集 / 通知 / フレンド ---------- */
function PageHead({ title, sub, action }: Any) {
  const app = useApp();
  return (
    <div className="flex items-center gap-2 px-4 sm:px-6 py-4 flex-none" style={{ borderBottom: '1px solid var(--border)', background: 'var(--bg2)' }}>
      <button className="icon-btn sm:hidden" onClick={() => app.backToList()} aria-label="メニュー">☰</button>
      <div className="flex-1 min-w-0"><h1 className="font-black text-xl truncate">{title}</h1>{sub && <p className="text-sm truncate" style={{ color: 'var(--muted)' }}>{sub}</p>}</div>
      {action}
    </div>
  );
}
function ServerCard({ s, onJoin }: Any) {
  const app = useApp();
  const joined = s.joined || s.isMember || app.servers.some((x: Any) => x.id === s.id);
  return (
    <div className="card overflow-hidden flex flex-col">
      <div className="h-24 flex-none" style={{ background: s.bannerUrl ? undefined : 'linear-gradient(120deg, var(--accent), var(--accent2))' }}>
        {s.bannerUrl && <img src={resolveUrl(s.bannerUrl)} alt="" className="w-full h-full object-cover" />}
      </div>
      <div className="p-4 flex flex-col gap-2 flex-1">
        <div className="flex items-center gap-2">
          {s.iconUrl ? <img src={resolveUrl(s.iconUrl)} alt="" className="w-10 h-10 rounded-xl object-cover" /> : <span className="w-10 h-10 rounded-xl flex items-center justify-center font-black text-white" style={{ background: 'var(--accent)' }}>{(s.name || '?').slice(0, 1)}</span>}
          <div className="min-w-0"><div className="font-bold truncate">{s.name}{s.isOfficial && <span className="chip ml-1" style={{ color: 'var(--accent2)' }}>公式</span>}</div>
          <div className="text-xs" style={{ color: 'var(--muted)' }}>メンバー {s.memberCount ?? s.members ?? '-'}人{s.category ? ` ・ ${s.category}` : ''}</div></div>
        </div>
        {s.description && <p className="text-sm line-clamp-3" style={{ color: 'var(--muted)' }}>{s.description}</p>}
        {(s.tags || []).length > 0 && <div className="flex flex-wrap gap-1">{(Array.isArray(s.tags) ? s.tags : String(s.tags).split(',')).map((t: string) => <span key={t} className="chip">#{t.trim()}</span>)}</div>}
        <div className="mt-auto pt-2">
          {joined
            ? <button className="btn btn-ghost btn-sm w-full" onClick={() => app.openServer(s.id)}>開く</button>
            : <button className="btn btn-accent btn-sm w-full" onClick={() => onJoin(s)}>参加する</button>}
        </div>
      </div>
    </div>
  );
}
function Home() {
  const app = useApp();
  const { data, loading, err } = useLoad(() => get('/api/home'), []);
  const join = async (s: Any) => { try { await post(`/api/servers/${s.id}/join`); app.toast('サーバーに参加しました'); await app.refreshMe(); app.openServer(s.id); } catch (e: Any) { app.toast(e.message, 'error'); } };
  if (loading) return <><PageHead title="ホーム" /><Loading /></>;
  const d = data || {};
  const servers = asArray(d, 'servers').length ? asArray(d, 'servers') : app.servers;
  const recommended = asArray(d, 'recommended');
  const events = asArray(d, 'events'); const recruits = asArray(d, 'recruits'); const posts = asArray(d, 'posts');
  const notifs = asArray(d, 'notifications');
  return (
    <div className="flex flex-col h-full min-h-0">
      <PageHead title={`こんにちは、${uname(app.me)}さん`} sub="tokukama Connect へようこそ" />
      <div className="overflow-y-auto p-4 sm:p-6 flex flex-col gap-6">
        {err && <div className="text-sm" style={{ color: 'var(--warn)' }}>ホーム情報の一部を読み込めませんでした（{err}）</div>}
        <section>
          <h2 className="font-bold mb-3">参加中のサーバー</h2>
          {servers.length === 0 ? <Empty icon="🏠" title="サーバーがありません" sub="Discoverから探すか、新しく作成しましょう" />
            : <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">{servers.map((s: Any) => <ServerCard key={s.id} s={s} onJoin={join} />)}</div>}
        </section>
        {recommended.length > 0 && <section><h2 className="font-bold mb-3">おすすめサーバー</h2><div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">{recommended.map((s: Any) => <ServerCard key={s.id} s={s} onJoin={join} />)}</div></section>}
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          <section className="card p-4">
            <div className="flex justify-between items-center mb-2"><h2 className="font-bold">近日イベント</h2><button className="btn btn-ghost btn-sm" onClick={() => app.setView({ kind: 'events' })}>すべて見る</button></div>
            {events.length === 0 ? <p className="text-sm" style={{ color: 'var(--muted)' }}>予定されているイベントはありません</p>
              : events.slice(0, 5).map((e: Any) => <div key={e.id} className="py-2 text-sm" style={{ borderBottom: '1px solid var(--border)' }}><b>{e.title}</b><div style={{ color: 'var(--muted)' }}>{fmtDay(e.startsAt)}{e.location ? ` ・ ${e.location}` : ''}</div></div>)}
          </section>
          <section className="card p-4">
            <div className="flex justify-between items-center mb-2"><h2 className="font-bold">ゲーム募集</h2><button className="btn btn-ghost btn-sm" onClick={() => app.setView({ kind: 'recruits' })}>すべて見る</button></div>
            {recruits.length === 0 ? <p className="text-sm" style={{ color: 'var(--muted)' }}>募集中のゲームはありません</p>
              : recruits.slice(0, 5).map((r: Any) => <div key={r.id} className="py-2 text-sm" style={{ borderBottom: '1px solid var(--border)' }}><b>{r.title}</b><div style={{ color: 'var(--muted)' }}>{r.game || ''}</div></div>)}
          </section>
          <section className="card p-4">
            <div className="flex justify-between items-center mb-2"><h2 className="font-bold">掲示板の新着</h2><button className="btn btn-ghost btn-sm" onClick={() => app.setView({ kind: 'board' })}>すべて見る</button></div>
            {posts.length === 0 ? <p className="text-sm" style={{ color: 'var(--muted)' }}>投稿はまだありません</p>
              : posts.slice(0, 5).map((p: Any) => <div key={p.id} className="py-2 text-sm" style={{ borderBottom: '1px solid var(--border)' }}><b>{p.title}</b><div style={{ color: 'var(--muted)' }}>{uname(p.author || {})} ・ {fmtDate(p.createdAt)}</div></div>)}
          </section>
          <section className="card p-4">
            <div className="flex justify-between items-center mb-2"><h2 className="font-bold">通知</h2><button className="btn btn-ghost btn-sm" onClick={() => app.setView({ kind: 'notifications' })}>すべて見る</button></div>
            {notifs.length === 0 ? <p className="text-sm" style={{ color: 'var(--muted)' }}>通知はありません</p>
              : notifs.slice(0, 5).map((n: Any) => <div key={n.id} className="py-2 text-sm" style={{ borderBottom: '1px solid var(--border)' }}>{n.title || n.body || n.message}</div>)}
          </section>
        </div>
      </div>
    </div>
  );
}
function Discover() {
  const app = useApp();
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const { data, loading, reload } = useLoad(() => get(`/api/discover?q=${encodeURIComponent(q)}&category=${encodeURIComponent(category)}`), [q, category]);
  const servers = asArray(data, 'servers');
  const join = async (s: Any) => { try { await post(`/api/servers/${s.id}/join`); app.toast(`「${s.name}」に参加しました`); await app.refreshMe(); reload(); app.openServer(s.id); } catch (e: Any) { app.toast(e.message, 'error'); } };
  return (
    <div className="flex flex-col h-full min-h-0">
      <PageHead title="Discover" sub="公開サーバーを探して参加しよう" />
      <div className="p-4 sm:p-6 flex flex-col gap-4 overflow-y-auto">
        <div className="flex flex-col sm:flex-row gap-2">
          <input className="input flex-1" placeholder="サーバー名・説明で検索" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="input sm:w-48" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">すべてのカテゴリ</option>
            {['雑談', 'ゲーム', 'アニメ', '音楽', '勉強', '技術', 'スポーツ', 'その他'].map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
        {loading ? <Loading /> : servers.length === 0 ? <Empty icon="🧭" title="サーバーが見つかりませんでした" sub="検索条件を変えるか、自分でサーバーを作成してみましょう" />
          : <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">{servers.map((s: Any) => <ServerCard key={s.id} s={s} onJoin={join} />)}</div>}
      </div>
    </div>
  );
}
function Board() {
  const app = useApp();
  const [q, setQ] = useState(''); const [tag, setTag] = useState('');
  const [creating, setCreating] = useState(false);
  const { data, loading, reload } = useLoad(() => get(`/api/posts?q=${encodeURIComponent(q)}&tag=${encodeURIComponent(tag)}`), [q, tag]);
  const posts = asArray(data, 'posts');
  return (
    <div className="flex flex-col h-full min-h-0">
      <PageHead title="掲示板" sub="みんなの投稿・相談・共有" action={<button className="btn btn-accent btn-sm" onClick={() => setCreating(true)}>＋ 投稿する</button>} />
      <div className="p-4 sm:p-6 overflow-y-auto flex flex-col gap-4 max-w-3xl w-full mx-auto">
        <div className="flex gap-2">
          <input className="input flex-1" placeholder="投稿を検索" value={q} onChange={(e) => setQ(e.target.value)} />
          <input className="input w-36" placeholder="タグ" value={tag} onChange={(e) => setTag(e.target.value)} />
        </div>
        {loading ? <Loading /> : posts.length === 0 ? <Empty icon="📝" title="投稿がありません" sub="最初の投稿をしてみましょう" />
          : posts.map((p: Any) => <PostCard key={p.id} post={p} reload={reload} />)}
      </div>
      {creating && <PostForm onClose={() => setCreating(false)} reload={reload} />}
    </div>
  );
}
function PostForm({ post: p, onClose, reload }: Any) {
  const app = useApp();
  const [title, setTitle] = useState(p?.title || '');
  const [body, setBody] = useState(p?.body || '');
  const [tags, setTags] = useState((p?.tags || []).join(', '));
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={p ? '投稿を編集' : '新規投稿'} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <div><label className="lbl">タイトル</label><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} /></div>
        <div><label className="lbl">本文（Markdown対応）</label><textarea className="input" rows={6} value={body} onChange={(e) => setBody(e.target.value)} /></div>
        <div><label className="lbl">タグ（カンマ区切り）</label><input className="input" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="雑談, 質問" /></div>
        <div className="flex justify-end gap-2">
          <button className="btn btn-ghost" onClick={onClose}>キャンセル</button>
          <button className="btn btn-accent" disabled={busy || !title.trim()} onClick={async () => {
            setBusy(true);
            try {
              const payload = { title, body, tags: tags.split(',').map((t: string) => t.trim()).filter(Boolean) };
              if (p) await patch(`/api/posts/${p.id}`, payload); else await post('/api/posts', payload);
              app.toast(p ? '更新しました' : '投稿しました'); onClose(); reload();
            } catch (e: Any) { app.toast(e.message, 'error'); }
            setBusy(false);
          }}>{p ? '保存' : '投稿'}</button>
        </div>
      </div>
    </Modal>
  );
}
function PostCard({ post: p, reload }: Any) {
  const app = useApp();
  const [open, setOpen] = useState(false);
  const [comment, setComment] = useState('');
  const [editing, setEditing] = useState(false);
  const mine = uid(p.author || {}) === uid(app.me) || p.authorId === uid(app.me);
  const run = async (fn: () => Promise<Any>, ok?: string) => { try { await fn(); if (ok) app.toast(ok); reload(); } catch (e: Any) { app.toast(e.message, 'error'); } };
  const comments = asArray(p.comments, 'comments');
  return (
    <article className="card p-4">
      <div className="flex items-center gap-2">
        <Avatar user={p.author} size={36} onClick={() => p.author && app.setProfile(p.author)} />
        <div className="flex-1 min-w-0"><div className="font-bold truncate">{p.title}</div>
          <div className="text-xs" style={{ color: 'var(--muted)' }}>{uname(p.author || {})} ・ {fmtDate(p.createdAt)}</div></div>
        {mine && <><button className="icon-btn" title="編集" onClick={() => setEditing(true)}>✏️</button>
          <button className="icon-btn" title="削除" onClick={() => confirm('投稿を削除しますか？') && run(() => del(`/api/posts/${p.id}`), '削除しました')}>🗑️</button></>}
      </div>
      {p.body && <Md text={p.body} className="text-sm mt-2" />}
      {(p.tags || []).length > 0 && <div className="flex gap-1 mt-2 flex-wrap">{p.tags.map((t: string) => <span key={t} className="chip">#{t}</span>)}</div>}
      <div className="flex gap-2 mt-3">
        <button className="btn btn-ghost btn-sm" onClick={() => run(() => post(`/api/posts/${p.id}/like`))}>{p.liked ? '❤️' : '🤍'} {p.likeCount ?? p.likes ?? 0}</button>
        <button className="btn btn-ghost btn-sm" onClick={() => setOpen(!open)}>💬 {comments.length || p.commentCount || 0}</button>
        <button className="btn btn-ghost btn-sm" onClick={() => run(() => post(`/api/posts/${p.id}/bookmark`), 'ブックマークを切り替えました')}>{p.bookmarked ? '🔖 保存済み' : '🔖 保存'}</button>
      </div>
      {open && (
        <div className="mt-3 flex flex-col gap-2" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
          {comments.length === 0 ? <p className="text-sm" style={{ color: 'var(--muted)' }}>コメントはまだありません</p>
            : comments.map((c: Any) => (
              <div key={c.id} className="flex gap-2 text-sm">
                <Avatar user={c.author} size={28} onClick={() => c.author && app.setProfile(c.author)} />
                <div><b>{uname(c.author || {})}</b> <span style={{ color: 'var(--muted)' }} className="text-xs">{fmtDate(c.createdAt)}</span><Md text={c.body || c.content || ''} /></div>
              </div>
            ))}
          <div className="flex gap-2">
            <input className="input flex-1" placeholder="コメントを書く" value={comment} onChange={(e) => setComment(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && comment.trim()) run(async () => { await post(`/api/posts/${p.id}/comments`, { body: comment, content: comment }); setComment(''); }); }} />
            <button className="btn btn-accent btn-sm" disabled={!comment.trim()} onClick={() => run(async () => { await post(`/api/posts/${p.id}/comments`, { body: comment, content: comment }); setComment(''); })}>送信</button>
          </div>
        </div>
      )}
      {editing && <PostForm post={p} onClose={() => setEditing(false)} reload={reload} />}
    </article>
  );
}
function Events() {
  const app = useApp();
  const [creating, setCreating] = useState(false);
  const { data, loading, reload } = useLoad(() => get('/api/events'), []);
  const events = asArray(data, 'events');
  const run = async (fn: () => Promise<Any>, ok?: string) => { try { await fn(); if (ok) app.toast(ok); reload(); } catch (e: Any) { app.toast(e.message, 'error'); } };
  return (
    <div className="flex flex-col h-full min-h-0">
      <PageHead title="イベント" sub="みんなで集まろう" action={<button className="btn btn-accent btn-sm" onClick={() => setCreating(true)}>＋ イベント作成</button>} />
      <div className="p-4 sm:p-6 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-4 content-start">
        {loading ? <Loading /> : events.length === 0 ? <Empty icon="📅" title="イベントがありません" sub="新しいイベントを作成してみましょう" />
          : events.map((e: Any) => (
            <div key={e.id} className="card p-4 flex flex-col gap-2">
              <div className="font-bold text-lg">{e.title}</div>
              <div className="text-sm" style={{ color: 'var(--muted)' }}>🕒 {fmtDay(e.startsAt)}{e.endsAt ? ` 〜 ${fmtDay(e.endsAt)}` : ''}{e.location ? <><br />📍 {e.location}</> : null}<br />👥 参加者 {e.participantCount ?? e.participants?.length ?? 0}人 ・ 主催 {uname(e.organizer || e.author || {})}</div>
              {e.description && <Md text={e.description} className="text-sm" />}
              <div className="flex gap-2 mt-auto pt-2">
                {e.joined
                  ? <button className="btn btn-ghost btn-sm flex-1" onClick={() => run(() => post(`/api/events/${e.id}/cancel`), '参加を取り消しました')}>参加を取り消す</button>
                  : <button className="btn btn-accent btn-sm flex-1" onClick={() => run(() => post(`/api/events/${e.id}/join`), '参加登録しました')}>参加する</button>}
                {(uid(e.organizer || e.author || {}) === uid(app.me) || e.organizerId === uid(app.me) || app.me.isSiteAdmin) &&
                  <button className="btn btn-danger btn-sm" onClick={() => confirm('イベントを削除しますか？') && run(() => del(`/api/events/${e.id}`), '削除しました')}>削除</button>}
              </div>
            </div>
          ))}
      </div>
      {creating && <EventForm onClose={() => setCreating(false)} reload={reload} />}
    </div>
  );
}
function EventForm({ onClose, reload }: Any) {
  const app = useApp();
  const [f, setF] = useState<Any>({});
  const set = (k: string) => (e: Any) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title="イベントを作成" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <div><label className="lbl">タイトル</label><input className="input" value={f.title || ''} onChange={set('title')} /></div>
        <div><label className="lbl">説明</label><textarea className="input" rows={3} value={f.description || ''} onChange={set('description')} /></div>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="lbl">開始日時</label><input className="input" type="datetime-local" value={f.startsAt || ''} onChange={set('startsAt')} /></div>
          <div><label className="lbl">終了日時</label><input className="input" type="datetime-local" value={f.endsAt || ''} onChange={set('endsAt')} /></div>
        </div>
        <div><label className="lbl">場所</label><input className="input" value={f.location || ''} onChange={set('location')} placeholder="ボイスチャンネル名や場所" /></div>
        <div className="flex justify-end gap-2">
          <button className="btn btn-ghost" onClick={onClose}>キャンセル</button>
          <button className="btn btn-accent" disabled={!f.title || !f.startsAt} onClick={async () => {
            try { await post('/api/events', { ...f, startsAt: new Date(f.startsAt).toISOString(), endsAt: f.endsAt ? new Date(f.endsAt).toISOString() : undefined }); app.toast('イベントを作成しました'); onClose(); reload(); }
            catch (e: Any) { app.toast(e.message, 'error'); }
          }}>作成</button>
        </div>
      </div>
    </Modal>
  );
}
function Recruits() {
  const app = useApp();
  const [creating, setCreating] = useState(false);
  const { data, loading, reload } = useLoad(() => get('/api/recruits'), []);
  const recruits = asArray(data, 'recruits');
  const run = async (fn: () => Promise<Any>, ok?: string) => { try { await fn(); if (ok) app.toast(ok); reload(); } catch (e: Any) { app.toast(e.message, 'error'); } };
  return (
    <div className="flex flex-col h-full min-h-0">
      <PageHead title="ゲーム募集" sub="一緒に遊ぶ仲間を募集しよう" action={<button className="btn btn-accent btn-sm" onClick={() => setCreating(true)}>＋ 募集する</button>} />
      <div className="p-4 sm:p-6 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-4 content-start">
        {loading ? <Loading /> : recruits.length === 0 ? <Empty icon="🎮" title="募集中のゲームがありません" sub="募集を作成して仲間を集めましょう" />
          : recruits.map((r: Any) => {
            const mine = uid(r.author || r.owner || {}) === uid(app.me) || r.authorId === uid(app.me) || r.ownerId === uid(app.me);
            const applicants = asArray(r.applicants, 'applicants');
            const members = asArray(r.members, 'members');
            const closed = r.status === 'closed' || r.closed;
            return (
              <div key={r.id} className="card p-4 flex flex-col gap-2">
                <div className="flex items-center gap-2"><span className="text-2xl">🎮</span><div className="flex-1 min-w-0">
                  <div className="font-bold truncate">{r.title}</div>
                  <div className="text-xs" style={{ color: 'var(--muted)' }}>{r.game || ''} ・ 募集者 {uname(r.author || r.owner || {})} ・ {fmtDate(r.createdAt)}</div></div>
                  <span className="chip" style={{ color: closed ? 'var(--danger)' : 'var(--accent2)' }}>{closed ? '締切' : '募集中'}</span></div>
                {r.description && <Md text={r.description} className="text-sm" />}
                <div className="text-sm" style={{ color: 'var(--muted)' }}>参加 {members.length || r.memberCount || 0}{r.capacity ? ` / ${r.capacity}` : ''}人</div>
                {members.length > 0 && <div className="flex gap-1 flex-wrap">{members.map((m: Any) => <span key={uid(memberUser(m))} className="chip">{uname(memberUser(m))}</span>)}</div>}
                {mine && applicants.length > 0 && (
                  <div className="flex flex-col gap-1">
                    <div className="text-xs font-bold" style={{ color: 'var(--muted)' }}>応募者</div>
                    {applicants.map((a: Any) => { const u = memberUser(a); return (
                      <div key={uid(u)} className="flex items-center gap-2 text-sm">
                        <Avatar user={u} size={26} /><span className="flex-1 truncate">{uname(u)}</span>
                        <button className="btn btn-accent btn-sm" onClick={() => run(() => post(`/api/recruits/${r.id}/approve`, { userId: uid(u) }), '承認しました')}>承認</button>
                      </div>); })}
                  </div>
                )}
                <div className="flex gap-2 mt-auto pt-2">
                  {!mine && !closed && <button className="btn btn-accent btn-sm flex-1" disabled={r.applied} onClick={() => run(() => post(`/api/recruits/${r.id}/apply`), '応募しました')}>{r.applied ? '応募済み' : '応募する'}</button>}
                  {mine && !closed && <button className="btn btn-ghost btn-sm flex-1" onClick={() => run(() => post(`/api/recruits/${r.id}/close`), '募集を締め切りました')}>募集を締め切る</button>}
                </div>
              </div>
            );
          })}
      </div>
      {creating && <RecruitForm onClose={() => setCreating(false)} reload={reload} />}
    </div>
  );
}
function RecruitForm({ onClose, reload }: Any) {
  const app = useApp();
  const [f, setF] = useState<Any>({});
  const set = (k: string) => (e: Any) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title="ゲーム募集を作成" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <div><label className="lbl">タイトル</label><input className="input" value={f.title || ''} onChange={set('title')} placeholder="例: ランクマ一緒に回せる人！" /></div>
        <div><label className="lbl">ゲーム名</label><input className="input" value={f.game || ''} onChange={set('game')} /></div>
        <div><label className="lbl">詳細</label><textarea className="input" rows={3} value={f.description || ''} onChange={set('description')} placeholder="時間帯、ランク帯、ボイス有無など" /></div>
        <div><label className="lbl">募集人数</label><input className="input" type="number" min={1} max={100} value={f.capacity || ''} onChange={set('capacity')} /></div>
        <div className="flex justify-end gap-2">
          <button className="btn btn-ghost" onClick={onClose}>キャンセル</button>
          <button className="btn btn-accent" disabled={!f.title} onClick={async () => {
            try { await post('/api/recruits', { ...f, capacity: f.capacity ? Number(f.capacity) : undefined }); app.toast('募集を作成しました'); onClose(); reload(); }
            catch (e: Any) { app.toast(e.message, 'error'); }
          }}>募集開始</button>
        </div>
      </div>
    </Modal>
  );
}
function Notifications() {
  const app = useApp();
  const { data, loading, reload } = useLoad(() => get('/api/notifications'), []);
  const notifs = asArray(data, 'notifications').length ? asArray(data, 'notifications') : app.notifications;
  return (
    <div className="flex flex-col h-full min-h-0">
      <PageHead title="通知" action={<button className="btn btn-ghost btn-sm" onClick={async () => { try { await post('/api/notifications/read'); app.toast('すべて既読にしました'); reload(); app.refreshMe(); } catch (e: Any) { app.toast(e.message, 'error'); } }}>すべて既読</button>} />
      <div className="p-4 sm:p-6 overflow-y-auto max-w-3xl w-full mx-auto flex flex-col gap-2">
        {loading ? <Loading /> : notifs.length === 0 ? <Empty icon="🔔" title="通知はありません" />
          : notifs.map((n: Any) => (
            <div key={n.id} className="card p-3.5 flex gap-3" style={{ opacity: n.read ? 0.65 : 1 }}>
              <span className="text-xl">{n.type === 'mention' ? '💬' : n.type === 'friend' ? '👋' : n.type === 'announcement' ? '📣' : '🔔'}</span>
              <div className="min-w-0">
                <div className="font-semibold text-sm">{n.title || '通知'}{!n.read && <span className="chip ml-2" style={{ color: 'var(--accent2)' }}>未読</span>}</div>
                {(n.body || n.message) && <div className="text-sm" style={{ color: 'var(--muted)' }}>{n.body || n.message}</div>}
                <div className="text-xs" style={{ color: 'var(--muted)' }}>{fmtDate(n.createdAt)}</div>
              </div>
            </div>
          ))}
      </div>
    </div>
  );
}
function Friends() {
  const app = useApp();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Any[] | null>(null);
  const [groupOpen, setGroupOpen] = useState(false);
  const run = async (fn: () => Promise<Any>, ok?: string) => { try { await fn(); if (ok) app.toast(ok); app.refreshMe(); } catch (e: Any) { app.toast(e.message, 'error'); } };
  const search = async () => {
    if (!q.trim()) return;
    try { const r = await get(`/api/users/search?q=${encodeURIComponent(q)}`); setResults(asArray(r, 'users')); }
    catch (e: Any) { app.toast(e.message, 'error'); }
  };
  const incoming = app.friendRequests.filter((r: Any) => r.direction !== 'outgoing' && !r.outgoing);
  const outgoing = app.friendRequests.filter((r: Any) => r.direction === 'outgoing' || r.outgoing);
  const reqUser = (r: Any) => r.from || r.user || r.sender || r;
  return (
    <div className="flex flex-col h-full min-h-0">
      <PageHead title="フレンド" sub={`フレンド ${app.friends.length}人`} action={<button className="btn btn-accent btn-sm" onClick={() => setGroupOpen(true)}>＋ グループDM</button>} />
      <div className="p-4 sm:p-6 overflow-y-auto max-w-3xl w-full mx-auto flex flex-col gap-6">
        <section>
          <h2 className="font-bold mb-2">ユーザーを検索して申請</h2>
          <div className="flex gap-2">
            <input className="input flex-1" placeholder="ユーザー名・表示名で検索" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} />
            <button className="btn btn-accent" onClick={search}>検索</button>
          </div>
          {results !== null && (results.length === 0 ? <p className="text-sm mt-3" style={{ color: 'var(--muted)' }}>見つかりませんでした</p>
            : <div className="flex flex-col gap-1 mt-3">{results.map((u: Any) => (
              <div key={uid(u)} className="card p-3 flex items-center gap-3">
                <Avatar user={u} size={40} showStatus onClick={() => app.setProfile(u)} />
                <div className="flex-1 min-w-0"><div className="font-bold truncate">{uname(u)}</div><div className="text-xs" style={{ color: 'var(--muted)' }}>@{u.username}</div></div>
                {uid(u) !== uid(app.me) && !app.friends.some((f: Any) => uid(f) === uid(u)) &&
                  <button className="btn btn-accent btn-sm" onClick={() => run(() => post('/api/friends/request', { userId: uid(u) }), 'フレンド申請を送りました')}>申請</button>}
              </div>))}</div>)}
        </section>
        {incoming.length > 0 && (
          <section><h2 className="font-bold mb-2">受信した申請（{incoming.length}）</h2>
            <div className="flex flex-col gap-1">{incoming.map((r: Any) => { const u = reqUser(r); return (
              <div key={r.id || uid(u)} className="card p-3 flex items-center gap-3">
                <Avatar user={u} size={40} onClick={() => app.setProfile(u)} />
                <div className="flex-1 min-w-0"><div className="font-bold truncate">{uname(u)}</div><div className="text-xs" style={{ color: 'var(--muted)' }}>@{u.username}</div></div>
                <button className="btn btn-accent btn-sm" onClick={() => run(() => post(`/api/friends/${uid(u)}/accept`), 'フレンドになりました')}>承認</button>
                <button className="btn btn-ghost btn-sm" onClick={() => run(() => del(`/api/friends/${uid(u)}`), '申請を辞退しました')}>辞退</button>
              </div>); })}</div>
          </section>
        )}
        {outgoing.length > 0 && (
          <section><h2 className="font-bold mb-2">送信した申請</h2>
            <div className="flex flex-col gap-1">{outgoing.map((r: Any) => { const u = r.to || r.user || r; return (
              <div key={r.id || uid(u)} className="card p-3 flex items-center gap-3">
                <Avatar user={u} size={40} /><div className="flex-1 font-bold truncate">{uname(u)}</div>
                <button className="btn btn-ghost btn-sm" onClick={() => run(() => del(`/api/friends/${uid(u)}`), '申請を取り消しました')}>取り消す</button>
              </div>); })}</div>
          </section>
        )}
        <section>
          <h2 className="font-bold mb-2">フレンド一覧</h2>
          {app.friends.length === 0 ? <Empty icon="👋" title="フレンドがまだいません" sub="ユーザー名で検索して申請してみましょう" />
            : <div className="flex flex-col gap-1">{app.friends.map((u: Any) => (
              <div key={uid(u)} className="card p-3 flex items-center gap-3">
                <Avatar user={u} size={40} showStatus onClick={() => app.setProfile(u)} />
                <div className="flex-1 min-w-0"><div className="font-bold truncate">{uname(u)}</div>
                  <div className="text-xs" style={{ color: 'var(--muted)' }}>@{u.username} ・ {STATUS_LABEL[u.online === false ? 'offline' : u.status] || ''}{u.customStatus ? ` ・ ${u.customStatus}` : ''}</div></div>
                <button className="btn btn-ghost btn-sm" onClick={async () => { try { const r = await post('/api/dms', { userIds: [uid(u)] }); app.openDm(r.dm || r); app.refreshMe(); } catch (e: Any) { app.toast(e.message, 'error'); } }}>DM</button>
                <button className="btn btn-ghost btn-sm" onClick={() => run(() => post(`/api/mutes/${uid(u)}`), 'ミュートを切り替えました')}>ミュート</button>
                <button className="btn btn-danger btn-sm" onClick={() => confirm(`${uname(u)}さんをフレンドから削除しますか？`) && run(() => del(`/api/friends/${uid(u)}`), '削除しました')}>削除</button>
              </div>))}</div>}
        </section>
      </div>
      {groupOpen && <GroupDmForm onClose={() => setGroupOpen(false)} />}
    </div>
  );
}
function GroupDmForm({ onClose }: Any) {
  const app = useApp();
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<Any[]>([]);
  const toggle = (id: Any) => setSelected(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  return (
    <Modal title="グループDMを作成" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <div><label className="lbl">グループ名（任意）</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></div>
        <label className="lbl">メンバー（2人以上選択）</label>
        {app.friends.length === 0 ? <p className="text-sm" style={{ color: 'var(--muted)' }}>フレンドがいません。先にフレンドを追加してください。</p>
          : app.friends.map((u: Any) => (
            <label key={uid(u)} className="flex items-center gap-3 text-sm cursor-pointer">
              <input type="checkbox" checked={selected.includes(uid(u))} onChange={() => toggle(uid(u))} />
              <Avatar user={u} size={32} /><span className="font-semibold">{uname(u)}</span><span style={{ color: 'var(--muted)' }}>@{u.username}</span>
            </label>
          ))}
        <div className="flex justify-end gap-2">
          <button className="btn btn-ghost" onClick={onClose}>キャンセル</button>
          <button className="btn btn-accent" disabled={selected.length < 2} onClick={async () => {
            try { const r = await post('/api/dms', { userIds: selected, name: name || undefined }); onClose(); app.openDm(r.dm || r); app.refreshMe(); }
            catch (e: Any) { app.toast(e.message, 'error'); }
          }}>作成</button>
        </div>
      </div>
    </Modal>
  );
}

/* ---------- サーバー ---------- */
const CHANNEL_TYPES: Any = { text: '💬 テキスト', voice: '🔊 ボイス', announce: '📣 お知らせ', forum: '🧵 フォーラム', media: '🖼️ メディア', stage: '🎤 ステージ' };
const CHANNEL_ICON: Any = { text: '#', voice: '🔊', announce: '📣', forum: '🧵', media: '🖼️', stage: '🎤' };
function CreateServer({ onClose }: Any) {
  const app = useApp();
  const [f, setF] = useState<Any>({ public: true, category: '雑談' });
  const set = (k: string) => (e: Any) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="サーバーを作成" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-3">
          {f.iconUrl ? <img src={resolveUrl(f.iconUrl)} alt="" className="w-16 h-16 rounded-2xl object-cover" /> : <span className="w-16 h-16 rounded-2xl flex items-center justify-center text-2xl font-black text-white" style={{ background: 'var(--accent)' }}>{(f.name || '?').slice(0, 1)}</span>}
          <button className="btn btn-ghost btn-sm" onClick={async () => { const r = await pickUpload(app.toast); if (r) setF({ ...f, iconUrl: r.url }); }}>アイコンをアップロード</button>
          <button className="btn btn-ghost btn-sm" onClick={async () => { const r = await pickUpload(app.toast); if (r) setF({ ...f, bannerUrl: r.url }); }}>バナー</button>
        </div>
        <div><label className="lbl">サーバー名</label><input className="input" value={f.name || ''} onChange={set('name')} placeholder="例: ゲーム好きの集まり" /></div>
        <div><label className="lbl">説明</label><textarea className="input" rows={3} value={f.description || ''} onChange={set('description')} /></div>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="lbl">カテゴリ</label>
            <select className="input" value={f.category} onChange={set('category')}>{['雑談', 'ゲーム', 'アニメ', '音楽', '勉強', '技術', 'スポーツ', 'その他'].map((c) => <option key={c}>{c}</option>)}</select></div>
          <div><label className="lbl">タグ（カンマ区切り）</label><input className="input" value={f.tags || ''} onChange={set('tags')} /></div>
        </div>
        <label className="flex gap-2 items-center text-sm"><input type="checkbox" checked={!!f.public} onChange={set('public')} /> 公開サーバーにする（Discoverに表示）</label>
        <div className="flex justify-end gap-2">
          <button className="btn btn-ghost" onClick={onClose}>キャンセル</button>
          <button className="btn btn-accent" disabled={busy || !f.name?.trim()} onClick={async () => {
            setBusy(true);
            try {
              const r = await post('/api/servers', { ...f, tags: String(f.tags || '').split(',').map((t: string) => t.trim()).filter(Boolean) });
              app.toast('サーバーを作成しました'); onClose(); await app.refreshMe();
              app.openServer((r.server || r).id);
            } catch (e: Any) { app.toast(e.message, 'error'); }
            setBusy(false);
          }}>作成</button>
        </div>
      </div>
    </Modal>
  );
}
function ServerView({ serverId, channelId }: Any) {
  const app = useApp();
  const { data, loading, err, reload } = useLoad(() => get(`/api/servers/${serverId}`), [serverId]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [createCh, setCreateCh] = useState(false);
  const [emojis, setEmojis] = useState<Any[]>([]);
  useEffect(() => { get(`/api/servers/${serverId}/emojis`).then((r) => setEmojis(asArray(r, 'emojis'))).catch(() => {}); }, [serverId, settingsOpen]);
  if (loading) return <Loading label="サーバーを読み込み中…" />;
  if (err || !data) return <Empty icon="⚠️" title="サーバーを開けませんでした" sub={err} />;
  const server = data.server || data;
  const channels = asArray(data, 'channels').length ? asArray(data, 'channels') : asArray(server.channels, 'channels');
  const members = asArray(data, 'members');
  const roles = asArray(data, 'roles');
  const perms = data.myPermissions || {};
  const isOwner = server.ownerId === uid(app.me) || data.myRole === 'owner';
  const canManage = isOwner || app.me.isSiteAdmin || perms.manageServer || perms.admin || (Array.isArray(perms) && (perms.includes('admin') || perms.includes('manage_server') || perms.includes('manageServer')));
  const textChannels = channels.filter((c: Any) => c.type !== 'voice' && c.type !== 'stage');
  const voiceChannels = channels.filter((c: Any) => c.type === 'voice' || c.type === 'stage');
  const current = channels.find((c: Any) => String(c.id) === String(channelId)) || textChannels[0];
  const categories = [...new Set(textChannels.map((c: Any) => c.category || ''))];
  const memberList = (
    <div className="flex flex-col gap-0.5 p-2 overflow-y-auto">
      <div className="text-xs font-bold px-2 py-1" style={{ color: 'var(--muted)' }}>メンバー — {members.length}</div>
      {[...members].sort((a: Any, b: Any) => Number(memberUser(b).online !== false) - Number(memberUser(a).online !== false)).map((m: Any) => {
        const u = memberUser(m);
        const roleNames = (m.roles || u.roles || []).map((r: Any) => typeof r === 'object' ? r : roles.find((x: Any) => String(x.id) === String(r))).filter(Boolean);
        return (
          <button key={uid(u)} className="navitem" style={{ opacity: u.online === false ? 0.5 : 1 }} onClick={() => app.setProfile(u)}>
            <Avatar user={u} size={34} showStatus />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold" style={{ color: roleNames[0]?.color || u.color || undefined }}>{uname(u)}{server.ownerId === uid(u) ? ' 👑' : ''}</span>
              <span className="block truncate text-xs" style={{ color: 'var(--muted)' }}>{u.customStatus || roleNames.map((r: Any) => r.name).join('・') || STATUS_LABEL[u.online === false ? 'offline' : u.status] || ''}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
  return (
    <div className="flex h-full min-h-0 flex-1">
      {/* チャンネルサイドバー（モバイルでは一覧ペイン側に表示するため、ここはsm以上） */}
      <aside className={`${channelId ? 'hidden sm:flex' : 'flex'} flex-col w-full sm:w-60 flex-none min-h-0`} style={{ background: 'var(--bg2)', borderRight: '1px solid var(--border)' }}>
        <ServerSidebar server={server} channels={channels} categories={categories} textChannels={textChannels} voiceChannels={voiceChannels}
          current={current} canManage={canManage} onSettings={() => setSettingsOpen(true)} onCreateCh={() => setCreateCh(true)} />
      </aside>
      <main className={`${channelId ? 'flex' : 'hidden sm:flex'} flex-1 min-w-0 flex-col min-h-0`} style={{ background: 'var(--bg)' }}>
        {current
          ? (current.type === 'voice' || current.type === 'stage'
            ? <VoiceChannel channel={current} server={server} />
            : <ChatView channel={current} server={server} members={members} canManage={canManage} customEmojis={emojis} />)
          : <Empty icon="💬" title="チャンネルがありません" sub={canManage ? 'チャンネルを作成しましょう' : '管理者がチャンネルを作成するまでお待ちください'} />}
      </main>
      <aside className="hidden lg:block w-60 flex-none min-h-0" style={{ background: 'var(--bg2)', borderLeft: '1px solid var(--border)' }}>{memberList}</aside>
      {app.membersOpen && (
        <div className="drawer-in fixed inset-y-0 right-0 z-40 w-72 lg:hidden" style={{ background: 'var(--bg2)', borderLeft: '1px solid var(--border)' }}>
          <div className="flex justify-between items-center px-3 py-2"><b>メンバー</b><button className="icon-btn" onClick={() => app.setMembersOpen(false)}>✕</button></div>
          {memberList}
        </div>
      )}
      {settingsOpen && <ServerSettings server={server} channels={channels} members={members} roles={roles} isOwner={isOwner} canManage={canManage} reload={reload} onClose={() => setSettingsOpen(false)} />}
      {createCh && <ChannelForm serverId={server.id} onClose={() => setCreateCh(false)} reload={reload} />}
    </div>
  );
}
function ServerSidebar({ server, categories, textChannels, voiceChannels, current, canManage, onSettings, onCreateCh }: Any) {
  const app = useApp();
  const inviteUrl = server.inviteCode ? `${location.origin}/invite/${server.inviteCode}` : '';
  return (
    <>
      {server.bannerUrl && <img src={resolveUrl(server.bannerUrl)} alt="" className="h-24 w-full object-cover flex-none" />}
      <div className="flex items-center gap-1 px-3 py-3 flex-none" style={{ borderBottom: '1px solid var(--border)' }}>
        <div className="font-black truncate flex-1">{server.name}{server.isOfficial && <span className="chip ml-1" style={{ color: 'var(--accent2)' }}>公式</span>}</div>
        <button className="icon-btn" title="サーバー設定" onClick={onSettings}>⚙️</button>
      </div>
      <div className="flex-1 overflow-y-auto p-2 min-h-0">
        {categories.map((cat: string) => (
          <div key={cat || '_'}>
            {cat && <div className="text-xs font-bold px-2 pt-3 pb-1" style={{ color: 'var(--muted)' }}>{cat}</div>}
            {textChannels.filter((c: Any) => (c.category || '') === cat).map((c: Any) => (
              <button key={c.id} className={`navitem ${current?.id === c.id ? 'active' : ''}`} onClick={() => app.openServer(server.id, c.id)}>
                <span>{CHANNEL_ICON[c.type] || '#'}</span><span className="truncate flex-1">{c.name}</span>
                {!!app.unread?.channels?.[c.id] && <span className="chip badge-pop" style={{ background: 'var(--danger)', color: '#fff' }}>{app.unread.channels[c.id]}</span>}
              </button>
            ))}
          </div>
        ))}
        {voiceChannels.length > 0 && <div className="text-xs font-bold px-2 pt-3 pb-1" style={{ color: 'var(--muted)' }}>ボイスチャンネル</div>}
        {voiceChannels.map((c: Any) => (
          <div key={c.id}>
            <button className={`navitem ${current?.id === c.id ? 'active' : ''}`} onClick={() => app.openServer(server.id, c.id)}>
              <span>{CHANNEL_ICON[c.type]}</span><span className="truncate flex-1">{c.name}</span>
              {app.callRoom === String(c.id) && <span className="chip" style={{ color: 'var(--accent2)' }}>通話中</span>}
            </button>
            {(app.voicePeers?.[c.id] || []).map((u: Any) => (
              <div key={uid(u)} className="flex items-center gap-2 pl-8 py-0.5 text-sm" style={{ color: 'var(--muted)' }}><Avatar user={u} size={20} />{uname(u)}</div>
            ))}
          </div>
        ))}
        {canManage && <button className="navitem mt-2" onClick={onCreateCh}><span>＋</span>チャンネルを作成</button>}
      </div>
      {inviteUrl && (
        <div className="p-3 flex-none" style={{ borderTop: '1px solid var(--border)' }}>
          <div className="text-xs font-bold mb-1" style={{ color: 'var(--muted)' }}>招待リンク</div>
          <div className="flex gap-1">
            <input className="input text-xs" readOnly value={inviteUrl} onFocus={(e) => e.target.select()} />
            <button className="btn btn-accent btn-sm" onClick={async () => { try { await navigator.clipboard.writeText(inviteUrl); app.toast('招待リンクをコピーしました'); } catch { app.toast('コピーできませんでした。手動でコピーしてください', 'error'); } }}>コピー</button>
          </div>
        </div>
      )}
    </>
  );
}
function ChannelForm({ serverId, channel, onClose, reload }: Any) {
  const app = useApp();
  const [f, setF] = useState<Any>(channel || { type: 'text' });
  const set = (k: string) => (e: Any) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title={channel ? 'チャンネルを編集' : 'チャンネルを作成'} onClose={onClose}>
      <div className="flex flex-col gap-3">
        {!channel && <div><label className="lbl">タイプ</label>
          <div className="grid grid-cols-2 gap-2">
            {Object.entries(CHANNEL_TYPES).map(([v, label]: Any) => (
              <button key={v} type="button" className="btn btn-ghost" style={{ borderColor: f.type === v ? 'var(--accent)' : undefined, background: f.type === v ? 'color-mix(in srgb, var(--accent) 20%, transparent)' : undefined }} onClick={() => setF({ ...f, type: v })}>{label}</button>
            ))}
          </div></div>}
        <div><label className="lbl">チャンネル名</label><input className="input" value={f.name || ''} onChange={set('name')} /></div>
        <div><label className="lbl">トピック</label><input className="input" value={f.topic || ''} onChange={set('topic')} /></div>
        <div><label className="lbl">カテゴリ</label><input className="input" value={f.category || ''} onChange={set('category')} placeholder="例: テキストチャンネル" /></div>
        <div className="flex justify-end gap-2">
          <button className="btn btn-ghost" onClick={onClose}>キャンセル</button>
          <button className="btn btn-accent" disabled={!f.name?.trim()} onClick={async () => {
            try {
              if (channel) await patch(`/api/channels/${channel.id}`, { name: f.name, topic: f.topic, category: f.category });
              else await post(`/api/servers/${serverId}/channels`, { name: f.name, type: f.type, topic: f.topic, category: f.category });
              app.toast(channel ? '更新しました' : 'チャンネルを作成しました'); onClose(); reload();
            } catch (e: Any) { app.toast(e.message, 'error'); }
          }}>{channel ? '保存' : '作成'}</button>
        </div>
      </div>
    </Modal>
  );
}
const PERMISSION_LABELS: Any = {
  admin: '管理者（全権限）', manageServer: 'サーバー管理', manageChannels: 'チャンネル管理', manageRoles: 'ロール管理',
  kick: 'メンバーをキック', ban: 'メンバーをBAN', timeout: 'タイムアウト', manageMessages: 'メッセージ管理（ピン・削除）',
  invite: '招待リンク作成', mentionEveryone: '@everyone メンション',
};
function ServerSettings({ server, channels, members, roles, isOwner, canManage, reload, onClose }: Any) {
  const app = useApp();
  const [tab, setTab] = useState('overview');
  const tabs = [['overview', '概要'], ['channels', 'チャンネル'], ['roles', 'ロール'], ['members', 'メンバー'], ['ngwords', 'NGワード'], ['reports', '通報'], ['audit', '監査ログ'], ['emojis', '絵文字'], ['auto', '自動応答・歓迎']];
  const run = async (fn: () => Promise<Any>, ok?: string) => { try { const r = await fn(); if (ok) app.toast(ok); reload(); return r; } catch (e: Any) { app.toast(e.message, 'error'); } };
  return (
    <Modal title={`「${server.name}」の設定`} onClose={onClose} wide>
      <div className="flex gap-1 flex-wrap mb-4">
        {tabs.map(([v, label]) => <button key={v} className="btn btn-sm" style={{ background: tab === v ? 'var(--accent)' : 'var(--bg3)', color: tab === v ? '#fff' : 'var(--text)' }} onClick={() => setTab(v)}>{label}</button>)}
      </div>
      {tab === 'overview' && <ServerOverview server={server} members={members} isOwner={isOwner} canManage={canManage} run={run} onClose={onClose} />}
      {tab === 'channels' && <ChannelAdmin server={server} channels={channels} canManage={canManage} run={run} reload={reload} />}
      {tab === 'roles' && <RoleAdmin server={server} roles={roles} members={members} canManage={canManage} run={run} />}
      {tab === 'members' && <MemberAdmin server={server} members={members} roles={roles} isOwner={isOwner} canManage={canManage} run={run} />}
      {tab === 'ngwords' && <NgWords server={server} canManage={canManage} />}
      {tab === 'reports' && <Reports server={server} />}
      {tab === 'audit' && <AuditLog server={server} />}
      {tab === 'emojis' && <EmojiAdmin server={server} canManage={canManage} />}
      {tab === 'auto' && <AutoAdmin server={server} canManage={canManage} run={run} />}
    </Modal>
  );
}
function ServerOverview({ server, members, isOwner, canManage, run, onClose }: Any) {
  const app = useApp();
  const [f, setF] = useState<Any>({ ...server, tags: Array.isArray(server.tags) ? server.tags.join(', ') : server.tags || '' });
  const set = (k: string) => (e: Any) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const [transferTo, setTransferTo] = useState('');
  const inviteUrl = f.inviteCode ? `${location.origin}/invite/${f.inviteCode}` : '';
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3 flex-wrap">
        {f.iconUrl ? <img src={resolveUrl(f.iconUrl)} alt="" className="w-16 h-16 rounded-2xl object-cover" /> : <span className="w-16 h-16 rounded-2xl flex items-center justify-center text-2xl font-black text-white" style={{ background: 'var(--accent)' }}>{(f.name || '?').slice(0, 1)}</span>}
        {canManage && <><button className="btn btn-ghost btn-sm" onClick={async () => { const r = await pickUpload(app.toast); if (r) setF({ ...f, iconUrl: r.url }); }}>アイコン変更</button>
        <button className="btn btn-ghost btn-sm" onClick={async () => { const r = await pickUpload(app.toast); if (r) setF({ ...f, bannerUrl: r.url }); }}>バナー変更</button></>}
      </div>
      <div><label className="lbl">サーバー名</label><input className="input" value={f.name || ''} onChange={set('name')} disabled={!canManage} /></div>
      <div><label className="lbl">説明</label><textarea className="input" rows={3} value={f.description || ''} onChange={set('description')} disabled={!canManage} /></div>
      <div className="grid grid-cols-2 gap-3">
        <div><label className="lbl">カテゴリ</label><select className="input" value={f.category || '雑談'} onChange={set('category')} disabled={!canManage}>{['雑談', 'ゲーム', 'アニメ', '音楽', '勉強', '技術', 'スポーツ', 'その他'].map((c) => <option key={c}>{c}</option>)}</select></div>
        <div><label className="lbl">タグ</label><input className="input" value={f.tags || ''} onChange={set('tags')} disabled={!canManage} /></div>
      </div>
      <label className="flex gap-2 items-center text-sm"><input type="checkbox" checked={!!(f.public ?? f.isPublic)} onChange={set('public')} disabled={!canManage} /> 公開サーバー（Discoverに表示）</label>
      {canManage && <button className="btn btn-accent self-start" onClick={() => run(() => patch(`/api/servers/${server.id}`, { name: f.name, description: f.description, category: f.category, public: !!f.public, tags: String(f.tags || '').split(',').map((t: string) => t.trim()).filter(Boolean), iconUrl: f.iconUrl, bannerUrl: f.bannerUrl }), '保存しました')}>保存</button>}
      <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
        <label className="lbl">招待リンク</label>
        <div className="flex gap-2 flex-wrap">
          <input className="input flex-1 min-w-48" readOnly value={inviteUrl || '（招待コードがありません）'} onFocus={(e) => e.target.select()} />
          <button className="btn btn-accent btn-sm" disabled={!inviteUrl} onClick={async () => { await navigator.clipboard.writeText(inviteUrl).catch(() => {}); app.toast('コピーしました'); }}>コピー</button>
          {canManage && <button className="btn btn-ghost btn-sm" onClick={async () => { const r = await run(() => post(`/api/servers/${server.id}/invite/regenerate`), '招待リンクを再生成しました'); const code = r?.inviteCode || r?.server?.inviteCode; if (code) setF({ ...f, inviteCode: code }); }}>再生成</button>}
        </div>
      </div>
      {isOwner && (
        <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
          <label className="lbl">オーナー権限の移譲</label>
          <div className="flex gap-2">
            <select className="input flex-1" value={transferTo} onChange={(e) => setTransferTo(e.target.value)}>
              <option value="">移譲先メンバーを選択</option>
              {members.map(memberUser).filter((u: Any) => uid(u) !== uid(app.me)).map((u: Any) => <option key={uid(u)} value={uid(u)}>{uname(u)} (@{u.username})</option>)}
            </select>
            <button className="btn btn-ghost btn-sm" disabled={!transferTo} onClick={() => confirm('オーナー権限を移譲しますか？') && run(() => post(`/api/servers/${server.id}/transfer`, { userId: transferTo }), '移譲しました')}>移譲</button>
          </div>
        </div>
      )}
      <div className="flex gap-2 flex-wrap" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
        {!isOwner && <button className="btn btn-danger btn-sm" onClick={() => confirm(`「${server.name}」から退出しますか？`) && run(async () => { await post(`/api/servers/${server.id}/leave`); onClose(); await app.refreshMe(); app.setView({ kind: 'home' }); }, '退出しました')}>サーバーから退出</button>}
        {(isOwner || app.me.isSiteAdmin) && !server.isOfficial && <button className="btn btn-danger btn-sm" onClick={() => confirm(`「${server.name}」を完全に削除しますか？この操作は取り消せません。`) && run(async () => { await del(`/api/servers/${server.id}`); onClose(); await app.refreshMe(); app.setView({ kind: 'home' }); }, 'サーバーを削除しました')}>サーバーを削除</button>}
        {server.isOfficial && <span className="text-sm" style={{ color: 'var(--muted)' }}>公式サーバーは削除できません（退出は可能です）。</span>}
        {isOwner && !server.isOfficial && <button className="btn btn-ghost btn-sm" onClick={() => app.toast('オーナーは退出前にオーナー権限を移譲してください', 'error')}>退出について</button>}
      </div>
    </div>
  );
}
function ChannelAdmin({ server, channels, canManage, run, reload }: Any) {
  const [editing, setEditing] = useState<Any>(null);
  const [creating, setCreating] = useState(false);
  const move = async (idx: number, dir: number) => {
    const ids = channels.map((c: Any) => c.id);
    const j = idx + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j], ids[idx]];
    await run(() => post(`/api/servers/${server.id}/channels/reorder`, { ids }), '並び順を変更しました');
  };
  return (
    <div className="flex flex-col gap-1">
      {channels.map((c: Any, i: number) => (
        <div key={c.id} className="flex items-center gap-2 py-1.5" style={{ borderBottom: '1px solid var(--border)' }}>
          <span>{CHANNEL_ICON[c.type] || '#'}</span>
          <span className="flex-1 min-w-0"><b className="truncate block">{c.name}</b><span className="text-xs" style={{ color: 'var(--muted)' }}>{CHANNEL_TYPES[c.type] || c.type}{c.category ? ` ・ ${c.category}` : ''}{c.topic ? ` ・ ${c.topic}` : ''}</span></span>
          {canManage && <>
            <button className="icon-btn" title="上へ" onClick={() => move(i, -1)}>↑</button>
            <button className="icon-btn" title="下へ" onClick={() => move(i, 1)}>↓</button>
            <button className="icon-btn" title="編集" onClick={() => setEditing(c)}>✏️</button>
            <button className="icon-btn" title="削除" onClick={() => confirm(`#${c.name} を削除しますか？`) && run(() => del(`/api/channels/${c.id}`), '削除しました')}>🗑️</button>
          </>}
        </div>
      ))}
      {canManage && <button className="btn btn-accent btn-sm self-start mt-2" onClick={() => setCreating(true)}>＋ チャンネルを作成</button>}
      {!canManage && <p className="text-sm" style={{ color: 'var(--muted)' }}>チャンネルの管理には権限が必要です。</p>}
      {editing && <ChannelForm serverId={server.id} channel={editing} onClose={() => setEditing(null)} reload={reload} />}
      {creating && <ChannelForm serverId={server.id} onClose={() => setCreating(false)} reload={reload} />}
    </div>
  );
}
function RoleAdmin({ server, roles, members, canManage, run }: Any) {
  const [form, setForm] = useState<Any>({ name: '', color: '#6c5ce7', permissions: {} });
  const [editing, setEditing] = useState<Any>(null);
  const permObj = (p: Any) => Array.isArray(p) ? Object.fromEntries(p.map((x) => [x, true])) : (p || {});
  const RoleForm = ({ value, onSave, onCancel }: Any) => {
    const [f, setF] = useState<Any>({ ...value, permissions: permObj(value.permissions) });
    return (
      <div className="card p-3 flex flex-col gap-3" style={{ background: 'var(--bg3)' }}>
        <div className="flex gap-2">
          <input className="input flex-1" placeholder="ロール名" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          <input type="color" value={f.color || '#6c5ce7'} onChange={(e) => setF({ ...f, color: e.target.value })} className="w-12 h-10 rounded cursor-pointer" style={{ background: 'transparent', border: '1px solid var(--border)' }} />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
          {Object.entries(PERMISSION_LABELS).map(([k, label]: Any) => (
            <label key={k} className="flex gap-2 items-center text-sm"><input type="checkbox" checked={!!f.permissions[k]} onChange={(e) => setF({ ...f, permissions: { ...f.permissions, [k]: e.target.checked } })} />{label}</label>
          ))}
        </div>
        <div className="flex justify-end gap-2">
          {onCancel && <button className="btn btn-ghost btn-sm" onClick={onCancel}>キャンセル</button>}
          <button className="btn btn-accent btn-sm" disabled={!f.name?.trim()} onClick={() => onSave(f)}>保存</button>
        </div>
      </div>
    );
  };
  return (
    <div className="flex flex-col gap-3">
      {roles.length === 0 ? <p className="text-sm" style={{ color: 'var(--muted)' }}>ロールはまだありません</p>
        : roles.map((r: Any) => (
          <div key={r.id}>
            <div className="flex items-center gap-2 py-1.5" style={{ borderBottom: '1px solid var(--border)' }}>
              <span className="w-3.5 h-3.5 rounded-full flex-none" style={{ background: r.color || 'var(--accent)' }} />
              <b className="flex-1 truncate" style={{ color: r.color || undefined }}>{r.name}</b>
              <span className="text-xs truncate max-w-56 hidden sm:block" style={{ color: 'var(--muted)' }}>{Object.keys(permObj(r.permissions)).filter((k) => permObj(r.permissions)[k]).map((k) => PERMISSION_LABELS[k] || k).join('、') || '権限なし'}</span>
              {canManage && <><button className="icon-btn" onClick={() => setEditing(editing?.id === r.id ? null : r)}>✏️</button>
              <button className="icon-btn" onClick={() => confirm(`ロール「${r.name}」を削除しますか？`) && run(() => del(`/api/roles/${r.id}`), '削除しました')}>🗑️</button></>}
            </div>
            {editing?.id === r.id && <RoleForm value={r} onCancel={() => setEditing(null)} onSave={async (f: Any) => { await run(() => patch(`/api/roles/${r.id}`, f), '更新しました'); setEditing(null); }} />}
          </div>
        ))}
      {canManage && <>
        <h3 className="font-bold mt-2">新しいロール</h3>
        <RoleForm value={form} onSave={async (f: Any) => { await run(() => post(`/api/servers/${server.id}/roles`, f), 'ロールを作成しました'); setForm({ name: '', color: '#6c5ce7', permissions: {} }); }} />
      </>}
      <p className="text-xs" style={{ color: 'var(--muted)' }}>メンバーへのロール付与は「メンバー」タブから行えます（{members.length}人）。</p>
    </div>
  );
}
function MemberAdmin({ server, members, roles, isOwner, canManage, run }: Any) {
  const app = useApp();
  const [roleEdit, setRoleEdit] = useState<Any>(null);
  return (
    <div className="flex flex-col gap-1">
      {members.map((m: Any) => {
        const u = memberUser(m);
        const isSelf = uid(u) === uid(app.me);
        const myRoleIds = (m.roles || u.roles || []).map((r: Any) => String(typeof r === 'object' ? r.id : r));
        return (
          <div key={uid(u)} style={{ borderBottom: '1px solid var(--border)' }}>
            <div className="flex items-center gap-2 py-2 flex-wrap">
              <Avatar user={u} size={36} showStatus onClick={() => app.setProfile(u)} />
              <div className="flex-1 min-w-32"><b className="truncate block">{uname(u)}{server.ownerId === uid(u) ? ' 👑' : ''}</b>
                <span className="text-xs" style={{ color: 'var(--muted)' }}>@{u.username}</span></div>
              {canManage && !isSelf && server.ownerId !== uid(u) && (
                <div className="flex gap-1 flex-wrap">
                  <button className="btn btn-ghost btn-sm" onClick={() => setRoleEdit(roleEdit === uid(u) ? null : uid(u))}>ロール</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => { const min = prompt('タイムアウト時間（分）を入力', '10'); if (min) run(() => post(`/api/servers/${server.id}/members/${uid(u)}/timeout`, { minutes: Number(min) }), 'タイムアウトしました'); }}>タイムアウト</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => confirm(`${uname(u)}さんをキックしますか？`) && run(() => post(`/api/servers/${server.id}/members/${uid(u)}/kick`), 'キックしました')}>KICK</button>
                  <button className="btn btn-danger btn-sm" onClick={() => confirm(`${uname(u)}さんをBANしますか？`) && run(() => post(`/api/servers/${server.id}/members/${uid(u)}/ban`), 'BANしました')}>BAN</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => run(() => post(`/api/servers/${server.id}/members/${uid(u)}/unban`), 'BANを解除しました')}>BAN解除</button>
                </div>
              )}
            </div>
            {roleEdit === uid(u) && (
              <RoleAssign server={server} user={u} roles={roles} current={myRoleIds} run={run} close={() => setRoleEdit(null)} />
            )}
          </div>
        );
      })}
      {!canManage && <p className="text-sm" style={{ color: 'var(--muted)' }}>メンバー管理には権限が必要です。</p>}
      {isOwner && <p className="text-xs" style={{ color: 'var(--muted)' }}>オーナー権限の移譲は「概要」タブから行えます。</p>}
    </div>
  );
}
function RoleAssign({ server, user, roles, current, run, close }: Any) {
  const [selected, setSelected] = useState<string[]>(current);
  const toggle = (id: string) => setSelected(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  return (
    <div className="card p-3 mb-2 flex flex-col gap-2" style={{ background: 'var(--bg3)' }}>
      <div className="text-sm font-bold">{uname(user)}さんのロール</div>
      {roles.length === 0 ? <p className="text-sm" style={{ color: 'var(--muted)' }}>ロールがありません。「ロール」タブで作成してください。</p>
        : roles.map((r: Any) => (
          <label key={r.id} className="flex gap-2 items-center text-sm">
            <input type="checkbox" checked={selected.includes(String(r.id))} onChange={() => toggle(String(r.id))} />
            <span className="w-3 h-3 rounded-full" style={{ background: r.color || 'var(--accent)' }} />{r.name}
          </label>
        ))}
      <div className="flex justify-end gap-2">
        <button className="btn btn-ghost btn-sm" onClick={close}>キャンセル</button>
        <button className="btn btn-accent btn-sm" onClick={async () => { await run(() => post(`/api/servers/${server.id}/members/${uid(user)}/roles`, { roleIds: selected }), 'ロールを更新しました'); close(); }}>保存</button>
      </div>
    </div>
  );
}
function NgWords({ server, canManage }: Any) {
  const app = useApp();
  const { data, loading, reload } = useLoad(() => get(`/api/servers/${server.id}/ngwords`).catch(() => ({ ngwords: [] })), [server.id]);
  const words = asArray(data, 'ngwords', 'words').map((w: Any) => typeof w === 'string' ? { word: w } : w);
  const [word, setWord] = useState('');
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm" style={{ color: 'var(--muted)' }}>NGワードを含むメッセージは投稿が拒否されます。</p>
      {canManage && <div className="flex gap-2">
        <input className="input flex-1" value={word} onChange={(e) => setWord(e.target.value)} placeholder="NGワードを追加" />
        <button className="btn btn-accent btn-sm" disabled={!word.trim()} onClick={async () => { try { await post(`/api/servers/${server.id}/ngwords`, { word: word.trim() }); setWord(''); reload(); app.toast('追加しました'); } catch (e: Any) { app.toast(e.message, 'error'); } }}>追加</button>
      </div>}
      {loading ? <Loading /> : words.length === 0 ? <Empty icon="🚫" title="NGワードはありません" />
        : <div className="flex flex-wrap gap-2">{words.map((w: Any, i: number) => (
          <span key={w.id || i} className="chip" style={{ padding: '.35rem .7rem', fontSize: '.85rem', color: 'var(--text)' }}>{w.word}
            {canManage && <button className="ml-1" title="削除" onClick={async () => { try { await del(`/api/servers/${server.id}/ngwords`, { word: w.word, id: w.id }); reload(); } catch (e: Any) { app.toast(e.message, 'error'); } }}>✕</button>}
          </span>))}</div>}
    </div>
  );
}
function Reports({ server }: Any) {
  const app = useApp();
  const { data, loading, err, reload } = useLoad(() => get(`/api/servers/${server.id}/reports`), [server.id]);
  const reports = asArray(data, 'reports');
  if (loading) return <Loading />;
  if (err) return <Empty icon="🚩" title="通報を表示できません" sub={err} />;
  if (!reports.length) return <Empty icon="🚩" title="通報はありません" />;
  return (
    <div className="flex flex-col gap-2">
      {reports.map((r: Any) => (
        <div key={r.id} className="card p-3 text-sm" style={{ background: 'var(--bg3)' }}>
          <div className="flex justify-between gap-2"><b>{r.reason || '通報'}</b><span style={{ color: 'var(--muted)' }}>{fmtDate(r.createdAt)}</span></div>
          <div style={{ color: 'var(--muted)' }}>通報者: {uname(r.reporter || {})}{r.message?.content ? <> ・ 対象: 「{r.message.content}」</> : null}{r.resolved ? ' ・ 解決済み' : ''}</div>
          {!r.resolved && <button className="btn btn-accent btn-sm mt-2" onClick={async () => { try { await post(`/api/reports/${r.id}/resolve`); app.toast('解決済みにしました'); reload(); } catch (e: Any) { app.toast(e.message, 'error'); } }}>解決済みにする</button>}
        </div>
      ))}
    </div>
  );
}
function AuditLog({ server }: Any) {
  const { data, loading, err } = useLoad(() => get(`/api/servers/${server.id}/audit`), [server.id]);
  const logs = asArray(data, 'audit', 'logs', 'entries');
  if (loading) return <Loading />;
  if (err) return <Empty icon="📜" title="監査ログを表示できません" sub={err} />;
  if (!logs.length) return <Empty icon="📜" title="監査ログはまだありません" />;
  return (
    <div className="flex flex-col">
      {logs.map((l: Any, i: number) => (
        <div key={l.id || i} className="py-2 text-sm" style={{ borderBottom: '1px solid var(--border)' }}>
          <b>{l.action || l.type || '操作'}</b> {l.detail || l.description || ''}
          <div className="text-xs" style={{ color: 'var(--muted)' }}>{uname(l.actor || l.user || {})} ・ {fmtDate(l.createdAt)}</div>
        </div>
      ))}
    </div>
  );
}
function EmojiAdmin({ server, canManage }: Any) {
  const app = useApp();
  const { data, loading, reload } = useLoad(() => get(`/api/servers/${server.id}/emojis`).catch(() => ({ emojis: [] })), [server.id]);
  const emojis = asArray(data, 'emojis');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm" style={{ color: 'var(--muted)' }}>カスタム絵文字はリアクションや入力欄の絵文字ピッカーから使えます。</p>
      {canManage && (
        <div className="flex gap-2 flex-wrap items-center">
          {url && <img src={resolveUrl(url)} alt="" className="w-10 h-10" />}
          <input className="input flex-1 min-w-32" value={name} onChange={(e) => setName(e.target.value)} placeholder="絵文字名（英数字）" />
          <button className="btn btn-ghost btn-sm" onClick={async () => { const r = await pickUpload(app.toast); if (r) setUrl(r.url); }}>画像をアップロード</button>
          <button className="btn btn-accent btn-sm" disabled={!name.trim() || !url} onClick={async () => { try { await post(`/api/servers/${server.id}/emojis`, { name: name.trim(), url }); setName(''); setUrl(''); reload(); app.toast('絵文字を追加しました'); } catch (e: Any) { app.toast(e.message, 'error'); } }}>追加</button>
        </div>
      )}
      {loading ? <Loading /> : emojis.length === 0 ? <Empty icon="😊" title="カスタム絵文字はありません" />
        : <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">{emojis.map((e: Any) => (
          <div key={e.id} className="card p-3 flex flex-col items-center gap-1" style={{ background: 'var(--bg3)' }}>
            <img src={resolveUrl(e.url)} alt={e.name} className="w-10 h-10 object-contain" />
            <span className="text-xs truncate max-w-full">:{e.name}:</span>
            {canManage && <button className="btn btn-danger btn-sm" onClick={async () => { try { await del(`/api/servers/${server.id}/emojis`, { id: e.id, emojiId: e.id }); reload(); } catch (ex: Any) { app.toast(ex.message, 'error'); } }}>削除</button>}
          </div>))}</div>}
    </div>
  );
}
function AutoAdmin({ server, canManage, run }: Any) {
  const app = useApp();
  const { data, loading, reload } = useLoad(() => get(`/api/servers/${server.id}/bot-rules`).catch(() => ({ rules: [] })), [server.id]);
  const rules = asArray(data, 'rules', 'botRules');
  const [trigger, setTrigger] = useState(''); const [response, setResponse] = useState('');
  const [welcome, setWelcome] = useState(server.welcomeMessage || '');
  const [botEnabled, setBotEnabled] = useState(server.botEnabled !== false);
  return (
    <div className="flex flex-col gap-5">
      <section>
        <h3 className="font-bold mb-2">歓迎メッセージ</h3>
        <textarea className="input" rows={2} value={welcome} onChange={(e) => setWelcome(e.target.value)} disabled={!canManage} placeholder="新しいメンバーへの歓迎メッセージ" />
        <label className="flex gap-2 items-center text-sm mt-2"><input type="checkbox" checked={botEnabled} onChange={(e) => setBotEnabled(e.target.checked)} disabled={!canManage} /> 自動応答を有効にする</label>
        {canManage && <button className="btn btn-accent btn-sm mt-2" onClick={() => run(() => patch(`/api/servers/${server.id}/settings`, { welcomeMessage: welcome, botEnabled }), '保存しました')}>保存</button>}
      </section>
      <section>
        <h3 className="font-bold mb-1">自動応答ルール</h3>
        <p className="text-sm mb-2" style={{ color: 'var(--muted)' }}>キーワードを含む投稿に「自動応答」として返信します（アカウントは作成されません）。</p>
        {canManage && (
          <div className="flex flex-col gap-2 mb-3">
            <input className="input" value={trigger} onChange={(e) => setTrigger(e.target.value)} placeholder="トリガー（キーワード）" />
            <input className="input" value={response} onChange={(e) => setResponse(e.target.value)} placeholder="返信内容" />
            <button className="btn btn-accent btn-sm self-start" disabled={!trigger.trim() || !response.trim()} onClick={async () => {
              try { await post(`/api/servers/${server.id}/bot-rules`, { trigger, response }); setTrigger(''); setResponse(''); reload(); app.toast('ルールを追加しました'); }
              catch (e: Any) { app.toast(e.message, 'error'); }
            }}>ルールを追加</button>
          </div>
        )}
        {loading ? <Loading /> : rules.length === 0 ? <Empty icon="🤖" title="自動応答ルールはありません" />
          : rules.map((r: Any) => (
            <div key={r.id} className="flex items-center gap-2 py-2 text-sm" style={{ borderBottom: '1px solid var(--border)' }}>
              <span className="flex-1 min-w-0"><b>{r.trigger}</b> → {r.response}</span>
              {canManage && <button className="icon-btn" title="削除" onClick={async () => { try { await del(`/api/servers/${server.id}/bot-rules`, { id: r.id, ruleId: r.id }); reload(); } catch (e: Any) { app.toast(e.message, 'error'); } }}>🗑️</button>}
            </div>
          ))}
      </section>
    </div>
  );
}

/* ---------- 通話（WebRTC メッシュ、上限8人） ---------- */
function VideoTile({ stream, label, muted, isSelf }: Any) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (ref.current && stream) ref.current.srcObject = stream; }, [stream]);
  const hasVideo = stream?.getVideoTracks?.().some((t: Any) => t.enabled && t.readyState === 'live');
  return (
    <div className="relative rounded-xl overflow-hidden flex items-center justify-center" style={{ background: '#0d0d13', aspectRatio: '16/10' }}>
      {stream && <video ref={ref} autoPlay playsInline muted={muted} className="w-full h-full object-cover" style={{ display: hasVideo ? 'block' : 'none' }} />}
      {!hasVideo && <div className="text-5xl">🎧</div>}
      <span className="absolute bottom-2 left-2 chip" style={{ background: 'rgba(0,0,0,.65)', color: '#fff' }}>{label}{isSelf ? '（あなた）' : ''}</span>
    </div>
  );
}
function VoiceChannel({ channel, server }: Any) {
  const app = useApp();
  const [joined, setJoined] = useState(false);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [localStream, setLocalStream] = useState<Any>(null);
  const [peers, setPeers] = useState<Any>({}); // userId -> {user, stream}
  const pcs = useRef<Any>({});
  const localRef = useRef<Any>(null);
  const screenRef = useRef<Any>(null);
  const room = String(channel.id);
  const iceServers = useMemo(() => {
    const list: Any[] = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];
    const turn = app.config?.turn;
    if (turn?.urls) list.push({ urls: turn.urls, username: turn.username, credential: turn.credential });
    return list;
  }, [app.config]);
  const cleanupPeer = (id: string) => {
    pcs.current[id]?.close();
    delete pcs.current[id];
    setPeers((p: Any) => { const n = { ...p }; delete n[id]; return n; });
  };
  const makePc = useCallback((peerId: string, peerUser?: Any) => {
    if (pcs.current[peerId]) return pcs.current[peerId];
    const pc = new RTCPeerConnection({ iceServers });
    pcs.current[peerId] = pc;
    localRef.current?.getTracks().forEach((t: Any) => pc.addTrack(t, localRef.current));
    pc.onicecandidate = (e) => { if (e.candidate) app.wsSend({ type: 'rtc', to: peerId, room, data: { kind: 'ice', candidate: e.candidate } }); };
    pc.ontrack = (e) => {
      setPeers((p: Any) => ({ ...p, [peerId]: { user: p[peerId]?.user || peerUser || { id: peerId, displayName: '参加者' }, stream: e.streams[0] } }));
    };
    pc.onconnectionstatechange = () => { if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) cleanupPeer(peerId); };
    setPeers((p: Any) => ({ ...p, [peerId]: { user: peerUser || p[peerId]?.user || { id: peerId, displayName: '参加者' }, stream: p[peerId]?.stream || null } }));
    return pc;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, iceServers]);
  const leave = useCallback(() => {
    app.wsSend({ type: 'call:leave', room });
    Object.keys(pcs.current).forEach((id) => pcs.current[id].close());
    pcs.current = {};
    localRef.current?.getTracks().forEach((t: Any) => t.stop());
    screenRef.current?.getTracks().forEach((t: Any) => t.stop());
    localRef.current = null; screenRef.current = null;
    setLocalStream(null); setPeers({}); setJoined(false); setSharing(false); setCamOn(false);
    app.setCallRoom(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room]);
  useEffect(() => () => { if (joined) leave(); }, []); // eslint-disable-line
  useEffect(() => {
    if (!joined) return;
    const handler = async (ev: Any) => {
      const d = ev.detail;
      try {
        if (d.type === 'call:full' && String(d.room) === room) { app.toast('通話は上限8人に達しています', 'error'); leave(); }
        else if (d.type === 'call:peers' && String(d.room) === room) {
          for (const p of d.peers || []) {
            const pid = String(uid(p.user || p));
            if (pid === String(uid(app.me))) continue;
            const pc = makePc(pid, p.user || p);
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            app.wsSend({ type: 'rtc', to: pid, room, data: { kind: 'offer', sdp: pc.localDescription } });
          }
        } else if (d.type === 'call:leave' && String(d.room) === room) {
          cleanupPeer(String(uid(d.user) ?? d.userId));
        } else if (d.type === 'rtc' && String(d.room) === room) {
          const from = String(d.from);
          const data = d.data || {};
          if (data.kind === 'offer') {
            const pc = makePc(from, d.fromUser);
            if (pc.signalingState !== 'stable') await pc.setLocalDescription({ type: 'rollback' } as Any).catch(() => {});
            await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            app.wsSend({ type: 'rtc', to: from, room, data: { kind: 'answer', sdp: pc.localDescription } });
          } else if (data.kind === 'answer') {
            await pcs.current[from]?.setRemoteDescription(new RTCSessionDescription(data.sdp));
          } else if (data.kind === 'ice' && data.candidate) {
            await pcs.current[from]?.addIceCandidate(new RTCIceCandidate(data.candidate)).catch(() => {});
          }
        }
      } catch (e: Any) { console.warn('rtc', e); }
    };
    window.addEventListener('connect-ws', handler);
    return () => window.removeEventListener('connect-ws', handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joined, room, makePc]);
  const join = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      localRef.current = stream;
      setLocalStream(stream);
      setJoined(true); setMicOn(true);
      app.setCallRoom(room);
      app.wsSend({ type: 'call:join', room });
    } catch {
      app.toast('マイクにアクセスできませんでした。ブラウザの権限を確認してください。', 'error');
    }
  };
  const toggleMic = () => {
    const t = localRef.current?.getAudioTracks()[0];
    if (t) { t.enabled = !t.enabled; setMicOn(t.enabled); }
  };
  const replaceVideoTrack = (track: Any) => {
    Object.values(pcs.current).forEach((pc: Any) => {
      const sender = pc.getSenders().find((s: Any) => s.track?.kind === 'video');
      if (sender) sender.replaceTrack(track);
      else if (track) pc.addTrack(track, localRef.current);
    });
  };
  const toggleCam = async () => {
    if (camOn) {
      localRef.current?.getVideoTracks().forEach((t: Any) => { t.stop(); localRef.current.removeTrack(t); });
      replaceVideoTrack(null);
      setCamOn(false); setLocalStream(new MediaStream(localRef.current.getTracks()));
      return;
    }
    try {
      const vs = await navigator.mediaDevices.getUserMedia({ video: true });
      const track = vs.getVideoTracks()[0];
      localRef.current.addTrack(track);
      replaceVideoTrack(track);
      setCamOn(true); setLocalStream(new MediaStream(localRef.current.getTracks()));
    } catch { app.toast('カメラにアクセスできませんでした', 'error'); }
  };
  const toggleShare = async () => {
    if (sharing) {
      screenRef.current?.getTracks().forEach((t: Any) => t.stop());
      screenRef.current = null;
      const camTrack = localRef.current?.getVideoTracks()[0] || null;
      replaceVideoTrack(camTrack);
      setSharing(false);
      return;
    }
    try {
      const ds = await (navigator.mediaDevices as Any).getDisplayMedia({ video: true, audio: false });
      screenRef.current = ds;
      const track = ds.getVideoTracks()[0];
      track.onended = () => { setSharing(false); replaceVideoTrack(localRef.current?.getVideoTracks()[0] || null); };
      replaceVideoTrack(track);
      setSharing(true);
    } catch { app.toast('画面共有を開始できませんでした', 'error'); }
  };
  const peerList = Object.entries(peers);
  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center gap-2 px-4 py-2.5 flex-none" style={{ borderBottom: '1px solid var(--border)', background: 'var(--bg2)' }}>
        <button className="icon-btn sm:hidden" onClick={() => app.backToList()} aria-label="戻る">←</button>
        <span className="font-bold truncate">🔊 {channel.name}</span>
        <span className="chip">{server?.name}</span>
        <span className="flex-1" />
        <span className="text-xs" style={{ color: 'var(--muted)' }}>メッシュ通話・上限8人{app.config?.turn ? '・TURN有効' : '・STUNのみ'}</span>
      </div>
      {!joined ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-4 p-6 text-center">
          <div className="text-6xl">🔊</div>
          <div className="font-black text-2xl">{channel.name}</div>
          <p className="text-sm max-w-sm" style={{ color: 'var(--muted)' }}>ボイスチャンネルに参加して音声通話・ビデオ通話・画面共有ができます（同時参加は最大8人まで）。</p>
          {app.wsDown && !app.wsConnected
            ? <p className="text-sm max-w-sm" style={{ color: 'var(--warn)' }}>⚠️ この環境（Vercel等のサーバーレス公開）ではWebSocketが使えないため、通話は利用できません。チャットはポーリングで更新されます。通話を使うには自己ホスト等の常駐サーバーで公開してください。</p>
            : <button className="btn btn-accent px-8 py-3 text-base" onClick={join}>通話に参加</button>}
        </div>
      ) : (
        <>
          <div className="flex-1 overflow-y-auto p-4 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 content-start min-h-0">
            <VideoTile stream={localStream} label={uname(app.me)} muted isSelf />
            {peerList.map(([id, p]: Any) => <VideoTile key={id} stream={p.stream} label={uname(p.user)} />)}
            {peerList.length === 0 && <div className="flex items-center justify-center text-sm rounded-xl" style={{ color: 'var(--muted)', border: '1px dashed var(--border)', aspectRatio: '16/10' }}>他の参加者を待っています…</div>}
          </div>
          <div className="flex items-center justify-center gap-2 pb-5 pt-2 flex-none flex-wrap px-3">
            <button className="btn btn-ghost" onClick={toggleMic}>{micOn ? '🎙️ ミュート' : '🔇 ミュート解除'}</button>
            <button className="btn btn-ghost" onClick={toggleCam}>{camOn ? '📷 カメラOFF' : '📷 カメラON'}</button>
            <button className="btn btn-ghost" onClick={toggleShare}>{sharing ? '🖥️ 共有を停止' : '🖥️ 画面共有'}</button>
            <button className="btn btn-danger px-6" onClick={leave}>📞 通話を終了</button>
          </div>
        </>
      )}
    </div>
  );
}

/* ---------- 設定 ---------- */
const THEMES = [['dark', 'ダーク'], ['light', 'ライト'], ['black', 'ブラック'], ['blue', 'ブルー'], ['purple', 'パープル']];
function Settings() {
  const app = useApp();
  const me = app.me;
  const [f, setF] = useState<Any>({ ...me });
  const [tab, setTab] = useState('profile');
  const set = (k: string) => (e: Any) => setF({ ...f, [k]: e.target.value });
  const save = async (payload: Any, ok = '保存しました') => {
    try { const r = await patch('/api/me', payload); app.setMe(r.user || { ...me, ...payload }); app.toast(ok); }
    catch (e: Any) { app.toast(e.message, 'error'); }
  };
  return (
    <div className="flex flex-col h-full min-h-0">
      <PageHead title="設定" sub={`@${me.username}`} />
      <div className="overflow-y-auto p-4 sm:p-6 max-w-2xl w-full mx-auto flex flex-col gap-4">
        <div className="flex gap-1 flex-wrap">
          {[['profile', 'プロフィール'], ['theme', 'テーマ'], ['account', 'アカウント']].map(([v, label]) => (
            <button key={v} className="btn btn-sm" style={{ background: tab === v ? 'var(--accent)' : 'var(--bg3)', color: tab === v ? '#fff' : 'var(--text)' }} onClick={() => setTab(v)}>{label}</button>
          ))}
        </div>
        {tab === 'profile' && (
          <section className="card p-5 flex flex-col gap-4">
            <div className="rounded-xl h-28 overflow-hidden" style={{ background: f.bannerUrl ? undefined : `linear-gradient(120deg, ${f.color || 'var(--accent)'}, var(--accent2))` }}>
              {f.bannerUrl && <img src={resolveUrl(f.bannerUrl)} alt="" className="w-full h-full object-cover" />}
            </div>
            <div className="flex items-center gap-3 -mt-12 px-2">
              <Avatar user={f} size={80} showStatus />
              <div className="flex gap-2 mt-10 flex-wrap">
                <button className="btn btn-ghost btn-sm" onClick={async () => { const r = await pickUpload(app.toast); if (r) { setF({ ...f, avatarUrl: r.url }); save({ avatarUrl: r.url }, 'アイコンを変更しました'); } }}>アイコン変更</button>
                <button className="btn btn-ghost btn-sm" onClick={async () => { const r = await pickUpload(app.toast); if (r) { setF({ ...f, bannerUrl: r.url }); save({ bannerUrl: r.url }, 'バナーを変更しました'); } }}>バナー変更</button>
              </div>
            </div>
            <div><label className="lbl">表示名</label><input className="input" value={f.displayName || ''} onChange={set('displayName')} /></div>
            <div><label className="lbl">自己紹介</label><textarea className="input" rows={3} value={f.bio || ''} onChange={set('bio')} placeholder="好きなもの、趣味など" /></div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div><label className="lbl">テーマカラー</label>
                <div className="flex gap-2 items-center">
                  <input type="color" value={f.color || '#6c5ce7'} onChange={set('color')} className="w-12 h-10 rounded cursor-pointer" style={{ background: 'transparent', border: '1px solid var(--border)' }} />
                  <input className="input flex-1" value={f.color || ''} onChange={set('color')} placeholder="#6c5ce7" />
                </div></div>
              <div><label className="lbl">リンク</label><input className="input" value={f.link || ''} onChange={set('link')} placeholder="https://…" /></div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div><label className="lbl">ステータス</label>
                <select className="input" value={f.status || 'online'} onChange={set('status')}>
                  <option value="online">🟢 オンライン</option><option value="idle">🟡 退席中</option>
                  <option value="dnd">🔴 取り込み中</option><option value="invisible">⚪ オフライン表示</option>
                </select></div>
              <div><label className="lbl">カスタムステータス</label><input className="input" value={f.customStatus || ''} onChange={set('customStatus')} placeholder="例: ゲーム中" maxLength={60} /></div>
            </div>
            <button className="btn btn-accent self-start" onClick={() => save({ displayName: f.displayName, bio: f.bio, color: f.color, link: f.link, status: f.status, customStatus: f.customStatus })}>プロフィールを保存</button>
          </section>
        )}
        {tab === 'theme' && (
          <section className="card p-5 flex flex-col gap-4">
            <h2 className="font-bold">テーマ</h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {THEMES.map(([v, label]) => (
                <button key={v} className="btn btn-ghost py-3" style={{ borderColor: app.theme === v ? 'var(--accent)' : undefined, background: app.theme === v ? 'color-mix(in srgb, var(--accent) 20%, transparent)' : undefined }}
                  onClick={() => app.applyTheme(v, app.customColor)}>{label}</button>
              ))}
            </div>
            <div>
              <label className="lbl">カスタムアクセントカラー</label>
              <div className="flex gap-2 items-center">
                <input type="color" value={app.customColor || '#6c5ce7'} onChange={(e) => app.applyTheme(app.theme, e.target.value)} className="w-12 h-10 rounded cursor-pointer" style={{ background: 'transparent', border: '1px solid var(--border)' }} />
                <input className="input flex-1" value={app.customColor || ''} placeholder="#6c5ce7" onChange={(e) => app.applyTheme(app.theme, e.target.value)} />
                <button className="btn btn-ghost btn-sm" onClick={() => app.applyTheme(app.theme, '')}>リセット</button>
              </div>
              <p className="text-xs mt-2" style={{ color: 'var(--muted)' }}>テーマはこの端末とアカウント設定に保存されます。</p>
            </div>
            <div>
              <label className="lbl">通知</label>
              <label className="flex gap-2 items-center text-sm">
                <input type="checkbox" checked={me.settings?.notifications !== false} onChange={(e) => save({ settings: { ...(me.settings || {}), notifications: e.target.checked } }, '通知設定を保存しました')} />
                アプリ内通知を受け取る
              </label>
              <label className="flex gap-2 items-center text-sm mt-2">
                <input type="checkbox" checked={!!me.settings?.compact} onChange={(e) => save({ settings: { ...(me.settings || {}), compact: e.target.checked } }, '表示設定を保存しました')} />
                コンパクト表示
              </label>
            </div>
          </section>
        )}
        {tab === 'account' && <AccountSettings />}
      </div>
    </div>
  );
}
function AccountSettings() {
  const app = useApp();
  const [pw, setPw] = useState<Any>({});
  const [delPw, setDelPw] = useState('');
  const { data: history, loading } = useLoad(() => get('/api/me/login-history').catch((e: Any) => ({ error: e.message })), []);
  const entries = asArray(history, 'history', 'entries', 'logins');
  return (
    <div className="flex flex-col gap-4">
      <section className="card p-5 flex flex-col gap-3">
        <h2 className="font-bold">アカウント情報</h2>
        <div className="text-sm flex flex-col gap-1">
          <div>ユーザー名: <b>@{app.me.username}</b></div>
          <div>メールアドレス: <b>{app.me.emailMasked || '（非表示）'}</b> <span style={{ color: 'var(--muted)' }}>※ プライバシー保護のため一部のみ表示</span></div>
          {app.me.createdAt && <div>登録日: {fmtDate(app.me.createdAt)}</div>}
          {app.me.isSiteAdmin && <div>権限: <span className="chip" style={{ color: 'var(--accent2)' }}>サイト管理人</span></div>}
        </div>
      </section>
      <section className="card p-5 flex flex-col gap-3">
        <h2 className="font-bold">パスワード変更</h2>
        <div><label className="lbl">現在のパスワード</label><input className="input" type="password" value={pw.current || ''} onChange={(e) => setPw({ ...pw, current: e.target.value })} autoComplete="current-password" /></div>
        <div><label className="lbl">新しいパスワード（8文字以上）</label><input className="input" type="password" value={pw.next || ''} onChange={(e) => setPw({ ...pw, next: e.target.value })} autoComplete="new-password" /></div>
        <button className="btn btn-accent self-start" disabled={!pw.current || !pw.next || pw.next.length < 8} onClick={async () => {
          try { await post('/api/me/password', { currentPassword: pw.current, newPassword: pw.next }); app.toast('パスワードを変更しました'); setPw({}); }
          catch (e: Any) { app.toast(e.message, 'error'); }
        }}>パスワードを変更</button>
      </section>
      <section className="card p-5">
        <h2 className="font-bold mb-2">ログイン履歴</h2>
        {loading ? <Loading /> : history?.error ? <p className="text-sm" style={{ color: 'var(--muted)' }}>{history.error}</p>
          : entries.length === 0 ? <p className="text-sm" style={{ color: 'var(--muted)' }}>履歴はありません</p>
          : entries.map((h: Any, i: number) => (
            <div key={h.id || i} className="py-2 text-sm" style={{ borderBottom: '1px solid var(--border)' }}>
              {fmtDate(h.createdAt || h.at || h.time)} {h.success === false ? '（失敗）' : ''}
              <div className="text-xs truncate" style={{ color: 'var(--muted)' }}>{h.userAgent || h.device || ''}{h.ip ? ` ・ ${h.ip}` : ''}</div>
            </div>
          ))}
      </section>
      <section className="card p-5 flex flex-col gap-3" style={{ borderColor: 'var(--danger)' }}>
        <h2 className="font-bold" style={{ color: 'var(--danger)' }}>アカウント削除</h2>
        <p className="text-sm" style={{ color: 'var(--muted)' }}>アカウントと関連データを削除します。この操作は取り消せません。</p>
        <div><label className="lbl">確認のためパスワードを入力</label><input className="input" type="password" value={delPw} onChange={(e) => setDelPw(e.target.value)} /></div>
        <button className="btn btn-danger self-start" disabled={!delPw} onClick={async () => {
          if (!confirm('本当にアカウントを削除しますか？')) return;
          try { await del('/api/me', { password: delPw }); app.toast('アカウントを削除しました'); app.logoutLocal(); }
          catch (e: Any) { app.toast(e.message, 'error'); }
        }}>アカウントを削除する</button>
      </section>
    </div>
  );
}

/* ---------- サイト管理 ---------- */
function Admin() {
  const app = useApp();
  const { data, loading, err, reload } = useLoad(() => get('/api/admin/overview'), []);
  const [annForm, setAnnForm] = useState<Any>({ kind: 'info', recurrence: 'none', banner: true });
  const [editingAnn, setEditingAnn] = useState<Any>(null);
  const [target, setTarget] = useState('');
  const [searchResults, setSearchResults] = useState<Any[]>([]);
  const setA = (k: string) => (e: Any) => setAnnForm({ ...annForm, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const run = async (fn: () => Promise<Any>, ok?: string) => { try { await fn(); if (ok) app.toast(ok); reload(); } catch (e: Any) { app.toast(e.message, 'error'); } };
  if (!app.me.isSiteAdmin) return <Empty icon="🔒" title="管理人のみアクセスできます" />;
  const announcements = asArray(data, 'announcements');
  const counts = data?.counts || data || {};
  const searchUser = async () => {
    if (!target.trim()) return;
    try { const r = await get(`/api/users/search?q=${encodeURIComponent(target)}`); setSearchResults(asArray(r, 'users')); }
    catch (e: Any) { app.toast(e.message, 'error'); }
  };
  const annPayload = (f: Any) => ({
    title: f.title, body: f.body, kind: f.kind, recurrence: f.recurrence, banner: !!f.banner,
    publishAt: f.publishAt ? new Date(f.publishAt).toISOString() : undefined,
    startsAt: f.startsAt ? new Date(f.startsAt).toISOString() : undefined,
    endsAt: f.endsAt ? new Date(f.endsAt).toISOString() : undefined,
  });
  return (
    <div className="flex flex-col h-full min-h-0">
      <PageHead title="サイト管理パネル" sub="アナウンス・管理人・ユーザー管理" />
      <div className="overflow-y-auto p-4 sm:p-6 max-w-4xl w-full mx-auto flex flex-col gap-5">
        {loading ? <Loading /> : err ? <Empty icon="⚠️" title="概要を読み込めません" sub={err} /> : (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[['ユーザー', counts.users], ['サーバー', counts.servers], ['アナウンス', Array.isArray(counts.announcements) ? counts.announcements.length : counts.announcements], ['通報', Array.isArray(counts.reports) ? counts.reports.length : counts.reports]].map(([label, v]: Any) => (
              <div key={label} className="card p-4 text-center"><div className="text-3xl font-black">{typeof v === 'number' ? v : Array.isArray(v) ? v.length : '-'}</div><div className="text-sm" style={{ color: 'var(--muted)' }}>{label}</div></div>
            ))}
          </div>
        )}
        <section className="card p-5 flex flex-col gap-3">
          <h2 className="font-bold">{editingAnn ? 'アナウンスを編集' : 'アナウンスを作成'}</h2>
          <div><label className="lbl">タイトル</label><input className="input" value={annForm.title || ''} onChange={setA('title')} /></div>
          <div><label className="lbl">本文</label><textarea className="input" rows={3} value={annForm.body || ''} onChange={setA('body')} /></div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div><label className="lbl">種類</label>
              <select className="input" value={annForm.kind} onChange={setA('kind')}>
                <option value="info">お知らせ</option><option value="update">アップデート</option><option value="maintenance">メンテナンス告知</option>
              </select></div>
            <div><label className="lbl">繰り返し</label>
              <select className="input" value={annForm.recurrence} onChange={setA('recurrence')}>
                <option value="none">なし（即時/予約）</option><option value="daily">毎日</option><option value="weekly">毎週</option>
              </select></div>
            <label className="flex gap-2 items-end pb-2 text-sm"><input type="checkbox" checked={!!annForm.banner} onChange={setA('banner')} /> バナー表示</label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div><label className="lbl">公開日時（予約、空欄=即時）</label><input className="input" type="datetime-local" value={annForm.publishAt || ''} onChange={setA('publishAt')} /></div>
            <div><label className="lbl">開始日時</label><input className="input" type="datetime-local" value={annForm.startsAt || ''} onChange={setA('startsAt')} /></div>
            <div><label className="lbl">終了日時</label><input className="input" type="datetime-local" value={annForm.endsAt || ''} onChange={setA('endsAt')} /></div>
          </div>
          <div className="flex gap-2">
            <button className="btn btn-accent" disabled={!annForm.title?.trim()} onClick={async () => {
              await run(async () => {
                if (editingAnn) await patch(`/api/admin/announcements/${editingAnn.id}`, annPayload(annForm));
                else await post('/api/admin/announcements', annPayload(annForm));
              }, editingAnn ? '更新しました' : 'アナウンスを作成しました');
              setAnnForm({ kind: 'info', recurrence: 'none', banner: true }); setEditingAnn(null); app.refreshAnnouncements();
            }}>{editingAnn ? '更新' : '作成して配信'}</button>
            {editingAnn && <button className="btn btn-ghost" onClick={() => { setEditingAnn(null); setAnnForm({ kind: 'info', recurrence: 'none', banner: true }); }}>キャンセル</button>}
          </div>
          {announcements.length > 0 && (
            <div className="flex flex-col mt-2">
              {announcements.map((a: Any) => (
                <div key={a.id} className="flex items-center gap-2 py-2 text-sm" style={{ borderBottom: '1px solid var(--border)' }}>
                  <span>{a.kind === 'maintenance' ? '🛠️' : a.kind === 'update' ? '🆕' : '📣'}</span>
                  <span className="flex-1 min-w-0"><b className="truncate block">{a.title}</b>
                    <span className="text-xs" style={{ color: 'var(--muted)' }}>{a.publishAt ? `公開 ${fmtDay(a.publishAt)}` : fmtDate(a.createdAt)}{a.recurrence && a.recurrence !== 'none' ? ` ・ ${a.recurrence === 'daily' ? '毎日' : '毎週'}` : ''}</span></span>
                  <button className="icon-btn" title="編集" onClick={() => { setEditingAnn(a); setAnnForm({ ...a, publishAt: '', startsAt: '', endsAt: '' }); }}>✏️</button>
                  <button className="icon-btn" title="削除" onClick={() => confirm('アナウンスを削除しますか？') && run(async () => { await del(`/api/admin/announcements/${a.id}`); app.refreshAnnouncements(); }, '削除しました')}>🗑️</button>
                </div>
              ))}
            </div>
          )}
        </section>
        <section className="card p-5 flex flex-col gap-3">
          <h2 className="font-bold">管理人の昇格・降格 / ユーザーBAN</h2>
          <p className="text-sm" style={{ color: 'var(--muted)' }}>ユーザー名で検索するか、ユーザーIDを直接入力してください。メールアドレスは表示されません。</p>
          <div className="flex gap-2">
            <input className="input flex-1" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="ユーザー名またはID" onKeyDown={(e) => e.key === 'Enter' && searchUser()} />
            <button className="btn btn-accent btn-sm" onClick={searchUser}>検索</button>
            <button className="btn btn-ghost btn-sm" disabled={!target.trim()} onClick={() => setSearchResults([{ id: target.trim(), username: target.trim(), displayName: `ID: ${target.trim()}` }])}>IDで指定</button>
          </div>
          {searchResults.map((u: Any) => (
            <div key={uid(u)} className="flex items-center gap-2 flex-wrap py-1" style={{ borderBottom: '1px solid var(--border)' }}>
              <Avatar user={u} size={36} />
              <div className="flex-1 min-w-32"><b className="truncate block">{uname(u)}{u.isSiteAdmin && <span className="chip ml-1" style={{ color: 'var(--accent2)' }}>管理人</span>}</b>
                <span className="text-xs" style={{ color: 'var(--muted)' }}>@{u.username}</span></div>
              <button className="btn btn-accent btn-sm" disabled={uid(u) === uid(app.me)} title={uid(u) === uid(app.me) ? '自分自身は変更できません' : ''} onClick={() => run(() => post(`/api/admin/users/${uid(u)}/site-admin`, { grant: true }), '管理人に昇格しました')}>管理人に昇格</button>
              <button className="btn btn-ghost btn-sm" disabled={uid(u) === uid(app.me)} title={uid(u) === uid(app.me) ? '自分自身の降格はできません' : ''} onClick={() => run(() => post(`/api/admin/users/${uid(u)}/site-admin`, { grant: false }), '管理人を降格しました')}>降格</button>
              <button className="btn btn-danger btn-sm" disabled={uid(u) === uid(app.me)} onClick={() => confirm(`${uname(u)}さんをBANしますか？`) && run(() => post(`/api/admin/users/${uid(u)}/ban`, { ban: true }), 'BANしました')}>BAN</button>
              <button className="btn btn-ghost btn-sm" onClick={() => run(() => post(`/api/admin/users/${uid(u)}/ban`, { ban: false }), 'BANを解除しました')}>BAN解除</button>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}

/* ---------- AIパネル（明示的に開いた時のみ） ---------- */
function AiPanel({ onClose }: Any) {
  const app = useApp();
  const [action, setAction] = useState('summary');
  const [text, setText] = useState('');
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  const actions = [['summary', '📝 要約'], ['faq', '❓ FAQ作成'], ['proofread', '✏️ 校正'], ['translate', '🌐 翻訳'], ['draft', '💡 文章作成補助']];
  return (
    <Modal title="✨ AIアシスタント" onClose={onClose} wide>
      <p className="text-sm mb-3" style={{ color: 'var(--muted)' }}>あなたが開いた時だけ動作する補助ツールです。AIアカウントが投稿することはありません。{app.config && !app.config.aiEnabled ? '外部AIは未設定のため、簡易処理（要約・校正など）で動作します。' : ''}</p>
      <div className="flex gap-1 flex-wrap mb-3">
        {actions.map(([v, label]) => (
          <button key={v} className="btn btn-sm" style={{ background: action === v ? 'var(--accent)' : 'var(--bg3)', color: action === v ? '#fff' : 'var(--text)' }} onClick={() => setAction(v)}>{label}</button>
        ))}
      </div>
      <textarea className="input" rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder="対象の文章を入力してください" />
      <div className="flex gap-2 mt-3">
        <button className="btn btn-accent" disabled={busy || !text.trim()} onClick={async () => {
          setBusy(true); setResult('');
          try { const r = await post('/api/ai', { action, text }); setResult(r.result || r.text || r.output || JSON.stringify(r)); }
          catch (e: Any) { app.toast(e.message, 'error'); }
          setBusy(false);
        }}>{busy ? '処理中…' : '実行'}</button>
        {result && <button className="btn btn-ghost" onClick={async () => { await navigator.clipboard.writeText(result).catch(() => {}); app.toast('コピーしました'); }}>結果をコピー</button>}
      </div>
      {result && <div className="card p-4 mt-4" style={{ background: 'var(--bg3)' }}><Md text={result} className="text-sm" /></div>}
    </Modal>
  );
}

/* ---------- アプリ本体 ---------- */
export default function App() {
  const [config, setConfig] = useState<Any>(null);
  const [me, setMe] = useState<Any>(null);
  const [servers, setServers] = useState<Any[]>([]);
  const [friends, setFriends] = useState<Any[]>([]);
  const [friendRequests, setFriendRequests] = useState<Any[]>([]);
  const [dms, setDms] = useState<Any[]>([]);
  const [notifications, setNotifications] = useState<Any[]>([]);
  const [unread, setUnread] = useState<Any>({});
  const [announcements, setAnnouncements] = useState<Any[]>([]);
  const [dismissed, setDismissed] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem('dismissedAnn') || '[]'); } catch { return []; } });
  const [view, setViewState] = useState<Any>({ kind: 'home' });
  const [mobilePane, setMobilePane] = useState<'list' | 'main'>('main');
  const [profile, setProfile] = useState<Any>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [createServerOpen, setCreateServerOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [callRoom, setCallRoom] = useState<Any>(null);
  const [voicePeers, setVoicePeers] = useState<Any>({});
  const [toasts, setToasts] = useState<Any[]>([]);
  const [booting, setBooting] = useState(true);
  const [online, setOnline] = useState(navigator.onLine);
  const [theme, setTheme] = useState(localStorage.getItem('theme') || 'dark');
  const [customColor, setCustomColor] = useState(localStorage.getItem('customColor') || '');
  const [invite, setInvite] = useState<Any>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [wsDown, setWsDown] = useState(false); // WS unavailable -> polling mode
  const wsRef = useRef<WebSocket | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const inviteCode = useMemo(() => location.pathname.match(/^\/invite\/([^/]+)/)?.[1] || null, []);

  const toast = useCallback((msg: string, type: 'info' | 'error' = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-4), { id, msg, type }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  }, []);
  const applyTheme = useCallback((t: string, color: string, save = true) => {
    setTheme(t); setCustomColor(color);
    document.documentElement.dataset.theme = t;
    if (color) document.documentElement.style.setProperty('--accent', color);
    else document.documentElement.style.removeProperty('--accent');
    localStorage.setItem('theme', t);
    localStorage.setItem('customColor', color || '');
    if (save) patch('/api/me', { theme: t, settings: { customColor: color } }).catch(() => {});
  }, []);
  useEffect(() => { applyTheme(theme, customColor, false); }, []); // eslint-disable-line
  useEffect(() => {
    const on = () => setOnline(true); const off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);

  const refreshAnnouncements = useCallback(async () => {
    try { const r = await get('/api/announcements'); setAnnouncements(asArray(r, 'announcements')); } catch { /* 未ログイン等 */ }
  }, []);
  const refreshMe = useCallback(async () => {
    const r = await get('/api/me');
    if (r.user) {
      setMe(r.user);
      setServers(asArray(r, 'servers'));
      setFriends(asArray(r, 'friends'));
      setFriendRequests(asArray(r, 'friendRequests', 'requests'));
      setDms(asArray(r, 'dms'));
      setNotifications(asArray(r, 'notifications'));
      setUnread(typeof r.unread === 'object' && r.unread ? r.unread : { total: r.unread || 0 });
      if (r.user.theme || r.user.settings?.customColor) {
        applyTheme(r.user.theme || localStorage.getItem('theme') || 'dark', r.user.settings?.customColor ?? localStorage.getItem('customColor') ?? '', false);
      }
    }
    return r;
  }, [applyTheme]);

  useEffect(() => {
    (async () => {
      try { setConfig(await get('/api/config')); } catch { setConfig({}); }
      try { await refreshMe(); refreshAnnouncements(); } catch { /* 未ログイン */ }
      setBooting(false);
    })();
  }, [refreshMe, refreshAnnouncements]);

  // 招待リンク
  useEffect(() => {
    if (!me || !inviteCode) return;
    get(`/api/invite/${encodeURIComponent(inviteCode)}`)
      .then((r) => setInvite(r.server || r))
      .catch((e) => { toast(e.message || '招待リンクが無効です', 'error'); history.replaceState(null, '', '/'); });
  }, [me?.id, inviteCode]); // eslint-disable-line

  const wsSend = useCallback((obj: Any) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  }, []);
  useEffect(() => {
    if (!me) return;
    // Server says realtime is unavailable (Vercel serverless): don't even
    // try WebSocket, go straight to polling fallback.
    if (config && config.realtime === false) { setWsConnected(false); setWsDown(true); return; }
    let closed = false;
    let retry: Any;
    let failures = 0;
    const connect = () => {
      const ws = new WebSocket(wsUrl('/ws'));
      wsRef.current = ws;
      ws.onopen = () => { failures = 0; setWsConnected(true); setWsDown(false); };
      ws.onmessage = (ev) => {
        let d: Any;
        try { d = JSON.parse(ev.data); } catch { return; }
        window.dispatchEvent(new CustomEvent('connect-ws', { detail: d }));
        if (d.type === 'notification' && d.notification) {
          setNotifications((n) => [d.notification, ...n]);
          setUnread((u: Any) => ({ ...u, total: (u.total || 0) + 1 }));
          toast(d.notification.title || d.notification.body || '新しい通知があります');
        } else if (d.type === 'announcement') {
          refreshAnnouncements();
          if (d.announcement?.title) toast(`📣 ${d.announcement.title}`);
        } else if (d.type === 'presence') {
          setFriends((fs) => fs.map((f) => uid(f) === d.userId ? { ...f, online: d.online, status: d.status || f.status } : f));
        } else if (d.type === 'call:join' && d.user) {
          setVoicePeers((vp: Any) => ({ ...vp, [d.room]: [...(vp[d.room] || []).filter((u: Any) => uid(u) !== uid(d.user)), d.user] }));
        } else if (d.type === 'call:leave') {
          setVoicePeers((vp: Any) => ({ ...vp, [d.room]: (vp[d.room] || []).filter((u: Any) => uid(u) !== (uid(d.user) ?? d.userId)) }));
        } else if (d.type === 'message' && d.message) {
          const v = viewRef.current;
          const viewing = (v.kind === 'server' && String(v.channelId) === String(d.message.channelId)) || (v.kind === 'dm' && String(v.dm?.id) === String(d.message.dmId));
          if (!viewing && uid(d.message.author || {}) !== uid(me)) {
            setUnread((u: Any) => {
              const n = { ...u, total: (u.total || 0) + 1, channels: { ...(u.channels || {}) }, dms: { ...(u.dms || {}) } };
              if (d.message.channelId) n.channels[d.message.channelId] = (n.channels[d.message.channelId] || 0) + 1;
              if (d.message.dmId) n.dms[d.message.dmId] = (n.dms[d.message.dmId] || 0) + 1;
              return n;
            });
          }
        }
      };
      ws.onclose = () => {
        setWsConnected(false);
        if (!closed) {
          setWsDown(true); // polling takes over until WS recovers
          failures += 1;
          retry = setTimeout(connect, Math.min(30000, 3000 * 2 ** Math.min(failures - 1, 3)));
        }
      };
      ws.onerror = () => ws.close();
    };
    connect();
    const ping = setInterval(() => wsSend({ type: 'ping' }), 30000);
    return () => { closed = true; clearTimeout(retry); clearInterval(ping); wsRef.current?.close(); };
  }, [me?.id, config?.realtime]); // eslint-disable-line

  // Polling fallback (WS down): refresh notifications / unread / friends /
  // DMs / announcements every few seconds. ChatView polls its own messages.
  // Skipped entirely while WebSocket is connected to avoid duplicate fetches.
  useEffect(() => {
    if (!me || wsConnected || !wsDown) return;
    let stopped = false;
    let inFlight = false;
    const tick = async () => {
      if (stopped || inFlight || document.hidden) return;
      inFlight = true;
      try { await refreshMe(); refreshAnnouncements(); } catch { /* next tick retries */ }
      inFlight = false;
    };
    const timer = setInterval(tick, 5000);
    return () => { stopped = true; clearInterval(timer); };
  }, [me?.id, wsConnected, wsDown, refreshMe, refreshAnnouncements]); // eslint-disable-line

  const setView = useCallback((v: Any) => { setViewState(v); setMobilePane('main'); setMembersOpen(false); }, []);
  const openServer = useCallback((serverId: Any, channelId?: Any) => {
    setViewState({ kind: 'server', serverId, channelId });
    setMobilePane('main'); setMembersOpen(false);
    setUnread((u: Any) => channelId && u.channels?.[channelId] ? { ...u, channels: { ...u.channels, [channelId]: 0 } } : u);
  }, []);
  const openDm = useCallback((dm: Any) => {
    if (!dm?.id) return;
    setViewState({ kind: 'dm', dm });
    setMobilePane('main');
    setUnread((u: Any) => u.dms?.[dm.id] ? { ...u, dms: { ...u.dms, [dm.id]: 0 } } : u);
  }, []);
  const backToList = useCallback(() => {
    if (viewRef.current.kind === 'server' && viewRef.current.channelId) {
      setViewState({ kind: 'server', serverId: viewRef.current.serverId });
    }
    setMobilePane('list');
  }, []);
  const logoutLocal = useCallback(() => { setMe(null); setServers([]); setViewState({ kind: 'home' }); }, []);
  const logout = async () => {
    try { await post('/api/auth/logout'); } catch { /* ignore */ }
    logoutLocal();
    toast('ログアウトしました');
  };

  const ctx = {
    config, me, setMe, servers, friends, friendRequests, dms, notifications, unread,
    view, setView, openServer, openDm, mobilePane, setMobilePane, backToList,
    profile, setProfile, aiOpen, setAiOpen, membersOpen, setMembersOpen,
    callRoom, setCallRoom, voicePeers, toast, refreshMe, refreshAnnouncements,
    wsSend, wsConnected, wsDown, theme, customColor, applyTheme, logoutLocal,
  };

  if (booting) return <div className="min-h-dvh flex flex-col items-center justify-center gap-3"><Logo size={72} /><div className="spinner" /></div>;
  if (!me) return <Auth config={config} inviteCode={inviteCode} onAuthed={async () => { await refreshMe().catch(() => {}); refreshAnnouncements(); }} />;

  const unreadNotifs = notifications.filter((n) => !n.read).length;
  const navItems: Any[] = [
    ['home', '🏠', 'ホーム'], ['discover', '🧭', 'Discover'], ['board', '📝', '掲示板'],
    ['events', '📅', 'イベント'], ['recruits', '🎮', 'ゲーム募集'],
    ['friends', '👋', 'フレンド', friendRequests.length || 0],
    ['notifications', '🔔', '通知', unreadNotifs],
  ];
  const banner = announcements.find((a) => (a.banner !== false) && !dismissed.includes(String(a.id)));
  const dmName = (dm: Any) => dm.name || (dm.users || dm.members || []).map((u: Any) => uname(memberUser(u))).filter((n: string) => n !== uname(me)).join(', ') || 'DM';
  const dmPeer = (dm: Any) => (dm.users || dm.members || []).map(memberUser).find((u: Any) => uid(u) !== uid(me));

  return (
    <Ctx.Provider value={ctx}>
      <div className="flex flex-col h-dvh overflow-hidden" style={{ background: 'var(--bg)' }}>
        {!online && <div className="text-center text-sm py-1.5 font-semibold flex-none" style={{ background: 'var(--warn)', color: '#111' }}>⚠️ オフラインです。接続が回復すると自動で再接続します。</div>}
        {banner && (
          <div className="flex items-center gap-2 px-4 py-2 text-sm flex-none" style={{ background: banner.kind === 'maintenance' ? 'var(--warn)' : 'var(--accent)', color: banner.kind === 'maintenance' ? '#111' : '#fff' }}>
            <span>{banner.kind === 'maintenance' ? '🛠️' : banner.kind === 'update' ? '🆕' : '📣'}</span>
            <span className="flex-1 min-w-0 truncate"><b>{banner.title}</b>{banner.body ? ` — ${banner.body}` : ''}</span>
            <button className="icon-btn" style={{ color: 'inherit' }} aria-label="閉じる" onClick={() => {
              const next = [...dismissed, String(banner.id)];
              setDismissed(next); localStorage.setItem('dismissedAnn', JSON.stringify(next));
            }}>✕</button>
          </div>
        )}
        <div className="flex flex-1 min-h-0">
          {/* サーバーレール */}
          <nav className="rail hidden sm:flex flex-col items-center gap-2 py-3 w-[72px] flex-none overflow-y-auto" style={{ background: 'var(--rail)' }}>
            <button aria-label="ホーム" data-label="ホーム" onClick={() => setView({ kind: 'home' })} className={`rail-btn rail-home ${view.kind === 'home' ? 'rail-active' : ''}`}><Logo size={48} /></button>
            <div className="w-8" style={{ borderTop: '2px solid var(--border)' }} />
            {servers.map((s) => (
              <button key={s.id} aria-label={s.name} data-label={s.name} onClick={() => openServer(s.id)}
                className={`rail-btn w-12 h-12 flex items-center justify-center font-black text-white flex-none ${view.kind === 'server' && String(view.serverId) === String(s.id) ? 'rail-active' : ''}`}
                style={{ background: 'var(--accent)' }}>
                {s.iconUrl ? <img src={resolveUrl(s.iconUrl)} alt={s.name} className="w-full h-full object-cover" /> : (s.name || '?').slice(0, 2)}
              </button>
            ))}
            <button aria-label="サーバーを作成" data-label="サーバーを作成" onClick={() => setCreateServerOpen(true)} className="rail-btn rail-action w-12 h-12 flex items-center justify-center text-2xl flex-none" style={{ background: 'var(--bg3)', color: 'var(--accent2)' }}>＋</button>
            <button aria-label="Discover" data-label="Discover" onClick={() => setView({ kind: 'discover' })} className={`rail-btn rail-action w-12 h-12 flex items-center justify-center text-xl flex-none ${view.kind === 'discover' ? 'rail-active' : ''}`} style={{ background: 'var(--bg3)' }}>🧭</button>
            <span className="flex-1" />
            {me.isSiteAdmin && <button aria-label="サイト管理" data-label="サイト管理" onClick={() => setView({ kind: 'admin' })} className={`rail-btn rail-action w-12 h-12 flex items-center justify-center text-xl flex-none ${view.kind === 'admin' ? 'rail-active' : ''}`} style={{ background: 'var(--bg3)' }}>🛡️</button>}
            <button aria-label="設定" data-label="設定" onClick={() => setView({ kind: 'settings' })} className={`rail-btn rail-action w-12 h-12 flex items-center justify-center text-xl flex-none ${view.kind === 'settings' ? 'rail-active' : ''}`} style={{ background: 'var(--bg3)' }}>⚙️</button>
          </nav>

          {/* リストペイン */}
          <aside className={`${mobilePane === 'list' ? 'flex w-full' : 'hidden'} sm:flex sm:w-64 flex-col flex-none min-h-0`} style={{ background: 'var(--bg2)', borderRight: '1px solid var(--border)' }}>
            <div className="px-4 py-3 flex items-center gap-2 flex-none" style={{ borderBottom: '1px solid var(--border)' }}>
              <Logo size={30} /><span className="font-black">tokukama <span style={{ color: 'var(--accent2)' }}>Connect</span></span>
            </div>
            <div className="flex-1 overflow-y-auto p-2 min-h-0">
              {navItems.map(([kind, icon, label, badge]) => (
                <button key={kind} className={`navitem ${view.kind === kind ? 'active' : ''}`} onClick={() => setView({ kind })}>
                  <span>{icon}</span><span className="flex-1">{label}</span>
                  {!!badge && <span className="chip badge-pop" style={{ background: 'var(--danger)', color: '#fff' }}>{badge}</span>}
                </button>
              ))}
              <div className="flex items-center px-2 pt-4 pb-1">
                <span className="text-xs font-bold flex-1" style={{ color: 'var(--muted)' }}>サーバー</span>
                <button className="icon-btn" style={{ width: 24, height: 24 }} title="サーバーを作成" onClick={() => setCreateServerOpen(true)}>＋</button>
              </div>
              {servers.length === 0 && <p className="text-sm px-2" style={{ color: 'var(--muted)' }}>サーバーがありません</p>}
              {servers.map((s) => (
                <button key={s.id} className={`navitem ${view.kind === 'server' && String(view.serverId) === String(s.id) ? 'active' : ''}`} onClick={() => openServer(s.id)}>
                  {s.iconUrl ? <img src={resolveUrl(s.iconUrl)} alt="" className="w-7 h-7 rounded-lg object-cover flex-none" />
                    : <span className="w-7 h-7 rounded-lg flex items-center justify-center text-xs font-black text-white flex-none" style={{ background: 'var(--accent)' }}>{(s.name || '?').slice(0, 1)}</span>}
                  <span className="truncate flex-1">{s.name}</span>
                  {s.isOfficial && <span className="chip" style={{ color: 'var(--accent2)' }}>公式</span>}
                </button>
              ))}
              <div className="flex items-center px-2 pt-4 pb-1">
                <span className="text-xs font-bold flex-1" style={{ color: 'var(--muted)' }}>ダイレクトメッセージ</span>
                <button className="icon-btn" style={{ width: 24, height: 24 }} title="新しいDM（フレンドから）" onClick={() => setView({ kind: 'friends' })}>＋</button>
              </div>
              {dms.length === 0 && <p className="text-sm px-2" style={{ color: 'var(--muted)' }}>DMはまだありません</p>}
              {dms.map((dm) => (
                <button key={dm.id} className={`navitem ${view.kind === 'dm' && String(view.dm?.id) === String(dm.id) ? 'active' : ''}`} onClick={() => openDm(dm)}>
                  {dmPeer(dm) && !(dm.users || dm.members || []).length ? null : null}
                  <Avatar user={dmPeer(dm) || { displayName: dmName(dm) }} size={30} showStatus={!!dmPeer(dm)} />
                  <span className="truncate flex-1">{dmName(dm)}</span>
                  {!!(unread.dms?.[dm.id] || dm.unread) && <span className="chip badge-pop" style={{ background: 'var(--danger)', color: '#fff' }}>{unread.dms?.[dm.id] || dm.unread}</span>}
                </button>
              ))}
            </div>
            {/* ユーザーパネル */}
            <div className="flex items-center gap-2 px-3 py-2.5 flex-none" style={{ borderTop: '1px solid var(--border)', background: 'var(--bg3)' }}>
              <Avatar user={me} size={38} showStatus onClick={() => setProfile(me)} />
              <div className="flex-1 min-w-0">
                <div className="font-bold text-sm truncate">{uname(me)}</div>
                <select className="text-xs bg-transparent outline-none cursor-pointer max-w-full" style={{ color: 'var(--muted)' }} value={me.status || 'online'}
                  title="ステータスを変更"
                  onChange={async (e) => {
                    const status = e.target.value;
                    setMe({ ...me, status });
                    try { await patch('/api/me', { status }); } catch (ex: Any) { toast(ex.message, 'error'); }
                  }}>
                  <option value="online">🟢 オンライン</option><option value="idle">🟡 退席中</option>
                  <option value="dnd">🔴 取り込み中</option><option value="invisible">⚪ オフライン表示</option>
                </select>
              </div>
              <button className="icon-btn" title="AIアシスタント" onClick={() => setAiOpen(true)}>✨</button>
              {me.isSiteAdmin && <button className="icon-btn" title="サイト管理" onClick={() => setView({ kind: 'admin' })}>🛡️</button>}
              <button className="icon-btn" title="設定" onClick={() => setView({ kind: 'settings' })}>⚙️</button>
              <button className="icon-btn" title="ログアウト" onClick={logout}>🚪</button>
            </div>
          </aside>

          {/* メイン */}
          <main key={`${view.kind}-${view.serverId || ''}-${view.dm?.id || ''}`} className={`view-fade ${mobilePane === 'main' ? 'flex' : 'hidden'} sm:flex flex-1 min-w-0 min-h-0 flex-col`} style={{ background: 'var(--bg)' }}>
            {view.kind === 'home' && <Home />}
            {view.kind === 'discover' && <Discover />}
            {view.kind === 'board' && <Board />}
            {view.kind === 'events' && <Events />}
            {view.kind === 'recruits' && <Recruits />}
            {view.kind === 'friends' && <Friends />}
            {view.kind === 'notifications' && <Notifications />}
            {view.kind === 'settings' && <Settings />}
            {view.kind === 'admin' && <Admin />}
            {view.kind === 'server' && <ServerView key={view.serverId} serverId={view.serverId} channelId={view.channelId} />}
            {view.kind === 'dm' && view.dm && <ChatView key={view.dm.id} dm={view.dm} members={friends} canManage={false} customEmojis={[]} />}
          </main>
        </div>

        {/* スマホ下部ナビ */}
        <nav className="sm:hidden flex flex-none" style={{ background: 'var(--bg2)', borderTop: '1px solid var(--border)', paddingBottom: 'env(safe-area-inset-bottom)' }}>
          {[
            ['🏠', 'ホーム', () => setView({ kind: 'home' }), view.kind === 'home' && mobilePane === 'main'],
            ['💬', 'チャット', () => setMobilePane('list'), mobilePane === 'list'],
            ['🧭', '探す', () => setView({ kind: 'discover' }), view.kind === 'discover'],
            ['🔔', '通知', () => setView({ kind: 'notifications' }), view.kind === 'notifications'],
            ['⚙️', '設定', () => setView({ kind: 'settings' }), view.kind === 'settings'],
          ].map(([icon, label, fn, active]: Any) => (
            <button key={label} className="flex-1 flex flex-col items-center py-2 text-xs relative" style={{ color: active ? 'var(--accent2)' : 'var(--muted)' }} onClick={fn}>
              <span className={`text-xl ${active ? 'nav-pop' : ''}`}>{icon}</span>{label}
              {label === '通知' && unreadNotifs > 0 && <span className="absolute top-1 right-1/4 chip badge-pop" style={{ background: 'var(--danger)', color: '#fff' }}>{unreadNotifs}</span>}
            </button>
          ))}
        </nav>
      </div>

      {profile && <ProfileModal user={profile} onClose={() => setProfile(null)} />}
      {aiOpen && <AiPanel onClose={() => setAiOpen(false)} />}
      {createServerOpen && <CreateServer onClose={() => setCreateServerOpen(false)} />}
      {invite && (
        <Modal title="サーバーへの招待" onClose={() => { setInvite(null); history.replaceState(null, '', '/'); }}>
          <div className="flex flex-col items-center text-center gap-3">
            {invite.iconUrl ? <img src={resolveUrl(invite.iconUrl)} alt="" className="w-20 h-20 rounded-3xl object-cover" />
              : <span className="w-20 h-20 rounded-3xl flex items-center justify-center text-3xl font-black text-white" style={{ background: 'var(--accent)' }}>{(invite.name || '?').slice(0, 1)}</span>}
            <div className="font-black text-xl">{invite.name}</div>
            {invite.description && <p className="text-sm" style={{ color: 'var(--muted)' }}>{invite.description}</p>}
            <div className="text-sm" style={{ color: 'var(--muted)' }}>メンバー {invite.memberCount ?? '-'}人</div>
            <div className="flex gap-2 mt-2">
              <button className="btn btn-ghost" onClick={() => { setInvite(null); history.replaceState(null, '', '/'); }}>参加しない</button>
              <button className="btn btn-accent px-6" onClick={async () => {
                try {
                  const r = await post(`/api/invite/${encodeURIComponent(inviteCode!)}/join`);
                  toast(`「${invite.name}」に参加しました`);
                  setInvite(null); history.replaceState(null, '', '/');
                  await refreshMe();
                  openServer((r.server || invite).id);
                } catch (e: Any) { toast(e.message, 'error'); }
              }}>参加する</button>
            </div>
          </div>
        </Modal>
      )}
      {/* トースト */}
      <div className="fixed bottom-20 sm:bottom-6 right-4 z-[60] flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] sm:w-auto">
        {toasts.map((t) => (
          <div key={t.id} className="toast-in card px-4 py-3 text-sm font-semibold shadow-lg" style={{ background: t.type === 'error' ? 'var(--danger)' : 'var(--bg3)', color: t.type === 'error' ? '#fff' : 'var(--text)', borderColor: 'var(--border)' }}>
            {t.msg}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
