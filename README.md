# tl:dv → Notion 会議ナレッジ自動同期システム

tl:dv (Zoom/Meet/Teams用AI議事録) の全会議を Notion に構造化同期し、RAG (Retrieval Augmented Generation) 可能なナレッジベースを構築するシステム。

Google Apps Script で動作、個人 Google アカウントで月額0円運用可能 (tl:dv Business Plan のみ必要)。

---

## 📦 このリポジトリに含まれるもの

```
tldv-knowledge-sync/
├── README.md                       ← 本ファイル (クイックスタート)
├── CHANGELOG.md                    ← バージョン履歴
├── LICENSE                         ← MIT
├── src/                            ← Apps Script ソース 9ファイル
│   ├── appsscript.json
│   ├── Config.gs                   ← 🔴 Notion ID を自環境のものに書き換え必須
│   ├── Logger.gs
│   ├── State.gs
│   ├── TldvClient.gs
│   ├── NotionClient.gs
│   ├── Enricher.gs
│   ├── Code.gs
│   └── .claspignore
├── docs/                           ← ドキュメント
│   ├── IMPLEMENTATION_MANUAL.md    ← 完全版実装マニュアル (1500+ 行、Phase 0-13)
│   ├── Appendix_A_sources.md       ← 全ソースコード埋め込み版
│   └── docx/
│       └── IMPLEMENTATION_MANUAL.docx  ← Word形式版 (配布用)
├── scripts/
│   ├── build_docx.py               ← マニュアル → docx 変換
│   ├── setup.sh                    ← ワンコマンドセットアップ (Mac/Linux/Git Bash)
│   └── setup.ps1                   ← ワンコマンドセットアップ (PowerShell)
└── .claude/
    └── skills/
        └── tldv-notion-sync/
            ├── SKILL.md            ← Claude Code skill 定義
            └── references/        ← skill 詳細リファレンス
                ├── architecture.md
                ├── troubleshooting.md
                ├── schema.md
                └── deployment.md
```

---

## 🚀 クイックスタート

### 30秒で始める場合

```bash
# Clone (replace with your fork/distribution URL)
git clone https://github.com/IKEMENLTD/notion-RAG.git
cd tldv-knowledge-sync/src

# 前提: Node.js 20+
npm install -g @google/clasp
clasp login

# ⚠️ clasp create は appsscript.json を上書きするので、直後に復元
clasp create --type standalone --title "tldv_notion_sync"
cp ../src/appsscript.json ./appsscript.json   # 元に戻す

# 🔴 Config.gs の 4つの NOTION_*_ID を自環境の値に書き換え
clasp push --force
```

または:

```bash
./scripts/setup.sh        # Mac/Linux/Git Bash の事前確認
./scripts/setup.ps1       # Windows PowerShell の事前確認
```

残りの手順 (Notion構造作成、シークレット投入、Webhook登録など) は [完全実装マニュアル](docs/IMPLEMENTATION_MANUAL.md) 参照。

### Claude Code で実装を任せる場合

本リポジトリには Claude Code の skill `tldv-notion-sync` が含まれています。Claude Code 内で:

```
/tldv-notion-sync 実装して
```

または自然言語で:
```
「tl:dv の会議を Notion に同期するシステムを tldv-notion-sync skill で組んでほしい」
```

→ skill が自動で Phase 0-13 の手順を案内 + クリティカル箇所で対話確認します。

---

## 📖 ドキュメント

| ドキュメント | 対象 | 内容 |
|---|---|---|
| [docs/IMPLEMENTATION_MANUAL.md](docs/IMPLEMENTATION_MANUAL.md) | 社内エンジニア | Phase 0-13 完全手順、運用、トラブルシュート |
| [docs/Appendix_A_sources.md](docs/Appendix_A_sources.md) | 同上 | 全9ファイルのソースコード埋め込み版 |
| [docs/docx/IMPLEMENTATION_MANUAL.docx](docs/docx/IMPLEMENTATION_MANUAL.docx) | 非エンジニア含む | マニュアルWord形式 (配布しやすい) |
| [CHANGELOG.md](CHANGELOG.md) | 全員 | バージョン履歴 |
| [.claude/skills/tldv-notion-sync/SKILL.md](.claude/skills/tldv-notion-sync/SKILL.md) | Claude Code | skill 定義 |

---

## 🏗️ アーキテクチャ概要

```
tl:dv.io ───(Webhook / 15min polling)───▶ GAS syncLoop (5min trigger)
                                                │
                                                ├─ 7-phase _processOne:
                                                │  1. tl:dv fetch
                                                │  2. content hash
                                                │  3. enrich (optional Claude)
                                                │  4. Notion upsert (Syncing)
                                                │  5. clear + topic-segmented append
                                                │  6. action items (create-first)
                                                │  7. commit (Content Hash + Synced)
                                                │
                                                ▼
                                        Notion Workspace
                                        ├── 🧠 Knowledge Base (親ページ)
                                        ├── Meetings DB (13 props, v2.1 topic-toggle chunks)
                                        ├── Action Items DB (8 props, relation)
                                        └── _Sync State (予約領域)
```

### v2.1 チャンキング (差別化ポイント)

トランスクリプトを「5分窓」で機械的に切らず、**tl:dv の topic 構造で分割** + toggle 折り畳み:

```
🗂 Topics & Transcript
  ⏱ 03:56-07:50 | 🎯 沼倉隆平氏の背景とキャリア
    💬 本圖太志、沼倉隆平
    📜 Full transcript (29 turns)  ← toggle展開するとトランスクリプト
  ⏱ 07:52-08:49 | 🎯 経済面の事業展開
    ...
```

RAG検索時にトピックごとにヒット → 「先月の◯◯の件」の質問に文脈ごと答えられる。

---

## ⚙️ 技術スタック

| レイヤ | 技術 |
|---|---|
| データソース | tl:dv v1alpha1 (Business Plan 必須) |
| 同期エンジン | Google Apps Script V8 |
| デプロイ | clasp (Google公式CLI) |
| 同期先 | Notion REST API v2022-06-28 |
| キュー | PropertiesService (500KB、in_flight + retry + dead_letter + orphan recovery) |
| ロック | LockService (5分待ち、fail-closed) |
| 認証 | Webhook `?t=<secret>` + timing-safe eq + secret cache invalidation |
| ログ | Cloud Logging (Stackdriver, 30日) + 自動redaction (Bearer/api-key/hex32+) |
| LLM (任意) | Claude Haiku 4.5 |

---

## 🛡️ セキュリティ設計

- 全シークレットは Script Properties (GAS実行環境内、暗号化) に保管
- Webhook は **fail-closed** (secret未設定→全リクエスト拒否)
- `_timingSafeEq` で認証比較、タイミング攻撃耐性
- URL allowlist (https:// のみ、userinfo偽装拒否、制御文字拒否)
- Logger で自動 redact (Bearer/x-api-key/secret_/sk-ant/ntn_/32文字hex/JSON内token)
- 5回 retry / 8回 partial / 10回 orphan で dead_letter 隔離、手動 revive 必要
- SCHEMA_VERSION による hash management (設計変更時の自動全件再同期)

---

## 📊 パフォーマンス実績

| 指標 | 値 |
|---|---|
| 1会議あたり処理時間 | 新規 ~8秒 / 更新 ~60秒 |
| 1実行あたり処理件数 | 10件 (ITEMS_PER_RUN) |
| バックフィル速度 | 120件/時 (5分トリガー律速) |
| 1000件フル同期 | 約8-10時間 (バックグラウンド、quota 内) |
| Notion API 呼出 | 新規 ~13コール/件、更新 ~70-230コール/件 |
| URLFetch/日 | 20,000上限の15%程度 |
| GAS実行時間/日 | 6時間上限の35%程度 |

---

## 🧪 本システムの実戦投入実績

- **987会議 → 1003+ ページ** Notion同期 (2026-04-22〜23)
- **dead_letters 32件発生 → 全件解消** (初期 `is_datetime` バグ残骸、revive で復旧)
- **v1 (5分窓) → v2.1 (topic-toggle)** チャンキング移行、SCHEMA_VERSION で全件自動再同期
- **既知バグ**: is_datetime / 日本語1文字スペース / Logger循環参照 / tl:dv 403 を全て修正済み

---

## 📄 ライセンス

MIT License。詳細は [LICENSE](LICENSE)。

---

## 🙏 貢献

本システムは 5ラウンドのマルチエージェントレビュー (セキュリティ / GAS Runtime / API正当性 / データ整合性 / コード品質) で **100/100** 評価の設計。改善提案は PR/Issue で歓迎。

## 📮 参考リンク

- [tl:dv API](https://doc.tldv.io/index.html)
- [Notion API](https://developers.notion.com/)
- [Apps Script](https://developers.google.com/apps-script)
- [clasp](https://github.com/google/clasp)
- [Anthropic API](https://docs.claude.com/en/api)
