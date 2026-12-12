# Connect 2.0 / tokukama 内部API仕様（実装者向け）

## 絶対条件
- 実メールアドレスを UI/API/ログ/コード/README に一切出さない。users.email はDB内部のみ。APIのユーザーオブジェクトに email フィールドを含めない（自分の設定画面用に `emailMasked` のみ可。例 `a***@example.com` ではなくドメインも伏せて `a***@***`）。
- 初期サイト管理人は環境変数 `ADMIN_EMAIL` と登録メールのサーバー側照合で自動付与。.env.example はプレースホルダのみ。
- AI/Botのダミーアカウント・ダミーサーバーを作らない。初期サーバーは「tokukama公式サーバー」のみで、登録時に自動参加。公式サーバーには #お知らせ #雑談 #自己紹介 テキスト、#ボイス ラウンジ等のチャンネル。
- ダミーボタン禁止。外部設定が必要なもの（Googleログイン/SMTP/TURN/AI外部API）は未設定時に理由を表示して無効化。

## 技術
- server/index.mjs: Node標準http + ws + node:sqlite。静的配信 dist/、SPAフォールバック、/uploads/ 配信、/invite/:code はSPAへ。
- 認証: scrypt+salt、セッションCookie httpOnly SameSite=Lax、CSRF対策として変更系リクエストに `X-Connect-Client: 1` ヘッダ必須＋Originチェック（Originがあれば同一ホストのみ）。
- レート制限: 認証系・投稿系に簡易IP/ユーザー制限。
- アップロード: POST /api/upload multipart/form-data（自前パース可。base64 JSON方式でも可だがフロントと統一すること → 本仕様では JSON {name,mime,dataBase64} 方式、最大25MB、許可拡張子検証、ランダムファイル名、/uploads/<name> で配信）。レスポンス {url,name,mime,size}。
- 環境変数: PORT(既定3000), ADMIN_EMAIL, DATA_DIR(既定 ./data), UPLOAD_DIR(既定 ./uploads), MAX_UPLOAD_MB(25), TURN_URL/TURN_USERNAME/TURN_CREDENTIAL, GOOGLE_CLIENT_ID/SECRET, SMTP_URL, AI_API_KEY/AI_API_URL。
- GET /api/config → {googleEnabled, smtpEnabled, aiEnabled, turn:{urls,username,credential}|null, maxUploadMb, siteName}

## ユーザーオブジェクト（公開形）
{id, username, displayName, avatarUrl, bannerUrl, bio, color, link, status, customStatus, isSiteAdmin, createdAt, online}
自分の場合のみ追加: {emailMasked, theme, settings}

## REST API（全てJSON、エラー {error:"日本語メッセージ"}）
認証:
- POST /api/auth/register {username,displayName,email,password} → {user} +Cookie。usernameは英数_.- 3-24文字、重複不可。公式サーバー自動参加＋歓迎通知。
- POST /api/auth/login {emailOrUsername,password} → {user}
- POST /api/auth/logout
- GET /api/me → {user, servers, friends, friendRequests, dms, notifications, unread}
- PATCH /api/me {displayName,bio,color,link,status,customStatus,avatarUrl,bannerUrl,theme,settings}
- POST /api/me/password {currentPassword,newPassword}
- DELETE /api/me {password}
- GET /api/me/login-history
- POST /api/auth/forgot {email} → SMTP未設定なら503 {error:"メール送信が未設定です…"}。設定時も存在有無を漏らさない文面。
- GET /api/auth/google → 未設定なら503理由。設定時はOAuth開始（実装可能な範囲で。最低限、未設定理由表示と手順はREADME）。

サーバー/チャンネル:
- GET /api/servers/mine / GET /api/discover?q=&category= （公開サーバー一覧、メンバー数、参加済みフラグ）
- POST /api/servers {name,description,public,category,tags,iconUrl,bannerUrl} 作成時に #一般 #お知らせ #ボイス 等を自動作成、作成者がオーナー
- GET /api/servers/:id → {server, channels, members(公開ユーザー形+role), roles, myRole, myPermissions}
- PATCH /api/servers/:id（権限要）/ DELETE /api/servers/:id（オーナー/サイト管理人のみ、公式サーバーは削除不可）
- POST /api/servers/:id/join（公開のみ）/ POST /api/servers/:id/leave（公式は退出可だが再参加可、オーナーは移譲が必要）
- POST /api/servers/:id/transfer {userId}
- GET /api/invite/:code → {server概要} / POST /api/invite/:code/join
- POST /api/servers/:id/invite/regenerate（招待権限）
- POST /api/servers/:id/channels {name,type(text|voice|announce|forum|media|stage),topic,category}
- PATCH /api/channels/:id / DELETE /api/channels/:id / POST /api/servers/:id/channels/reorder {ids}

メッセージ:
- GET /api/channels/:id/messages?before=&q= （メンバー権限要、最大100件、古い順）
- POST /api/channels/:id/messages {content,replyToId,attachment,poll{question,options,multiple,anonymous,endsAt}}
- PATCH /api/messages/:id / DELETE /api/messages/:id（本人or管理権限）
- POST /api/messages/:id/react {emoji}（トグル）
- POST /api/messages/:id/pin（トグル、管理権限）
- POST /api/messages/:id/vote {optionIndex}
- POST /api/messages/:id/report {reason}
- GET /api/servers/:id/search?q= メッセージ検索
- メンション @username で通知作成。NGワードは投稿拒否（サーバー設定）。タイムアウト中・BAN済みは投稿不可。Botルール自動返信はシステムメッセージとして投稿（アカウントは作らず author は null で authorName="自動応答" 表示）。

フレンド/DM:
- GET /api/users/search?q= （username/displayName部分一致、メール検索不可）
- POST /api/friends/request {userId} / POST /api/friends/:userId/accept / DELETE /api/friends/:userId
- POST /api/blocks/:userId（トグル）/ POST /api/mutes/:userId（トグル）
- GET /api/dms / POST /api/dms {userIds[],name?}（1人=個人、複数=グループ）
- GET /api/dms/:id/messages / POST /api/dms/:id/messages（上記メッセージと同形）

ロール/管理:
- POST /api/servers/:id/roles {name,color,permissions} / PATCH /api/roles/:id / DELETE /api/roles/:id
- POST /api/servers/:id/members/:userId/roles {roleIds}
- POST /api/servers/:id/members/:userId/kick | /ban | /unban | /timeout {minutes}
- GET /api/servers/:id/audit / GET /api/servers/:id/reports / POST /api/reports/:id/resolve
- GET/POST/DELETE /api/servers/:id/ngwords
- GET/POST /api/servers/:id/bot-rules {trigger,response}、歓迎メッセージ設定 PATCH /api/servers/:id/settings {welcomeMessage,botEnabled}
- GET/POST/DELETE /api/servers/:id/emojis {name,url} カスタム絵文字

サイト管理（isSiteAdmin必須、サーバー側検証）:
- GET /api/admin/overview {users,servers,announcements,reports}（メール含めない）
- POST /api/admin/announcements {title,body,kind(info|update|maintenance),publishAt,startsAt,endsAt,recurrence(none|daily|weekly),banner}
- PATCH/DELETE /api/admin/announcements/:id
- GET /api/announcements → 現在表示すべきもの（publishAt<=now、定期は次回表示計算をサーバー側で簡易判定。作成時に公式#お知らせへ投稿し、予約分は表示開始時に投稿するタイマー処理）
- POST /api/admin/users/:id/site-admin {grant:boolean}（ユーザー名/ID指定UI。自分自身の降格は不可）
- POST /api/admin/users/:id/ban {ban:boolean}

ホーム/通知/P1:
- GET /api/home → {friends, recentDms, servers, recommended, events, recruits, posts, notifications}
- GET /api/notifications / POST /api/notifications/read
- 掲示板: GET/POST /api/posts、POST /api/posts/:id/comments、POST /api/posts/:id/like（トグル）、POST /api/posts/:id/bookmark、PATCH/DELETE /api/posts/:id、GET /api/posts?q=&tag=
- イベント: GET/POST /api/events、POST /api/events/:id/join|cancel、DELETE /api/events/:id
- ゲーム募集: GET/POST /api/recruits、POST /api/recruits/:id/apply、POST /api/recruits/:id/approve {userId}、POST /api/recruits/:id/close
- AI: POST /api/ai {action:summary|faq|proofread|translate|draft, text} → 外部キー未設定時はルールベース簡易処理（要約=先頭文抽出、FAQ=定型、校正=空白/句読点整形、翻訳=未設定理由を正直に返す）。AIアカウントは作らない。

## WebSocket /ws（Cookie認証）
サーバー→クライアント: {type:'message',message} {type:'message:update'|'message:delete',...} {type:'typing',channelId,dmId,user} {type:'presence',userId,online,status} {type:'notification',notification} {type:'announcement',announcement} {type:'rtc',from,room,data} {type:'call:peers',room,peers} {type:'call:join'|'call:leave',room,user}
クライアント→サーバー: {type:'typing',channelId?,dmId?} {type:'call:join',room} {type:'call:leave',room} {type:'rtc',to,room,data} {type:'ping'}
通話roomは channelId。メッシュ上限8人をサーバーで制限し、超過時は {type:'call:full'}。

## フロント
- src/main.tsx, src/App.tsx（大きくなれば components分割可）, src/api.ts, src/index.css（Tailwind v4: @import "tailwindcss";）
- vite.config.ts: react + tailwind プラグイン、dev proxy /api,/ws,/uploads → localhost:3000
- 画面: 認証（ログイン/登録、Discord風だが独自ロゴ・配色）、アプリ（サーバーレール/サイドバー/メイン/メンバーリスト、スマホ下部ナビ）、ホーム、Discover、掲示板、イベント、ゲーム募集、管理パネル、設定、通話パネル（WebRTC: getUserMedia、画面共有getDisplayMedia、ミュート、参加者グリッド）
- テーマ: dark/light/black/blue/purple + カスタムカラー（CSS変数 --accent等、localStorage+サーバーsettings保存）
- Markdown: 自前で安全に変換（HTMLエスケープ後、太字/斜体/コード/コードブロック/リンク/引用/リスト/メンション強調）。dangerouslySetInnerHTMLはサニタイズ済み生成物のみ。
- PWA: public/manifest.webmanifest, public/sw.js, アイコンSVG。index.htmlにmanifest/theme-color。
- 未読バッジ、入力中表示、トースト/エラー表示、ローディング、空状態を実装。
