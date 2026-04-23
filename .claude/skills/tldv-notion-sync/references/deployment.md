# Deployment Reference

## Phase 0: Pre-flight Checklist

Before Phase 1 begins, verify **all** of these. Skipping any causes failures downstream.

### 0.1 tl:dv Plan 🔴
- **Business Plan required** for API access. Free/Pro plans return 403 on `/meetings` endpoint.
- Verify: https://tldv.io/app/settings/personal-settings/billing

### 0.2 Network Egress 🔴
Corporate firewall / proxy? Allowlist these hosts (HTTPS outbound):
| Host | Purpose |
|---|---|
| `script.google.com` | clasp login + GAS editor |
| `script.googleapis.com` | clasp push |
| `accounts.google.com` | Google OAuth |
| `api.notion.com` | Notion API |
| `pasta.tldv.io` | tl:dv API |
| `api.anthropic.com` | Claude API (only if ENABLE_ENRICHMENT) |

### 0.3 Local Tools 🔴
```bash
node --version    # v20+
npm --version     # v10+
openssl version   # any 3.x (Git Bash bundled on Windows)
```

### 0.4 Apps Script API Enabled 🔴
https://script.google.com/home/usersettings → toggle **Google Apps Script API** ON.

If corporate Google Workspace policy blocks GAS API, ask admin via Workspace Admin Console.

## clasp Workflow

### Prerequisites
- Node.js 20+ (check: `node --version`)
- `@google/clasp` v3+ (install: `npm install -g @google/clasp`)
- Apps Script API enabled (see 0.4 above)

### Initial Setup

```bash
cd ~/Downloads/tldv_notion_sync
clasp login                              # browser OAuth once
# If browser doesn't open (WSL/remote/restricted env):
#   clasp login --no-localhost    → prints URL + code entry prompt
clasp create --type standalone --title "tldv_notion_sync"
# → outputs Script ID (memo: https://script.google.com/d/XXXXXXXX/edit)
```

Script ID retrieval if forgotten:
```bash
cat .clasp.json           # → {"scriptId": "..."}
# or visit https://script.google.com/home → all your projects listed
```

### 🔴 Critical: appsscript.json overwrite fix

`clasp create` OVERWRITES the local `appsscript.json` with a default (`America/New_York` timezone, no `webapp` config, no `oauthScopes`). **Always restore from the repo's version** before first push:

```bash
# Either copy from repo
cp /path/to/repo/src/appsscript.json ./
# Or paste the correct content:
cat > appsscript.json <<'EOF'
{
  "timeZone": "Asia/Tokyo",
  "dependencies": {},
  "exceptionLogging": "STACKDRIVER",
  "runtimeVersion": "V8",
  "webapp": {
    "executeAs": "USER_DEPLOYING",
    "access": "ANYONE_ANONYMOUS"
  },
  "oauthScopes": [
    "https://www.googleapis.com/auth/script.external_request",
    "https://www.googleapis.com/auth/script.scriptapp"
  ]
}
EOF
```

### Config.gs ID Rewrite (before first push) 🔴

Open `src/Config.gs` and replace **4 placeholders** with IDs from Phase 3.4:

```javascript
// ~line 9-12
NOTION_PARENT_PAGE_ID: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
NOTION_MEETINGS_DB_ID: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
NOTION_ACTION_ITEMS_DB_ID: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
NOTION_SYNC_STATE_PAGE_ID: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
```

Each becomes a hyphen-separated UUID from Notion. See [schema.md#id-format-normalization](schema.md#id-format-normalization) for conversion commands.

### .gitignore (BEFORE pushing to git)

Required entries (the distribution repo already includes these; verify):
```gitignore
.clasp.json            # has personal Script ID
Bootstrap.gs           # will contain real secrets when present
.env                   # never commit env files with real values
.env.*
node_modules/
```

### Push

```bash
clasp push --force    # --force bypasses local vs remote diff check
```

Expected output:
```
Pushed 8 files at HH:MM:SS.
└─ appsscript.json
└─ Code.gs
└─ ...
```

### Script ID re-retrieval

If you forget the Script ID:
```bash
cat .clasp.json | grep scriptId
# or
jq -r '.scriptId' .clasp.json
```

Or via https://script.google.com/home (user's all projects).

## Secret Management

### Method A (recommended): Bootstrap.gs

Create `Bootstrap.gs` locally:
```javascript
function bootstrap_once() {
  PropertiesService.getScriptProperties().setProperties({
    'TLDV_API_KEY': 'YOUR_KEY',
    'NOTION_INTEGRATION_TOKEN': 'ntn_YOUR_SECRET',
    'TLDV_WEBHOOK_SECRET': 'YOUR_64CHAR_HEX',
    // 'ANTHROPIC_API_KEY': 'sk-ant-XXX',   // only if ENABLE_ENRICHMENT
  }, true);
  _invalidateSecretCache();
  Logger.log('Script Properties set.');
  return 'OK';
}
```

Push → Run `bootstrap_once` in GAS editor → Delete local Bootstrap.gs → `clasp push --force` → **Verify in GAS UI that Bootstrap.gs is gone** (clasp occasionally fails to delete).

### First-Run OAuth Authorization Flow (CRITICAL UX, scares new users)

When running `bootstrap_once` or any function the first time, Google prompts:

1. **"Authorization required"** dialog — click **Authorize**
2. Google account picker — select the Google account that owns this GAS project
3. **"Google hasn't verified this app"** warning — this is normal for unpublished personal GAS projects, not a malware warning
4. Click the small **"Advanced"** link (bottom left)
5. Click **"Go to tldv_notion_sync (unsafe)"** — "(unsafe)" means "unverified by Google", not "malicious"
6. OAuth scope list appears — click **"Allow"**

All subsequent executions reuse this authorization. Happens once per user × GAS project.

**Editor UI hints (current as of 2026-04):**
- Function selector: between ▶ run button and 🐞 debug button (top toolbar, dropdown)
- Execution log panel: opens at bottom-center automatically after ▶
- Past executions: `≡` (menu, left sidebar) → **Executions**
- Script Properties: `⚙️` (left sidebar, 4th icon) → **Project Settings** → scroll to **Script Properties**

### Method B: Manual UI input

GAS editor: left sidebar ⚙️ (upper, 4th down) → Project Settings → Script Properties → Add Script Property (4 times for 4 secrets).

## Web App Deployment

### 🔴 `/exec` vs `/dev` URLs

| URL ending | Purpose | Auth | Use case |
|---|---|---|---|
| `/exec` | Fixed deployed version | `access=ANYONE_ANONYMOUS` respected | **Webhook registration** |
| `/dev` | HEAD (latest push) | Requires Google Cookie | Development testing only |

**Always use `/exec` URL for tl:dv Webhook.** `/dev` will reject tl:dv requests because tl:dv has no Google auth.

### First Deploy

1. Editor top-right: **Deploy** → **New Deployment**
2. Gear icon (left) → select **Web App**
3. Settings:
   - Description: `v1 initial`
   - Execute as: **Me** (your gmail)
   - Who has access: **Anyone** (essential for Webhook)
4. **Deploy**
5. Authorize if prompted (same "安全ではない" flow as Bootstrap)
6. Copy the `/exec` URL displayed

### Re-Deploy (after code changes)

🔴 **Same URL = use "New Version" in EXISTING deployment. Different URL = "New Deployment" (avoid, breaks Webhook).**

1. **Deploy** → **Manage Deployments**
2. Click **✏️ (edit)** icon on existing deployment
3. **Version** dropdown → **New Version**
4. Description: what changed
5. **Deploy**

→ URL unchanged, new code active, tl:dv Webhook keeps working.

### Recovery: Wrong URL Generated (accidentally created "New Deployment")

If a separate `/exec` URL was created by mistake (e.g., the first deploy was "New Deployment" instead of editing, or rollback tests):

1. **Deploy** → **Manage Deployments**
2. Identify the old/current deployment in tl:dv (which URL is registered?)
3. **Archive** the unwanted deployment (click `🗑️`)
4. Update tl:dv Webhook URL to match the surviving one: https://tldv.io/app/settings/personal-settings/webhooks
5. Remember the correct `/exec` URL for future rotation

### Health Check

```bash
# Unauthed minimal response
curl "https://script.google.com/macros/s/XXXXX/exec"
# → {"ok":true}

# Authed full state
curl "https://script.google.com/macros/s/XXXXX/exec?t=YOUR_SECRET"
# → {"ok":true, "backfill_complete":..., "queue":..., "deadLetters":..., ...}

# Verbose (v3+)
curl "https://script.google.com/macros/s/XXXXX/exec?t=YOUR_SECRET&v=1"
# → includes dead_letters_detail, retry_detail, in_flight_detail, cursor
```

## tl:dv Webhook Registration

URL: https://tldv.io/app/settings/personal-settings/webhooks

1. **Configure new Webhook**
2. Event: `MeetingReady` (🔴 **camelCase, no space — exact: `MeetingReady`, not `Meeting Ready`**)
3. URL: `https://script.google.com/macros/s/XXXXX/exec?t=YOUR_WEBHOOK_SECRET`
4. Save
5. Repeat for `TranscriptReady` event (same URL)

The tl:dv UI provides the event selector as a dropdown, so exact spelling is handled. But if you paste/type manually or use the API directly: **`MeetingReady` and `TranscriptReady` are the ONLY valid values**. Any spacing or casing variant is silently ignored.

Verification:
```bash
# Git Bash / Mac / Linux (Python 3):
python -c "
import urllib.request, json, uuid
url='https://script.google.com/macros/s/XXXXX/exec?t=YOUR_SECRET'
body=json.dumps({'id':'test','event':'MeetingReady','data':{'id':'FAKE_'+uuid.uuid4().hex[:10]}}).encode()
req=urllib.request.Request(url,data=body,headers={'Content-Type':'application/json'})
print(urllib.request.urlopen(req,timeout=30).read().decode())
"
```

Windows PowerShell alternative (Windows curl.exe returns 411 on POST — use this instead):
```powershell
$guid = [guid]::NewGuid().ToString('N').Substring(0, 10)
$body = @{
  id = "test"
  event = "MeetingReady"
  data = @{ id = "FAKE_$guid" }
} | ConvertTo-Json -Compress

Invoke-RestMethod -Uri "https://script.google.com/macros/s/XXXXX/exec?t=YOUR_SECRET" `
  -Method POST -ContentType "application/json" -Body $body -TimeoutSec 30
```

Expected output: `{"ok":true,"queued":true}` or `{"ok":true,"duplicate":true}` if eventId already seen.

## Secret Rotation

### TLDV_WEBHOOK_SECRET

1. Generate new secret: `openssl rand -hex 32`
2. Update Script Properties: GAS editor → ⚙️ → Script Properties → edit `TLDV_WEBHOOK_SECRET` value
3. (Instantly effective due to `_invalidateSecretCache()` in every doPost)
4. Update tl:dv Webhook URL: change `?t=` to new value (both MeetingReady and TranscriptReady)

### NOTION_INTEGRATION_TOKEN

1. https://www.notion.so/my-integrations → select `tldv-sync-bot`
2. Configuration tab → click `⋯` next to "Show" → **Refresh secret**
3. Copy new `ntn_xxx`
4. Update Script Properties: `NOTION_INTEGRATION_TOKEN`
5. Run `setup()` to verify `notion_meetings_ok` / `notion_action_items_ok`

### TLDV_API_KEY

1. https://tldv.io/app/settings/personal-settings/api-keys → **Generate New API Key** (or **Regenerate**)
2. Copy immediately (not shown again)
3. Update Script Properties: `TLDV_API_KEY`
4. Old key invalidates automatically
5. Run `setup()` to verify `tldv_ok`

## Enrichment Enablement

By default `CONFIG.ENABLE_ENRICHMENT = false` — tl:dv's own `structuredNotes` + `markdownContent` drive all chunking. No Claude calls. Recommended to keep OFF unless you specifically need LLM-generated action items, key quotes, or refined summaries.

### Enabling

1. Get Anthropic API key: https://console.anthropic.com/ → `sk-ant-xxxxxxxxxxxx...`
2. Add Script Property: `ANTHROPIC_API_KEY = <key>`
3. Edit `src/Config.gs` line with `ENABLE_ENRICHMENT: false` → `ENABLE_ENRICHMENT: true`
4. `clasp push --force`
5. (Optional) Bump `CONFIG.SCHEMA_VERSION` (e.g., `v2.1-topic-fixed` → `v3-enriched`) to force re-enrichment of all existing meetings. See [schema.md#schema_version-management](schema.md#schema_version-management).
6. Run `setup()` in editor — expect `claude_ok` log entry

### What Changes

With `ENABLE_ENRICHMENT: true`:
- Each meeting goes through `Enricher.enrich()` during PHASE 3 of `_processOne`
- Claude Haiku 4.5 is called with meeting name + tl:dv notes + first 80 transcript turns + last 6000 chars
- Returns: `executiveSummary` (3 lines), `topics` (up to 10), `actionItems` (up to 30), `keyQuotes` (up to 20)
- Notion page gets additional sections: `📌 Executive Summary`, `💬 Key Quotes`, populated `✅ Action Items`
- Meeting `Sync Status` becomes `Enriched` instead of `Synced`

### Cost Estimate

Claude Haiku 4.5 is cheap. Rough per-meeting:
- Prompt: ~10k tokens (name + tl:dv markdown + transcript sample) = ~$0.003
- Completion: ~2k tokens (structured JSON) = ~$0.002
- Total: ~**$0.005/meeting**, i.e., $5 per 1000 meetings

### Disabling (Rollback)

1. Edit `src/Config.gs`: `ENABLE_ENRICHMENT: true` → `false`
2. `clasp push --force`
3. Existing `Enriched` pages stay as-is; new syncs become `Synced` with tl:dv-only data

## Trigger Management

Install (manual, once):
- Editor → select `installTriggers` → ▶ Run

Verify:
- Editor left sidebar: **⏰** (Triggers) icon
- Expect 2 entries: `syncLoop` (every 5 min) + `runIncrementalFetch` (every 15 min)

Remove (for maintenance):
- Editor → select `removeTriggers` → ▶ Run
- Or run `_removeManagedTriggers_` via helper

Reinstall:
- `installTriggers` (auto-removes old ones first via `MANAGED_HANDLERS` filter)

### Trigger ownership

Triggers are owned by the user who installed them. If multiple users install triggers on the same project, duplicates accumulate. Use `removeTriggers` before `installTriggers` (done automatically inside `installTriggers`).

## Execution Quota Management

→ Full table in [architecture.md#limits--quotas](architecture.md#limits--quotas). Here only the deployment-time decision:

### Consumer vs Workspace Account Selection

| Expected meeting volume | Recommended |
|---|---|
| Up to ~500 total, ≤10 new/day | Consumer Google account sufficient |
| 500-2000 total, 10-50 new/day | Consumer works but monitor `errors_24h_count` weekly |
| 2000+ total or 50+ new/day | **Workspace account** (30min/exec vs 6min, looser UrlFetch quota) |
| Organizational deployment | Workspace + dedicated service account-like Google identity |

### Backfill Time Estimates

| Meetings | With ENABLE_ENRICHMENT=false | With enrichment (Claude) |
|---|---|---|
| 100 | ~1 hour | ~2 hours |
| 500 | ~4 hours | ~8 hours |
| 1000 | ~8-10 hours | ~16-20 hours |
| 2000 | ~16-20 hours, may hit daily quota once | 2 days, will hit quota |

Rate-limit: 10 meetings / 5-min trigger = **120/hour max** (trigger interval is the bottleneck, not per-item speed). Running multiple trigger instances doesn't help because `LockService` serializes `syncLoop`.

### Quota Exhaustion Behavior

- Triggers silently stop for remainder of the day
- Logs show `Execution killed` or stop appearing
- Resumes next calendar day at midnight Pacific
- State preserved (in Script Properties), no data loss
- `doGet?v=1` still works (reads state, doesn't consume URLFetch)

Mitigation:
- Lower `ITEMS_PER_RUN` (less per-run, slower overall)
- Raise trigger interval (5min → 10min)
- Upgrade to Workspace account
