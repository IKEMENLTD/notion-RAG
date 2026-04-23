/**
 * TldvClient.gs
 * tl:dv API v1alpha1 のラッパー。
 *
 * 認証: x-api-key ヘッダ
 * Base: https://pasta.tldv.io/v1alpha1
 */

const Tldv = {

  /**
   * 会議一覧を1ページ取得。 pageSize を必ず送る。
   * @return { page, pages, total, pageSize, results[] }
   */
  listMeetings(page) {
    const q = `?page=${encodeURIComponent(page)}&pageSize=${CONFIG.BACKFILL_PAGE_SIZE}`;
    const url = `${CONFIG.TLDV_API_BASE}/meetings${q}`;
    return tldvFetch_(url);
  },

  /**
   * 会議詳細。
   */
  getMeeting(meetingId) {
    const url = `${CONFIG.TLDV_API_BASE}/meetings/${encodeURIComponent(meetingId)}`;
    return tldvFetch_(url);
  },

  /**
   * トランスクリプト。{ id, meetingId, data: [{ speaker, text, startTime, endTime }] }
   * 大会議でUrlFetchAppの60秒timeoutに到達する可能性があるため、
   * allowFailure:true でタイムアウト時はnull返却→呼出側はnotesのみで同期続行できる。
   */
  getTranscript(meetingId) {
    const url = `${CONFIG.TLDV_API_BASE}/meetings/${encodeURIComponent(meetingId)}/transcript`;
    return tldvFetch_(url, { allow404: true, allowFailure: true });
  },

  /**
   * 構造化ノート。{ structuredNotes, markdownContent, topics }
   * allow403: true で 403 (アクセス権喪失会議) もnull返却して処理続行させる。
   */
  getNotes(meetingId) {
    const url = `${CONFIG.TLDV_API_BASE}/meetings/${encodeURIComponent(meetingId)}/notes`;
    return tldvFetch_(url, { allow404: true, allow403: true });
  },
};

/**
 * 共通fetch: 3回まで指数バックオフ (429 & 5xx)、Retry-After respect
 * @param opts { allow404: boolean, allowFailure: boolean } allowFailure=trueならUrlFetch自体の例外もnull返す
 */
function tldvFetch_(url, opts) {
  opts = opts || {};
  let lastErr = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try {
      res = UrlFetchApp.fetch(url, {
        method: 'get',
        headers: {
          'x-api-key': getTldvApiKey_(),
          'accept': 'application/json',
          'User-Agent': 'Mozilla/5.0 (GAS tldv-notion-sync)',
        },
        muteHttpExceptions: true,
      });
    } catch (e) {
      // UrlFetchApp 自体の失敗 (60秒timeout, DNS等)
      lastErr = `fetch_failure ${String(e).slice(0, 120)}`;
      if (attempt === 2 && opts.allowFailure) {
        L.warn('tldv_fetch_failure_fallback', { url: url.split('?')[0], err: lastErr });
        return null;
      }
      Utilities.sleep(1000 * (attempt + 1));
      continue;
    }
    const code = res.getResponseCode();
    const body = res.getContentText();

    if (code >= 200 && code < 300) return body ? JSON.parse(body) : null;
    if (code === 404 && opts.allow404) return null;
    if (code === 403 && opts.allow403) {
      L.info('tldv_403_skip', { url: url.split('?')[0] });
      return null;
    }
    if (code === 429 || code >= 500) {
      lastErr = `${code} ${body.slice(0, 120)}`;
      const sleepMs = _pickRetrySleepMs(res, 1000 * (attempt + 1));
      Utilities.sleep(sleepMs);
      continue;
    }
    // 4xx 以外は即throw (認証・pathエラー等)、bodyはログのみ
    L.warn('tldv_4xx', { code, url: url.split('?')[0], body: redactString_(body.slice(0, 300)) });
    throw new Error(`tl:dv ${code} ${url.split('?')[0]}`);
  }
  if (opts.allowFailure) {
    L.warn('tldv_retries_fallback', { url: url.split('?')[0], err: lastErr });
    return null;
  }
  throw new Error(`tl:dv retries exhausted ${url.split('?')[0]}: ${lastErr}`);
}
