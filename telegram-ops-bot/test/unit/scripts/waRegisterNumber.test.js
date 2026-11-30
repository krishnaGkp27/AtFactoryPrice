'use strict';

/**
 * WA-1 — scripts/wa-register-number.js, against the offline stand-in for
 * Meta. No network, no real key, no real PIN.
 */

// First of all: the real network is switched off for this file.
const noNetwork = require('../../helpers/noNetwork');

const test = require('node:test');
const assert = require('node:assert/strict');

const { main, pinProblem, stateLines, describeError } = require('../../../scripts/wa-register-number');
const { WaApiError } = require('../../../src/services/whatsapp/graphClient');
const { createFakeMeta } = require('../../helpers/fakeMeta');

const TOKEN = 'TEST_TOKEN_k3Q9';
const PIN = '482915';

/** One run of the script against a stand-in. */
async function run(fake, { argv = [], env = {}, fetchImpl } = {}) {
  const lines = [];
  const code = await main({
    argv,
    env: {
      WHATSAPP_META_ACCESS_TOKEN: fake.accessToken,
      WHATSAPP_META_PHONE_NUMBER_ID: fake.phoneNumberId,
      WHATSAPP_META_PIN: PIN,
      ...env,
    },
    fetchImpl: fetchImpl || fake.fetch,
    out: (line) => lines.push(String(line)),
  });
  return { code, lines, text: lines.join('\n') };
}

const newNumber = (opts = {}) => createFakeMeta({ accessToken: TOKEN, registered: false, ...opts });
const registerCalls = (fake) => fake.calls.filter((c) => c.method === 'POST' && /\/register$/.test(c.path));
const posts = (fake) => fake.calls.filter((c) => c.method !== 'GET');

/** Neither secret may be in anything the script printed. */
function assertNoSecrets(r, pin = PIN) {
  assert.ok(!r.text.includes(TOKEN), 'the token was printed');
  assert.ok(!r.text.includes(pin), 'the PIN was printed');
}

test('a dry run reads the state and registers nothing', async () => {
  const fake = newNumber();
  const r = await run(fake);
  assert.equal(r.code, 0);
  assert.equal(posts(fake).length, 0, 'a dry run made a call that changes something');
  assert.equal(fake.registered, false);
  assert.match(r.text, /Status: +PENDING \(it cannot send yet\)/);
  assert.match(r.text, /Dry run: nothing was registered\./);
  assert.match(r.text, /Ready for --commit: WHATSAPP_META_PIN holds six digits\./);
  assert.match(r.text, /10 register calls per number in 72 hours/);
  assertNoSecrets(r);
});

test('a dry run says when the PIN variable is missing or is not six digits', async () => {
  for (const [pin, said] of [
    [undefined, /Not ready for --commit: the Railway variable WHATSAPP_META_PIN is not set\./],
    ['   ', /Not ready for --commit: the Railway variable WHATSAPP_META_PIN is not set\./],
    ['48291', /Not ready for --commit: WHATSAPP_META_PIN is not exactly six digits\./],
    ['4829150', /Not ready for --commit: WHATSAPP_META_PIN is not exactly six digits\./],
    ['48a915', /Not ready for --commit: WHATSAPP_META_PIN is not exactly six digits\./],
  ]) {
    const fake = newNumber();
    const r = await run(fake, { env: { WHATSAPP_META_PIN: pin } });
    assert.equal(r.code, 0);
    assert.match(r.text, said);
    assert.equal(posts(fake).length, 0);
    if (pin && pin.trim()) assert.ok(!r.text.includes(pin), 'the bad PIN was printed back');
  }
});

test('--commit registers the number once and reports it connected', async () => {
  const fake = newNumber();
  const r = await run(fake, { argv: ['--commit'] });
  assert.equal(r.code, 0);
  assert.equal(registerCalls(fake).length, 1);
  assert.equal(fake.registered, true);
  assert.equal(fake.pin, PIN, 'Meta was given another PIN than the one in the variable');
  assert.match(r.text, /Meta accepted the registration\./);
  assert.match(r.text, /Status: +CONNECTED \(it can send\)/);
  assert.ok(!/does not read CONNECTED/.test(r.text));
  assertNoSecrets(r);
});

test('a PIN typed with spaces around it in Railway is sent without them', async () => {
  const fake = newNumber();
  const r = await run(fake, { argv: ['--commit'], env: { WHATSAPP_META_PIN: ` ${PIN}\n` } });
  assert.equal(r.code, 0);
  assert.equal(fake.pin, PIN);
});

test('a number that is already connected is left alone, with or without --commit', async () => {
  for (const argv of [[], ['--commit']]) {
    const fake = createFakeMeta({ accessToken: TOKEN, registered: true, pin: '111111' });
    const r = await run(fake, { argv });
    assert.equal(r.code, 0);
    assert.equal(posts(fake).length, 0, 'a try was spent on a number that works');
    assert.equal(fake.pin, '111111', 'the two-step PIN was changed');
    assert.match(r.text, /Nothing to do: the number is already connected\. No register call was made\./);
    assertNoSecrets(r);
  }
});

test('--commit with no usable PIN stops before the register call', async () => {
  for (const pin of [undefined, '', '12345', '1234567', 'abcdef', '12 345']) {
    const fake = newNumber();
    const r = await run(fake, { argv: ['--commit'], env: { WHATSAPP_META_PIN: pin } });
    assert.equal(r.code, 1);
    assert.equal(posts(fake).length, 0);
    assert.equal(fake.registered, false);
    assert.match(r.text, /Stopped: .*No register call was made\./);
    if (pin) assert.ok(!r.text.includes(pin), 'the bad PIN was printed back');
  }
});

test('a PIN on the command line is refused before anything is called, and not printed back', async () => {
  for (const argv of [[PIN], ['--commit', PIN], [`--pin=${PIN}`], ['--pin', PIN, '--commit'], ['--commit', '12']]) {
    const fake = newNumber();
    const r = await run(fake, { argv });
    assert.equal(r.code, 1);
    assert.equal(fake.calls.length, 0, 'Meta was called although the PIN was on the command line');
    assert.match(r.text, /The PIN is never typed on the command line/);
    assertNoSecrets(r);
    assert.ok(!/\d{2,}/.test(r.text.replace(/WHATSAPP_META_PIN/g, '')), 'digits from the command line were printed back');
  }
});

test('any other argument stops the script, and nothing is called', async () => {
  for (const argv of [['--comit'], ['commit'], ['--commit', '--force'], ['--help']]) {
    const fake = newNumber();
    const r = await run(fake, { argv });
    assert.equal(r.code, 1);
    assert.equal(fake.calls.length, 0);
    assert.match(r.text, /Stopped: nothing was called\./);
  }
});

test('a lost answer is reported as unclear, is not tried again, and the dry run then shows the truth', async () => {
  const fake = newNumber();
  fake.loseAnswerOnce();
  const first = await run(fake, { argv: ['--commit'] });
  assert.equal(first.code, 2);
  assert.equal(registerCalls(fake).length, 1, 'the register call was repeated after a lost answer');
  assert.match(first.text, /UNCLEAR: no clear answer came back from Meta/);
  assert.match(first.text, /Do NOT run --commit again yet/);
  assertNoSecrets(first);

  const second = await run(fake);
  assert.equal(second.code, 0);
  assert.match(second.text, /Nothing to do: the number is already connected/);
  assert.equal(registerCalls(fake).length, 1);
});

test('a connection that drops before the call leaves is also unclear, and is not tried again', async () => {
  const fake = newNumber();
  let n = 0;
  const fetchImpl = async (url, init) => {
    n += 1;
    if (n === 2) { const e = new Error('simulated'); e.name = 'TypeError'; throw e; }
    return fake.fetch(url, init);
  };
  const r = await run(fake, { argv: ['--commit'], fetchImpl });
  assert.equal(r.code, 2);
  assert.equal(n, 2, 'the script called again after a failed register call');
  assert.match(r.text, /UNCLEAR/);
  assertNoSecrets(r);
});

test('an answer that cannot be read after the register call is unclear, never "not registered"', async () => {
  const fake = newNumber();
  let n = 0;
  const fetchImpl = async (url, init) => {
    n += 1;
    const res = await fake.fetch(url, init);
    // The register call's answer arrives, then reading it blows up.
    if (n === 2) return { ok: true, status: 200, get text() { throw new RangeError(`boom ${PIN}`); } };
    return res;
  };
  const r = await run(fake, { argv: ['--commit'], fetchImpl });
  assert.equal(r.code, 2);
  assert.equal(fake.registered, true, 'Meta did register the number');
  assert.match(r.text, /UNCLEAR/);
  assert.ok(!/Not registered/.test(r.text), 'the script claimed the number was not registered');
  assertNoSecrets(r);
});

test('a connection that was never made is said as not registered: nothing left the machine', async () => {
  const fake = newNumber();
  const fetchImpl = async (url, init) => {
    if (String(init && init.method).toUpperCase() !== 'POST') return fake.fetch(url, init);
    // What Node's fetch throws when the other side refuses the connection.
    const cause = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    throw Object.assign(new TypeError('fetch failed'), { cause });
  };
  const r = await run(fake, { argv: ['--commit'], fetchImpl });
  assert.equal(r.code, 1);
  assert.equal(fake.registered, false);
  assert.match(r.text, /Not registered\./);
  assert.match(r.text, /What happened \(network\): could not connect to Meta; nothing was sent/);
  assert.ok(!/UNCLEAR/.test(r.text), 'a call that never left was reported as unclear');
  assertNoSecrets(r);
});

test('a gateway error that names no code of Meta\'s is unclear: the number may be registered', async () => {
  const fake = newNumber();
  const fetchImpl = async (url, init) => {
    const res = await fake.fetch(url, init);
    if (String(init && init.method).toUpperCase() !== 'POST') return res;
    // Meta did the work; a gateway in between lost the answer and wrote its own.
    return { ok: false, status: 502, text: async () => '<html><body>Bad Gateway</body></html>' };
  };
  const r = await run(fake, { argv: ['--commit'], fetchImpl });
  assert.equal(r.code, 2);
  assert.equal(fake.registered, true, 'Meta did register the number');
  assert.equal(registerCalls(fake).length, 1);
  assert.match(r.text, /UNCLEAR/);
  assert.match(r.text, /What came back \(transient\): HTTP 502/);
  assert.ok(!/What Meta said/.test(r.text), "a gateway's words were called Meta's");
  assert.ok(!/Not registered/.test(r.text), 'the script claimed the number was not registered');
  assertNoSecrets(r);
});

test('an error of an unknown kind from the register call is also unclear, and its own text is not printed', async () => {
  const lines = [];
  let registerCalls = 0;
  const client = {
    configured: () => true,
    problem: () => '',
    numberState: async () => ({ number: '+1 555', name: 'Shop', status: 'PENDING', nameStatus: '', codeStatus: 'VERIFIED', quality: 'GREEN' }),
    register: async () => { registerCalls += 1; throw new TypeError(`something quoted ${PIN} and ${TOKEN}`); },
  };
  const code = await main({
    argv: ['--commit'], env: { WHATSAPP_META_PIN: PIN }, client, out: (l) => lines.push(String(l)),
  });
  const text = lines.join('\n');
  assert.equal(code, 2);
  assert.equal(registerCalls, 1);
  assert.match(text, /UNCLEAR/);
  assert.match(text, /An unexpected TypeError inside the script/);
  assert.ok(!/Not registered/.test(text));
  assert.ok(!text.includes(PIN) && !text.includes(TOKEN), 'a secret was printed');
});

test('a PIN that Meta refuses is said plainly, with the code and the limit, and is not tried again', async () => {
  const fake = newNumber({ pin: '654321' });
  const r = await run(fake, { argv: ['--commit'] });
  assert.equal(r.code, 1);
  assert.equal(registerCalls(fake).length, 1);
  assert.equal(fake.registered, false);
  assert.equal(fake.pin, '654321');
  assert.match(r.text, /Not registered\./);
  assert.match(r.text, /registration, Meta's code 133005/);
  assert.match(r.text, /10 in 72 hours/);
  assertNoSecrets(r);
  assert.ok(!r.text.includes('654321'));
});

test("Meta's own words are passed on with the PIN and the token cut out", async () => {
  const fake = newNumber();
  const fetchImpl = async (url, init) => {
    if (String(init && init.method).toUpperCase() !== 'POST') return fake.fetch(url, init);
    const body = JSON.stringify({ error: {
      message: `(#133005) pin ${PIN} does not match, token ${TOKEN}`, code: 133005,
      error_data: { details: `two-step pin ${PIN} mismatch` }, fbtrace_id: 'TRACE9',
    } });
    return { ok: false, status: 400, text: async () => body };
  };
  const r = await run(fake, { argv: ['--commit'], fetchImpl });
  assert.equal(r.code, 1);
  assert.match(r.text, /\[removed\]/);
  assert.match(r.text, /trace TRACE9/);
  assertNoSecrets(r);
});

test('with no token or no number id nothing is called', async () => {
  for (const env of [
    { WHATSAPP_META_ACCESS_TOKEN: '' },
    { WHATSAPP_META_ACCESS_TOKEN: undefined },
    { WHATSAPP_META_PHONE_NUMBER_ID: '' },
    { WHATSAPP_META_PHONE_NUMBER_ID: 'not-a-number' },
  ]) {
    const fake = newNumber();
    const r = await run(fake, { argv: ['--commit'], env });
    assert.equal(r.code, 1);
    assert.equal(fake.calls.length, 0);
    assert.match(r.text, /^Stopped: the WhatsApp .*Nothing was called\.$/m);
    assertNoSecrets(r);
  }
});

test('when the state cannot be read, nothing is registered', async () => {
  const fake = newNumber();
  const r = await run(fake, { argv: ['--commit'], env: { WHATSAPP_META_ACCESS_TOKEN: 'WRONG_TOKEN_x1' } });
  assert.equal(r.code, 1);
  assert.equal(posts(fake).length, 0);
  assert.equal(fake.registered, false);
  assert.match(r.text, /Stopped: the number could not be read from Meta, so nothing was registered\./);
  assert.match(r.text, /auth, Meta's code 190/);
  assert.ok(!r.text.includes('WRONG_TOKEN_x1'));
});

test('a state that cannot be read back after a registration does not hide that Meta accepted it', async () => {
  const fake = newNumber();
  let n = 0;
  const fetchImpl = async (url, init) => {
    n += 1;
    if (n === 3) { const e = new Error('simulated'); e.name = 'TimeoutError'; throw e; }
    return fake.fetch(url, init);
  };
  const r = await run(fake, { argv: ['--commit'], fetchImpl });
  assert.equal(r.code, 0);
  assert.equal(fake.registered, true);
  assert.equal(registerCalls(fake).length, 1);
  assert.match(r.text, /Meta accepted the registration\./);
  assert.match(r.text, /The state could not be read back\. .*Do not run --commit again\./);
  assertNoSecrets(r);
});

test('a status other than CONNECTED after a registration is said, with the advice not to register again', async () => {
  const fake = newNumber();
  const fetchImpl = async (url, init) => {
    const res = await fake.fetch(url, init);
    if (String((init && init.method) || 'GET').toUpperCase() !== 'GET') return res;
    const body = JSON.parse(await res.text());
    body.status = 'PENDING';
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const r = await run(fake, { argv: ['--commit'], fetchImpl });
  assert.equal(r.code, 0);
  assert.equal(registerCalls(fake).length, 1);
  assert.match(r.text, /The status does not read CONNECTED yet\./);
});

test('the small pieces: PIN check, state lines, error line', () => {
  assert.equal(pinProblem('123456'), '');
  assert.equal(pinProblem(' 123456 '), '');
  assert.match(pinProblem(123456), /is not set/);
  assert.match(pinProblem(null), /is not set/);
  assert.match(pinProblem('12345６'), /not exactly six digits/);

  const lines = stateLines({ number: '+1 555', name: 'Shop', status: 'CONNECTED', nameStatus: '', codeStatus: 'VERIFIED', quality: 'GREEN' });
  assert.equal(lines.length, 6);
  assert.match(lines[2], /CONNECTED \(it can send\)/);
  assert.match(lines[3], /not given by Meta/);
  assert.match(stateLines(null)[2], /not given by Meta \(it cannot send yet\)/);

  const known = describeError(new WaApiError({ kind: 'auth', code: 190, title: 'Invalid OAuth access token', trace: 'T1' }));
  assert.equal(known, "What Meta said (auth, Meta's code 190): Invalid OAuth access token (trace T1)");
  assert.equal(describeError(new WaApiError({ kind: 'network', title: 'could not reach Meta' })), 'What happened (network): could not reach Meta');
  // A status with no code of Meta's may be a gateway's own words, so they are not called Meta's.
  assert.equal(describeError(new WaApiError({ kind: 'transient', status: 502, title: 'HTTP 502' })), 'What came back (transient): HTTP 502');
  assert.equal(describeError(new WaApiError({ kind: 'network' })), 'What happened (network): no further words');
  const odd = new TypeError('header value TEST_TOKEN_k3Q9 is invalid');
  assert.ok(!describeError(odd).includes(TOKEN), "an unknown error's own text was printed");
  assert.match(describeError(odd), /unexpected TypeError/);
  assert.match(describeError(undefined), /unexpected error/);
});

test('nothing in this file reached for the real network', () => {
  assert.equal(noNetwork.uses(), 0);
});
