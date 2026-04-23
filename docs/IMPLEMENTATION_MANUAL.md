# tl:dv → Notion 会議ナレッジ自動同期システム 実装マニュアル

| 項目 | 内容 |
|---|---|
| **バージョン** | v3.0 |
| **最終更新** | 2026-04-23 |
| **対象読者** | 社内エンジニア (Apps Script/Notion API 未経験者OK、ターミナル操作は必須) |
| **作業時間** | 初回90〜120分 (待ち時間含む) |
| **正の情報源** | 本書。README.md は概要のみ、矛盾時は**本書を優先** |

---

## 🧭 凡例

本書で使う記号とその意味:

| 記号 | 意味 |
|---|---|
| 🔴 | **必須**: やらないと動かない、またはセキュリティ事故 |
| 🟡 | **推奨**: 強く勧めるが、省略しても一時的には動く |
| ⚪ | **任意**: 状況に応じて選択 |
| 💡 | **Tips**: 補足情報、時短テクニック |
| ⚠️ | **警告**: 既知の落とし穴、よくある間違い |
| ⏱ | **所要時間** |
| 🔒 | **セキュリティ事項** |

---

## 📖 目次

| Phase | タイトル | ⏱ |
|---|---|---|
| [用語集](#用語集) | 本書で使う独自用語 | - |
| [Phase 0](#phase-0-事前準備) | 事前準備 (アカウント・ツール・ネットワーク確認) | 15分 |
| [Phase 1](#phase-1-tldv-apiキー取得) | tl:dv APIキー取得 | 5分 |
| [Phase 2](#phase-2-notion-integration作成) | Notion Integration 作成 | 5分 |
| [Phase 3](#phase-3-notion-dbスキーマ作成) | Notion DB スキーマ作成 | 方式A=10分 / 方式B=20分 |
| [Phase 4](#phase-4-integrationを全dbに接続) | Integration を全 DB に接続 | 5分 |
| [Phase 5](#phase-5-webhook-secret-生成) | Webhook Secret 生成 | 1分 |
| [Phase 6](#phase-6-gasプロジェクト作成-clasp) | GAS プロジェクト作成 (clasp) | 10分 |
| [Phase 7](#phase-7-ソースコード配置--push) | ソースコード配置 + push | 10分 |
| [Phase 8](#phase-8-スクリプトプロパティ設定) | スクリプトプロパティ設定 | 10分 |
| [Phase 9](#phase-9-接続確認-setup) | 接続確認 (`setup`) | 5分 |
| [Phase 10](#phase-10-トリガー設置) | トリガー設置 | 3分 |
| [Phase 11](#phase-11-web-app-デプロイ) | Web App デプロイ | 5分 |
| [Phase 12](#phase-12-tldv-webhook登録) | tl:dv Webhook 登録 | 5分 |
| [Phase 13](#phase-13-バックフィル開始) | バックフィル開始 | 3分 + 数時間バックグラウンド |
| [運用](#運用リファレンス) | モニタリング、ローテーション、トラブルシュート | - |
| [Appendix A](#appendix-a-全ソースコード) | 全ソースコード (別ファイル) | - |
| [Appendix B](#appendix-b-設定リファレンス) | 設定値リファレンス | - |
| [Appendix C](#appendix-c-既知の落とし穴) | 既知の落とし穴 (読むと事故回避) | - |
| [Appendix D](#appendix-d-faq) | FAQ | - |
| [Appendix E](#appendix-e-参考リンク) | 参考リンク | - |

---

## 用語集

| 用語 | 意味 | 備考 |
|---|---|---|
| **tl:dv** | Zoom/Meet/Teams用のAI議事録SaaS | 本システムのデータソース |
| **Notion Integration** | Notion API連携アプリ。本書では略して「Integration」 | `tldv-sync-bot` という名前で作成する |
| **Integration Token** | Notion Integrationの Internal Integration Secret (`ntn_xxx` or `secret_xxx`) | Notion APIの Bearer トークン |
| **Webhook Secret** | tl:dv → GAS の受信URLに付ける共有シークレット | `?t=<secret>` クエリで検証 |
| **GAS** | Google Apps Script | Google クラウド上のサーバレス JS実行環境 |
| **clasp** | GAS 公式CLI (`@google/clasp`) | Apps Script プロジェクトをローカル管理 |
| **Script Properties** | GASの環境変数ストア (500KB制限) | シークレットや設定値を保存 |
| **Trigger (トリガー)** | GASの定期実行設定 | 5分毎のsyncLoop、15分毎のrunIncrementalFetch |
| **Web App** | GAS を HTTPエンドポイント化したもの | Webhook受信用 |
| **backfill** | 過去の全会議を初回一括取り込みする処理 | 初回のみ実行 |
| **incremental fetch** | 新規会議を検出する増分処理 | 15分毎に自動実行 |
| **in_flight** | 処理中のアイテム。GAS強制kill時の救済対象 | orphan recovery |
| **orphan (孤児)** | GASが強制killされて in_flight に取り残されたアイテム | 20分TTL で自動回復 |
| **partial** | 1会議の処理を実行予算内で終わらせられず中断された状態 | 次runで続きから再開 |
| **dead_letter** | 5回リトライ or 8回partial or 10回orphan でも失敗したアイテム | `reviveMeeting` で手動復活 |
| **content hash** | 会議データのSHA-256。内容変化を検知して再同期判定 | `SCHEMA_VERSION` 変更でも全件再同期される |
| **SCHEMA_VERSION** | チャンク設計のバージョン識別子 | 変更すると全件自動再同期 |
| **PHASE1-7** | `_processOne` (1会議の処理) 内の7段階 | fetch→hash→enrich→upsert→clear/append→action items→commit |
| **chunk** | 長いトランスクリプトを Notion ブロックに分割した単位 | topic単位 (v2) or 5分窓 (fallback) |
| **doGet / doPost** | GAS Web App の HTTP ハンドラ | GET=状態確認、POST=Webhook受信 |

---

## Phase 0: 事前準備
⏱ 約15分

### 0.1 必要アカウント 🔴

| 項目 | 要件 | 確認方法 |
|---|---|---|
| tl:dv | **Business Plan以上** | https://tldv.io/app/settings/personal-settings/billing |
| Notion | 任意プラン (Free可) | ワークスペースにアクセスできる |
| Google | Apps Script が使える個人/組織アカウント | https://script.google.com にアクセスできる |

⚠️ **tl:dv Free/Pro プランはAPI利用不可**。Phase 1でAPIキー発行できない。

### 0.2 ネットワーク要件 🔴

社内プロキシ/ファイアウォール環境の場合、以下のホストへのアウトバウンドHTTPSを許可:

| ホスト | 用途 |
|---|---|
| `script.google.com` | clasp login / GAS編集 |
| `script.googleapis.com` | clasp push |
| `accounts.google.com` | Google OAuth |
| `api.notion.com` | Notion API |
| `pasta.tldv.io` | tl:dv API |
| `api.anthropic.com` | Claude API (enrichment有効時のみ) |

### 0.3 ツール要件 🔴

| ツール | バージョン | 入手 |
|---|---|---|
| Node.js | **v20 LTS以上** | https://nodejs.org/ (clasp v3 要件) |
| npm | Node.js に同梱 | - |
| Git Bash (Windows) | 最新 | https://git-scm.com/download/win |
| OpenSSL | 任意バージョン | Git Bash に同梱。Mac/Linux は標準 |
| ブラウザ | Chrome/Edge/Safari | OAuth認証用 |

⚠️ **Windows ユーザーは Git Bash を使う**。本書のコマンド例は Git Bash/bash/zsh 準拠。PowerShell代替は各 Phase に併記。

### 0.4 確認コマンド

```bash
node --version    # v20.x.x 以上
npm --version     # v10.x 以上
openssl version   # OpenSSL 3.x.x
```

### 0.5 作業ディレクトリ作成

**Mac/Linux/Git Bash:**
```bash
mkdir -p ~/Downloads/tldv_notion_sync
cd ~/Downloads/tldv_notion_sync
```

**Windows PowerShell:**
```powershell
New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\Downloads\tldv_notion_sync"
Set-Location "$env:USERPROFILE\Downloads\tldv_notion_sync"
```

### 0.6 Apps Script API 有効化 🔴

**社員個人の Google アカウントで** 以下を実行:

1. https://script.google.com/home/usersettings をブラウザで開く
2. **「Google Apps Script API」** のトグルを **オン**
3. (初回) OAuth 同意画面確認 → 承認

⚠️ **組織アカウントで管理者が GAS API を禁止している場合**、管理者に解除依頼が必要 (Workspace Admin Console から許可)。

### 0.7 clasp インストール

```bash
npm install -g @google/clasp
clasp --version    # 3.x.x 表示を確認
```

💡 **`clasp 2.x` が既にインストール済みの場合**: v2とv3はコマンド体系互換だが、本書はv3前提。`npm uninstall -g @google/clasp && npm install -g @google/clasp` で更新。

### 0.8 セキュリティ前提 🔒

本システムで扱うシークレット一覧:

| シークレット | 取得Phase | 保管場所 |
|---|---|---|
| tl:dv API Key | Phase 1 | Script Properties `TLDV_API_KEY` |
| Notion Integration Token | Phase 2 | Script Properties `NOTION_INTEGRATION_TOKEN` |
| Webhook Secret | Phase 5 | Script Properties `TLDV_WEBHOOK_SECRET` |
| Anthropic API Key (任意) | - | Script Properties `ANTHROPIC_API_KEY` |

**絶対にやらないこと**:
- ❌ git commit (`.env`/`Bootstrap.gs`/`.clasp.json`に書いてpush)
- ❌ Slack DM / メール / 共有ドキュメントに貼る
- ❌ 画面共有で映す
- ❌ ブラウザの履歴に残す (認証付きURLは `?t=...` 含むので)

**推奨**: 1Password / Bitwarden / Google Password Manager などパスワードマネージャに保管。

---

## Phase 1: tl:dv APIキー取得
⏱ 5分

### 1.1 プラン確認
https://tldv.io/app/settings/personal-settings/billing

🔴 Business Plan でなければここで一旦停止。アップグレードしてから再開。

### 1.2 キー発行

1. https://tldv.io/app/settings/personal-settings/api-keys を開く
2. **「Generate New API Key」** クリック
3. 表示されたキー (UUID形式: `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`) をコピー
4. ⚠️ **このページを閉じるとキーは二度と表示できない**。必ずコピーしてからパスワードマネージャに保存。

### 1.3 動作確認 (🟡推奨)

**Git Bash / Mac / Linux:**
```bash
curl -s -H "x-api-key: YOUR_TLDV_KEY" \
  "https://pasta.tldv.io/v1alpha1/meetings?page=1&pageSize=3" | head -c 500
```

**Windows PowerShell:**
```powershell
Invoke-RestMethod -Uri "https://pasta.tldv.io/v1alpha1/meetings?page=1&pageSize=3" `
  -Headers @{"x-api-key"="YOUR_TLDV_KEY"}
```

✅ 期待レスポンス例:
```json
{"page":1,"pageSize":3,"pages":64,"total":317,"results":[{"id":"...","name":"...","happenedAt":"...","duration":1961.7,"organizer":{"email":"...","name":"..."}}]}
```

❌ よくある失敗:
| エラー | 原因 | 対処 |
|---|---|---|
| `401 Invalid API key` | キーのコピーミス | 再発行 |
| `error code: 1010` | Cloudflare Bot保護 | `-H "User-Agent: Mozilla/5.0"` 追加 |
| `Plan does not include API` | Business未加入 | プラン変更 |

---

## Phase 2: Notion Integration作成
⏱ 5分

### 2.1 Integration作成

1. https://www.notion.so/my-integrations を開く
2. **「+ New integration」** ボタン
3. フォーム入力:
   | 項目 | 値 |
   |---|---|
   | Name | `tldv-sync-bot` (社内統一名) |
   | Associated workspace | 対象ワークスペース選択 |
   | Type | **Internal** |
4. **「Save」** クリック

### 2.2 権限 (Capabilities) 設定

作成後開いた設定画面の「Capabilities」タブで以下を**全てオン**:
- ✅ Read content
- ✅ Update content
- ✅ Insert content
- ✅ Read user information

### 2.3 Internal Integration Secret コピー

1. 同画面「Configuration」タブ
2. **「Internal Integration Secret」** 欄の **「Show」** → **「Copy」**
3. `ntn_xxxxxxxxxxxx` または `secret_xxxxxxxxxxxx` で始まる長文字列
4. パスワードマネージャに保存

---

## Phase 3: Notion DB スキーマ作成
⏱ 方式A: 10分 / 方式B: 20分

### 3.1 方式選択

| 方式 | 所要 | 確実度 | 前提 |
|---|---|---|---|
| **A (推奨)** MCP経由で自動生成 | 10分 | ★★★★★ | Claude Code + Notion MCP |
| **B** 手動作成 | 20分 | ★★☆ プロパティ名ミス注意 | 誰でも可 |

### 3.2 方式A: MCP経由

> 💡 **期待される正常応答**: Claude Code から以下のようなJSONが返る:
> ```json
> {
>   "parent_page_id": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
>   "meetings_db_id": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
>   "action_items_db_id": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
>   "sync_state_page_id": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
> }
> ```
> ⚠️ **失敗時のフォールバック判定**: 4つ全てのIDが返ってこない、3つのうち1つしか作成されなかった等が発生した場合、**Notion UI で作成された不完全な DB/ページを全て削除してから方式B (手動作成) に切り替え**。中途半端な状態で進むと Phase 4 (接続) で詰まる。


Claude Code に以下のプロンプトを投入:

```
Notionに以下を作って、全IDをJSONで返して:

1. 既存の任意ページ配下に "🧠 Knowledge Base" 親ページ作成

2. 親ページ直下に Meetings DB (Database, Inline):
   - Title (title)
   - tldv_id (rich_text)
   - Date (date)
   - Duration (min) (number)
   - Type (select: 1on1 / Team / Client / Sales / Strategy / Training / Other)
   - Topics (multi_select, 空)
   - Attendees (multi_select, 空)
   - Organizer (rich_text)
   - Sync Status (select: Queued / Syncing / Synced / Enriched / Error)
   - Executive Summary (rich_text)
   - Recording URL (url)
   - Content Hash (rich_text)
   - Last Synced At (last_edited_time)

3. 親ページ直下に Action Items DB (Database, Inline):
   - Task (title)
   - Assignee (rich_text)
   - Due Date (date)
   - Status (select: Open / In Progress / Done / Cancelled)
   - Priority (select: High / Medium / Low)
   - Source Meeting (relation → Meetings DB, two-way)
   - Context (rich_text)
   - Extracted At (created_time)

4. 親ページ直下に _Sync State (通常ページ、空でOK)

重要: 必ず3つとも親ページ「Knowledge Base」の直下に作成すること (別階層禁止)。
```

🔴 **重要**: 「親ページ直下」を指示しないと、MCPがバラバラの階層に作成してしまう。Phase 4 で接続継承が効かなくなる。

### 3.3 方式B: 手動作成

#### 3.3.1 親ページ
1. Notion サイドバー `+` → 新規ページ
2. タイトル: `🧠 Knowledge Base` (または絵文字なしで `Knowledge Base`)

#### 3.3.2 Meetings DB
親ページ内で `/database` → **Database - Inline** 選択、名前 `Meetings`。

🔴 **以下全プロパティ名は完全一致必須** (大文字小文字・スペース・括弧まで)。手入力ミス防止のため**下のコピペリストから貼り付け推奨**:

```text
Title
tldv_id
Date
Duration (min)
Type
Topics
Attendees
Organizer
Sync Status
Executive Summary
Recording URL
Content Hash
Last Synced At
```

| プロパティ名 | Notion UI 型 | オプション |
|---|---|---|
| `Title` | Title | デフォルト |
| `tldv_id` | Text | - |
| `Date` | Date | - |
| `Duration (min)` | Number | (半角スペース1つ + 括弧) |
| `Type` | Select | `1on1 / Team / Client / Sales / Strategy / Training / Other` |
| `Topics` | Multi-select | (空でOK) |
| `Attendees` | Multi-select | (空でOK) |
| `Organizer` | Text | - |
| `Sync Status` | Select | `Queued / Syncing / Synced / Enriched / Error` |
| `Executive Summary` | Text | - |
| `Recording URL` | URL | - |
| `Content Hash` | Text | - |
| `Last Synced At` | Last edited time | - |

#### 3.3.3 Action Items DB
親ページ内で `/database` → **Database - Inline**、名前 `Action Items`。

🔴 **Meetings DB と同じく全プロパティ名 完全一致必須**:

```text
Task
Assignee
Due Date
Status
Priority
Source Meeting
Context
Extracted At
```

| プロパティ名 | Notion UI 型 | オプション |
|---|---|---|
| `Task` | Title | デフォルト |
| `Assignee` | Text | - |
| `Due Date` | Date | - |
| `Status` | Select | `Open / In Progress / Done / Cancelled` |
| `Priority` | Select | `High / Medium / Low` |
| `Source Meeting` | Relation | Meetings DB / **Two-way** 有効 |
| `Context` | Text | - |
| `Extracted At` | Created time | - |

#### 3.3.4 _Sync State ページ
親ページ内で新規ページ (DB ではない):
- タイトル: `_Sync State`
- 内容: 空でOK
- 💡 **現状は予約領域** (将来ダッシュボード化予定)。空でも問題なく動作。

### 3.4 4つのID取得

4ページ/DB から以下のIDを取得し、パスワードマネージャか手元メモに保存:

- 親ページ (`🧠 Knowledge Base`)
- Meetings DB
- Action Items DB
- _Sync State ページ

**ID取得手順** (各ページで繰り返し):
1. ページ/DB 右上 `···` → **リンクをコピー**
2. URL形式: `https://www.notion.so/xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx?v=yyy` または `.../タイトルスラッグ-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx?...`
3. **末尾の `?` より前、最後の `-` または `/` より後ろ** の32文字ハイフン無しUUIDが ID
4. ハイフン付き形式 (8-4-4-4-12) に変換:
   - 手動: `a1b2c3d4e5f6789012345678901234ab` → `a1b2c3d4-e5f6-7890-1234-5678901234ab`
   - Git Bash:
     ```bash
     echo "a1b2c3d4e5f6789012345678901234ab" | sed -E 's/(.{8})(.{4})(.{4})(.{4})(.{12})/\1-\2-\3-\4-\5/'
     ```
   - PowerShell:
     ```powershell
     "a1b2c3d4e5f6789012345678901234ab" -replace '(.{8})(.{4})(.{4})(.{4})(.{12})','$1-$2-$3-$4-$5'
     ```

---

## Phase 4: Integration を全 DB に接続
⏱ 5分

Notion は「Integration にページへのアクセス権を明示的に許可する」モデル。親ページに接続すると**通常は配下DBに継承**されるが、MCP作成時に階層が崩れているケースがあるため、本書では **3箇所全てに個別接続** することを推奨。

### 4.1 親ページに接続

1. `🧠 Knowledge Base` ページを Notion で開く
2. 右上 **「・・・」** (三点メニュー)
3. メニューを**下までスクロール**
4. **「+ 接続を追加」** (英: `+ Add connections`)
5. 検索窓に `tldv-sync-bot` と入力
6. ヒットしたアイテムをクリック → **「確認」**

### 4.2 Meetings DB と Action Items DB にも個別接続 🔴

🔴 **MCP作成時に階層が親子関係になっていないケースの保険**として、両DBにも個別に4.1と同じ手順で接続する。

Meetings DB を開いて → `···` → 接続を追加 → `tldv-sync-bot`
Action Items DB を開いて → `···` → 接続を追加 → `tldv-sync-bot`

### 4.3 接続確認

**Git Bash / Mac / Linux:**
```bash
# Meetings DB
curl -s -X POST "https://api.notion.com/v1/databases/MEETINGS_DB_ID/query" \
  -H "Authorization: Bearer YOUR_NOTION_TOKEN" \
  -H "Notion-Version: 2022-06-28" \
  -H "Content-Type: application/json" \
  -d '{"page_size":1}'

# Action Items DB (同様に)
```

**Windows PowerShell:**
```powershell
$headers = @{
  "Authorization" = "Bearer YOUR_NOTION_TOKEN"
  "Notion-Version" = "2022-06-28"
  "Content-Type" = "application/json"
}
Invoke-RestMethod -Method Post -Uri "https://api.notion.com/v1/databases/MEETINGS_DB_ID/query" -Headers $headers -Body '{"page_size":1}'
```

✅ 期待: `{"object":"list","results":[], ...}` (空DBなので `results` は空)
❌ 404 `Make sure the relevant pages and databases are shared with your integration` → 接続漏れ、4.2やり直し

### 4.4 代替: Integration 側から追加

上記の `···` メニューに「接続を追加」が見つからない場合:

1. https://www.notion.so/my-integrations
2. 作成した `tldv-sync-bot` クリック
3. **「Access」** タブ → **「Add pages」**
4. `Knowledge Base` / `Meetings` / `Action Items` を検索して選択 → Update

---

## Phase 5: Webhook Secret 生成
⏱ 1分

tl:dv → GAS の認証用共有シークレット。

### 5.1 生成

**Git Bash / Mac / Linux:**
```bash
openssl rand -hex 32
```

**Windows PowerShell:**
```powershell
[Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLower()
```

出力例: `aa38d4f25b734c9954778ca4c1886f5f4ce36e0d2fa878cffa923a8be8f16f60` (64文字hex)

### 5.2 保存

パスワードマネージャに保管。Phase 8 で Script Properties に投入、Phase 12 で tl:dv Webhook URL の `?t=...` として使う。

🔴 **漏洩したら再発行**:
1. Phase 5.1 で新secret生成
2. Script Properties の `TLDV_WEBHOOK_SECRET` を新値に上書き
3. tl:dv Webhook画面で URL の `?t=` を新値に変更
4. GAS の `doPost` は毎回 `_invalidateSecretCache()` するので即反映

---

## Phase 6: GASプロジェクト作成 (clasp)
⏱ 10分

### 6.1 clasp ログイン

作業ディレクトリ (Phase 0.5) で:
```bash
clasp login
```

- ブラウザが自動で開く
- Google アカウント選択
- 許可 (Apps Script API アクセス権)
- ターミナルに `Authorization successful.` 表示で成功

⚠️ **ブラウザが開かない場合**:
```bash
clasp login --no-localhost
```
表示URLを手動で開き認証後、表示されるコードをターミナルに貼る。

### 6.2 スタンドアロンプロジェクト作成

```bash
clasp create --type standalone --title "tldv_notion_sync"
```

出力例:
```
Created new script: https://script.google.com/d/AABBCCDDEEFF.../edit
└─ appsscript.json
Cloned one file..
```

📝 **この URL の `/d/` と `/edit` の間にある文字列が Script ID**。後続の Phase 7/8/11 で使うので、**Script ID とエディタURL を両方メモ**しておく (パスワードマネージャではなく手元の secure note で可。機密情報ではない)。

> 💡 **Script ID を後で忘れた場合の再取得方法**:
> - ローカルの `.clasp.json` を開く (`cat .clasp.json` or メモ帳) → `scriptId` フィールド
> - または https://script.google.com で自分の全プロジェクトが並んでいる中から `tldv_notion_sync` を開くと URL に ID が含まれる

### 6.3 `.clasp.json` 確認

```bash
cat .clasp.json
```

以下のような中身:
```json
{
  "scriptId": "AABBCCDDEEFF...",
  "rootDir": ""
}
```

🔒 **`.clasp.json` はgit管理から除外**。`.gitignore` に以下を追加:
```
.clasp.json
Bootstrap.gs
node_modules/
.env
```

### 6.4 `appsscript.json` 上書き問題の対処 🔴

`clasp create` は `appsscript.json` をデフォルト (タイムゾーン `America/New_York` 等) で上書きする。Phase 7 に進む前にローカルの `appsscript.json` を Appendix A の正しい内容に**再度上書き**する。

---

## Phase 7: ソースコード配置 + push
⏱ 10分

### 7.1 全ソースを作業ディレクトリに配置

`~/Downloads/tldv_notion_sync/` に以下9ファイルを配置:

| ファイル | 取得元 |
|---|---|
| `appsscript.json` | [Appendix A](#appendix-a-全ソースコード) |
| `Config.gs` | 同上 |
| `Logger.gs` | 同上 |
| `State.gs` | 同上 |
| `TldvClient.gs` | 同上 |
| `NotionClient.gs` | 同上 |
| `Enricher.gs` | 同上 |
| `Code.gs` | 同上 |
| `.claspignore` | 同上 |

💡 **推奨**: 本書と同じGitリポジトリを `git clone` して `tldv_notion_sync/` ディレクトリをそのままコピー。

### 7.2 Config.gs のIDを自環境に書き換え 🔴

`Config.gs` 冒頭の4行を Phase 3.4 で取得したID (ハイフン付き形式) に書き換える:

```javascript
const CONFIG = {
  NOTION_PARENT_PAGE_ID: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',     // ← 親ページ
  NOTION_MEETINGS_DB_ID: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',     // ← Meetings DB
  NOTION_ACTION_ITEMS_DB_ID: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx', // ← Action Items DB
  NOTION_SYNC_STATE_PAGE_ID: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx', // ← _Sync State
  ...
```

### 7.3 タイムゾーン調整 (⚪ 必要に応じて)

日本以外で使う場合、`appsscript.json` の `timeZone` を IANA タイムゾーン名に書き換え:
- `"timeZone": "America/Los_Angeles"`
- `"timeZone": "Europe/London"` 等

### 7.4 push

```bash
clasp push --force
```

出力例:
```
Pushed 8 files at HH:MM:SS.
└─ appsscript.json
└─ Code.gs
└─ Config.gs
└─ Enricher.gs
└─ Logger.gs
└─ NotionClient.gs
└─ State.gs
└─ TldvClient.gs
```

⚠️ **もし `appsscript.json` がリモート側で上書きされていたら** (Phase 6.4 対処漏れ時): ローカル `appsscript.json` を再度 Appendix A の正しい内容に上書き → `clasp push --force` で上書き反映。

### 7.5 Windows改行 (CRLF) 対策 🟡

Git for Windows の `autocrlf` 設定次第では `.gs` ファイルが CRLF になり、clasp push で予期しない動作をする事例あり。対処:
```bash
git config --global core.autocrlf input    # リポジトリ取得前に設定
```
既にCRLFで保存済みなら VSCode で開き右下 `CRLF` → `LF` に変換 → 保存。

---

## Phase 8: スクリプトプロパティ設定
⏱ 10分

🔴 ここで3つ (enrichment有効なら4つ) のシークレットを GAS の Script Properties に投入。

### 8.1 方式選択

| 方式 | 所要 | 自動化 |
|---|---|---|
| **A (推奨)** Bootstrap.gs一括設定 | 5分 | 半自動 |
| **B** エディタUI手動入力 | 10分 | 完全手動 |

### 8.2 方式A: Bootstrap.gs 一括投入 (推奨)

#### 8.2.1 Bootstrap.gs 作成

作業ディレクトリに `Bootstrap.gs` を新規作成:

```javascript
/**
 * Bootstrap.gs (ONE-TIME USE — 実行後に削除)
 */
function bootstrap_once() {
  const props = PropertiesService.getScriptProperties();
  props.setProperties({
    'TLDV_API_KEY': 'YOUR_TLDV_API_KEY_HERE',
    'NOTION_INTEGRATION_TOKEN': 'YOUR_NOTION_TOKEN_HERE',
    'TLDV_WEBHOOK_SECRET': 'YOUR_WEBHOOK_SECRET_HERE',
    // 'ANTHROPIC_API_KEY': 'YOUR_CLAUDE_KEY',  // enrichment有効化時のみ
  }, true);
  _invalidateSecretCache();
  Logger.log('Script Properties set.');
  return 'OK';
}
```

3つ (または4つ) のプレースホルダを Phase 1/2/5 (+Claude) の実値に置き換え。

⚠️ **`YOUR_XXX_HERE` のままpushしない**。コミットミス防止に、Bootstrap.gs は**絶対にgit addしない**。

#### 8.2.2 push

```bash
clasp push --force
```

#### 8.2.3 エディタで実行

1. エディタを開く: `https://script.google.com/d/YOUR_SCRIPT_ID/edit` (Phase 6.2 の URL)
2. 左サイドバーのファイル一覧で **`Bootstrap`** をクリック
3. 画面上部の **関数セレクタ** (▶ボタンとデバッグボタンの間のドロップダウン) で **`bootstrap_once`** を選択
4. **▶ (実行)** をクリック

#### 8.2.4 初回権限承認フロー (⚠️ 心理的ハードル注意)

初回実行時に Google が以下を表示しますが、**すべて正常です**。自分で書いた/読んだコードの実行なので、警告が出るのは「まだGoogleに審査申請していないだけ」という意味:

1. **「権限を確認」** → クリック
2. **Googleアカウント選択**
3. **「このアプリは Google で確認されていません」** 警告画面が出る
   - ⚠️ これは**未審査のアプリ全般に出る正常な画面**。マルウェア警告ではない
4. **「詳細」** リンクをクリック
5. **「tldv_notion_sync(安全ではないページ)に移動」** をクリック
6. 権限スコープ一覧が表示される → **「許可」**

#### 8.2.5 実行成功確認

実行ログに以下が出れば成功:
```
Script Properties set.
```

### 8.3 方式A完了後: Bootstrap.gs 削除 🔴

**このステップは必須、絶対にスキップしない**。シークレット入りコードがプロジェクトに残り続ける。

#### ステップ1: ローカル削除 + 再push
```bash
rm Bootstrap.gs
clasp push --force
```

#### ステップ2: GAS側での削除確認 🔴

clasp push で削除が反映されない稀なケースがあるので、**必ず目視確認**:

1. エディタ (`https://script.google.com/d/YOUR_SCRIPT_ID/edit`) をブラウザで再読込
2. 左サイドバーのファイル一覧で `Bootstrap.gs` が **消えている** ことを確認
3. もし残っていたら、ファイル名右の `⋮` → **「削除」**

### 8.4 方式B: 手動UI入力

1. エディタ **左サイドバー** の **⚙️ (歯車、上から4番目)** → **プロジェクトの設定**
2. 下にスクロール → **「スクリプト プロパティ」** セクション
3. **「スクリプト プロパティを追加」** で以下を追加:

| プロパティ | 値 | 必須 |
|---|---|---|
| `TLDV_API_KEY` | Phase 1 のキー | 🔴 |
| `NOTION_INTEGRATION_TOKEN` | Phase 2 のシークレット | 🔴 |
| `TLDV_WEBHOOK_SECRET` | Phase 5 の 64文字hex | 🔴 |
| `ANTHROPIC_API_KEY` | (enrichment有効化時) Anthropic Console のキー | ⚪ |

4. **「保存」** クリック

---

## Phase 9: 接続確認 (setup)
⏱ 5分

### 9.1 実行

1. エディタで関数セレクタ **`setup`** を選択
2. **▶** クリック (Phase 8.2.4 の権限承認が未の場合はここで承認)

### 9.2 成功時のログ (正常系)

**実行ログの表示位置**: エディタ **中央下の実行ログパネル** に自動表示される (▶実行後に自動展開)。過去のログを見るには左サイドバー **`≡` (メニュー) → 実行数** タブから個別実行の詳細を開く。
```
{"ts":"...","level":"INFO","msg":"setup_start"}
{"ts":"...","level":"INFO","msg":"notion_meetings_ok"}
{"ts":"...","level":"INFO","msg":"notion_action_items_ok"}
{"total":987,"pageSize":50,"pages":20,"ts":"...","level":"INFO","msg":"tldv_ok"}
{"ts":"...","level":"INFO","msg":"setup_done"}
```

💡 `total` は実際の会議数。`enrichment` 有効時は `claude_ok` も表示される。

### 9.3 失敗時の対処

| ログメッセージ | 原因 | 対処 |
|---|---|---|
| `Notion Meetings DB接続失敗` | DB ID間違い or Integration接続漏れ | Config.gs のID確認、Phase 4 やり直し |
| `Notion Action Items DB接続失敗 (Integrationへのshare忘れ?)` | Action Items DB側の接続漏れ | Phase 4.2 で Action Items DB も個別接続 |
| `tl:dv接続失敗: 401` | APIキー間違い | Bootstrap.gs or手動UIで `TLDV_API_KEY` 再投入 |
| `tl:dv接続失敗: 403` | Business Plan未加入 | tl:dv プラン変更 |
| `Script Property "XXX" が未設定` | Phase 8 投入失敗 | Script Properties再確認、再設定 |

---

## Phase 10: トリガー設置
⏱ 3分

5分毎 `syncLoop` と 15分毎 `runIncrementalFetch` の自動実行を設定。

### 10.1 実行

1. 関数セレクタ **`installTriggers`** 選択
2. **▶** 実行

### 10.2 ログ確認

```
{"removed":0,"ts":"...","level":"INFO","msg":"triggers_removed"}
{"ts":"...","level":"INFO","msg":"triggers_installed"}
```

### 10.3 UI確認 (🟡推奨)

エディタ左サイドバー **⏰ (トリガー)** アイコンで以下2つが表示:
- `syncLoop` — 時間ベース — 5分毎
- `runIncrementalFetch` — 時間ベース — 15分毎

**トリガー関数対応表**:
| 関数名 | 間隔 | 役割 |
|---|---|---|
| `syncLoop` | 5分 | キュー処理。最大10会議/実行 |
| `runIncrementalFetch` | 15分 | 新規会議検出 (Webhook届かない場合の保険) |

---

## Phase 11: Web App デプロイ
⏱ 5分

Webhook受信用のHTTPエンドポイントを作る。

### 11.1 デプロイ

1. エディタ右上 **「デプロイ」** → **「新しいデプロイ」**
2. 左上 **⚙️** → **「ウェブアプリ」** 選択
3. 設定:
   | 項目 | 値 |
   |---|---|
   | 説明 | `v1 initial` (任意) |
   | 次のユーザーとして実行 | **自分** (your@email) |
   | アクセスできるユーザー | **全員** |
4. **「デプロイ」**
5. 初回は権限承認 (Phase 8.2.4 と同じフロー)
6. 完了画面に **Web App URL** が表示:
   ```
   https://script.google.com/macros/s/AKfycbXXXXXXXXXXXXXXXX/exec
   ```
7. **このURLをコピー**してパスワードマネージャに保存

### 11.2 /exec vs /dev URL 🔴

GAS Web App は 2種類のURLを持つ:

| URL末尾 | 対象 | 用途 |
|---|---|---|
| `/exec` | **固定バージョン** (デプロイされた) | tl:dv Webhook 登録用 ✅ |
| `/dev` | HEAD (最新push) | 開発中テスト用のみ |

🔴 **tl:dv Webhook には必ず `/exec` URLを使う**。`/dev` はデプロイ無しで最新反映されるが、外部からのPOST認証が別扱いで動かない。

### 11.3 動作確認

ブラウザで認証付きURL (`?t=<TLDV_WEBHOOK_SECRET>` 付き) を開く:
```
https://script.google.com/macros/s/AKfycbXXXXXXXX/exec?t=YOUR_WEBHOOK_SECRET
```

✅ **成功判定** (以下のすべてを含むJSONが返れば成功):
```json
{
  "ok": true,
  "backfill_complete": false,
  "queue": 0,
  "retry": 0,
  "inFlight": 0,
  "totalSynced": 0,
  "lastSyncAt": null,
  "lastSyncMeetingId": null,
  "deadLetters": 0,
  "hasMoreWork": true
}
```

⚠️ **`{"ok":true}` だけが返るのは失敗**。これは「認証トークンが一致していない」時の最小応答。`?t=...` が付いているか、secretが正しいか確認。

状態フィールド対応表:
| フィールド | 意味 |
|---|---|
| `backfill_complete` | 初回バックフィル完了フラグ |
| `queue` | 待ち行列件数 |
| `retry` | 再試行待ち件数 |
| `inFlight` | 処理中件数 |
| `totalSynced` | 累計同期済み件数 |
| `lastSyncAt` | 最終成功時刻 |
| `lastSyncMeetingId` | 最終成功 meeting ID |
| `deadLetters` | 5回失敗で退場した件数 |
| `hasMoreWork` | 処理継続中か |

---

## Phase 12: tl:dv Webhook登録
⏱ 5分

### 12.1 認証付きWebhook URL構築

```
https://script.google.com/macros/s/AKfycbXXXXXXXX/exec?t=YOUR_WEBHOOK_SECRET
```

### 12.2 tl:dv で登録

1. https://tldv.io/app/settings/personal-settings/webhooks
2. **「Configure new Webhook」** → イベント1個目:
   | 項目 | 値 |
   |---|---|
   | Event | `MeetingReady` (tl:dv UI で選択肢として表示される) |
   | URL | 12.1 の URL (`?t=<secret>` 付き) |
3. **Save**
4. もう一度 **「Configure new Webhook」** → イベント2個目:
   | 項目 | 値 |
   |---|---|
   | Event | `TranscriptReady` |
   | URL | 同じ URL |
5. **Save**

💡 **イベント名の正確性**: tl:dv UI のイベント選択ドロップダウンでは `MeetingReady` / `TranscriptReady` (camelCase, スペース無し) として表示される。選択するだけなのでタイピング不要。**Webhook payload 内でも同じ文字列**で送られ、Code.gs L305 `const event = String(payload.event || '')` で比較される (現状 event 名での分岐は無いので厳密一致は不要だが、将来の拡張で参照する)。

### 12.3 動作確認 (🟡推奨)

偽のmeeting IDを送り、200 OK が返るか確認。

**Git Bash / Mac / Linux:**
```bash
curl -s -X POST "YOUR_WEBAPP_URL?t=YOUR_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"id":"test001","event":"MeetingReady","data":{"id":"nonexistent"}}' \
  --max-time 30
```

⚠️ **Windows の curl は POST で 411 エラーが出ることがある**。その場合は PowerShell で:
```powershell
$body = '{"id":"test001","event":"MeetingReady","data":{"id":"nonexistent"}}'
Invoke-RestMethod -Method Post -Uri "YOUR_WEBAPP_URL?t=YOUR_SECRET" `
  -ContentType "application/json" -Body $body
```

✅ 期待: `{"ok":true,"queued":true}` または `{"ok":true,"duplicate":true}`
❌ `{"ok":false,"err":"unauthorized"}` → secret不一致、Phase 5の値と Script Propertiesと tl:dv URL の3箇所を照合

---

## Phase 13: バックフィル開始
⏱ 3分 + 数時間バックグラウンド

### 13.1 実行

1. 関数セレクタ **`runBackfill`** 選択
2. **▶** 実行

### 13.2 初回ログ

```
{"ts":"...","msg":"backfill_reset"}
{"page":1,"added":50,"totalPages":20,"msg":"backfill_page"}
{"meetingId":"...","msg":"process_start"}
{"meetingId":"...","pageId":"...","status":"Synced","msg":"process_done"}
...
```

### 13.3 所要時間見積

| 項目 | 値 | 備考 |
|---|---|---|
| 新規作成/件 | 約8秒 | enrichment OFF時 |
| enrichment ON/件 | 約15秒 | Claude API 往復含む |
| `ITEMS_PER_RUN` | 10 | |
| 1実行の所要 | 約80-150秒 (10件処理) | 残り時間はトリガーが待機 |
| トリガー間隔 | 5分 | 律速要因 |
| 処理速度 | **10件 / 5分 = 120件/時** | 5分間隔がボトルネック (実処理は80秒で終わる) |
| 1000件のバックフィル | **約8〜10時間** | 複数日またがる可能性 |

### 13.4 GAS quota との関係 🔴

Consumer Googleアカウントの quota:
- **実行時間合計**: 6時間/日
- **1実行の上限**: 6分
- **URL Fetch 呼び出し**: 20,000/日

本システムの 1000件バックフィル時の実測:
- 実処理時間合計: 1000件 × 8秒 = 約2.2時間/日以下で完了可能
- URL Fetch: 1件あたり ~10コール (tl:dv 3 + Notion 7) → 10,000コール、quota内
- **ほぼ1日で終わる設計**だが、巨大transcript多数でretryが連発するとquota圧迫の可能性

quota枯渇時の挙動:
- トリガー実行が自動停止 (翌日リセット)
- 「実行数」タブに `Execution killed` エラー表示
- 翌日自動で再開 (state が保持されているため)

**Workspace アカウント** (有料) なら実行時間 30分/実行、1日合計も長め。大規模運用推奨。

### 13.5 進捗確認

ブラウザで認証付きURL (Phase 11.3) をアクセス:
```json
{
  ...,
  "queue": 977,
  "retry": 0,
  "inFlight": 1,
  "totalSynced": 10,
  "hasMoreWork": true
}
```

`hasMoreWork: false` になれば完了。

### 13.6 Notionでの確認

Meetings DB を開き、会議ページが増えていくのを目視確認。`Sync Status: Synced` のページが正常に同期されたもの。

---

## 運用リファレンス

### 運用1: 状態モニタリング

**リアルタイム状態**:
```
YOUR_WEBAPP_URL?t=YOUR_SECRET
```
ブラウザにブックマーク推奨。

**Stackdriver ログ**:
- エディタ → 左 `≡` → **実行数** タブ
- 各実行の成否、時間、ログメッセージ
- 保持期間: 30日 (Google Cloud Logging 標準)

**Notion側目視**:
- Meetings DB ビューで `Sync Status` フィルタ
  - `Synced` = 正常
  - `Enriched` = enrichment成功
  - `Syncing` = 処理中 (5分以上続けば異常)
  - `Error` = 失敗
  - `Queued` = 未処理

### 運用2: ログメッセージ対応表

全てのログは以下の形式: `{"ts":"...","level":"...","msg":"xxx",...context}`

**INFO レベル (正常系)**:
| `msg` 値 | 意味 |
|---|---|
| `setup_start`/`setup_done` | setup関数の開始/終了 |
| `notion_meetings_ok` | Meetings DB 接続成功 |
| `notion_action_items_ok` | Action Items DB 接続成功 |
| `tldv_ok` | tl:dv 接続成功 (`total` フィールドに会議数) |
| `claude_ok` | Claude 接続成功 (enrichment有効時のみ) |
| `triggers_installed`/`triggers_removed` | トリガー操作 |
| `sync_skip_locked` | 前の実行が終わっていないのでskip (正常) |
| `incremental_skip_locked` | runIncrementalFetch が lock 取得失敗 (正常) |
| `incremental_skip_backfill_in_progress` | バックフィル中はincremental不要 |
| `incremental_done` | 増分検出完了 (`added` 件数) |
| `backfill_reset` | バックフィルカウンタリセット |
| `backfill_page` | 1ページ処理完了 (`page`/`added`/`totalPages`) |
| `backfill_complete` | 全ページ処理完了 |
| `process_start` / `process_done` | 1会議処理の開始/終了 |
| `skip_unchanged` | 変更なしでskip (hash一致) |
| `sync_loop_done` | syncLoop1回の完了 (`processed`/`partial`/queue状況) |
| `action_items_skip_empty_replacement` | enrichment空でArchive回避 |
| `clear_partial_yield` | PHASE5 clearで予算切れ、次runで継続 |
| `append_partial_yield` | PHASE5 append で予算切れ、次runで継続 |
| `webhook_received` | Webhook正常受信 |
| `skip_enqueue_dead_letter` | dead_letter済のmeetingの再enqueue拒否 |
| `dead_letter_revived` | reviveMeeting成功 |

**WARN レベル (注意)**:
| `msg` 値 | 意味 |
|---|---|
| `recover_orphans` | orphan recovery発動 (`count`) |
| `block_delete_failed` | ブロック削除失敗 (削除不能ブロック、skipIds記録) |
| `clear_skipOnly_force_progress` | 削除不能のみ残存、PHASE6 に強制進行 |
| `action_item_create_failed` | Action Item作成失敗 (個別) |
| `action_item_archive_failed` | Action Item archive失敗 (個別) |
| `claude_truncated` | enrichment出力がmax_tokens到達 |
| `claude_parse_failed` | Claude応答のJSON parse失敗→fallback |
| `enrich_failed_fallback` | enrichment 例外→fallback |
| `enrichment_enabled_but_no_key` | ENABLE_ENRICHMENT=true だが ANTHROPIC_API_KEY 未設定 |
| `claude_failed` | Claude API失敗 (setup時) |
| `notion_4xx` / `tldv_4xx` / `claude_4xx` | API 4xxエラー (`code`/`body` redacted) |
| `tldv_fetch_failure_fallback` | tl:dv ネットワーク失敗→null返却 |
| `tldv_retries_fallback` | tl:dv 3回retry全失敗→null返却 |
| `state_parse_failed_reset` | state JSONパース失敗、バックアップ退避 |
| `queue_soft_limit_reached` | キュー3000件超過、新規enqueue抑制 |
| `webhook_oversize` | Webhookペイロード256KB超 |
| `webhook_secret_missing_public_endpoint` | secret未設定 (setup時警告) |

**ERROR レベル (調査必要)**:
| `msg` 値 | 意味 |
|---|---|
| `process_failed_requeue` | 処理失敗→retry_queue投入 (`meetingId`/`err`) |
| `giveup_after_max_retries` | 5回失敗→dead_letter |
| `partial_max_attempts_exceeded` | partial 8回超→dead_letter |
| `orphan_max_recoveries` | orphan 10回超→dead_letter |
| `state_hard_overflow_truncating` | Properties 500KB接近で強制truncate |
| `webhook_secret_not_configured` | doPost実行時にsecret未設定 (認証拒否) |
| `webhook_error` | doPost内で予期しない例外 |
| `backfill_page_failed` | バックフィル1ページ取得失敗 |

💡 **検索のコツ**: Stackdriver で `msg="XXX"` で絞り込み可能。`level="ERROR"` で障害だけ一覧できる。

### 運用3: コード修正 → 再デプロイ

```bash
# 1. ローカル修正
vim Code.gs  # or 任意のエディタ

# 2. push
clasp push --force

# 3. Web App 再デプロイ (doPost/doGet を変更した場合必須)
```

**Web App 再デプロイ** (🔴 URL変わらない手順):

1. エディタ右上 **「デプロイ」** → **「デプロイを管理」**
2. 既存デプロイの右にある **✏️ (編集)** アイコン
3. **「バージョン」** ドロップダウンで **「新しいバージョン」** 選択
4. 説明欄に変更内容を記載
5. **「デプロイ」**

→ **URL (`/exec`) は変わらない**、tl:dv Webhook 再登録不要。

⚠️ **「新しいデプロイ」から作成するとURLが変わる**ので避ける (tl:dv Webhook 登録し直しが必要になる)。

### 運用4: dead_letter からの復活

#### 4-1. dead_letter 数の確認
```
YOUR_WEBAPP_URL?t=YOUR_SECRET
```
→ `deadLetters: N` の数値

#### 4-2. 特定 meeting ID の復活

🔴 **重要**: GAS エディタの ▶ ボタンは **引数なしで関数を呼ぶ** (引数入力ダイアログは存在しない)。そのため `reviveMeeting('abc123')` を直接実行できない。以下のラッパー方式を使う:

**ステップ1**: エディタ (`https://script.google.com/d/YOUR_SCRIPT_ID/edit`) で任意の `.gs` ファイル末尾に以下を追加:
```javascript
function _reviveTarget() {
  // 復活させたい meeting ID をここに書く
  return reviveMeeting('PUT_MEETING_ID_HERE');
}
```

**ステップ2**: `'PUT_MEETING_ID_HERE'` を実際の meeting ID に置き換え → 保存 (Ctrl+S / Cmd+S)

**ステップ3**: 関数セレクタで **`_reviveTarget`** 選択 → ▶ 実行

**ステップ4**: 実行ログで以下を確認:
```
{"meetingId":"...","msg":"dead_letter_revived"}
```
返り値: `revived: xxxxxx`

**ステップ5** (推奨): 復活完了後、`_reviveTarget` 関数を削除して保存 (クリーンアップ)

#### 4-3. 全 dead_letter 一括復活 (🟡 注意: 大量時のみ)

エディタに一時的に以下を追加 → 実行:
```javascript
function reviveAllDeadLetters() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) throw new Error('busy');
  try {
    const state = loadState();
    const ids = state.dead_letters.map(x => x.meetingId);
    for (const id of ids) reviveFromDeadLetter(state, id);
    saveState(state);
    return `revived ${ids.length} items`;
  } finally { lock.releaseLock(); }
}
```

### 運用5: シークレットローテーション

#### 5-1. `TLDV_WEBHOOK_SECRET` の rotate

1. **Phase 5.1** で新secret生成
2. Script Properties の `TLDV_WEBHOOK_SECRET` を新値に上書き (エディタ ⚙️ → スクリプトプロパティ)
3. tl:dv Webhook画面 (Phase 12) で URL の `?t=` 部分を新値に変更
4. GAS の `doPost` は毎回 `_invalidateSecretCache()` するので即反映 (最大数秒)

🔴 **旧secretで来るWebhookは rotate 後は unauthorized で拒否される**。tl:dv 側更新は即時に。

#### 5-2. `NOTION_INTEGRATION_TOKEN` の rotate

1. https://www.notion.so/my-integrations → `tldv-sync-bot` → Configuration → **「Show」** の横の **「⋯」** → **「Refresh secret」**
2. 新secretをコピー
3. Script Properties の `NOTION_INTEGRATION_TOKEN` を上書き
4. エディタで `setup` 再実行して `notion_meetings_ok` 確認

#### 5-3. `TLDV_API_KEY` の rotate

1. Phase 1.2 で新キー発行 (旧キーは自動失効)
2. Script Properties の `TLDV_API_KEY` を上書き
3. `setup` 再実行

### 運用6: トラブルシュート

| 症状 | 確認 | 対処 |
|---|---|---|
| 同期が進まない | `totalSynced` が増えない | トリガー存在確認 (⏰アイコン) → ログで `sync_skip_locked` 続いていないか → `retry`/`deadLetters` 確認 → `syncLoop` 手動実行 |
| 全件 Error | 最初の数件で失敗 | ログの `notion_4xx`/`tldv_4xx` から原因特定 |
| `body failed validation` in Notion error | プロパティ名不一致 or 型不一致 | Phase 3.2-3.3 の表と Notion DBを完全照合。`Duration (min)` の括弧半角/スペース注意 |
| `object_not_found` in Notion error | Integration接続漏れ | Phase 4.2 で両DBに個別接続 |
| `is_datetime` 400エラー | ⚠️ 既知: Notion APIに `is_datetime` フィールドは存在しない | 既にコードで対応済み。Code.gs L572 `{ date: { start: normalized } }` のみ |
| Webhook届かない | 新規会議がNotionに入らない | tl:dv 側URL確認 → `?t=<secret>` 一致 → ログに `webhook_received` 出ているか |
| 日本語が1文字ごとスペース | ⚠️ 既知: tl:dv API仕様 | 既にコードで対応済み。Code.gs `_normalizeJpText` |
| 実行時間超過 | `Exceeded maximum execution time` | `ITEMS_PER_RUN` を 5 に下げる、`PER_ITEM_BUDGET_MS` を 120000 に |
| Notion 429連発 | rate limit超過 | `NOTION_DELETE_THROTTLE_MS` を 500 に上げる |
| 500KB Properties超過 | `state_hard_overflow_truncating` | 自動trim発動中。根本は同期遅れ、`ITEMS_PER_RUN` 見直し |
| `Sync Status: Syncing` が長時間残る | 処理途中で停止 | 20分で orphan recovery が発動して自動復旧。それ以上なら手動で Meetings DB の Status を `Queued` に戻す |

### 運用7: バックアップ・リカバリ

| データ | バックアップ方式 | 復元方式 |
|---|---|---|
| Notion Meetings DB | Notion標準 (ワークスペース設定 → エクスポート) | Notion UIからインポート |
| Script Properties `STATE` | `state_parse_failed_reset` 時に `STATE_BACKUP_YYYY-MM-DD` キーに自動退避 | Script Properties UI で手動コピー戻し |
| ソースコード | Git管理 | `git checkout` + `clasp push` |
| シークレット | パスワードマネージャ | そこから再投入 |

**全件再同期手順**:
1. エディタ → 関数セレクタで `runBackfill` 選択 → ▶
2. state.cursor がリセットされ、次のsyncLoopから再取り込み開始
3. 既存のNotionページは `Content Hash` 一致でskipされるので二重にならない
4. SCHEMA_VERSION変更時は全ページ再作成 (新チャンク仕様適用)

### 運用8: enrichment 有効化

Notion AI だけで足りない時、Claude Haiku 4.5 で追加の要約・Action Item抽出・Key Quote抽出を走らせる。

#### 8-1. コスト見積
- Claude Haiku 4.5 は廉価 (1000会議で概算 数百円)
- トランスクリプト冒頭のみ送信 (prompt 6000字 + system 200字 程度)

#### 8-2. 有効化手順
1. Anthropic Console (https://console.anthropic.com/) で API Key 発行
2. Script Properties に `ANTHROPIC_API_KEY` 追加
3. `Config.gs` の `ENABLE_ENRICHMENT: true` に変更
4. `clasp push --force`
5. `setup` 実行で `claude_ok` ログ確認
6. 既存同期済みページを再処理したい場合: `SCHEMA_VERSION` を書き換えると全件再同期 (`v2-topic-toggle` → `v3-enriched`)

#### 8-3. enrichment 時の追加機能
- Executive Summary (3行要約)
- Action Items 抽出 + Action Items DB 作成
- Key Quotes (印象的な発言抜粋)
- Type の精度向上

---

## Appendix A: 全ソースコード

**同ディレクトリの `Appendix_A_sources.md` に全9ファイルの完全版ソースコードが埋め込まれています**。そこから直接コピーするか、本リポジトリの `tldv_notion_sync/` ディレクトリから `.gs` ファイルを直接コピーしてください (後者推奨、改行コード問題なし)。

### ソースファイル一覧

| # | ファイル | 行数 | 役割 |
|---|---|---|---|
| 1 | `appsscript.json` | 14 | OAuth scope + Web App 設定 |
| 2 | `Config.gs` | 104 | 設定定数 + シークレットアクセサ |
| 3 | `Logger.gs` | 51 | 構造化ログ + redact |
| 4 | `State.gs` | 325 | キュー/リトライ/in_flight 管理 |
| 5 | `TldvClient.gs` | 93 | tl:dv API wrapper |
| 6 | `NotionClient.gs` | 253 | Notion API wrapper + block builders |
| 7 | `Enricher.gs` | 211 | Claude enrichment (デフォルトOFF) |
| 8 | `Code.gs` | 968 | エントリポイント + 会議処理コア |
| 9 | `.claspignore` | 9 | clasp除外設定 |

### 関数⇔Notionプロパティ対応表

Meetings DB プロパティ参照箇所 (Code.gs):

| プロパティ | 参照関数/行 |
|---|---|
| `Title` | `_buildPropertiesNoHash` |
| `tldv_id` | `_buildPropertiesNoHash` / `Notion.findMeetingByTldvId` |
| `Date` | `_buildPropertiesNoHash` |
| `Duration (min)` | `_buildPropertiesNoHash` |
| `Type` | `_buildPropertiesNoHash` |
| `Topics` | `_buildPropertiesNoHash` |
| `Attendees` | `_buildPropertiesNoHash` |
| `Organizer` | `_buildPropertiesNoHash` |
| `Sync Status` | `_processOne` (PHASE4, 7) / `_trySetErrorStatus` |
| `Executive Summary` | `_buildPropertiesNoHash` |
| `Recording URL` | `_buildPropertiesNoHash` |
| `Content Hash` | `_processOne` (PHASE7) |

Action Items DB プロパティ参照箇所:

| プロパティ | 参照関数 |
|---|---|
| `Task` | `_buildActionItemProperties` |
| `Source Meeting` | `_buildActionItemProperties` / `Notion.findActionItemsForMeeting` |
| `Status` | `_buildActionItemProperties` |
| `Assignee` | `_buildActionItemProperties` |
| `Due Date` | `_buildActionItemProperties` |
| `Priority` | `_buildActionItemProperties` |
| `Context` | `_buildActionItemProperties` |

---

## Appendix B: 設定リファレンス

`Config.gs` の CONFIG オブジェクト:

| キー | デフォルト | 意味 | 調整タイミング |
|---|---|---|---|
| `SAFE_EXECUTION_MS` | 3.5分 | 1実行の最大時間 | 実行時間超過時は下げる |
| `PER_ITEM_BUDGET_MS` | 180秒 | 1会議の最大処理時間 | 大会議で partial 頻発時は上げる |
| `ITEMS_PER_RUN` | 10 | 1実行の最大処理件数 | 実行時間超過時は下げる |
| `BACKFILL_PAGE_SIZE` | 50 | tl:dv 1ページ件数 | 基本変更不要 |
| `INCREMENTAL_MAX_PAGES` | 20 | 増分検出最大ページ | 高頻度運用で漏れ発生時に上げる |
| `MAX_RETRIES` | 5 | 失敗リトライ回数 | 基本変更不要 |
| `MAX_PARTIAL_ATTEMPTS` | 8 | partial最大継続数 | 巨大会議対応で上げる |
| `NOTION_DELETE_THROTTLE_MS` | 350 | ブロック削除間隔 | 429頻発時に上げる (500など) |
| `NOTION_MAX_CLEAR_BLOCKS_PER_RUN` | 120 | 1実行の削除上限 | 基本変更不要 |
| `QUEUE_SOFT_LIMIT` | 3000 | キュー膨張抑制 | 大量同期時に上げる |
| `STATE_BYTES_SOFT_LIMIT` | 350KB | state縮退開始 | 基本変更不要 |
| `SEEN_EVENT_IDS_MAX` | 500 | Webhook replay検知 | 基本変更不要 |
| `IN_FLIGHT_TTL_MS` | 20分 | orphan recovery閾値 | 処理時間長いケースで上げる |
| `WEBHOOK_MAX_BODY_BYTES` | 256KB | POSTペイロード上限 | 基本変更不要 |
| `ENABLE_ENRICHMENT` | false | Claude強化機能 | enrichment有効時にtrue |
| `SCHEMA_VERSION` | `v2-topic-toggle` | チャンク仕様識別子 | 設計変更時に更新 |
| `TOPIC_TRANSCRIPT_MAX_CHARS` | 8000 | 1トピックのtranscript上限 | 長時間会議対応 |
| `TOPIC_SPEAKERS_PREVIEW` | 5 | heading話者数 | - |
| `FALLBACK_WINDOW_MIN` | 5分 | topic無し時の時間窓 | - |

---

## Appendix C: 既知の落とし穴

**これを読むと半日の事故回避**。

### C-1: Notion API `is_datetime` フィールドは存在しない 🔴

❌ 間違い:
```javascript
props['Date'] = { date: { start: normalized, is_datetime: true } };
// → 400 error: "body.properties.Date.date.is_datetime should be not present"
```

✅ 正しい:
```javascript
props['Date'] = { date: { start: normalized } };
// Notion は start の形式 (ISO8601 with or without time) で自動判定
```

### C-2: tl:dv 日本語 transcript の1文字スペース挿入 🔴

tl:dv `/transcript` APIは日本語テキストを `"ゲ ロ ン ち ゃ ん"` のように1文字ごとに半角スペース挿入して返す。コード側で正規化必須:
```javascript
// 非ASCII同士の単一空白のみ削除
text.replace(/(?<=[^\x00-\x7F])\s(?=[^\x00-\x7F])/g, '')
```
既に `_normalizeJpText` で実装済み。自分で transcript を直接使う拡張機能を作る場合は注意。

### C-3: Notion 新option自動追加による DB option上限到達 🟡

Multi-select/Select にコードから新しい name を送ると **Notion が自動で option を追加**。Topics のような自由記述系は長期運用で100 option上限に達する。

防御策 (既に実装済み):
- `Type` は `TYPE_WHITELIST` でフィルタ
- `Priority` は `PRIORITY_WHITELIST` でフィルタ
- `Topics` は制限無し (拡張性優先)

### C-4: clasp push が削除を反映しない 🟡

`clasp push --force` は更新・追加はするが、ローカルで削除したファイルがリモート (GAS側) に残るケースがある。Phase 8.3 のBootstrap.gs削除時には**必ず GASエディタで目視確認**。

### C-5: `?t=<secret>` URLがログに残る 🔒

Webhook URL はパスワードレベルの機密。漏洩経路:
- ブラウザ履歴 (doGet で状態確認時)
- tl:dv側の Webhook管理画面 (保存される)
- Stackdriver ログ (query string)

対策:
- ブラウザ履歴は Incognito/Private で開く
- tl:dv側は運用者のみアクセス可能なら許容
- Stackdriver ログは `_redact` で自動マスク (Logger.gs)

### C-6: Apps Script 同時実行 quota

Consumer Googleアカウント:
- 6分/実行
- 6時間/日 実行時間quota
- 同時実行 30

Workspace アカウント:
- 30分/実行
- 6時間/日

→ 1000会議のバックフィル中にquotaを食い尽くす可能性は低いが、巨大ワークスペース (10000件超) 運用時は Workspaceアカウント推奨。

### C-7: Notion Title 2000文字、rich_text 2000文字/要素、100要素/ブロック

コード側で `NOTION_TITLE_MAX=2000`, `NOTION_RICH_TEXT_MAX=1900` (保守側)、`toRichText_` で自動分割。境界ギリギリの設計なので、Notion API spec変更時に注意。

### C-8: tl:dv transcript の 60秒 timeout

長時間会議 (3時間超) で transcript fetch が GAS UrlFetchApp の 60秒 timeout に到達することあり。`Tldv.getTranscript` は `allowFailure:true` で null 返却 → notes のみで同期続行。データは失われないが **transcript が欠落する会議が一部出る**。再同期時に解決されることが多い。

### C-9: MCP作成時のDB階層崩れ

Claude Code + Notion MCP でDB作成すると、稀に Meetings/Action Items が親ページ直下ではなく別階層に作られる。Phase 4.2 で **両DBに個別接続** することで回避。

### C-10: Web App `/dev` vs `/exec` URL 混同

`/dev` はHEAD (push直後の最新) を指すが認証挙動が異なる。**必ず `/exec` を使う**。Phase 11.2 参照。

---

## Appendix D: FAQ

### Q1. Claude API キーは必須？
**A**: いいえ。`ENABLE_ENRICHMENT: false` (デフォルト) なら不要。tl:dvの `notes` API が既に markdownContent と structuredNotes を返すので、基本機能はfallbackだけで動く。

### Q2. Notion AI を使えば Enricher 不要？
**A**: 概ね YES。Notion AI Autofill プロパティで DB上で自動要約・抽出可能。GAS同期時は構造化とフルテキスト保持に専念し、検索・要約は Notion AI に任せるのが最もコスパ良い。

### Q3. 既存 Notion ワークスペースで動く？
**A**: YES。Phase 3 で新しく親ページ+3つのDBを作るだけ。既存構造と干渉しない。

### Q4. バックフィル中断したい
**A**: エディタに一時関数:
```javascript
function pauseBackfill() {
  const state = loadState();
  state.cursor.backfill_complete = true;
  saveState(state);
  return 'paused';
}
```
実行 → 次回 syncLoop から新規バックフィルは走らない。再開は `runBackfill` で cursor リセット。

### Q5. 特定の会議だけ再同期したい
**A**: Notion でその Meeting ページを開き、`Content Hash` プロパティを空にする → 次回 syncLoop で hash不一致により再処理。

### Q6. 機密会議を除外したい
**A**: 現状全件同期。除外機能は未実装。`_processOne` 冒頭で `meeting.name` パターン判定 (例: `[SECRET]` タグ) で早期return する改修が必要。

### Q7. 複数人 (チーム) で使える？
**A**: 現在の設計はtl:dv オーナー1人用。チーム全員のmeetingを同期する場合:
- option A: 各人がこのシステムを自分のGASで立てる (独立)
- option B: tl:dv の共有設定でオーナーを1人に集約してそこで動かす

### Q8. GASの代わりに Cloudflare Workers や AWS Lambda は？
**A**: 可能だが本書対象外。同じロジックを移植する場合、`PropertiesService` → KV/DynamoDB、`LockService` → 分散ロック、`ScriptApp.Trigger` → Cron に置き換え。コード構造はほぼそのまま使える (非同期/並行の扱いは再設計要)。

### Q9. 費用は？
| 項目 | 月額目安 |
|---|---|
| tl:dv Business Plan | プラン次第 |
| Notion | Free〜有料プラン |
| Google Apps Script | 無料 (quota内) |
| Claude API (enrichment有効時) | 数百円 (1000会議) |

### Q10. 検索品質を上げるには？
**A**: 詳細は Phase 13 完了後の「ナレッジ検索強化フェーズ」参照 (本書には未収録、別ドキュメント)。主な打ち手:
- People DB + relation で人ベース検索
- Projects DB で案件ベース縦串
- Notion AI Autofill で AI要約/アクション抽出
- DBビューで目的別の切り口提供

---

## Appendix E: 参考リンク

### 公式ドキュメント
- [tl:dv API Reference](https://doc.tldv.io/index.html)
- [tl:dv Webhooks Help](https://intercom.help/tldv/en/articles/11583137-api-and-webhooks)
- [Notion API Reference](https://developers.notion.com/reference/intro)
- [Notion API Request Limits](https://developers.notion.com/reference/request-limits)
- [Notion Integrations Help](https://www.notion.com/help/add-and-manage-connections-with-the-api)
- [Google Apps Script](https://developers.google.com/apps-script)
- [Apps Script Web Apps](https://developers.google.com/apps-script/guides/web)
- [clasp (Google Apps Script CLI)](https://github.com/google/clasp)
- [Claude API](https://docs.claude.com/en/api/overview)

### 関連

- [IANA Timezone Database](https://www.iana.org/time-zones) (`appsscript.json` timezone)
- [openssl rand](https://www.openssl.org/docs/manmaster/man1/openssl-rand.html)

---

## 🎯 完了チェックリスト

実装完了した社員は以下を全て✅できる状態:

- [ ] Phase 0: Node.js v20+, clasp v3+, Apps Script API有効化
- [ ] Phase 1: tl:dv APIキー取得 & 動作確認
- [ ] Phase 2: Notion Integration `tldv-sync-bot` 作成 & Capabilities 4つ全オン
- [ ] Phase 3: 親ページ + Meetings DB + Action Items DB + _Sync State 作成 & 全プロパティ名完全一致
- [ ] Phase 4: Integration を親ページ + 両DB 計3箇所に接続
- [ ] Phase 5: Webhook Secret 64文字hex生成 & パスマネージャ保管
- [ ] Phase 6: clasp login + create で Script ID 取得
- [ ] Phase 7: 全9ファイル配置 + Config.gs のID書き換え + push
- [ ] Phase 8: Script Properties 3つ (or 4つ) 投入 + Bootstrap.gs 削除 + GAS目視確認
- [ ] Phase 9: `setup` 実行で `notion_meetings_ok` / `notion_action_items_ok` / `tldv_ok` が全green
- [ ] Phase 10: `installTriggers` 実行 & トリガー2つ設置確認
- [ ] Phase 11: Web App デプロイ (`/exec` URL) & `?t=...` 付きGETで全状態JSON確認
- [ ] Phase 12: tl:dv Webhook 2種 (MeetingReady/TranscriptReady) 登録 & 偽POSTで `{queued:true}` 確認
- [ ] Phase 13: `runBackfill` 実行 & Meetings DB にページ作成される & `hasMoreWork:false` 到達
- [ ] 運用: Web App URL ブックマーク & パスマネージャに全シークレット & トラブルシュート表を確認

---

**📮 フィードバック・質問**: 
- 実装中に詰まった箇所、UI変更で手順ズレた箇所は PR/Issue で報告
- 社内Slack #knowledge-sync チャンネル (該当あれば)

**📅 バージョン履歴**:
- v1.0 (2026-04-22): 初版。3レビューア評価で 65.3/100
- v2.0 (2026-04-22): 3レビュー44項目反映。Phase番号統一、Windows UX(Git Bash/PowerShell併記)、既知バグ対処(is_datetime/日本語正規化)、rotation手順、チャンキングv2-topic-toggle。評価 86.3/100
- v3.0 (2026-04-23): v2再レビューのクリティカル修正:
  1. Appendix_A_sources.md に全9ファイルのソースコードを完全埋め込み (独立配布可能)
  2. Notion DB の実ID全てを placeholder (`xxxxxxxx-...`) に差し替え
  3. reviveMeeting GAS UI 引数ダイアログ不在 → ラッパー関数方式を第一推奨に変更
  4. Phase 8.4 UI位置「左下」→「左サイドバー」正確化
  5. Phase 8.2.3 関数セレクタ位置「▶の左」→「▶とデバッグボタンの間」修正
  6. Phase 9.2 実行ログ位置「左下」→「中央下」修正
  7. Phase 13 所要時間表を精緻化、GAS quota整合の新セクション追加
  8. Phase 12 Webhook event 名の正確性補足
  9. Phase 6.2 Script ID再取得方法追加
  10. Phase 3.2 MCP期待出力JSON例 + 失敗時フォールバック指示
  11. 運用2ログメッセージ表を50+件に拡充 (INFO/WARN/ERROR分類)
  12. 用語集に partial/orphan/PHASE1-7/chunk/doGet/doPost 追加
  13. `.claspignore` に IMPLEMENTATION_MANUAL.md / Bootstrap.gs 追加

---

**End of Implementation Manual**
