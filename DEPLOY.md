# インターネット公開ガイド（無料URL優先）

方針: **まず無料URLで公開し、ドメインは後で**。ドメイン購入は行いません。
「公開できたが見せかけ」になる方式は選ばないため、方式ごとにデータ永続化とリアルタイム通信が成立するかを正直に評価します。

## 方式比較

| 方式 | 無料URL | データ永続化 | リアルタイム(WebSocket) | 主な制限 | 評価 |
|---|---|---|---|---|---|
| 一時トンネル（cloudflared quick tunnel） | `*.trycloudflare.com` | ✅ 自ホストのSQLite/ファイルに保存 | ✅ | URLが起動ごとに変わる、ホストPC/VMの常時稼働が必要、帯域・可用性はホスト依存 | **即時テスト公開に最適** |
| Vercel（フロント）+ Render無料（バックエンド） | `*.vercel.app` + `*.onrender.com` | ❌ Render無料はファイルシステム揮発性。再起動/再デプロイでSQLite・アップロードが消える | ✅（常駐Nodeのため） | スリープ（初回アクセスが遅い）、データ消失 | テスト公開のみ。本運用不可 |
| Vercel単体（サーバーレス関数） | `*.vercel.app` | ❌ `/tmp` のSQLite・アップロードは揮発性。再デプロイ・インスタンス再生成で消える。複数インスタンス間でも共有されない | △ WebSocket不可。フロントが数秒間隔ポーリングで代替（通話・入力中表示は不可） | データ消失、アップロード上限3MB（関数リクエスト上限のため） | **無料URLテスト公開に使用可。本運用不可** |
| Cloudflare Pages単体 | `*.pages.dev` | ❌ 静的配信のみ。API・DBが動かない | ❌ | バックエンドが別途必須 | フロント配信専用 |
| Cloudflare Workersへ移植 | `*.workers.dev` | △ D1/R2へ移植すれば可能 | △ Durable Objectsで可能 | バックエンドの大幅書き換えが必要 | 将来の選択肢 |
| Supabase移行 + Vercel/Pagesフロント | `*.vercel.app` 等 | ✅ Postgres/Storage（無料枠内） | ✅ Supabase Realtime | API層の書き換えが必要（`supabase/schema.sql` 用意済み）。無料枠の容量・帯域上限、プロジェクト一時停止条件あり | **無料で本運用する本命** |
| 自己ホスト（自宅/VM）+ 後でドメイン | 後日 | ✅ | ✅ | 運用・セキュリティ更新を自分で行う | 本運用可 |

## 推奨手順

### 段階1: 仮URLで即時テスト公開（データが消えない）
```bash
npm install
npm run build
ADMIN_EMAIL=<管理人のメール> PUBLIC_URL=https://<仮URL> npm start   # ポート3000
# 別ターミナルで
cloudflared tunnel --url http://localhost:3000
```
表示された `https://*.trycloudflare.com` が仮URLです。URLは起動ごとに変わります。
APKのサーバーURL設定にこの仮URLを入れれば、スマホからも接続できます。

### 段階1.5: Vercel無料URLでテスト公開（単体デプロイ）
`api/index.mjs`（サーバーレス関数）＋ `vercel.json` の rewrites により、Vercel単体でフロント＋APIが動きます。トンネルが使えない環境でも無料URL（`*.vercel.app`）で公開テストできます。

手順:
1. Vercelにプロジェクトを作成し、このリポジトリ／フォルダをデプロイします（Framework: Vite、Build: `npm run build`、Output: `dist`。`vercel.json` が自動で使われます。Node.js は `package.json` の `engines` により 24 系が選ばれます）。
2. 環境変数を設定します（Production）:
   - `ADMIN_EMAIL`: 初期サイト管理人の照合用（値は公開しない。画面・APIには表示されません）
   - `PUBLIC_URL`: 発行された `https://<プロジェクト名>.vercel.app`
   - `TRUST_PROXY`: `1`
   - 任意: `MAX_UPLOAD_MB`（既定3。関数のリクエスト上限約4.5MBのため大きくしても失敗します）、`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`、`SMTP_URL`、`AI_API_KEY` / `AI_API_URL`、`TURN_URL` / `TURN_USERNAME` / `TURN_CREDENTIAL`（ただし通話自体がWS必須のためVercel単体では使えません）
   - `DATA_DIR` / `UPLOAD_DIR` は未設定で構いません（Vercel環境では自動で `/tmp` 配下になります）
   - `VITE_API_BASE_URL` / `CORS_ORIGINS` は同一オリジン構成のため不要です（設定しないでください）
3. デプロイ後、`https://<プロジェクト名>.vercel.app/healthz` が `{"ok":true}` を返すこと、登録→公式サーバー自動参加→メッセージ送受信（別ブラウザ／別アカウントで数秒以内に表示されること）を確認します。
4. APKを使う場合は、サーバーURL設定にこの無料URLを入れます。

制限（重要）:
- **データは揮発性**です。SQLiteとアップロードは `/tmp` に保存され、再デプロイやインスタンス再生成で消えます。複数インスタンスに分散するとアカウントやメッセージが見えたり見えなかったりする場合があります。**テスト公開専用で、本運用には使わないでください。**
- **WebSocketは使えません**。チャット・通知・未読はフロントのポーリング（チャット約3秒、通知等約5秒）で更新されます。**通話（音声・ビデオ・画面共有）と入力中表示は利用できません**（画面上にもその旨が表示されます）。
- アップロード上限は既定3MBです。予約アナウンスは関数が起動したタイミングでのみ処理されます。
- 本運用は段階3（Supabase移行）または自己ホスト＋ドメインで行ってください。

### 段階2: 無料URLで常時公開（テスト用、データ消失リスクあり）
1. バックエンドを Render にデプロイ（`render.yaml` 使用）。環境変数 `ADMIN_EMAIL`、`PUBLIC_URL=https://<アプリ名>.onrender.com`、`CORS_ORIGINS=https://<プロジェクト名>.vercel.app` を設定。
2. フロントを Vercel にデプロイ（`vercel.json` 使用）。環境変数 `VITE_API_BASE_URL=https://<アプリ名>.onrender.com` を設定してビルド。
3. 注意: Render無料枠はスリープし、再起動でデータが消えます。**本運用には使わないでください。**

Cloudflare Pagesを使う場合は `wrangler.toml` を参照し、ビルドコマンド `npm run build`、出力 `dist`、`VITE_API_BASE_URL` を設定します。

### 段階3: 無料で本運用（Supabase移行）
`supabase/schema.sql` をSupabaseプロジェクトに適用し、API層をSupabase（Postgres/Auth/Realtime/Storage）接続に書き換えます。メールアドレスはAuth側で管理し、公開プロフィールには含めない設計です。移行後はVercel/Pagesの無料URLのまま本運用できます。

### 段階4: ドメイン接続（後日）
ドメイン取得後、フロント（Vercel/Pages）にカスタムドメインを設定し、バックエンドは `api.` サブドメイン等に接続。`PUBLIC_URL`、`CORS_ORIGINS`、APKのサーバーURLを更新します。HTTPSは各ホスティングの自動証明書を利用します。

## デプロイ設定まとめ
- ビルドコマンド: `npm run build` ／ 出力ディレクトリ: `dist` ／ 起動: `npm start`（Node 22.5以上、推奨24）
- ヘルスチェック: `GET /healthz`
- 設定ファイル: `vercel.json`（Vercel）、`render.yaml`（Render）、`wrangler.toml`（Cloudflare Pages）、`Dockerfile` / `docker-compose.yml`（自己ホスト）

## 環境変数一覧（値は各ホスティングの管理画面で設定）
フロント（ビルド時）: `VITE_API_BASE_URL`
バックエンド: `ADMIN_EMAIL`（初期サイト管理人の照合用。値は公開しない）、`PORT`、`HOST`、`PUBLIC_URL`、`TRUST_PROXY`、`CORS_ORIGINS`、`DATA_DIR`、`UPLOAD_DIR`、`MAX_UPLOAD_MB`、`TURN_URL`、`TURN_USERNAME`、`TURN_CREDENTIAL`、`GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`、`SMTP_URL`、`AI_API_KEY`、`AI_API_URL`

## APKについて
- デフォルト接続先は `https://tokukama.com`。初回起動時にサーバーURL設定画面が表示され、仮URL・無料URL・本番URLのいずれにも変更できます（右下の⚙ボタンからも変更可）。
- APK単体ではサーバーになりません。多人数利用には上記いずれかの方法でサーバーを公開する必要があります。
- http接続（LAN内テスト等）は確認ダイアログで明示的に許可した場合のみ有効です。通信は暗号化されないため、公開運用ではhttpsを使ってください。
- WebViewの制限: 画面共有（getDisplayMedia）はAndroid WebViewで利用できない場合があります。音声・ビデオ通話はマイク/カメラ権限の許可が必要です。
