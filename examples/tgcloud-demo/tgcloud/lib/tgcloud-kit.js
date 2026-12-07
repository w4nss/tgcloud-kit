/**
 * tgcloud-kit zero-npm client for Telegram Serverless (tgcloud.ai).
 *
 * Copy this single file into `tgcloud/lib/tgcloud-kit.js`.
 * Uses ONLY `sdk/fetch` and standard ECMAScript — no npm packages, no fs, no Buffer, no node:crypto.
 */
import { fetch as sdkFetch } from 'sdk/fetch';

export class TgCloudKitError extends Error {
  /**
   * @param {string} message
   * @param {{ status: number, code: string, details?: Record<string, unknown> }} info
   */
  constructor(message, info) {
    super(message);
    this.name = 'TgCloudKitError';
    this.status = info.status;
    this.code = info.code;
    this.details = info.details;
  }
}

/**
 * @param {Record<string, string | number | boolean | undefined | null>} [params]
 * @returns {string}
 */
function buildQueryString(params) {
  if (!params) return '';
  const parts = [];
  for (const key of Object.keys(params)) {
    const val = params[key];
    if (val === undefined || val === null || val === '') continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(val))}`);
  }
  return parts.length > 0 ? `?${parts.join('&')}` : '';
}

/**
 * Create a tgcloud-kit API client bound to a single project API key.
 *
 * @param {{
 *   baseUrl: string,
 *   apiKey: string,
 *   fetchImpl?: typeof sdkFetch
 * }} options
 */
export function createKit(options) {
  if (!options || typeof options.baseUrl !== 'string' || !options.baseUrl.trim()) {
    throw new Error('createKit: baseUrl is required');
  }
  if (typeof options.apiKey !== 'string' || !options.apiKey.startsWith('tgck_live_')) {
    throw new Error('createKit: apiKey must start with tgck_live_');
  }

  const baseUrl = options.baseUrl.trim().replace(/\/+$/, '');
  const apiKey = options.apiKey.trim();
  const fetchFn = options.fetchImpl ?? sdkFetch;

  /**
   * @param {string} method
   * @param {string} path
   * @param {Record<string, unknown>} [body]
   * @param {Record<string, string | number | boolean | undefined | null>} [query]
   */
  async function request(method, path, body, query) {
    const url = `${baseUrl}${path}${buildQueryString(query)}`;
    /** @type {Record<string, string>} */
    const headers = {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    };

    /** @type {{ method: string, headers: Record<string, string>, body?: string }} */
    const init = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    const res = await fetchFn(url, init);
    const text = await res.text();
    let parsed = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }

    if (!res.ok) {
      const errObj = parsed && typeof parsed === 'object' ? parsed.error : null;
      const code =
        errObj && typeof errObj.code === 'string' ? errObj.code : `HTTP_${res.status}`;
      const message =
        errObj && typeof errObj.message === 'string'
          ? errObj.message
          : res.statusText || `Request failed with status ${res.status}`;
      const details =
        errObj && typeof errObj.details === 'object' ? errObj.details : undefined;
      throw new TgCloudKitError(message, { status: res.status, code, details });
    }

    return parsed;
  }

  return {
    /**
     * Schedule a one-off delayed Bot API call.
     * @param {{
     *   chatId: string | number,
     *   method: 'sendMessage' | 'sendPhoto' | 'sendDocument' | 'copyMessage' | 'editMessageText' | 'deleteMessage',
     *   payload: Record<string, unknown>,
     *   delaySeconds?: number,
     *   runAt?: string,
     *   idempotencyKey?: string
     * }} params
     */
    schedule(params) {
      return request('POST', '/v1/jobs', params);
    },

    /** @param {string} jobId */
    getJob(jobId) {
      return request('GET', `/v1/jobs/${encodeURIComponent(jobId)}`);
    },

    /** @param {{ status?: string, limit?: number, cursor?: string }} [query] */
    listJobs(query) {
      return request('GET', '/v1/jobs', undefined, query);
    },

    /** @param {string} jobId */
    cancelJob(jobId) {
      return request('DELETE', `/v1/jobs/${encodeURIComponent(jobId)}`);
    },

    /**
     * Create or update a recurring cron schedule by name.
     * @param {string} name
     * @param {{
     *   cron: string,
     *   timezone?: string,
     *   chatId: string | number,
     *   method: 'sendMessage' | 'sendPhoto' | 'sendDocument' | 'copyMessage' | 'editMessageText' | 'deleteMessage',
     *   payload: Record<string, unknown>,
     *   enabled?: boolean
     * }} params
     */
    upsertCron(name, params) {
      return request('PUT', `/v1/crons/${encodeURIComponent(name)}`, params);
    },

    listCrons() {
      return request('GET', '/v1/crons');
    },

    /**
     * Pause or resume a cron rule.
     * @param {string} name
     * @param {boolean} enabled
     */
    setCronEnabled(name, enabled) {
      return request('PATCH', `/v1/crons/${encodeURIComponent(name)}`, { enabled });
    },

    /** @param {string} name */
    deleteCron(name) {
      return request('DELETE', `/v1/crons/${encodeURIComponent(name)}`);
    },

    /**
     * Launch a rate-limited broadcast campaign (sendMessage, sendPhoto, sendDocument, copyMessage).
     * @param {{
     *   name?: string,
     *   chatIds: Array<string | number>,
     *   method: 'sendMessage' | 'sendPhoto' | 'sendDocument' | 'copyMessage',
     *   payload: Record<string, unknown>,
     *   skipBlocked?: boolean,
     *   idempotencyKey?: string
     * }} params
     */
    broadcast(params) {
      return request('POST', '/v1/broadcasts', params);
    },

    /** @param {string} broadcastId */
    getBroadcast(broadcastId) {
      return request('GET', `/v1/broadcasts/${encodeURIComponent(broadcastId)}`);
    },

    /** @param {{ limit?: number, cursor?: string }} [query] */
    listBroadcasts(query) {
      return request('GET', '/v1/broadcasts', undefined, query);
    },

    /** @param {string} broadcastId */
    cancelBroadcast(broadcastId) {
      return request('POST', `/v1/broadcasts/${encodeURIComponent(broadcastId)}/cancel`, {});
    },

    /** @param {{ since?: string, limit?: number, cursor?: string }} [query] */
    getBlockedChats(query) {
      return request('GET', '/v1/blocked-chats', undefined, query);
    },

    /** @param {string | number} chatId */
    unblockChat(chatId) {
      return request('DELETE', `/v1/blocked-chats/${encodeURIComponent(String(chatId))}`);
    },
  };
}
