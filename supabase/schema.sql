-- =====================================================================
-- Connect 2.0 / tokukama — Supabase (PostgreSQL) 移行用スキーマ
-- =====================================================================
--
-- メールアドレスは Supabase Auth（auth.users）側でのみ管理し、
-- 公開プロフィール（public.profiles 等）には一切含めない。
-- アプリのAPI/UI/管理画面が参照するのは profiles のみであり、
-- 他ユーザーのメールアドレスを取得する経路を作らない。
-- 初期サイト管理人は、Auth側メールと環境変数 ADMIN_EMAIL の
-- サーバー側照合（Edge Function / バックエンド）で付与する。
-- 実メールアドレス・実キーをこのファイルに書かないこと。
--
--
-- 1. Supabase プロジェクトを作成する（無料枠の容量・停止条件を確認）。
-- 2. SQL Editor でこのファイルを実行する。
-- 3. Auth 設定: Email プロバイダ有効化、必要なら Google プロバイダ設定。
-- リダイレクトURLに公開URL（例 https://tokukama.com）を登録。
-- 4. Storage バケット "uploads" を作成（公開読み取り、書き込みは認証済みのみ、
-- ファイルサイズ上限 25MB をバケット設定でも指定）。
-- 5. 既存 SQLite データを移す場合は、users → auth.users + profiles、
-- その他テーブルは本スキーマへ INSERT する移行スクリプトを別途用意する
-- （パスワードハッシュ形式が異なるため、移行時は再設定フロー推奨）。
-- 6. フロント/API層を Supabase クライアント（Auth/DB/Realtime/Storage）
-- 直結、または常駐バックエンド経由に書き換える。現行 Node サーバーの
-- ままでは Supabase を使わない（＝このSQLだけでは移行完了にならない）。
-- 7. RLS ポリシーを実データで検証してから公開する。特に
-- 「他人のメールが取れない」「非メンバーがメッセージを読めない」
-- 「管理操作が権限者のみ」を必ずテストすること。
--
-- RLSポリシーは出発点であり、本番前に要件に合わせて見直すこと。
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- プロフィール（公開形。メールは含めない）
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
id uuid primary key references auth.users (id) on delete cascade,
username text not null unique check (username ~ '^[A-Za-z0-9_.-]{3,24}$'),
display_name text not null default '',
avatar_url text,
banner_url text,
bio text not null default '',
color text,
link text,
status text not null default 'online',
custom_status text,
is_site_admin boolean not null default false,
is_banned boolean not null default false,
theme text,
settings jsonb not null default '{}'::jsonb,
created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- サーバー / チャンネル / メンバー / ロール
-- ---------------------------------------------------------------------
create table if not exists public.servers (
id uuid primary key default gen_random_uuid(),
name text not null,
description text not null default '',
icon_url text,
banner_url text,
owner_id uuid references public.profiles (id) on delete set null,
is_public boolean not null default false,
is_official boolean not null default false,
category text,
tags text[] not null default '{}',
invite_code text unique,
welcome_message text,
bot_enabled boolean not null default false,
created_at timestamptz not null default now()
);

create table if not exists public.channels (
id uuid primary key default gen_random_uuid(),
server_id uuid not null references public.servers (id) on delete cascade,
name text not null,
type text not null default 'text'
check (type in ('text','voice','announce','forum','media','stage')),
topic text,
category text,
position int not null default 0,
created_at timestamptz not null default now()
);

create table if not exists public.server_members (
server_id uuid not null references public.servers (id) on delete cascade,
user_id uuid not null references public.profiles (id) on delete cascade,
role text not null default 'member', -- owner | admin | member 等（詳細権限は roles 参照）
timeout_until timestamptz,
joined_at timestamptz not null default now(),
primary key (server_id, user_id)
);

create table if not exists public.server_bans (
server_id uuid not null references public.servers (id) on delete cascade,
user_id uuid not null references public.profiles (id) on delete cascade,
created_at timestamptz not null default now(),
primary key (server_id, user_id)
);

create table if not exists public.roles (
id uuid primary key default gen_random_uuid(),
server_id uuid not null references public.servers (id) on delete cascade,
name text not null,
color text,
permissions jsonb not null default '{}'::jsonb,
created_at timestamptz not null default now()
);

create table if not exists public.member_roles (
server_id uuid not null,
user_id uuid not null,
role_id uuid not null references public.roles (id) on delete cascade,
primary key (server_id, user_id, role_id),
foreign key (server_id, user_id)
references public.server_members (server_id, user_id) on delete cascade
);

-- ---------------------------------------------------------------------
-- メッセージ（チャンネル / DM 共通形）
-- author_id が null の行は自動応答等のシステムメッセージ（アカウントを作らない）
-- ---------------------------------------------------------------------
create table if not exists public.messages (
id uuid primary key default gen_random_uuid(),
channel_id uuid references public.channels (id) on delete cascade,
dm_id uuid, -- FK は dms 作成後に追加（下部）
author_id uuid references public.profiles (id) on delete set null,
author_name text, -- システムメッセージ表示名（例「自動応答」）
content text not null default '',
reply_to_id uuid references public.messages (id) on delete set null,
attachment jsonb, -- {url,name,mime,size}
poll jsonb, -- {question,options,multiple,anonymous,endsAt}
pinned boolean not null default false,
created_at timestamptz not null default now(),
edited_at timestamptz,
check (channel_id is not null or dm_id is not null)
);
create index if not exists messages_channel_created_idx
on public.messages (channel_id, created_at desc);
create index if not exists messages_dm_created_idx
on public.messages (dm_id, created_at desc);

create table if not exists public.message_reactions (
message_id uuid not null references public.messages (id) on delete cascade,
user_id uuid not null references public.profiles (id) on delete cascade,
emoji text not null,
primary key (message_id, user_id, emoji)
);

create table if not exists public.poll_votes (
message_id uuid not null references public.messages (id) on delete cascade,
user_id uuid not null references public.profiles (id) on delete cascade,
option_index int not null,
primary key (message_id, user_id, option_index)
);

create table if not exists public.reports (
id uuid primary key default gen_random_uuid(),
server_id uuid references public.servers (id) on delete cascade,
message_id uuid references public.messages (id) on delete set null,
reporter_id uuid references public.profiles (id) on delete set null,
reason text not null default '',
resolved boolean not null default false,
created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- フレンド / ブロック / ミュート / DM
-- ---------------------------------------------------------------------
create table if not exists public.friendships (
user_id uuid not null references public.profiles (id) on delete cascade,
friend_id uuid not null references public.profiles (id) on delete cascade,
status text not null default 'pending' check (status in ('pending','accepted')),
created_at timestamptz not null default now(),
primary key (user_id, friend_id),
check (user_id <> friend_id)
);

create table if not exists public.blocks (
user_id uuid not null references public.profiles (id) on delete cascade,
blocked_id uuid not null references public.profiles (id) on delete cascade,
primary key (user_id, blocked_id)
);

create table if not exists public.mutes (
user_id uuid not null references public.profiles (id) on delete cascade,
muted_id uuid not null references public.profiles (id) on delete cascade,
primary key (user_id, muted_id)
);

create table if not exists public.dms (
id uuid primary key default gen_random_uuid(),
name text,
created_at timestamptz not null default now()
);

create table if not exists public.dm_members (
dm_id uuid not null references public.dms (id) on delete cascade,
user_id uuid not null references public.profiles (id) on delete cascade,
primary key (dm_id, user_id)
);

alter table public.messages
add constraint messages_dm_fk foreign key (dm_id)
references public.dms (id) on delete cascade;

-- ---------------------------------------------------------------------
-- モデレーション / サーバー設定
-- ---------------------------------------------------------------------
create table if not exists public.audit_logs (
id uuid primary key default gen_random_uuid(),
server_id uuid not null references public.servers (id) on delete cascade,
actor_id uuid references public.profiles (id) on delete set null,
action text not null,
detail jsonb not null default '{}'::jsonb,
created_at timestamptz not null default now()
);

create table if not exists public.ng_words (
server_id uuid not null references public.servers (id) on delete cascade,
word text not null,
primary key (server_id, word)
);

create table if not exists public.bot_rules (
id uuid primary key default gen_random_uuid(),
server_id uuid not null references public.servers (id) on delete cascade,
trigger text not null,
response text not null,
created_at timestamptz not null default now()
);

create table if not exists public.custom_emojis (
id uuid primary key default gen_random_uuid(),
server_id uuid not null references public.servers (id) on delete cascade,
name text not null,
url text not null,
unique (server_id, name)
);

-- ---------------------------------------------------------------------
-- サイトお知らせ / 通知
-- ---------------------------------------------------------------------
create table if not exists public.announcements (
id uuid primary key default gen_random_uuid(),
title text not null,
body text not null default '',
kind text not null default 'info' check (kind in ('info','update','maintenance')),
publish_at timestamptz,
starts_at timestamptz,
ends_at timestamptz,
recurrence text not null default 'none' check (recurrence in ('none','daily','weekly')),
banner text,
created_by uuid references public.profiles (id) on delete set null,
created_at timestamptz not null default now()
);

create table if not exists public.notifications (
id uuid primary key default gen_random_uuid(),
user_id uuid not null references public.profiles (id) on delete cascade,
kind text not null,
payload jsonb not null default '{}'::jsonb,
read_at timestamptz,
created_at timestamptz not null default now()
);
create index if not exists notifications_user_idx
on public.notifications (user_id, created_at desc);

-- ---------------------------------------------------------------------
-- 掲示板 / イベント / ゲーム募集
-- ---------------------------------------------------------------------
create table if not exists public.posts (
id uuid primary key default gen_random_uuid(),
author_id uuid not null references public.profiles (id) on delete cascade,
title text not null,
body text not null default '',
tags text[] not null default '{}',
created_at timestamptz not null default now()
);

create table if not exists public.post_comments (
id uuid primary key default gen_random_uuid(),
post_id uuid not null references public.posts (id) on delete cascade,
author_id uuid not null references public.profiles (id) on delete cascade,
body text not null,
created_at timestamptz not null default now()
);

create table if not exists public.post_likes (
post_id uuid not null references public.posts (id) on delete cascade,
user_id uuid not null references public.profiles (id) on delete cascade,
primary key (post_id, user_id)
);

create table if not exists public.post_bookmarks (
post_id uuid not null references public.posts (id) on delete cascade,
user_id uuid not null references public.profiles (id) on delete cascade,
primary key (post_id, user_id)
);

create table if not exists public.events (
id uuid primary key default gen_random_uuid(),
organizer_id uuid not null references public.profiles (id) on delete cascade,
title text not null,
description text not null default '',
starts_at timestamptz,
created_at timestamptz not null default now()
);

create table if not exists public.event_participants (
event_id uuid not null references public.events (id) on delete cascade,
user_id uuid not null references public.profiles (id) on delete cascade,
primary key (event_id, user_id)
);

create table if not exists public.recruits (
id uuid primary key default gen_random_uuid(),
organizer_id uuid not null references public.profiles (id) on delete cascade,
title text not null,
description text not null default '',
capacity int,
closed boolean not null default false,
created_at timestamptz not null default now()
);

create table if not exists public.recruit_applications (
recruit_id uuid not null references public.recruits (id) on delete cascade,
user_id uuid not null references public.profiles (id) on delete cascade,
approved boolean not null default false,
created_at timestamptz not null default now(),
primary key (recruit_id, user_id)
);

-- =====================================================================
-- RLS（Row Level Security）
-- 原則:
-- - profiles は公開読み取り可（メールを含まないため）。
-- 更新は本人のみ。is_site_admin / is_banned の変更は
-- service_role（サーバー側）のみ可能とし、一般ポリシーでは許可しない。
-- - サーバー内データはメンバーのみ読み書き可。
-- - DM は参加者のみ。
-- - 通知は本人のみ。
-- - お知らせの作成・変更はサイト管理人のみ（判定は profiles.is_site_admin）。
-- 細かな権限（ロール別 permissions、タイムアウト、NGワード等）は
-- アプリ層／Edge Function でも検証すること。RLSだけで全てを賄わない。
-- =====================================================================

-- ヘルパー関数（RLS再帰回避のため security definer）
create or replace function public.is_server_member(sid uuid)
returns boolean language sql security definer stable as $$
select exists (
select 1 from public.server_members
where server_id = sid and user_id = auth.uid()
);
$$;

create or replace function public.is_site_admin()
returns boolean language sql security definer stable as $$
select coalesce(
(select is_site_admin from public.profiles where id = auth.uid()), false);
$$;

alter table public.profiles enable row level security;
alter table public.servers enable row level security;
alter table public.channels enable row level security;
alter table public.server_members enable row level security;
alter table public.server_bans enable row level security;
alter table public.roles enable row level security;
alter table public.member_roles enable row level security;
alter table public.messages enable row level security;
alter table public.message_reactions enable row level security;
alter table public.poll_votes enable row level security;
alter table public.reports enable row level security;
alter table public.friendships enable row level security;
alter table public.blocks enable row level security;
alter table public.mutes enable row level security;
alter table public.dms enable row level security;
alter table public.dm_members enable row level security;
alter table public.audit_logs enable row level security;
alter table public.ng_words enable row level security;
alter table public.bot_rules enable row level security;
alter table public.custom_emojis enable row level security;
alter table public.announcements enable row level security;
alter table public.notifications enable row level security;
alter table public.posts enable row level security;
alter table public.post_comments enable row level security;
alter table public.post_likes enable row level security;
alter table public.post_bookmarks enable row level security;
alter table public.events enable row level security;
alter table public.event_participants enable row level security;
alter table public.recruits enable row level security;
alter table public.recruit_applications enable row level security;

-- profiles: 公開読み取り（メールなし）、本人更新のみ
create policy profiles_select on public.profiles
for select using (true);
create policy profiles_insert_self on public.profiles
for insert with check (id = auth.uid());
create policy profiles_update_self on public.profiles
for update using (id = auth.uid()) with check (id = auth.uid());
-- 注意: is_site_admin 等の自己昇格を防ぐため、本番では列レベル権限
-- （revoke update (is_site_admin, is_banned)...）かトリガーで保護すること。

-- servers: 公開サーバー or メンバー or サイト管理人が閲覧可
create policy servers_select on public.servers
for select using (is_public or public.is_server_member(id) or public.is_site_admin());
create policy servers_insert on public.servers
for insert with check (owner_id = auth.uid());
create policy servers_update on public.servers
for update using (owner_id = auth.uid() or public.is_site_admin());
create policy servers_delete on public.servers
for delete using ((owner_id = auth.uid() or public.is_site_admin()) and not is_official);

-- channels / members / roles 等: メンバー閲覧、変更はオーナー／サイト管理人
-- （ロール別権限の細分化はアプリ層で検証）
create policy channels_select on public.channels
for select using (public.is_server_member(server_id));
create policy channels_write on public.channels
for all using (
exists (select 1 from public.servers s
where s.id = server_id and s.owner_id = auth.uid())
or public.is_site_admin());

create policy members_select on public.server_members
for select using (public.is_server_member(server_id) or user_id = auth.uid());
create policy members_insert_self on public.server_members
for insert with check (user_id = auth.uid());
create policy members_delete on public.server_members
for delete using (
user_id = auth.uid()
or exists (select 1 from public.servers s
where s.id = server_id and s.owner_id = auth.uid())
or public.is_site_admin());

create policy roles_select on public.roles
for select using (public.is_server_member(server_id));
create policy roles_write on public.roles
for all using (
exists (select 1 from public.servers s
where s.id = server_id and s.owner_id = auth.uid())
or public.is_site_admin());

create policy member_roles_select on public.member_roles
for select using (public.is_server_member(server_id));
create policy member_roles_write on public.member_roles
for all using (
exists (select 1 from public.servers s
where s.id = server_id and s.owner_id = auth.uid())
or public.is_site_admin());

-- messages: チャンネルはメンバー、DMは参加者のみ。投稿は本人名義のみ
create policy messages_select on public.messages
for select using (
(channel_id is not null and exists (
select 1 from public.channels c
where c.id = channel_id and public.is_server_member(c.server_id)))
or (dm_id is not null and exists (
select 1 from public.dm_members d
where d.dm_id = dm_id and d.user_id = auth.uid())));
create policy messages_insert on public.messages
for insert with check (
author_id = auth.uid()
and ((channel_id is not null and exists (
select 1 from public.channels c
where c.id = channel_id and public.is_server_member(c.server_id)))
or (dm_id is not null and exists (
select 1 from public.dm_members d
where d.dm_id = dm_id and d.user_id = auth.uid()))));
create policy messages_update_own on public.messages
for update using (author_id = auth.uid());
create policy messages_delete on public.messages
for delete using (author_id = auth.uid() or public.is_site_admin());

create policy reactions_select on public.message_reactions
for select using (true);
create policy reactions_write_own on public.message_reactions
for all using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy poll_votes_select on public.poll_votes
for select using (true);
create policy poll_votes_write_own on public.poll_votes
for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- reports: 投稿は本人、閲覧・対応はサイト管理人（サーバー管理者への拡張はアプリ層）
create policy reports_insert on public.reports
for insert with check (reporter_id = auth.uid());
create policy reports_admin on public.reports
for select using (public.is_site_admin());
create policy reports_admin_update on public.reports
for update using (public.is_site_admin());

-- friendships / blocks / mutes: 当事者のみ
create policy friendships_party on public.friendships
for all using (user_id = auth.uid() or friend_id = auth.uid())
with check (user_id = auth.uid());
create policy blocks_own on public.blocks
for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy mutes_own on public.mutes
for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- DM: 参加者のみ
create policy dms_party on public.dms
for select using (exists (
select 1 from public.dm_members d
where d.dm_id = id and d.user_id = auth.uid()));
create policy dms_insert on public.dms
for insert with check (auth.uid() is not null);
create policy dm_members_party on public.dm_members
for select using (exists (
select 1 from public.dm_members d
where d.dm_id = dm_id and d.user_id = auth.uid()));
create policy dm_members_insert on public.dm_members
for insert with check (auth.uid() is not null);

-- モデレーション系: メンバー閲覧（audit/ng/bot/emoji）、変更はオーナー／管理人
create policy audit_select on public.audit_logs
for select using (public.is_server_member(server_id));
create policy ng_words_select on public.ng_words
for select using (public.is_server_member(server_id));
create policy bot_rules_select on public.bot_rules
for select using (public.is_server_member(server_id));
create policy emojis_select on public.custom_emojis
for select using (public.is_server_member(server_id));
create policy server_bans_admin on public.server_bans
for all using (
exists (select 1 from public.servers s
where s.id = server_id and s.owner_id = auth.uid())
or public.is_site_admin());

-- announcements: 公開済みは全員閲覧可、作成・変更はサイト管理人のみ
create policy announcements_select on public.announcements
for select using (publish_at is null or publish_at <= now() or public.is_site_admin());
create policy announcements_admin_write on public.announcements
for all using (public.is_site_admin()) with check (public.is_site_admin());

-- notifications: 本人のみ（作成はサーバー側 service_role 想定）
create policy notifications_own on public.notifications
for select using (user_id = auth.uid());
create policy notifications_update_own on public.notifications
for update using (user_id = auth.uid());

-- 掲示板 / イベント / 募集: 閲覧は認証済み、書き込みは本人
create policy posts_select on public.posts
for select using (auth.uid() is not null);
create policy posts_write_own on public.posts
for all using (author_id = auth.uid()) with check (author_id = auth.uid());
create policy post_comments_select on public.post_comments
for select using (auth.uid() is not null);
create policy post_comments_write_own on public.post_comments
for all using (author_id = auth.uid()) with check (author_id = auth.uid());
create policy post_likes_own on public.post_likes
for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy post_bookmarks_own on public.post_bookmarks
for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy events_select on public.events
for select using (auth.uid() is not null);
create policy events_write_own on public.events
for all using (organizer_id = auth.uid()) with check (organizer_id = auth.uid());
create policy event_participants_own on public.event_participants
for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy recruits_select on public.recruits
for select using (auth.uid() is not null);
create policy recruits_write_own on public.recruits
for all using (organizer_id = auth.uid()) with check (organizer_id = auth.uid());
create policy recruit_applications_party on public.recruit_applications
for all using (
user_id = auth.uid()
or exists (select 1 from public.recruits r
where r.id = recruit_id and r.organizer_id = auth.uid()))
with check (user_id = auth.uid());

-- =====================================================================
-- 補足
-- - Realtime を使う場合は対象テーブルを supabase_realtime publication に追加。
-- - 予約アナウンスのタイマー処理は pg_cron / Edge Function スケジュール等で代替。
-- - 通話シグナリングは Realtime Broadcast 等への置き換えが必要（メッシュ上限8人は維持）。
-- =====================================================================
