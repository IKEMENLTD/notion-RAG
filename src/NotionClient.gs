/**
 * NotionClient.gs
 * Notion REST API (v2022-06-28) を GAS から叩くクライアント。
 *
 * 認証: Bearer <Internal Integration Secret>
 * シークレットは NOTION_INTEGRATION_TOKEN (スクリプトプロパティ)
 */

const Notion = {

  /**
   * Meetings DB を tldv_id で検索し既存ページ取得。
   */
  findMeetingByTldvId(tldvId) {
    const body = {
      filter: { property: 'tldv_id', rich_text: { equals: String(tldvId) } },
      page_size: 1,
    };
    const res = notionFetch_(`/databases/${CONFIG.NOTION_MEETINGS_DB_ID}/query`, 'post', body);
    return (res.results && res.results[0]) || null;
  },

  /**
   * Meetings DB にページを新規作成。children は appendBlocks で別途投入させる。
   */
  createMeetingPage(properties) {
    const body = {
      parent: { database_id: CONFIG.NOTION_MEETINGS_DB_ID },
      properties,
    };
    return notionFetch_('/pages', 'post', body);
  },

  /**
   * 既存ページのプロパティを更新。
   */
  updatePageProperties(pageId, properties) {
    return notionFetch_(`/pages/${pageId}`, 'patch', { properties });
  },

  /**
   * ページ本文を空にする。
   * delete 失敗したブロックIDを skipIds で記録し、list結果からfilter することで無限ループを防ぐ。
   * @param {string} pageId
   * @param {Object} opts { budgetFn: function(): boolean, maxBlocks: number }
   * @return {Object} { cleared: number, remaining: boolean }
   */
  clearPageContent(pageId, opts) {
    opts = opts || {};
    const maxBlocks = opts.maxBlocks || CONFIG.NOTION_MAX_CLEAR_BLOCKS_PER_RUN;
    const budgetFn = opts.budgetFn || (() => true);

    let cleared = 0;
    let iter = 0;
    const MAX_ITER = 30;
    const skipIds = {};

    while (iter++ < MAX_ITER) {
      if (!budgetFn()) return { cleared, remaining: true };

      const list = notionFetch_(`/blocks/${pageId}/children?page_size=100`, 'get');
      const blocks = (list.results || []).filter(b => b && b.id && !skipIds[b.id]);
      if (blocks.length === 0) {
        // 削除不可ブロックしか残っていない = 事実上これ以上消せない
        const hasSkipped = Object.keys(skipIds).length > 0;
        return { cleared, remaining: hasSkipped }; // skipあれば remaining=true (呼出側に判断委ねる)
      }

      let deletedThisIter = 0;
      for (const b of blocks) {
        if (cleared >= maxBlocks) return { cleared, remaining: true };
        if (!budgetFn()) return { cleared, remaining: true };
        try {
          notionFetch_(`/blocks/${b.id}`, 'delete');
          cleared++;
          deletedThisIter++;
          Utilities.sleep(CONFIG.NOTION_DELETE_THROTTLE_MS);
        } catch (e) {
          skipIds[b.id] = true;
          L.warn('block_delete_failed', { blockId: b.id, err: redactString_(String(e)).slice(0, 120) });
        }
      }
      // このイテレーションで1つも消せなかった = 全て skip → 進捗なし、remaining:true で抜ける
      if (deletedThisIter === 0) {
        return { cleared, remaining: true };
      }
    }
    // MAX_ITER 到達 = まだ何かある可能性
    return { cleared, remaining: true };
  },

  /**
   * ページにブロックを追加。chunk単位 (<=90) で送信。途中で止めたい時は budgetFn 渡す。
   */
  appendBlocks(pageId, blocks, opts) {
    opts = opts || {};
    const budgetFn = opts.budgetFn || (() => true);
    let i = 0;
    let totalSent = 0;
    while (i < blocks.length) {
      if (!budgetFn()) return { sent: totalSent, remaining: blocks.slice(i) };
      const slice = blocks.slice(i, i + CONFIG.NOTION_CHILDREN_PER_CALL);
      notionFetch_(`/blocks/${pageId}/children`, 'patch', { children: slice });
      totalSent += slice.length;
      i += slice.length;
    }
    return { sent: totalSent, remaining: [] };
  },

  createActionItem(props) {
    const body = {
      parent: { database_id: CONFIG.NOTION_ACTION_ITEMS_DB_ID },
      properties: props,
    };
    return notionFetch_('/pages', 'post', body);
  },

  /**
   * meetingPageId に紐づく Action Items を全件 (ページネーションあり)
   */
  findActionItemsForMeeting(meetingPageId) {
    const all = [];
    let cursor = undefined;
    let iter = 0;
    do {
      const body = {
        filter: { property: 'Source Meeting', relation: { contains: meetingPageId } },
        page_size: 100,
      };
      if (cursor) body.start_cursor = cursor;
      const res = notionFetch_(`/databases/${CONFIG.NOTION_ACTION_ITEMS_DB_ID}/query`, 'post', body);
      if (res.results) for (const r of res.results) all.push(r);
      cursor = res.has_more ? res.next_cursor : null;
    } while (cursor && iter++ < 20);
    return all;
  },

  archivePage(pageId) {
    return notionFetch_(`/pages/${pageId}`, 'patch', { archived: true });
  },

  /**
   * シンプルな疎通確認: DB が Integration にshare されているか。
   */
  pingDatabase(dbId) {
    return notionFetch_(`/databases/${dbId}/query`, 'post', { page_size: 1 });
  },
};

// ---- 低レベル fetch (3回 exp backoff) ----

function notionFetch_(path, method, body) {
  const url = CONFIG.NOTION_API_BASE + path;
  const opts = {
    method: method || 'get',
    headers: {
      'Authorization': 'Bearer ' + getNotionToken_(),
      'Notion-Version': CONFIG.NOTION_API_VERSION,
      'Content-Type': 'application/json',
    },
    muteHttpExceptions: true,
  };
  if (body) opts.payload = JSON.stringify(body);

  let lastErr = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try {
      res = UrlFetchApp.fetch(url, opts);
    } catch (e) {
      // ネットワーク一過性失敗 (DNS/TLS等)
      lastErr = `fetch_failure ${String(e).slice(0, 120)}`;
      Utilities.sleep(1000 * (attempt + 1));
      continue;
    }
    const code = res.getResponseCode();
    const text = res.getContentText();
    if (code >= 200 && code < 300) {
      return text ? JSON.parse(text) : null;
    }
    if (code === 429 || code >= 500) {
      lastErr = `${code} ${text.slice(0, 120)}`;
      const sleepMs = _pickRetrySleepMs(res, 1000 * (attempt + 1));
      Utilities.sleep(sleepMs);
      continue;
    }
    // 4xx を即throw (path/auth/権限エラー)。bodyをErrorメッセージに含めて上位で保存される
    L.warn('notion_4xx', { code, path: path.split('?')[0], body: redactString_(text.slice(0, 500)) });
    const snippet = redactString_(text.slice(0, 400));
    throw new Error(`Notion ${code} ${method} ${path.split('?')[0]}: ${snippet}`);
  }
  throw new Error(`Notion retries exhausted ${method} ${path.split('?')[0]}: ${lastErr}`);
}

/**
 * 429/5xx時に Retry-After ヘッダを respect する (秒指定)。
 * getHeaders() (標準API) を使用。ヘッダ配列にも対応。
 */
function _pickRetrySleepMs(res, fallbackMs) {
  try {
    const h = (res.getHeaders && res.getHeaders()) || (res.getAllHeaders && res.getAllHeaders()) || {};
    let ra = h['Retry-After'] || h['retry-after'] || h['Retry-after'];
    if (Array.isArray(ra)) ra = ra[0];
    if (ra) {
      const n = parseInt(String(ra), 10);
      if (isFinite(n) && n > 0) return Math.min(n * 1000, 30000);
    }
  } catch (_) {}
  return Math.min(fallbackMs, 30000);
}

// ---- Block builders ----

const NotionBlock = {
  heading2(text) { return { object: 'block', type: 'heading_2', heading_2: { rich_text: toRichText_(text) } }; },
  heading3(text) { return { object: 'block', type: 'heading_3', heading_3: { rich_text: toRichText_(text) } }; },
  paragraph(text) { return { object: 'block', type: 'paragraph', paragraph: { rich_text: toRichText_(text) } }; },
  bullet(text) { return { object: 'block', type: 'bulleted_list_item', bulleted_list_item: { rich_text: toRichText_(text) } }; },
  quote(text) { return { object: 'block', type: 'quote', quote: { rich_text: toRichText_(text) } }; },
  divider() { return { object: 'block', type: 'divider', divider: {} }; },
  callout(emoji, text) {
    return { object: 'block', type: 'callout',
             callout: { rich_text: toRichText_(text), icon: { type: 'emoji', emoji } } };
  },
  todo(text) { return { object: 'block', type: 'to_do', to_do: { rich_text: toRichText_(text), checked: false } }; },
  /**
   * toggle block. `children` 配列を渡すと折り畳みコンテンツとして入る。
   * Notion API: toggle.children は作成時に同一リクエスト内でネスト可能。
   */
  toggle(text, children) {
    return {
      object: 'block',
      type: 'toggle',
      toggle: {
        rich_text: toRichText_(text),
        children: children || [],
      },
    };
  },
};

/**
 * rich_text array builder. 1個の text.content は 2000文字まで、rich_text[] は最大100要素。
 * text が空の場合は空配列を返さず、空のtext item を1つ入れる (title 必須プロパティ対策)。
 */
function toRichText_(text) {
  const s = String(text == null ? '' : text);
  if (s.length === 0) return [{ type: 'text', text: { content: '' } }];
  const chunks = [];
  for (let i = 0; i < s.length && chunks.length < 95; i += CONFIG.NOTION_RICH_TEXT_MAX) {
    chunks.push({ type: 'text', text: { content: s.slice(i, i + CONFIG.NOTION_RICH_TEXT_MAX) } });
  }
  return chunks;
}
