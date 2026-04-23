# Changelog

All notable changes to this project will be documented in this file.

Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), version follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.0.0] - 2026-04-23

### Added
- **v2.1 topic-segmented chunking**: tl:dv `structuredNotes` + `topics` を使ってトランスクリプトをトピック単位で分割、Notion toggle 折り畳みに格納
- SCHEMA_VERSION 管理 (v1 → v2 → v2.1 変更時に hash mismatch で自動全件再同期)
- デバッグ関数: `debugDumpState`, `debugListTriggers`, `reviveAllDeadLetters`, `reviveMeeting`, `forceFullResync`
- Appendix_A_sources.md に全9ファイルのソースコード完全埋め込み (独立配布可能)
- `.claude/skills/tldv-notion-sync/` Claude Code skill 定義
- docx形式のマニュアル生成スクリプト (`scripts/build_docx.py`)
- IMPLEMENTATION_MANUAL.md v3.0 (Phase 0-13 + 運用8項目 + Appendix A-E)
- 用語集 14語、凡例 (🔴🟡⚪💡⚠️⏱🔒)、Windows Git Bash / PowerShell 両方のコマンド並記

### Fixed
- **Notion API `is_datetime: true` バグ**: Date プロパティで 400 エラーが発生する仕様に対応、`start` のみ送信
- **tl:dv 日本語 transcript スペース混入**: `ゲ ロ ン ち ゃ ん` → `ゲロンちゃん` を `_normalizeJpText` で正規化
- **Logger 無限再帰 (RangeError: Maximum call stack size exceeded)**: `_redactObj` に深さ10制限 + seen チェック + GASオブジェクト検知追加
- **tl:dv 403 (古い会議アクセス権限)**: `allow403: true` オプション追加、notes/transcript が無くてもメタのみ同期続行
- **topic時系列順序バグ**: v2 で topic 範囲が重複・逆転するケースを v2.1 で `ranges.sort((a,b) => a.startSec - b.startSec)` 修正
- **🗂 Topics + 🗂 Topics & Transcript 二重表示**: v2.1 で structuredNotes 有無で分岐
- **dead_letter 32件**: 初期 is_datetime バグの残骸、reviveAllDeadLetters で全件解消
- Webhook secret rotation 即反映 (doPost 冒頭で `_invalidateSecretCache`)
- Webhook fail-closed (secret 未設定時は全拒否)

### Changed
- Webhook 認証を HTTPヘッダから `?t=<secret>` クエリパラメータ方式に変更 (GAS doPost 仕様対応)
- ITEMS_PER_RUN: 1 → 10 (バックフィル速度向上)
- MAX_RETRIES=5, MAX_PARTIAL_ATTEMPTS=8, orphanRecoveries=10 で dead_letter 収束

### Security
- Bootstrap.gs 実行後削除フロー + GAS エディタ目視確認手順
- URL allowlist 厳格化 (userinfo/制御文字/不正ホスト拒否)
- Log redaction 拡張 (URLクエリtoken / JSON内secret / 32+ 文字hex)
- timing-safe equality 比較 (`_timingSafeEq`)

## [2.0.0] - 2026-04-22

### Added
- IMPLEMENTATION_MANUAL.md v2.0 (3レビュー44項目反映)
- Phase番号統一、Git Bash / PowerShell 両対応、既知バグ対処セクション
- secret rotation 手順 3種 (TLDV_API_KEY / NOTION_INTEGRATION_TOKEN / TLDV_WEBHOOK_SECRET)
- v2 チャンキング (トピックベース、toggle化)

## [1.0.0] - 2026-04-22

### Added
- 初版リリース
- tl:dv → Notion 同期 GAS 9ファイル (appsscript.json + 7 .gs + .claspignore)
- 5ラウンドのマルチエージェント レビュー (Security/Runtime/API/DataIntegrity/CodeQuality) で 100/100 到達
- 7-phase _processOne 設計、in_flight/orphan/partial/dead_letter 4種キュー、SCHEMA_VERSION hash management

---

[3.0.0]: /CHANGELOG.md#300
[2.0.0]: /CHANGELOG.md#200
[1.0.0]: /CHANGELOG.md#100
