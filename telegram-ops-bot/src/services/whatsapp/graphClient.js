'use strict';

/**
 * WA-1 — the calls the bot makes to Meta's WhatsApp Cloud API (Graph API).
 * This is the only file that talks to graph.facebook.com for WhatsApp.
 *
 *   send(payload)        POST /<number id>/messages   → { id, waId, userId, status }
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
 * cap. It makes one call and says exactly what happened. Every failure is a
 * `WaApiError` with three facts for the sender on top:
 *
 *   kind       the failure in the bot's own words
 *   retryable  making the same call again cannot do harm and may work
 *   ambiguous  the call may have gone through although no verdict came
 *              back: a timeout, a connection dropped half-way, a 5xx that
 *              names none of Meta's error codes (a gateway's 502). Never
 *              together with `retryable`: Meta's send call has no key that
 *              would stop a second copy, so an ambiguous send is NOT sent
 *              again until its delivery report has been looked for. The
 *              report carries the payload's `biz_opaque_callback_data`, which
 *              is why the queue puts its own id there on every message.
 *              A connection that was never made (the name not found, the
 *              connection refused) is not ambiguous: nothing left the bot.
 *
 * The access token goes in the Authorization header and nowhere else: never
 * in a URL, never in a log line. Meta's own error text is passed on with the
 * token and the PIN cut out of it, should Meta ever repeat them.
 *
 * Everything is injected (`fetchImpl`), so the tests run against
 * `test/helpers/fakeMeta.js` with no network and no real key. Node's own
 * `fetch` is used only when NO `fetchImpl` is given at all: a value that is
 * given and is not a function is a mistake, and the client then calls
 * nothing rather than the real network.
 */

const { LIMITS, IMAGE_MIME, DOCUMENT_MIME } = require('./limits');

/** The newest Graph API version on Meta's pages on 29-Nov-2026. One setting. */
const DEFAULT_VERSION = 'v27.0';
const DEFAULT_BASE_URL = 'https://graph.facebook.com';
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_TIMEOUT_MS = 10 * 60 * 1000;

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
  // Meta's side, for now ("temporary due to downtime or due to being overloaded").
  2: 'transient', 131000: 'transient', 131016: 'transient', 131057: 'transient', 133004: 'transient',
  // The register call: wrong PIN, too many tries, not verified yet.
  133000: 'registration', 133005: 'registration', 133006: 'registration', 133008: 'registration',
  133009: 'registration', 133015: 'registration', 133016: 'registration',
});

const RETRYABLE_KINDS = new Set(['pair_rate', 'rate', 'transient', 'network']);

/** What stands where a secret was cut out of Meta's words. */
const MARK = '[removed]';

/**
 * Failures of `fetch` that mean no connection was ever made, so nothing was
 * sent: the name was not found, the connection was refused or timed out
 * before it opened. A connection that was reset later is NOT among them.
 */
const NEVER_CONNECTED = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT',
]);

/** Meta's error code: a whole number, or text made of digits. Anything else is no code. */
function codeOf(v) {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 0 ? v : null;
  if (typeof v === 'string' && /^\d{1,9}$/.test(v.trim())) return Number(v.trim());
  return null;
}

/**
 * How long to wait before trying one person again after Meta's per-person
 * limit (131056). Meta: "retry after 4^X seconds (starting with X=0 and
 * increasing X by 1 after each failure) until successful"; a burst of up to
 * 45 messages is paid back at one every 6 seconds, 270 seconds at the most.
 * Five waits (1, 4, 16, 64, 256 seconds: 341 in all) outlast a full burst;
 * after them null, and the sender gives the message up and tells admins.
 */
function pairBackoffMs(attempt) {
  const n = Math.floor(Number(attempt));
  if (!(n >= 0) || n > 4) return null;
  return (4 ** n) * 1000;
}

class WaApiError extends Error {
  /**
   * @param {object} p
   * @param {string} p.kind      one of the kinds above, or `network`,
   *                             `not_configured`, `bad_response`, `unknown`
   * @param {number} [p.code]    Meta's error code
   * @param {number} [p.status]  the HTTP status
   * @param {string} [p.title]   Meta's own words, secrets cut out
   * @param {string} [p.details] Meta's `error_data.details`, secrets cut out
   * @param {string} [p.trace]   Meta's trace id, for a support ticket
   * @param {boolean} [p.ambiguous] the call may have gone through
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
    this.ambiguous = !!p.ambiguous;
    this.retryable = RETRYABLE_KINDS.has(p.kind) && !this.ambiguous;
    /** For a failed send: did the payload carry callback data to find its report by? */
    this.trackable = null;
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

/** Why this set-up cannot make a call, in plain words; '' when it can. */
function problemOf({ accessToken, phoneNumberId, baseUrl, fetchImpl }) {
  if (!accessToken) return 'the WhatsApp access token is not set';
  try {
    const probe = new Headers({ Authorization: `Bearer ${accessToken}` });
    if (!probe.has('authorization')) throw new Error('not kept');
  } catch (_) {
    return 'the WhatsApp access token holds a character that cannot be sent (retype it in Railway)';
  }
  if (!phoneNumberId) return 'the WhatsApp phone number id is not set';
  if (!/^\d+$/.test(phoneNumberId)) return 'the WhatsApp phone number id is not a number';
  let u;
  try { u = new URL(baseUrl); } catch (_) { return 'the Graph address is not a web address'; }
  if (u.protocol !== 'https:') return 'the Graph address must start with https://';
  if (u.username || u.password) return 'the Graph address must not carry a login';
  if (typeof fetchImpl !== 'function') return 'the fetch given to the WhatsApp client is not a function';
  return '';
}

/**
 * @param {object} cfg
 * @param {string} cfg.accessToken     the system user's permanent token
 * @param {string} cfg.phoneNumberId   Meta's id of the bot's number
 * @param {string} [cfg.graphVersion]  e.g. `v27.0`
 * @param {Function} [cfg.fetchImpl]   defaults to Node's `fetch`
 * @param {string} [cfg.baseUrl]       https only
 * @param {number} [cfg.timeoutMs]
 */
function createClient(cfg = {}) {
  const accessToken = typeof cfg.accessToken === 'string' ? cfg.accessToken.trim() : '';
  const phoneNumberId = cfg.phoneNumberId == null ? '' : String(cfg.phoneNumberId).trim();
  const graphVersion = /^v\d{1,3}\.\d{1,2}$/.test(String(cfg.graphVersion || '').trim())
    ? String(cfg.graphVersion).trim() : DEFAULT_VERSION;
  const baseUrl = String(cfg.baseUrl || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  const wanted = Number(cfg.timeoutMs);
  const timeoutMs = Number.isFinite(wanted) && wanted >= 1 ? Math.min(Math.floor(wanted), MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
  // Node's own fetch only when none was given. A given value that is not a
  // function (a typo, the stand-in in place of its `.fetch`) calls nothing.
  const fetchImpl = cfg.fetchImpl === undefined ? globalThis.fetch : cfg.fetchImpl;

  const trouble = problemOf({ accessToken, phoneNumberId, baseUrl, fetchImpl });
  const configured = () => !trouble;
  /** '' when the client can call Meta, else the reason in plain words. */
  const problem = () => trouble;

  /**
   * Meta's words with the token (and any other secret of this call) cut out:
   * every exact copy whatever its letter case, any piece of the token of 12
   * characters or more (with the unbroken run it sits in), and a PIN written
   * with something between its digits.
   */
  function scrub(text, secrets) {
    // Meta's messages are a line or two; nothing past this is ever shown.
    let out = typeof text === 'string' ? text.slice(0, 4000) : '';
    const lower = () => out.toLowerCase();
    for (const secret of [accessToken, ...secrets]) {
      if (!secret) continue;
      const needle = secret.toLowerCase();
      if (MARK.includes(needle)) continue; // the mark itself must never be a match
      for (let at = lower().indexOf(needle); at !== -1; at = lower().indexOf(needle)) {
        out = `${out.slice(0, at)}${MARK}${out.slice(at + needle.length)}`;
      }
      if (/^\d{4,8}$/.test(secret)) {
        out = out.replace(new RegExp(secret.split('').join('\\D{0,3}'), 'g'), MARK);
      }
    }
    const PIECE = 12;
    const token = accessToken.toLowerCase();
    for (let i = 0; i + PIECE <= token.length; i++) {
      const piece = token.slice(i, i + PIECE);
      for (let at = lower().indexOf(piece); at !== -1; at = lower().indexOf(piece)) {
        let from = at;
        let to = at + PIECE;
        while (from > 0 && !/[\s\]]/.test(out[from - 1])) from -= 1;
        while (to < out.length && !/[\s[]/.test(out[to])) to += 1;
        out = `${out.slice(0, from)}${MARK}${out.slice(to)}`;
      }
    }
    return out.length > 300 ? `${out.slice(0, 299)}…` : out;
  }

  /**
   * One call. `mayHaveArrived`: this call changes something at Meta, so a
   * failure that comes with no verdict from Meta is `ambiguous`.
   */
  async function call(method, path, { json, form, mayHaveArrived = false, secrets = [] } = {}) {
    if (trouble) throw new WaApiError({ kind: 'not_configured', title: trouble });
    const headers = { Authorization: `Bearer ${accessToken}` };
    const init = { method, headers, signal: AbortSignal.timeout(timeoutMs) };
    if (json !== undefined) {
      headers['Content-Type'] = 'application/json';
      try { init.body = JSON.stringify(json); } catch (_) { init.body = undefined; }
      if (typeof init.body !== 'string') {
        // Never the cause's own text: a payload's toJSON may quote anything.
        throw new WaApiError({ kind: 'bad_request', title: 'the message could not be written out as JSON; nothing was sent' });
      }
    } else if (form !== undefined) {
      init.body = form; // fetch sets the multipart boundary itself
    }
    let res;
    let raw;
    try {
      res = await fetchImpl(`${baseUrl}/${graphVersion}/${path}`, init);
      raw = await res.text();
    } catch (e) {
      // Never the cause's own text: for a bad header value Node's message
      // quotes the header, token and all.
      const timedOut = !!e && (e.name === 'TimeoutError' || e.name === 'AbortError');
      const cause = e && typeof e === 'object' ? (e.cause && typeof e.cause === 'object' ? e.cause : e) : null;
      const neverConnected = !timedOut && !!cause && typeof cause.code === 'string' && NEVER_CONNECTED.has(cause.code);
      let title = 'could not reach Meta';
      if (timedOut) title = `no answer from Meta within ${Math.max(1, Math.round(timeoutMs / 1000))} s`;
      else if (neverConnected) title = 'could not connect to Meta; nothing was sent';
      throw new WaApiError({ kind: 'network', title, ambiguous: mayHaveArrived && !neverConnected });
    }
    let body;
    try { body = JSON.parse(raw); } catch (_) { body = null; }
    const isObject = !!body && typeof body === 'object' && !Array.isArray(body);
    const flagged = isObject && !!body.error;
    const err = flagged && typeof body.error === 'object' && !Array.isArray(body.error) ? body.error : null;
    if (res.ok && !err) {
      // An answer is taken as "done" only when it names no error at all: an
      // `error` that cannot be read is not a yes.
      if (isObject && !flagged) return body;
      // A 2xx that cannot be read: Meta may well have done what was asked.
      throw new WaApiError({
        kind: 'bad_response', status: res.status,
        title: 'Meta answered, but not in a form the bot can read',
        ambiguous: mayHaveArrived,
      });
    }
    const code = err ? codeOf(err.code) : null;
    throw new WaApiError({
      kind: kindOf(code, res.status),
      code,
      status: res.status,
      title: (err && scrub(err.message, secrets)) || `HTTP ${res.status}`,
      details: err && err.error_data && typeof err.error_data === 'object' ? scrub(err.error_data.details, secrets) : '',
      trace: err ? scrub(err.fbtrace_id, secrets) : '',
      // A 5xx that names none of Meta's codes (a gateway's 502, a cut-off
      // 500, an error object with no number in it) is no verdict of Meta's:
      // the same state as a timeout.
      ambiguous: mayHaveArrived && code == null && res.status >= 500,
    });
  }

  /**
   * Send one built message (`payloads.*`). Resolves once Meta ACCEPTED it:
   * delivery is reported later, on the webhook, under the returned id.
   *
   * That an id came back IS the acceptance. `status` is extra, and Meta
   * sends it with a TEMPLATE only: `accepted`, or
   * `held_for_quality_assessment` / `paused` for one Meta is holding back (a
   * held message that is later dropped is reported `failed`). For every
   * other message it is '' — never read "was it accepted" from it.
   *
   * On an `ambiguous` failure the error also says `trackable`: whether the
   * payload carried callback data by which its delivery report can be found.
   *
   * @returns {Promise<{id:string, waId:string, userId:string, status:string}>}
   */
  async function send(payload) {
    const trackable = !!(payload && typeof payload === 'object' && payload.biz_opaque_callback_data);
    let body;
    try {
      body = await call('POST', `${phoneNumberId}/messages`, { json: payload, mayHaveArrived: true });
    } catch (e) {
      if (e instanceof WaApiError) e.trackable = trackable;
      throw e;
    }
    const msg = Array.isArray(body.messages) && body.messages[0] && typeof body.messages[0] === 'object' ? body.messages[0] : null;
    const id = msg && typeof msg.id === 'string' ? msg.id : '';
    if (!id) {
      const e = new WaApiError({ kind: 'bad_response', title: 'Meta accepted the call but returned no message id', ambiguous: true });
      e.trackable = trackable;
      throw e;
    }
    const contact = Array.isArray(body.contacts) && body.contacts[0] && typeof body.contacts[0] === 'object' ? body.contacts[0] : {};
    return {
      id,
      waId: typeof contact.wa_id === 'string' ? contact.wa_id : '',
      userId: typeof contact.user_id === 'string' ? contact.user_id : '',
      status: typeof msg.message_status === 'string' ? msg.message_status : '',
    };
  }

  /** Send a read receipt built by `payloads.markRead`. @returns {Promise<boolean>} */
  async function markRead(payload) {
    const body = await call('POST', `${phoneNumberId}/messages`, { json: payload });
    return body.success === true;
  }

  /**
   * Upload a picture or a file to Meta and get the id a message refers to.
   * The id works for 30 days. The type and the size are checked here first,
   * so a file Meta would refuse never leaves the bot. (The 4,096-pixel edge
   * of a picture is the picture bridge's to keep: these bytes are not opened
   * here.)
   *
   * @param {{bytes:Buffer, mime:string, filename?:string}} file
   * @returns {Promise<{id:string}>}
   */
  async function uploadMedia(file) {
    const f = file && typeof file === 'object' ? file : {};
    const mime = typeof f.mime === 'string' ? f.mime.toLowerCase().trim() : '';
    const bytes = f.bytes;
    if (!Buffer.isBuffer(bytes) || !bytes.length) {
      throw new WaApiError({ kind: 'media', title: 'nothing to upload' });
    }
    const isImage = IMAGE_MIME.includes(mime);
    if (!isImage && !DOCUMENT_MIME.includes(mime)) {
      throw new WaApiError({ kind: 'media', title: 'Meta does not support files of this type' });
    }
    const max = isImage ? LIMITS.IMAGE_BYTES : LIMITS.DOCUMENT_BYTES;
    if (bytes.length > max) {
      throw new WaApiError({ kind: 'media', title: `the file is ${bytes.length} bytes, over Meta's ${max}` });
    }
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', mime);
    form.append('file', new Blob([bytes], { type: mime }), typeof f.filename === 'string' && f.filename ? f.filename : 'file');
    const body = await call('POST', `${phoneNumberId}/media`, { form });
    const id = typeof body.id === 'string' ? body.id : '';
    if (!id) throw new WaApiError({ kind: 'bad_response', title: 'Meta returned no media id' });
    return { id };
  }

  /**
   * Register a real number for the Cloud API with its 6-digit PIN. Adding
   * the number and typing the SMS code does not make it usable: this call
   * does, and it SETS the number's two-step PIN. Meta allows 10 tries per
   * number in 72 hours, so it is made once, by
   * `scripts/wa-register-number.js`, never in a loop.
   *
   * A lost answer is `ambiguous`: the PIN may already be set. Read
   * `numberState()` (it must say CONNECTED) before any second try.
   *
   * @param {string} pin six digits; never logged, never put in an error
   * @returns {Promise<true>}
   */
  async function register(pin) {
    const p = typeof pin === 'string' ? pin.trim() : '';
    if (!/^\d{6}$/.test(p)) {
      throw new WaApiError({ kind: 'registration', title: 'the PIN must be exactly six digits' });
    }
    let body;
    try {
      body = await call('POST', `${phoneNumberId}/register`, {
        json: { messaging_product: 'whatsapp', pin: p }, mayHaveArrived: true, secrets: [p],
      });
    } catch (e) {
      // Meta gives 131031 for a restricted account AND for "the two-step pin
      // included in the request is incorrect". In this call it is the PIN.
      if (e instanceof WaApiError && e.code === 131031) {
        throw new WaApiError({
          kind: 'registration', code: e.code, status: e.status,
          title: 'Meta could not accept this PIN for the number (or the account is restricted)',
          details: e.details, trace: e.trace,
        });
      }
      throw e;
    }
    if (body.success !== true) {
      throw new WaApiError({ kind: 'bad_response', title: 'Meta did not confirm the registration', ambiguous: true });
    }
    return true;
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
    const text = (v) => (typeof v === 'string' ? v : '');
    return {
      number: text(body.display_phone_number),
      name: text(body.verified_name),
      status: text(body.status),
      nameStatus: text(body.name_status),
      codeStatus: text(body.code_verification_status),
      quality: text(body.quality_rating),
    };
  }

  return { configured, problem, send, markRead, uploadMedia, register, numberState, graphVersion };
}

module.exports = {
  createClient, WaApiError, kindOf, pairBackoffMs,
  KIND_BY_CODE, DEFAULT_VERSION,
};
