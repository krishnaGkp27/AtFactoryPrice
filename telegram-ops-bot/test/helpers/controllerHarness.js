'use strict';

/**
 * Offline harness for characterizing telegramController.js.
 *
 * Strategy: the controller and its repositories are required as-is (the
 * controller is parked for TG-8 and must NOT be modified). We make them run
 * offline by overwriting the exported methods of the two singletons that
 * reach the outside world:
 *
 *   - sheetsClient  → in-memory fake (every repository routes through it)
 *   - intentParser  → deterministic stub (no OpenAI)
 *
 * Because repositories call `sheetsClient.readRange(...)` at call time
 * (referencing the cached module object), Object.assign-ing fakes onto that
 * object affects every caller — no module-loader patching required.
 *
 * IMPORTANT: set process.env.ADMIN_IDS / EMPLOYEE_IDS BEFORE requiring this
 * module, because src/middlewares/auth.js seeds its allow-set from env at
 * load time. The node:test runner isolates each test file in its own
 * process, so env set at the top of a test file is safe.
 */

const path = require('path');

// Tests must NEVER touch a real Postgres: the host environment may carry a
// DATABASE_URL that is unreachable from here, and every pool query would
// stall on a 10s connection timeout. Scrub it before src/config is loaded
// (config caches the value at require time). PG-backed services all have
// in-memory fallbacks, which is exactly what the tests exercise.
// Blank, not removed: a script's dotenv would put a removed name back.
process.env.DATABASE_URL = '';

const SRC = path.join(__dirname, '..', '..', 'src');
const src = (rel) => require(path.join(SRC, rel));

const SHEETS_METHODS = [
  'readRange', 'readRangeUnformatted', 'appendRows', 'updateRange', 'findRowIndex',
  'batchUpdateRanges', 'atomicWrite', 'getSheetNames', 'addSheet', 'getSheets', 'spreadsheetId',
];

/**
 * Overwrite sheetsClient's methods with the fake's. Returns a restore fn.
 * @param {object} fake result of createFakeSheets()
 */
function installFakeSheets(fake) {
  const sc = src('repositories/sheetsClient');
  const original = {};
  for (const m of SHEETS_METHODS) {
    original[m] = sc[m];
    sc[m] = fake[m].bind(fake);
  }
  // APR-OLD (19-Dec-2026) — an old request asks before it is approved. The
  // fixtures of the older tests carry dates of months ago and mean nothing
  // by them, so the question is switched off here; a test of the question
  // itself calls oldRequestGate.forceDays(<days> | null) after this.
  src('services/oldRequestGate').forceDays(0);
  return () => { Object.assign(sc, original); src('services/oldRequestGate').forceDays(null); };
}

/**
 * Force intentParser.parseIntent to return a fixed intent (no OpenAI call).
 * Pass a function (text, ctx) => intent for per-input control. Returns a
 * restore fn. No-op-safe if the parser exposes a different entry point.
 * @param {(text: string, ctx?: object) => object} fn
 */
function installFakeIntent(fn) {
  const ip = src('ai/intentParser');
  const original = {};
  for (const key of ['parseIntent', 'parse', 'extractIntent']) {
    if (typeof ip[key] === 'function') {
      original[key] = ip[key];
      ip[key] = async (text, ctx) => fn(text, ctx);
    }
  }
  // TXT-1 — since 01-Nov-2026 the AI is OFF by default (Settings
  // AI_TEXT_PARSER = 0). A test that installs a fake parser is exercising
  // the AI path on purpose, so pin the old mode here; a test of the switch
  // itself calls typedRouter.forceMode('0' | 'reads') after this.
  src('utils/typedRouter').forceMode('1');
  // TRF-26 — the B + t transfer screens are switched off here, so every test
  // written before them runs the screens it was written for; a test of the
  // new screens calls transferFlow._internals.looseThans.force(true) itself.
  const looseThans = src('flows/transferFlow')._internals.looseThans;
  looseThans.force(false);
  return () => { Object.assign(ip, original); src('utils/typedRouter').forceMode(null); looseThans.force(null); };
}

/** Require the controller (after fakes are installed by the caller). */
function loadController() {
  return src('controllers/telegramController');
}

module.exports = { installFakeSheets, installFakeIntent, loadController, SRC };
