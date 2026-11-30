#!/usr/bin/env node
'use strict';

/**
 * WA-1 — register the bot's real WhatsApp number for Meta's Cloud API.
 *
 * Adding the number in Meta's dashboard and typing the SMS code does not make
 * it usable. Meta wants one more call, `register`, with a 6-digit PIN, and
 * that call SETS the number's two-step PIN. Until it is made every send is
 * refused (Meta's code 133010). This script makes that one call (spec
 * section 16; work B2 of docs/COWORK_WA1_META_SETUP.md).
 *
 * What it reads: three Railway variables, typed by the owner on Railway's
 * own screen. Never on the command line, never in chat.
 *   WHATSAPP_META_ACCESS_TOKEN      the system user's token
 *   WHATSAPP_META_PHONE_NUMBER_ID   the PRODUCTION number's id
 *   WHATSAPP_META_PIN               six digits; read only with --commit
 *
 * SAFETY
 *   - Dry run by default: it reads the number's state from Meta and says
 *     what --commit would do. It registers nothing.
 *   - With --commit it reads the state first. A number that already reads
 *     CONNECTED is left alone: Meta allows 10 register calls per number in
 *     72 hours, and no try is spent on a number that works.
 *   - It makes ONE register call. When no clear answer comes back (none at
 *     all, one that cannot be read, a gateway's error with no code of
 *     Meta's) it does not try again: the call may have gone through and the
 *     PIN may be set. Run the dry run and read the state first. A connection
 *     that was never made is said as such: nothing left the machine.
 *   - The PIN and the token are never printed. The PIN is never taken from
 *     the command line (a command line stays in the shell's history and
 *     shows in process lists): an argument with digits in it is refused
 *     before anything is called, and is not printed back.
 *
 *   railway run node scripts/wa-register-number.js            # read the state
 *   railway run node scripts/wa-register-number.js --commit   # register
 *
 * Exit code: 0 = the state was read (dry run), the number is connected, or
 * Meta accepted the registration; 1 = not done, nothing was changed;
 * 2 = unclear, the call may have gone through.
 */

const path = require('path');

const { createClient, WaApiError } = require('../src/services/whatsapp/graphClient');

const PIN_VARIABLE = 'WHATSAPP_META_PIN';

/** Why this PIN cannot be used, in plain words; '' when it can. The value is never repeated. */
function pinProblem(value) {
  if (typeof value !== 'string' || !value.trim()) return `the Railway variable ${PIN_VARIABLE} is not set`;
  if (!/^\d{6}$/.test(value.trim())) return `${PIN_VARIABLE} is not exactly six digits`;
  return '';
}

/** The number's state as lines for a person to read. */
function stateLines(state) {
  const s = state || {};
  const show = (v) => (v ? String(v) : 'not given by Meta');
  return [
    `Number:            ${show(s.number)}`,
    `Display name:      ${show(s.name)}`,
    `Status:            ${show(s.status)}${s.status === 'CONNECTED' ? ' (it can send)' : ' (it cannot send yet)'}`,
    `Name status:       ${show(s.nameStatus)}`,
    `Code verification: ${show(s.codeStatus)}`,
    `Quality:           ${show(s.quality)}`,
  ];
}

/** A failure in one line. `graphClient` has already cut the token and the PIN out of Meta's words. */
function describeError(e) {
  if (e instanceof WaApiError) {
    // With one of Meta's codes the words are Meta's. With an HTTP status and
    // no code they may be a gateway's. With neither they are the bot's own.
    const lead = e.code != null ? 'What Meta said' : (e.status != null ? 'What came back' : 'What happened');
    const code = e.code != null ? `, Meta's code ${e.code}` : '';
    const words = e.title || e.details || 'no further words';
    const trace = e.trace ? ` (trace ${e.trace})` : '';
    return `${lead} (${e.kind}${code}): ${words}${trace}`;
  }
  // Never an unknown error's own text: nobody has checked what it quotes.
  return `An unexpected ${e && e.name ? e.name : 'error'} inside the script. Report this line.`;
}

/**
 * @param {object} [io]
 * @param {object} [io.env]        defaults to the process's variables
 * @param {string[]} [io.argv]     the arguments after the script's name
 * @param {Function} [io.fetchImpl] for the tests
 * @param {object} [io.client]     for the tests: a ready client in place of the one built here
 * @param {Function} [io.out]      receives each line; defaults to the console
 * @returns {Promise<number>} the exit code
 */
async function main({ env = process.env, argv = process.argv.slice(2), fetchImpl, client: given, out } = {}) {
  const say = typeof out === 'function' ? out : (line) => console.log(line);
  const args = (Array.isArray(argv) ? argv : []).map((a) => String(a));
  const unknown = args.filter((a) => a !== '--commit');
  if (unknown.length) {
    if (unknown.some((a) => /\d/.test(a))) {
      say('Stopped: nothing was called. The PIN is never typed on the command line, where it stays in the shell history.');
      say(`Put it in the Railway variable ${PIN_VARIABLE} and run this script with --commit and nothing else.`);
    } else {
      say('Stopped: nothing was called. Run this script with no argument (to read the state) or with --commit (to register).');
    }
    return 1;
  }
  const commit = args.includes('--commit');

  const client = given || createClient({
    accessToken: env.WHATSAPP_META_ACCESS_TOKEN,
    phoneNumberId: env.WHATSAPP_META_PHONE_NUMBER_ID,
    timeoutMs: 30000,
    fetchImpl,
  });
  if (!client.configured()) {
    say(`Stopped: ${client.problem()}. Nothing was called.`);
    return 1;
  }

  let before;
  try {
    before = await client.numberState();
  } catch (e) {
    say('Stopped: the number could not be read from Meta, so nothing was registered.');
    say(describeError(e));
    return 1;
  }
  say('The number as Meta sees it now:');
  for (const line of stateLines(before)) say(`  ${line}`);

  if (before.status === 'CONNECTED') {
    say('Nothing to do: the number is already connected. No register call was made.');
    return 0;
  }

  const trouble = pinProblem(env[PIN_VARIABLE]);
  if (!commit) {
    say('Dry run: nothing was registered.');
    say(`With --commit this script makes ONE register call with the PIN in ${PIN_VARIABLE}.`);
    say("That PIN becomes the number's two-step PIN: keep it safe, it is asked for again if the number is ever moved.");
    say('Meta allows 10 register calls per number in 72 hours.');
    say(trouble ? `Not ready for --commit: ${trouble}.` : `Ready for --commit: ${PIN_VARIABLE} holds six digits.`);
    return 0;
  }
  if (trouble) {
    say(`Stopped: ${trouble}. No register call was made.`);
    return 1;
  }

  try {
    await client.register(env[PIN_VARIABLE].trim());
  } catch (e) {
    // Anything that is not a plain refusal from Meta is treated as unclear:
    // a second call with the answer unknown could spend a try, or worse.
    if (!(e instanceof WaApiError) || e.ambiguous) {
      say('UNCLEAR: no clear answer came back from Meta. The call may have gone through, and the PIN may already be set.');
      say('Do NOT run --commit again yet. Run this script with no argument and read the status first.');
      say(describeError(e));
      return 2;
    }
    say('Not registered.');
    say(describeError(e));
    if (e instanceof WaApiError && e.kind === 'registration') {
      say('Every try counts against Meta\'s 10 in 72 hours. Check the PIN before another try.');
    }
    return 1;
  }

  say('Meta accepted the registration.');
  try {
    const after = await client.numberState();
    say('The number as Meta sees it now:');
    for (const line of stateLines(after)) say(`  ${line}`);
    if (after.status !== 'CONNECTED') {
      say('The status does not read CONNECTED yet. Run this script with no argument in a minute to read it again. Do not run --commit again.');
    }
  } catch (e) {
    say('The state could not be read back. Run this script with no argument to read it. Do not run --commit again.');
    say(describeError(e));
  }
  return 0;
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
  main().then((code) => { process.exitCode = code; }).catch((e) => {
    console.error(`Stopped: an unexpected ${e && e.name ? e.name : 'error'} inside the script. Nothing more was done.`);
    process.exitCode = 1;
  });
}

module.exports = { main, pinProblem, stateLines, describeError };
