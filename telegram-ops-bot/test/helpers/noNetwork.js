'use strict';

/**
 * WA-1 — required FIRST by every WhatsApp test file. Node's real `fetch` is
 * replaced by one that throws, so no test, whatever it gets wrong, can make
 * a call that leaves this machine.
 *
 * Why it exists: on 30-Nov-2026 a reviewer's probe built a client with a
 * `fetchImpl` that was not a function; the client of that day fell back to
 * the real `fetch`, and one request left for graph.facebook.com (a made-up
 * token; it was answered with a refusal). The client no longer falls back;
 * this is the second lock.
 */

let uses = 0;
globalThis.fetch = async () => {
  uses += 1;
  throw new Error('tests never use the real network');
};

module.exports = {
  /** How many times something reached for the real network in this process. */
  uses: () => uses,
};
