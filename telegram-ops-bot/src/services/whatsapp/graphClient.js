'use strict';

/**
 * WA-1 — the calls the bot makes to Meta's WhatsApp Cloud API (Graph API).
 * This is the only file that talks to graph.facebook.com for WhatsApp.
 *
 *   send(payload)        POST /<number id>/messages   → { id, waId, userId }
 *   markRead(payload)    the same address, a "read" receipt
 *   uploadMedia(file)    POST /<number id>/media      → { id } (kept 30 days)
 *   register(pin)        POST /<number id>/register   (once, for a real number)
 *   numberState()        GET  /<number id>?fields=…   → status, name status …
 *
 * It replaces the August sender (`integrations/messaging/metaWhatsApp.js`),
 * which could send a body-only template and nothing else, on a Graph version
 * Meta has since retired.
 *
 * What it does NOT do, on purpose: no queue, no retry, no 24-hour rule, no
 * cap. It makes one call and says exactly what happened. `WaApiError.kind`
 * names the failure in the bot's own words and `retryable` says whether
 * trying again can help; the sender on top decides.
 *
 * The access token goes in the Authorization header and nowhere else: never
 * in a URL, never in an error, never in a log line.
 *
 * Everything is injected (`fetchImpl`), so the tests run against
 * `test/helpers/fakeMeta.js` with no network and no real key.
 */

const { LIMITS, IMAGE_MIME, DOCUMENT_MIME } = require('./limits');

/** The newest Graph API version on Meta's pages on 29-Nov-2026. One setting. */
const DEFAULT_VERSION = 'v27.0';
const DEFAULT_BASE_URL = 'https://graph.facebook.com';
const DEFAULT_TIMEOUT_MS = 15000;

/**
 * Meta's error codes → what the failure is. Codes and meanings from Meta's
 * error-codes page (support/error-codes), read 29-Nov-2026.
 */
const KIND_BY_CODE = Object.freeze({
  // One message every 6 seconds to one person; wait, then try again.
  131056: 'pair_rate',
  // The number's or the app's send rate.
  130429: 'rate', 80007: 'rate', 4: 'rate',
  // More than 24 hours since the person wrote: only a template may go.
  131047: 'window_closed',
  // Not a WhatsApp number, an old app, or the person stopped these messages.
  131026: 'undeliverable', 131049: 'undeliverable', 131050: 'undeliverable',
  // The token is missing, expired or lacks a permission.
  0: 'auth', 190: 'auth', 200: 'auth', 3: 'auth', 10: 'auth', 131005: 'auth',
  // Meta restricted or disabled the account or the number.
  368: 'restricted', 131031: 'restricted', 130497: 'restricted', 131048: 'restricted', 131064: 'restricted',
  // No working payment method on the Messaging account.
  131042: 'payment',
  // The number was added but never registered (scripts/wa-register-number.js).
  133010: 'not_registered', 131045: 'not_registered',
  // The template: wrong value count, not approved, paused, disabled.
  132000: 'template', 132001: 'template', 132005: 'template', 132007: 'template',
  132012: 'template', 132015: 'template', 132016: 'template',
  // The picture or file.
  131052: 'media', 131053: 'media',
  // The request itself is wrong: a bug on our side.
  33: 'bad_request', 100: 'bad_request', 131008: 'bad_request', 131009: 'bad_request',
  131021: 'bad_request', 131051: 'bad_request', 135000: 'bad_request',
  // Meta's side, for now.
  131000: 'transient', 131016: 'transient', 131057: 'transient', 133004: 'transient',
  // The register call: wrong PIN, too many tries, not verified yet.
  133000: 'registration', 133005: 'registration', 133006: 'registration', 133008: 'registration',
  133009: 'registration', 133015: 'registration', 133016: 'registration',
});

const RETRYABLE_KINDS = new Set(['pair_rate', 'rate', 'transient', 'network']);

/**
 * Meta's advice for the per-person limit: "retry after 4^X seconds", X from
 * 0. Four tries (1, 4, 16, 64 seconds), then give up: null.
 */
function pairBackoffMs(attempt) {
  const n = Math.floor(Number(attempt));
  if (!(n >= 0) || n > 3) return null;
  return (4 ** n) * 1000;
}

class WaApiError extends Error {
  /**
   * @param {object} p
   * @param {string} p.kind      one of the kinds above, or `network`,
   *                             `not_configured`, `bad_response`, `unknown`
   * @param {number} [p.code]    Meta's error code
   * @param {number} [p.status]  the HTTP status
   * @param {string} [p.title]   Meta's own words
   * @param {string} [p.details] Meta's `error_data.details`
   * @param {string} [p.trace]   Meta's trace id, for a support ticket
   * @param {boolean} [p.ambiguous] the call may have gone through (a timeout
   *                             after the request left): look for its
   *                             delivery report before sending it again
   */
  constructor(p) {
    const what = p.title || p.details || p.kind;
    super(`WhatsApp call failed (${p.kind}${p.code != null ? ` ${p.code}` : ''}): ${what}`);
    this.name = 'WaApiError';
    this.kind = p.kind;
    this.code = p.code != null ? p.code : null;
    this.status = p.status != null ? p.status : null;
    this.title = p.title || '';
    this.details = p.details || '';
    this.trace = p.trace || '';
    this.retryable = RETRYABLE_KINDS.has(p.kind);
    this.ambiguous = !!p.ambiguous;
  }
}

/** A failure Meta named with a code, or one known only by its HTTP status. */
function kindOf(code, status) {
  if (code != null && Object.prototype.hasOwnProperty.call(KIND_BY_CODE, code)) return KIND_BY_CODE[code];
  if (status === 429) return 'rate';
  if (status === 401 || status === 403) return 'auth';
  if (status >= 500) return 'transient';
  return code != null ? 'unknown' : 'bad_request';
}

/**
 * @param {object} cfg
 * @param {string} cfg.accessToken     the system user's permanent token
 * @param {string} cfg.phoneNumberId   Meta's id of the bot's number
 * @param {string} [cfg.graphVersion]  e.g. `v27.0`
 * @param {Function} [cfg.fetchImpl]   defaults to Node's `fetch`
 * @param {string} [cfg.baseUrl]
 * @param {number} [cfg.timeoutMs]
 */
function createClient(cfg = {}) {
  const accessToken = cfg.accessToken == null ? '' : String(cfg.accessToken).trim();
  const phoneNumberId = cfg.phoneNumberId == null ? '' : String(cfg.phoneNumberId).trim();
  const graphVersion = /^v\d{1,3}\.\d{1,2}$/.test(String(cfg.graphVersion || '').trim())
    ? String(cfg.graphVersion).trim() : DEFAULT_VERSION;
  const baseUrl = String(cfg.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const timeoutMs = Number(cfg.timeoutMs) > 0 ? Number(cfg.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const fetchImpl = typeof cfg.fetchImpl === 'function' ? cfg.fetchImpl : globalThis.fetch;

  const configured = () => !!(accessToken && /^\d+$/.test(phoneNumberId));

  async function call(method, path, { json, form, ambiguousOnTimeout = false } = {}) {
    if (!configured()) {
      throw new WaApiError({ kind: 'not_configured', title: 'the WhatsApp token or number id is not set' });
    }
    if (typeof fetchImpl !== 'function') {
      throw new WaApiError({ kind: 'not_configured', title: 'no fetch available' });
    }
    const headers = { Authorization: `Bearer ${accessToken}` };
    const init = { method, headers, signal: AbortSignal.timeout(timeoutMs) };
    if (json !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(json);
    } else if (form !== undefined) {
      init.body = form; // fetch sets the multipart boundary itself
    }
    let res;
    try {
      res = await fetchImpl(`${baseUrl}/${graphVersion}/${path}`, init);
    } catch (e) {
      const timedOut = !!e && (e.name === 'TimeoutError' || e.name === 'AbortError');
      throw new WaApiError({
        kind: 'network',
        title: timedOut ? `no answer from Meta in ${Math.round(timeoutMs / 1000)} seconds` : 'could not reach Meta',
        ambiguous: ambiguousOnTimeout,
      });
    }
    let body;
    try { body = JSON.parse(await res.text()); } catch (_) { body = null; }
    const err = body && typeof body === 'object' && body.error && typeof body.error === 'object' ? body.error : null;
    if (res.ok && !err) return body || {};
    const code = err && Number.isFinite(Number(err.code)) ? Number(err.code) : null;
    throw new WaApiError({
      kind: kindOf(code, res.status),
      code,
      status: res.status,
      title: err ? String(err.message || '') : `HTTP ${res.status}`,
      details: err && err.error_data && typeof err.error_data === 'object' ? String(err.error_data.details || '') : '',
      trace: err ? String(err.fbtrace_id || '') : '',
    });
  }

  /**
   * Send one built message (`payloads.*`). Resolves once Meta ACCEPTED it:
   * delivery is reported later, on the webhook, under the returned id.
   *
   * A timeout is `ambiguous`: Meta may have taken the message. The sender
   * waits for a delivery report carrying the payload's callback data before
   * it sends the same message again.
   *
   * @returns {Promise<{id:string, waId:string, userId:string}>}
   */
  async function send(payload) {
    const body = await call('POST', `${phoneNumberId}/messages`, { json: payload, ambiguousOnTimeout: true });
    const msg = Array.isArray(body.messages) ? body.messages[0] : null;
    const id = msg && msg.id ? String(msg.id) : '';
    if (!id) {
      throw new WaApiError({ kind: 'bad_response', title: 'Meta accepted the call but returned no message id', ambiguous: true });
    }
    const contact = Array.isArray(body.contacts) && body.contacts[0] ? body.contacts[0] : {};
    return { id, waId: String(contact.wa_id || ''), userId: String(contact.user_id || '') };
  }

  /** Send a read receipt built by `payloads.markRead`. @returns {Promise<boolean>} */
  async function markRead(payload) {
    const body = await call('POST', `${phoneNumberId}/messages`, { json: payload });
    return body.success === true;
  }

  /**
   * Upload a picture or a file to Meta and get the id a message refers to.
   * The id works for 30 days. The type and the size are checked here first,
   * so a file Meta would refuse never leaves the bot.
   *
   * @param {{bytes:Buffer, mime:string, filename?:string}} file
   * @returns {Promise<{id:string}>}
   */
  async function uploadMedia(file) {
    const f = file && typeof file === 'object' ? file : {};
    const mime = String(f.mime || '').toLowerCase().trim();
    const bytes = f.bytes;
    if (!Buffer.isBuffer(bytes) || !bytes.length) {
      throw new WaApiError({ kind: 'media', title: 'nothing to upload' });
    }
    const isImage = IMAGE_MIME.includes(mime);
    if (!isImage && !DOCUMENT_MIME.includes(mime)) {
      throw new WaApiError({ kind: 'media', title: `Meta does not support files of type ${mime || 'unknown'}` });
    }
    const max = isImage ? LIMITS.IMAGE_BYTES : LIMITS.DOCUMENT_BYTES;
    if (bytes.length > max) {
      throw new WaApiError({ kind: 'media', title: `the file is ${bytes.length} bytes, over Meta's ${max}` });
    }
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', mime);
    form.append('file', new Blob([bytes], { type: mime }), String(f.filename || 'file'));
    const body = await call('POST', `${phoneNumberId}/media`, { form });
    const id = body && body.id ? String(body.id) : '';
    if (!id) throw new WaApiError({ kind: 'bad_response', title: 'Meta returned no media id' });
    return { id };
  }

  /**
   * Register a real number for the Cloud API with its 6-digit PIN. Adding
   * the number and typing the SMS code does not make it usable: this call
   * does. Meta allows 10 tries per number in 72 hours, so it is made once,
   * by `scripts/wa-register-number.js`, never in a loop.
   *
   * @param {string} pin six digits; never logged, never put in an error
   * @returns {Promise<boolean>}
   */
  async function register(pin) {
    const p = pin == null ? '' : String(pin).trim();
    if (!/^\d{6}$/.test(p)) {
      throw new WaApiError({ kind: 'registration', title: 'the PIN must be exactly six digits' });
    }
    const body = await call('POST', `${phoneNumberId}/register`, { json: { messaging_product: 'whatsapp', pin: p } });
    return body.success === true;
  }

  /**
   * The number as Meta sees it: `status` must read CONNECTED before it can
   * send, and `nameStatus` APPROVED before customers see the business name
   * in a chat. `name_status` is not available to every account, so a refusal
   * of that field is retried without it.
   */
  async function numberState() {
    const fields = ['display_phone_number', 'verified_name', 'status', 'code_verification_status', 'quality_rating'];
    let body;
    try {
      body = await call('GET', `${phoneNumberId}?fields=${[...fields, 'name_status'].join(',')}`);
    } catch (e) {
      if (!(e instanceof WaApiError) || e.kind !== 'bad_request') throw e;
      body = await call('GET', `${phoneNumberId}?fields=${fields.join(',')}`);
    }
    return {
      number: String(body.display_phone_number || ''),
      name: String(body.verified_name || ''),
      status: String(body.status || ''),
      nameStatus: String(body.name_status || ''),
      codeStatus: String(body.code_verification_status || ''),
      quality: String(body.quality_rating || ''),
    };
  }

  return { configured, send, markRead, uploadMedia, register, numberState, graphVersion };
}

module.exports = {
  createClient, WaApiError, kindOf, pairBackoffMs,
  KIND_BY_CODE, DEFAULT_VERSION,
};
