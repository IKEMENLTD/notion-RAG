---
name: tldv-notion-sync
description: |
  Build, deploy, or maintain the tl:dv → Notion meeting knowledge sync system. Use when user mentions:
  "tl:dv sync" / "tldv notion" / "tldv_notion_sync" / "meeting sync to notion" / "meeting RAG" /
  "apps script tldv webhook" / "clasp deploy" / "tldv notion automation" /
  「会議ナレッジシステム」/「議事録を Notion に自動保存」/「会議自動同期」/「tl;dv Notion 連携」/
  「Notion自動同期」/「議事録同期」/「会議議事録 自動化」/
  「Notionが更新されない」/「tldv sync が止まった」/「GASエラー dead_letter」.
  Walks Phase 0-13 implementation, handles known bugs (is_datetime, Japanese normalization, Logger recursion, 403 tolerance, Webhook camelCase, Cloudflare 1010), manages clasp deployment, Notion schema, GAS triggers, Webhook setup, ongoing operations, secret rotation, state recovery.
# homepage: 配布時は実GitHub OrgのURLに置換 (例: https://github.com/acme-corp/tldv-knowledge-sync)
homepage: https://github.com/IKEMENLTD/notion-RAG
allowed-tools: >
  Read, Write, Edit, Bash, Grep, Glob, WebFetch, WebSearch,
  mcp__notion__search, mcp__notion__fetch,
  mcp__notion__create-pages, mcp__notion__create-database,
  mcp__notion__update-page, mcp__notion__update-database,
  mcp__notion__move-pages
metadata:
  openclaw:
    requires:
      plans:
        - tl:dv Business Plan
      env:
        - TLDV_API_KEY
        - NOTION_INTEGRATION_TOKEN
        - TLDV_WEBHOOK_SECRET
        - ANTHROPIC_API_KEY (optional, only when ENABLE_ENRICHMENT=true)
      tools:
        - Node.js 20+
        - "@google/clasp v3+"
        - openssl (Git Bash bundled on Windows)
    primaryEnv: TLDV_API_KEY
  version: "3.1.0"
---

# tl:dv → Notion Meeting Knowledge Sync

Syncs tl:dv meetings into Notion as structured, RAG-searchable knowledge. Production-tested on 1000+ meetings.

## When to Use

| Situation | Action |
|---|---|
| User asks to set up tl:dv sync from scratch | Walk [deployment.md](references/deployment.md) Phase 0-13 |
| `totalSynced` frozen / sync stuck | [troubleshooting.md#sync-not-progressing](references/troubleshooting.md) |
| `dead_letters > 0` reported | [troubleshooting.md#dead_letters--0](references/troubleshooting.md) |
| Wrong chunking in Notion | Bump SCHEMA_VERSION → [schema.md#schema_version-management](references/schema.md) |
| Adding enrichment | [deployment.md#enrichment-enablement](references/deployment.md) |
| New Notion DB migration | [schema.md](references/schema.md) |
| Architecture questions | [architecture.md](references/architecture.md) |

## When NOT to Use

- Generic GAS questions → use general Claude Code
- Generic Notion API questions → use Notion MCP directly
- Other meeting tools (Otter/Fireflies) → this skill is tl:dv-specific
- Building a different meeting sync architecture → the 7-phase design is opinionated; don't force-fit

## Progressive Disclosure Map

Read ONLY what the task needs. Don't front-load all references.

| Task | Read first | Then maybe | Skip |
|---|---|---|---|
| **Phase 0-7 (setup + push)** | [deployment.md](references/deployment.md) | [schema.md](references/schema.md) (for Phase 3), [sources.md](references/sources.md) (for Phase 7 source code) | architecture/troubleshooting |
| **Phase 3 (Notion DB)** | [schema.md](references/schema.md) | [sources.md](references/sources.md) | - |
| **Phase 8-13 (deploy + backfill)** | [deployment.md](references/deployment.md) | [troubleshooting.md](references/troubleshooting.md) (for errors) | architecture |
| **Source code lookup / function map** | [sources.md](references/sources.md) | [architecture.md](references/architecture.md) | - |
| **Diagnosing error** | [troubleshooting.md](references/troubleshooting.md) | [architecture.md](references/architecture.md) (deeper), [sources.md](references/sources.md) (file locations) | schema |
| **Design change** | [architecture.md](references/architecture.md) | [schema.md](references/schema.md) | - |
| **dead_letter revival** | [troubleshooting.md#reviving-dead_letter-items](references/troubleshooting.md) | - | - |
| **Secret rotation** | [deployment.md#secret-rotation](references/deployment.md) | - | - |

## Authentication Quick Reference

4 secrets in GAS Script Properties:

| Key | Source | Required? | Details |
|---|---|---|---|
| `TLDV_API_KEY` | https://tldv.io/app/settings/personal-settings/api-keys | ✅ | Business Plan only |
| `NOTION_INTEGRATION_TOKEN` | https://www.notion.so/my-integrations | ✅ | `ntn_xxx` or `secret_xxx` |
| `TLDV_WEBHOOK_SECRET` | `openssl rand -hex 32` local | ✅ | 64-char hex |
| `ANTHROPIC_API_KEY` | https://console.anthropic.com/ | Optional | Only when `ENABLE_ENRICHMENT=true` |

See [deployment.md#secret-management](references/deployment.md) for full setup.

## Top 3 Critical Tips

These are production-learned, fail-immediately-if-violated gotchas. Full list in [troubleshooting.md#critical-tips](references/troubleshooting.md).

1. **Never include `is_datetime: true` in Notion Date properties.** Notion auto-detects from `start` format. Including it causes 400 validation_error. Fixed in `_buildPropertiesNoHash` (Code.gs).

2. **Webhook URL = secret.** The `?t=<TLDV_WEBHOOK_SECRET>` query parameter is password-level confidential. Treat as such. Rotate immediately if leaked — see [deployment.md#secret-rotation](references/deployment.md).

3. **Web App re-deploy must use "New Version" in EXISTING deployment.** "New Deployment" creates a different URL and breaks tl:dv Webhook. See [deployment.md#web-app-deployment](references/deployment.md).

## Known Bugs (Registry)

Quick summary. Full technical details in [troubleshooting.md#known-bugs-detail](references/troubleshooting.md).

| Bug | Status | Where documented |
|---|---|---|
| `is_datetime: true` → 400 | Fixed v3.0 | [troubleshooting.md](references/troubleshooting.md), [schema.md#date](references/schema.md) |
| Japanese 1-char space | Fixed v3.0 | [troubleshooting.md](references/troubleshooting.md), [architecture.md#data-flow-transcript-chunking-v21](references/architecture.md) |
| Logger infinite recursion | Fixed v3.0 | [troubleshooting.md#known-bugs-detail](references/troubleshooting.md) |
| tl:dv 403 on old `/notes` | Fixed v3.0 | [troubleshooting.md](references/troubleshooting.md) |
| v2 topic time order | Fixed v2.1 | [architecture.md#data-flow-transcript-chunking-v21](references/architecture.md) |
| v2 + v1 Topics double-print | Fixed v2.1 | [architecture.md#data-flow-transcript-chunking-v21](references/architecture.md) |
| Webhook fail-open | Fixed v3.0 | [troubleshooting.md#known-bugs-detail](references/troubleshooting.md) |
| Cloudflare 1010 (tl:dv) | Workaround | [troubleshooting.md#known-bugs-detail](references/troubleshooting.md) |

## Workflow Entry Points

Call these to start the corresponding flow — all details are in references, not inline here.

- **New deployment**: Read [deployment.md Phase 0-13](references/deployment.md) in order. ~90 min.
- **Health check**: `GET <WebAppURL>/exec?t=<WEBHOOK_SECRET>&v=1` — see [troubleshooting.md#diagnosis-first](references/troubleshooting.md).
- **Code changes**: Edit `src/*.gs` → `clasp push --force` → re-deploy Web App (Manage Deployments → Edit → New Version, URL unchanged).
- **Schema change**: Bump `CONFIG.SCHEMA_VERSION` → forces full re-sync with new chunking.
- **Secret rotation**: [deployment.md#secret-rotation](references/deployment.md).
- **Emergency stop**: `removeTriggers()` → investigate → fix → `installTriggers()`.

## Output Conventions

When guiding deployment/modification:
- State each Phase as it starts with ⏱ estimated time
- Use 🔴/🟡/⚪ indicators for must-do / should-do / optional steps (unless user prefers no emojis — check conversation context)
- After each Phase, show the concrete verification command + expected output
- On error: match to the Known Bugs table FIRST. Deep-dive only if no match.

## Best Practices

1. **Keep `ENABLE_ENRICHMENT: false`** unless there's a concrete reason. tl:dv `structuredNotes` + `markdownContent` is usually enough; Notion AI handles query-time summarization.
2. **Monitor `doGet?t=...&v=1` weekly** — check `deadLetters`, `errors_24h_count`, `hasMoreWork`.
3. **Rotate secrets every 90 days** — see [deployment.md#secret-rotation](references/deployment.md).
4. **Bash scope**: The user's environment may contain sensitive files. Never run `rm -rf`, `Remove-Item -Recurse`, or similar destructive commands without explicit user confirmation.
