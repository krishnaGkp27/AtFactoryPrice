#!/usr/bin/env python3
"""TRF-21 / TRF-22 — build the printable guide + live-test script for receiving
a transfer in parts (docs/TRF-21_PARTIAL_RECEIPT_GUIDE.html + .pdf).

Rebuild (from telegram-ops-bot/, after any wording change in the transfer flow):
    python3 scripts/build-transfer-receipt-guide.py

Every Telegram card on the pages is drawn from a capture run of the bot's real
code: `node scripts/trf-guide-capture/capture.js receipt` drives the controller
offline (fake Telegram, fake Sheets, a fixed clock: Monday 14-Dec-2026, made-up
stock and people) through the guide's own worked example, raised for a
customer with a needed-by date: Krishna (admin) asks for 3 bales of 9006 ·
Shade 3 from Lagos to Kano office (5801, 5802, 5803) for Sample Buyer Ltd,
needed in 3 days; Musa dispatches, Abdul receives; one bale arrives, then the
other two; a second load (5804, 5805, 5806) is rejected after one bale arrived.
No card text is kept in this file: each C_* below is a captured card and each
B_* its buttons, so a card that is not the bot's cannot be printed. The build
also stops when a <b>quoted</b> phrase in a test's "WHAT YOU MUST SEE" text is
on no captured card (check_quotes), when a fact the pages state about the run
is not what the run did (check_capture), or when the PDF has more than 14
pages or an empty page.

Options
    --json FILE      read the capture's JSON from FILE instead of running it
    --save-json FILE also save the capture's JSON there
    --out-dir DIR    write the HTML and PDF to DIR instead of docs/
    --no-pdf         write the HTML only
"""
import argparse
import html
import pathlib
import re
import sys

sys.dont_write_bytecode = True   # no __pycache__ beside the scripts
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent / "trf-guide-capture"))
import guidekit as K  # noqa: E402

NAME = "TRF-21_PARTIAL_RECEIPT_GUIDE"
MAX_PAGES = 14   # the guide had 13 pages before TRF-25; at most one more
_ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
_ap.add_argument("--json")
_ap.add_argument("--save-json")
_ap.add_argument("--out-dir")
_ap.add_argument("--no-pdf", action="store_true")
ARGS = _ap.parse_args()
D = K.run_capture("receipt", ARGS.json, ARGS.save_json)
OUT_DIR = pathlib.Path(ARGS.out_dir) if ARGS.out_dir else K.DOCS
OUT = OUT_DIR / f"{NAME}.html"
MODES = {}   # card text → parse mode, so a plain-text card is never read as Markdown

# ── telegram card renderer (Markdown read by guidekit.md, the way Telegram reads it) ──
def card(body, buttons=(), kind="text", photo=None, caption=None, time="11:07", who=None):
    p = ['<div class="tg">']
    if who:
        p.append(f'<div class="tgwho">{html.escape(who)}</div>')
    p.append('<div class="bubble">')
    if kind == "photo":
        p.append(f'<div class="pic">{photo or ""}</div>')
    text = (caption or body) if kind == "photo" else body
    if text:
        p.append(f'<div class="txt">{K.md(text, MODES.get(text, "Markdown"))}</div>')
    p.append(f'<div class="time">{time}</div></div>')
    for row in buttons:
        p.append('<div class="krow">')
        for b in row:
            p.append(f'<div class="kbtn">{html.escape(b)}</div>')
        p.append("</div>")
    p.append("</div>")
    return "".join(p)

def testblock(n, who, title, do, must, card_html="", note=None, warn=None, tick=True):
    """One test. A single card sits beside the text; two or more cards go in a
    row BELOW it (the text then runs in two columns) so a test never spills
    over a page because of its screenshots."""
    cards = [c for c in card_html.split('<div class="tg">') if c.strip()] if card_html else []
    cards = ['<div class="tg">' + c for c in cards]
    head = (f'<div class="test"><div class="thead"><span class="tnum">TEST {n}</span>'
            f'<span class="twho">{html.escape(who)}</span><span class="ttitle">{html.escape(title)}</span></div>')
    do_html = '<div class="lab do">WHAT YOU DO</div><div class="txtblk">' + do + '</div>'
    see_html = '<div class="lab see">WHAT YOU MUST SEE</div><div class="txtblk">' + must + '</div>'
    extra = (f'<div class="tnote">{note}</div>' if note else '') + (f'<div class="twarn">{warn}</div>' if warn else '')
    verdict = ('<div class="verdict"><span class="box pass">☐ PASS</span><span class="box fail">☐ FAIL</span>'
               '<span class="notes">Notes / what you saw instead: ____________________</span></div>') if tick else ''
    if len(cards) <= 1:
        right = f'<div class="tright">{cards[0]}</div>' if cards else ''
        return head + f'<div class="tbody"><div class="tleft">{do_html}{see_html}{extra}{verdict}</div>{right}</div></div>'
    row = '<div class="cardrow">' + ''.join(cards) + '</div>'
    return (head + f'<div class="tbody col"><div class="cols"><div class="c">{do_html}</div><div class="c see2">{see_html}</div></div>'
            + extra + row + verdict + '</div></div>')

# ── the real cards: every one from the capture run ─────────────────────
def _take(c):
    MODES[c["text"]] = c.get("mode", "")
    return c["text"], [list(r) for r in c["buttons"]]


def cap(name):
    if name not in D["cards"]:
        die(f'the guide needs the card "{name}", which is missing from the capture')
    return _take(D["cards"][name])


def capl(key, i, what):
    """The i-th message of a captured list of messages (key), checked to be `what`."""
    lst = D.get(key) or []
    if i >= len(lst) or what not in K.visible(lst[i]["text"], lst[i].get("mode", "")):
        die(f'the capture\'s {key}[{i}] is not "{what}"')
    return _take(lst[i])


def die(msg):
    K.die(msg)


REF = D["t1"]["ref"]          # the short reference of the example transfer — yours will differ
TRID = D["t1"]["id"]
REF2 = D["t2"]["ref"]
DUE = D["due"]
TODAY = D["today"]

C_CONFIRM, B_CONFIRM = cap("aConfirm")
C_SENT, B_SENT = cap("aReceipt")
C_DISP, B_DISP = cap("aDisp")
C_HEADSUP, B_HEADSUP = cap("aHeadsUp")
C_PICK, B_PICK = cap("aPick")
C_REVIEW, B_REVIEW = cap("aReview")
C_LOADPHOTO, B_LOADPHOTO = cap("aLoadPhoto")
C_PARKED, B_PARKED = cap("aParked")
C_ADMIN, B_ADMIN = cap("aAdmin")
C_RCARD, B_RCARD = cap("aRCard")
C_PICKER0, B_PICKER0 = cap("bPicker0")
C_PICKER1, B_PICKER1 = cap("bPicker1")
C_PICKSEAL, _ = capl("bAfterConfirm", 0, "ticked ✔ · receipt pending")
C_RPHOTO1, B_RPHOTO = cap("bPhotoPrompt")
C_REPORT1, B_REPORT1 = capl("bAfterPhoto", 0, "receipt 1 reported")
C_FROZEN1, B_FROZEN1 = capl("bAfterPhoto", 1, "Receipt 1 with the admins to confirm")
C_TOCONFIRM1, B_TOCONFIRM1 = cap("bAdminReceipt1")
C_DRILL1, B_DRILL1 = cap("bAdminDrill1")
C_CONFIRMED1, B_CONFIRMED1 = capl("bAfterConfirmAbdul", 0, "receipt 1 confirmed by")
C_OTHERS1, B_OTHERS1 = capl("bAfterConfirmOffice", 0, "partly received")
C_DISP1, B_DISP1 = capl("bAfterConfirmMusa", 0, "receipt 1 confirmed by")
C_LIST1, B_LIST1 = cap("bList1")
C_RCARD1, B_RCARD1 = cap("bRCard1")
if not D.get("bTasks1"):
    die("the capture has no My Tasks screen")
C_TASKS1, B_TASKS1 = _take(D["bTasks1"])
C_RSEAL2, _ = capl("cAfterReceived", 0, "receipt pending")
C_RPHOTO2, _ = cap("cPhotoPrompt")
C_REPORT2, B_REPORT2 = capl("cAfterPhoto", 0, "receipt 2 reported")
C_TOCONFIRM2, B_TOCONFIRM2 = cap("cAdminReceipt2")
C_CLOSED2, B_CLOSED2 = capl("cAfterConfirmAbdul", 0, "Every bale is received")
C_OTHERS2, B_OTHERS2 = capl("cAfterConfirmOffice", 0, "in 2 deliveries")
C_LIST_EMPTY, B_LIST_EMPTY = cap("cListEmpty")
C_DETAIL2, B_DETAIL = cap("cDetail")
C_REJQ, B_REJQ = cap("dRejectAsk")
C_REJDONE, B_REJDONE = cap("dRejected")
C_ADMIN_REJ, B_ADMIN_REJ = capl("dAfterRejectAdmin", 0, "rejected ❌")
C_DETAIL_REJ, B_DETAIL_REJ = cap("dDetail")
C_STALE, B_STALE = capl("staleScreens", 0, "That card belongs to an earlier step")
if not D.get("strangerToasts"):
    die("the capture has no answer for someone who is not on the transfer")
C_STRANGER = D["strangerToasts"][0]
MODES[C_STRANGER] = ""

ALL_TEXTS = [K.visible(c["text"], c.get("mode", "")) for c in D["cards"].values()]
for _k, _v in D.items():
    if isinstance(_v, list):
        ALL_TEXTS += [K.visible(m["text"], m.get("mode", "")) for m in _v if isinstance(m, dict) and "text" in m]
    elif isinstance(_v, dict) and "text" in _v:
        ALL_TEXTS.append(K.visible(_v["text"], _v.get("mode", "")))
ALL_TEXTS += D.get("strangerToasts", [])
for _k in ("aAfterApprove",):
    for _lst in D[_k].values():
        ALL_TEXTS += [K.visible(m["text"]) for m in _lst]
ALL_LABELS = {b for c in D["cards"].values() for r in c["buttons"] for b in r}
for _k, _v in D.items():
    if isinstance(_v, list):
        for m in _v:
            if isinstance(m, dict):
                ALL_LABELS.update(b for r in m.get("buttons", []) for b in r)
    elif isinstance(_v, dict) and "buttons" in _v:
        ALL_LABELS.update(b for r in _v["buttons"] for b in r)


def check_capture():
    """The facts the pages state about the example, against what the run did."""
    want = {
        "statusAfterReport1": {"5801": "in_transit · Kano office", "5802": "in_transit · Kano office", "5803": "in_transit · Kano office"},
        "statusAfterConfirm1": {"5801": "available · Kano office", "5802": "in_transit · Kano office", "5803": "in_transit · Kano office"},
        "statusAfterConfirm2": {"5801": "available · Kano office", "5802": "available · Kano office", "5803": "available · Kano office"},
        "statusAfterReject": {"5804": "available · Kano office", "5805": "available · Lagos", "5806": "available · Lagos"},
        "notNowStatus": {"5804": "in_transit · Kano office", "5805": "in_transit · Kano office", "5806": "in_transit · Kano office"},
        "t1StatusAfter1": "pending", "t1Status": "approved", "t2Status": "rejected", "t3Status": "approved",
        "txnsAfter1": 1, "txnsAfter2": 2, "txnsT3": 1, "bAfterPhotoDeletes": 1, "notNowDeletes": 1,
        "intentCalls": 0,
    }
    for k, v in want.items():
        if D.get(k) != v:
            die(f"the run's {k} is {D.get(k)!r}, the pages say {v!r}")
    if [t["qty"] for t in D["transactions"][:2]] != [1, 2]:
        die(f"the two deliveries did not write Transactions rows of 1 and 2: {D['transactions'][:2]}")
    if D["t1Row"]["approver"] != "Office" or D["t2Row"]["approver"] != "Office + Abdul":
        die(f"ApprovalQueue column H is not what TESTS 11 and 14 say: {D['t1Row']} / {D['t2Row']}")
    if "⬜" not in "".join(sum(D["pickerAfterNotNow"]["buttons"], [])) or "✅ 5" in "".join(sum(D["pickerAfterNotNow"]["buttons"], [])):
        die("after ↩ Not now the picker did not open unticked")
    if any("Delivery" in K.visible(D["allTickedDetail"]["text"]) for _ in [0]):
        die("a load received in one go shows 📦 Delivery lines")
    if not any("Every bale is received" in K.visible(m["text"]) for m in D["allTickedAbdul"]):
        die("ticking every bale did not close the transfer once confirmed")
    if any("Received" in b or "tick" in b for r in B_FROZEN1 for b in r):
        die("while a receipt waits for the admins the receiver's card still offers a receipt button")
    if "dispatch" not in " ".join(m["method"] + m["text"] for m in D["aAfterApprove"]["receiver"]).lower():
        die("the receiver did not get the dispatch photo after the approval")


# Phrases of screens the capture does not drive (an ADMIN dispatcher's seal): each is
# checked against the transfer flow's source instead, Markdown stars removed.
FROM_SOURCE = {"dispatched — bales logged"}
SOURCE = (K.BOT / "src" / "flows" / "transferFlow.js").read_text(encoding="utf-8").replace("*", "")


def check_quotes(html_text):
    """Every <b>quote</b> in a test's WHAT YOU MUST SEE text is on a captured card or button."""
    # Words of the guide's own, not quotes of a card.
    allowed = {"no Confirm button yet", "disappears", "redrawn in place", "⬜ unticked", "2",
               "pending", "approved", "rejected", "available", "in_transit",
               # not driven by the capture (the 🛂 inbox row of a closed transfer): kept from the TRF-21 guide, unverified
               "❌ LAG▸KAN · 1/3B"}
    seen = " ".join(ALL_TEXTS)
    for block in re.findall(r'<div class="lab see">WHAT YOU MUST SEE</div><div class="txtblk">(.*?)</div>', html_text, re.S):
        for q in re.findall(r"<b>(.*?)</b>", block, re.S):
            q = html.unescape(re.sub(r"<[^>]+>", "", q)).strip()
            if not q or q in allowed:
                continue
            parts = [x.strip(" .,·") for x in q.split("…") if x.strip(" .,·")]
            for part in parts:
                if part in allowed or part in seen or any(part in lab for lab in ALL_LABELS):
                    continue
                if part in FROM_SOURCE and part in SOURCE:
                    continue
                die(f'a test quotes "{q}", and "{part}" is on no captured card')


check_capture()

# ── pages ────────────────────────────────────────────────────────────────
P = []

P.append(f"""
<section class="page cover">
  <div class="brand">AtFactoryPrice · Telegram ops bot · TRF-21</div>
  <h1>Receiving a transfer in parts</h1>
  <div class="sub">How some or all bales of one batch transfer are confirmed as they arrive — the method, and a live test for Abdul to run.</div>
  <div class="meta">Rebuilt for TRF-25 (a transfer for a customer) and the TRF-22 receipt gate, from a run of the bot's own code dated {TODAY} · Owner's words, 30-Sep-2026: <i>"whichever goods he receives by that time,
  they can be updated instantly … without making him wait for the remaining goods"</i> · Every card is the bot's own, word for word.</div>

  <div class="who">
    <div class="wbox">
      <div class="wt">👤 Who does what</div>
      <p><b>Requester</b> — anyone active raises the transfer (an ORDER: nothing is locked). Abdul may raise it himself.</p>
      <p><b>Dispatcher</b> — the person at the <b>sending</b> store. Ticks the bales loaded, sends the load photo.</p>
      <p><b>Owner (admin)</b> — approves a dispatch logged by a non-admin (an admin's own dispatch needs no approval), and confirms every receipt the receiver reports (<b>🛂 Confirm Receipt n</b>). An admin never confirms a receipt they reported.</p>
      <p><b>Receiver — Abdul</b> — the person at the <b>receiving</b> store. This test is his.</p>
    </div>
    <div class="wbox">
      <div class="wt">📍 The example on these pages</div>
      <p>Lagos → Kano office · design <b>9006</b> · shade <b>3</b> · bales <b>5801, 5802, 5803</b> · for the customer <b>Sample Buyer Ltd</b>, needed by <b>{DUE}</b> · Musa dispatches · Abdul receives · reference <b>{REF}</b>.</p>

      <p>Use any real route where <b>Abdul is at the receiving end</b>. Your bale numbers, dates and reference will differ; the <b>wording</b> of every card must not.</p>
      <p>Needs: Abdul's phone, the sending store's phone, the owner's phone, the Inventory and ApprovalQueue sheets open on a computer.</p>
    </div>
  </div>

  <div class="newlines"><b>👤 For customer … · 📅 Needed by …</b> A transfer raised for a customer carries these two lines under the route on every card (one short line on a notice): who the goods are for, and the day they must be at your store. They change nothing in how you receive, and nothing is held for that customer; when the last bale is confirmed the notice says <b>✅ on time</b> (or how late).</div>

  <div class="danger">
    <div class="dt">⛔ THREE RULES — READ BEFORE THE FIRST TAP</div>
    <div class="db"><b>1.</b> Tick only a bale that is physically in front of you. The bot never ticks for you; a bale you cannot see stays on the road.<br>
    <b>2.</b> Every delivery needs its own photo of the goods received, and an admin must confirm it. Nothing changes until the photo lands and the admin confirms — there is no skip.<br>
    <b>3.</b> <b>⚠️ Reject</b> sends the bales still on the road back to the sending store's records. Tap it only when goods are <b>not</b> being accepted — never to "close" a transfer.</div>
  </div>

  <div class="what">
    <div class="wt2">🧭 How it works in one minute</div>
    <p>A transfer leaves one store as <b>one load</b> (one dispatch, one photo). It may <b>arrive in several deliveries</b>. The receiver's card now has three doors:</p>
    <div class="cando">
      <div class="can"><b>✅ Received</b><br>Everything still on the road has arrived. One photo. Once an admin confirms it, the transfer closes.</div>
      <div class="can"><b>📦 Only some arrived — tick them</b><br>Tick the bales here now, one photo. They go live once an admin confirms that receipt; the rest stay in transit and the card waits for the next delivery.</div>
      <div class="cant"><b>⚠️ Reject</b><br>The goods are not accepted. Only the bales still on the road go back to the sending store; bales already received stay.</div>
    </div>
    <p style="margin-top:2mm">Each delivery is a numbered receipt (<b>Receipt 1, 2, …</b>) that an admin confirms. Each confirmed delivery writes <b>one Transactions row</b>. The transfer stays open (<b>pending</b>) until the last bale is confirmed.</p>
  </div>


</section>""")

P.append(f"""
<section class="page">
  <div class="ph">The method — what the receiver sees between deliveries</div>
  <table class="grid">
    <thead><tr><th>Where</th><th>Before any delivery</th><th>After 1 of 3 arrived and an admin confirmed it</th></tr></thead>
    <tbody>
      <tr><td class="k">The receiver's card</td><td>Confirm when the goods arrive and match…</td>
          <td>• Shade 3 ×3 (5801 ✅, 5802, 5803)<br>✅ 1 of 3 received · 🚚 2 still on the road (5802, 5803)<br>✅ Received confirms the remaining 2</td></tr>
      <tr><td class="k">The waiting line (card · 📋 list · details)</td><td>🚚 With Abdul to confirm arrival · left {TODAY} · today</td>
          <td>🚚 With Abdul to confirm the rest · 1 of 3 received · left {TODAY} · today <span class="small">(between the report and the confirm: 🛂 Receipt 1 with the admins to confirm · reported by Abdul)</span></td></tr>
      <tr><td class="k">The row (🛂 inbox · 📋 list · My Tasks button)</td><td>{REF} · 🟡 LAG▸KAN · 3B</td><td>{REF} · 🟡 LAG▸KAN · <b>1/3B</b> <span class="small">(received / logged)</span></td></tr>
      <tr><td class="k">My Tasks line</td><td>🚚 in transit — confirm receipt</td><td>🚚 1 of 3 received — confirm the rest as it arrives · 👤 by {DUE[:6]}</td></tr>
      <tr><td class="k">Admins</td><td>— (told at dispatch)</td><td>📥 Receipt 1 to confirm + the receipt photo; after the confirm, 🚚 {REF} partly received 📦 (1 of 3) · receipt 1 confirmed by …</td></tr>
      <tr><td class="k">The dispatcher</td><td>—</td><td>the receipt photo; after the confirm, ✅ {REF} — receipt 1 confirmed by … · 5801 now live at Kano office</td></tr>
      <tr><td class="k">ApprovalQueue sheet, column E</td><td>pending</td><td><b>pending</b> (still open) — becomes <b>approved</b> only when the last bale is confirmed</td></tr>
      <tr><td class="k">Inventory sheet, the bale's rows (H status · I warehouse)</td><td>in_transit · Kano office</td><td>5801: <b>available · Kano office</b> · 5802, 5803: in_transit · Kano office</td></tr>
      <tr><td class="k">Transactions sheet</td><td>—</td><td>one row, action transfer_stock, qty <b>1</b>; the next delivery adds its own row (qty 2)</td></tr>
      <tr><td class="k">BaleMovements sheet</td><td>dispatch lines</td><td>one <b>receive</b> line for 5801, MovedOn = the delivery day</td></tr>
    </tbody>
  </table>

  <div class="two">
    <div class="half">
      <div class="wt2">🧾 What the record keeps</div>
      <p class="p">Nothing new on any sheet. The transfer's own ApprovalQueue row remembers each receipt reported (numbered for life), the bales confirmed so far, which Inventory rows they were, and one entry per delivery (when, who, which bales, that delivery's photo). A load received in one go shows no 📦 Delivery lines.</p>
      <div class="wt2">🔁 The next delivery</div>
      <p class="p">While a receipt waits for the admins your card has no ✅ Received and no tick door: nothing to do until they decide, and you are told. Then open the same card (My Tasks → 🚚 Transfers waiting on you, or 📋 Transfers → tap the row). <b>✅ Received</b> now means "the remaining N". <b>📦 Only some arrived</b> lists only what is still on the road; a bale confirmed earlier is never offered twice. When only ONE bale is left, the tick door disappears — ✅ Received is the only way, which is correct.</p>
    </div>
    <div class="half">
      <div class="wt2">🛑 Things that are deliberately refused</div>
      <ul class="ul">
        <li>A photo cannot be skipped. ↩ Not now on the photo prompt stands the delivery down; nothing changes.</li>
        <li>An old copy of the picker (an earlier message) cannot tick into the current one — the bot says the card was replaced.</li>
        <li>Only the receiver (or an admin acting for them) can tap the card. Anyone else: "This action is for the assigned person only."</li>
        <li>A load that carries the <b>same bale number twice</b> (one number in two containers) shows no tick door — it is received in one go.</li>
        <li>Mark-as-done, re-raising the remainder as a new transfer, or editing the sheet by hand are NOT part of this method. If something looks wrong, stop and report.</li>
      </ul>
    </div>
  </div>
  <div class="foot">Specs: telegram-ops-bot/specs/TRF-21_PARTIAL_RECEIPT.md, TRF-22_RECEIPT_GATE.md, TRF-25_TRANSFER_FOR_A_CUSTOMER.md · Rules: docs/BUSINESS_RULES.md §8 (TRF-21 bullet), §2, §3, §5, §6c.</div>
</section>""")

# ── Part A — set the load up ─────────────────────────────────────────────
P.append(f"""
<section class="page tests">
  <div class="ph">Part A — put a three-bale load on the road (requester → dispatcher → owner)</div>
  <div class="small" style="margin-bottom:3mm">Skip to Part B if a real transfer of <b>at least three bales</b> is already in transit to Abdul's store. Otherwise, do these four once. Mark <b>PASS</b> or <b>FAIL</b> on every test as you go, write what you saw when it fails, and send a photo of the filled pages to the owner. Tests 1–4 set the load up; 5–12 are the receipt; 13–16 repeat it with a reject; 17–20 are quick checks.
  Cards shown are the requester's and dispatcher's; Abdul only watches until TEST 4.</div>

  {testblock(1, "Requester (anyone, e.g. the owner)", "Raise a transfer of 3 bales to Abdul's store",
    "Menu → 📦 Inventory → 🔁 Move Stock → 🚚 <b>Transfer Stock</b> → pick the sending store → the design → the shade → <b>3</b> → the receiving store → "
    "<b>Who is it for?</b>: the customer → the day it is needed. The bot picks the dispatcher and receiver from the Users sheet; on the confirm card tap <b>✅ Send</b>.",
    "The confirm card names the dispatcher and <b>Receiver: Abdul</b> and carries <b>👤 For customer Sample Buyer Ltd</b> and <b>📅 Needed by</b>. After Send, the requester's card reads <b>✅ Transfer … sent</b>, the dispatcher's phone receives "
    "<b>🚚 Transfer … — please dispatch</b> with <b>✅ Accept &amp; dispatch</b> / <b>❌ Decline</b>, and Abdul is told at once: <b>is coming to Kano office</b>.",
    card(C_CONFIRM, B_CONFIRM, who="Requester's screen") + card(C_DISP, B_DISP, who="Dispatcher's phone") + card(C_HEADSUP, B_HEADSUP, who="Abdul's phone, at Send"),
    note="If the receiver named is not Abdul, stop: fix Abdul's warehouse in the Users sheet (column I) and raise it again.")}

  {testblock(2, "Dispatcher (sending store)", "Accept, tick the three bales loaded, send the load photo",
    "Tap <b>✅ Accept &amp; dispatch</b>. Tick the three bale numbers that are physically loaded (the bot pre-ticks nothing) → <b>✅ Review</b> → "
    "check the list and the date → <b>🚚 Dispatch</b> → send a photo of the loaded bales.",
    "The picker counts <b>Selected: 3/3</b>; the review lists the three numbers; the photo prompt says <b>Nothing moves until it arrives</b>. "
    "After the photo: a non-admin dispatcher sees <b>🛂 … sent for admin approval</b> (nothing has moved yet); an admin dispatcher sees <b>🚚 … dispatched — bales logged</b> and Part A is done.",
    card(C_PICK, B_PICK, who="Dispatcher") + card(C_REVIEW, B_REVIEW, who="Dispatcher") + card(C_LOADPHOTO, B_LOADPHOTO, who="Dispatcher"),
    warn="Write the three bale numbers here — every later test refers to them: _______ · _______ · _______")}
""")

P.append(f"""
  {testblock(3, "Owner (admin)", "Approve the parked dispatch",
    "On the owner's phone open the card <b>🛂 Transfer … — awaiting your approval</b> (the dispatch photo arrives with it). Check the three numbers against the photo, then tap <b>✅ Approve dispatch</b>.",
    "The owner's card becomes <b>🚚 … — approved by you, dispatched</b>. The dispatcher gets <b>✅ … approved — the goods are now in transit to Kano office</b>. "
    "In the Inventory sheet the three bales now read status <b>in_transit</b>, warehouse <b>Kano office</b> (the receiving store).",
    card(C_PARKED, B_PARKED, who="Dispatcher, after the photo") + card(C_ADMIN, B_ADMIN, who="Owner's phone"),
    note="Only needed when the dispatcher is not an admin (TRF-18). If the owner dispatched in TEST 2, skip this.")}

  {testblock(4, "Abdul (receiver)", "The incoming card arrives — and it has a new door",
    "Do nothing yet. Look at the card that lands on your phone the moment the dispatch is approved, and at the dispatch photo that follows it.",
    "Exactly these buttons, in this order: <b>✅ Received</b> · <b>⚠️ Reject</b> on one row, then <b>📦 Only some arrived — tick them</b>, then <b>📦 3 bales — view all</b>, then <b>📄 Dispatch doc</b>. "
    "Under the route it carries <b>👤 For customer Sample Buyer Ltd</b> and <b>📅 Needed by</b>. The text lists the three numbers after <b>Shade 3 ×3</b> and ends <b>a photo/PDF of the received goods is required</b>.",
    card(C_RCARD, B_RCARD, who="Abdul's phone"),
    warn="If the <b>📦 Only some arrived</b> button is missing, the bot on the server is older than this guide — stop and tell the owner.")}
""")

# ── Part B — delivery 1 ──────────────────────────────────────────────────
P.append(f"""
  <div class="ph">Part B — the first delivery: ONE bale arrives, two are still on the truck</div>

  {testblock(5, "Abdul", "Open the arrival list",
    "Tap <b>📦 Only some arrived — tick them</b> on the incoming card.",
    "A NEW message appears under the card (the card itself keeps its buttons). It lists the three numbers under their design and shade, every chip is <b>⬜ unticked</b>, "
    "it reads <b>Ticked: 0/3</b>, and there is <b>no Confirm button yet</b> — only <b>↩ Not now</b>.",
    card(C_PICKER0, B_PICKER0, who="Abdul — the picker"),
    note="Unticked on purpose (business rule 2: the bot never selects physical stock). You tick what is in front of you.")}

  {testblock(6, "Abdul", "Tick the one bale that arrived, confirm",
    "Tap the chip of the bale physically in front of you (in the example, <b>5801</b>). Then tap <b>✅ Confirm 1 of 3 arrived</b>.",
    "After the tick the chip reads <b>✅ 5801</b>, the text <b>Ticked: 1/3</b>, and a <b>✅ Confirm 1 of 3 arrived</b> button appears. After Confirm the picker seals to "
    "<b>… 1 bale(s) ticked ✔ · receipt pending 📸</b> and a fresh prompt asks for a photo of <b>the 1 bale(s) received now (5801)</b>, saying <b>the other 2 stay on the road</b>.",
    card(C_PICKER1, B_PICKER1, who="Abdul — after one tick") + card(C_PICKSEAL, (), who="Abdul — the picker, sealed") + card(C_RPHOTO1, B_RPHOTO, who="Abdul — photo prompt"),
    warn="Check the Inventory sheet NOW: all three bales must still be <b>in_transit</b>. Nothing moves before the photo. "
         "The prompt says they go live when the photo arrives; in fact they wait for an admin to confirm (TEST 8).")}
""")

P.append(f"""
  {testblock(7, "Abdul", "Send the photo — receipt 1 is reported, nothing moves yet",
    "Take a photo of the bale that arrived and send it in the chat.",
    "Within seconds: (1) the photo prompt becomes <b>📦 … — receipt 1 reported</b> · <b>1 bale(s): 5801</b> · <b>With the admins to confirm — nothing moves until one of them taps ✅</b>; "
    "(2) the sealed picker message <b>disappears</b>; (3) your incoming card is <b>redrawn in place</b>: <b>5801 🛂</b> in the list, the line <b>Receipt 1 with the admins to confirm</b>, "
    "and only <b>📦 3 bales — view all</b>, <b>📄 Dispatch doc</b>, <b>📎 Receipt 1</b> — no ✅ Received while the admins decide.",
    card(C_REPORT1, B_REPORT1, who="Abdul — the prompt, sealed") + card(C_FROZEN1, B_FROZEN1, who="Abdul — the card, redrawn"),
    warn="Sheet check: all three bales still <b>in_transit</b>. The owner's and the dispatcher's phones get the photo captioned <b>receipt 1: 5801 (awaiting an admin)</b>.")}
""")

P.append(f"""
  {testblock(8, "Owner (admin) + everyone", "Confirm Receipt 1 — the one bale goes live, the transfer stays open",
    "On the owner's phone open <b>📥 Receipt 1 to confirm</b>. Tap <b>🛂 Confirm Receipt 1</b>, read the delivery, then <b>✅ Confirm receipt</b>.",
    "The drill-down lists <b>This delivery (1)</b>, <b>5801 · 9006 · Shade 3</b>, <b>flips to available at Kano office</b> and <b>After this: 1 of 3 received — 2 still on the road</b>. "
    "After the confirm: Abdul gets <b>receipt 1 confirmed by</b> the owner with his card redrawn (<b>5801 ✅</b>, <b>✅ 1 of 3 received · 🚚 2 still on the road (5802, 5803)</b>, all its buttons plus <b>📎 Receipt 1</b>); "
    "the dispatcher gets the same first lines; the other admins get <b>partly received 📦 (1 of 3) · receipt 1 confirmed by</b>.",
    card(C_TOCONFIRM1, B_TOCONFIRM1, who="Owner's phone") + card(C_DRILL1, B_DRILL1, who="Owner — 🛂 Confirm Receipt 1"),
    warn="Sheet check: 5801 → status <b>available</b>, warehouse <b>Kano office</b>. 5802 and 5803 → still <b>in_transit</b>. ApprovalQueue column E for this transfer → still <b>pending</b>. "
         "Transactions → one new row, qty <b>1</b>.",
    note="✖ Cancel Receipt 1 (instead of confirming) moves nothing and hands Abdul his card back with the reason. An admin who reported a receipt cannot confirm it.")}
""")

P.append(f"""
  {testblock(9, "Abdul", "The lists agree: 📋 Transfers and My Tasks",
    "Tap <b>📋 Transfers</b> on your card (or Menu → 📋 Transfers). Then open <b>My Tasks</b>.",
    "📋 Transfers: the row reads <b>… — 📦 1 of 3 received</b>, <b>waiting on Abdul</b> (with <b>👤 by</b> and the day it is needed), and its button ends <b>· 🟡 LAG▸KAN · 1/3B</b>. "
    "My Tasks → 🚚 Transfers waiting on you: <b>🚚 1 of 3 received — confirm the rest as it arrives</b>, button <b>📦 Receive · … · 1/3B</b>. Tapping either opens the same redrawn card as TEST 8.",
    card(C_LIST1, B_LIST1, who="📋 Transfers") + card(C_TASKS1, B_TASKS1, who="My Tasks (section)"),
    note="The owner's 🛂 Approvals → 🚚 Transfers chip shows the same <b>1/3B</b> row; 🔍 View details lists <b>📦 Delivery 1: 1 bale(s) · date · Abdul</b>.")}

  <div class="ph" style="margin-top:4mm">Part C — the second delivery: the remaining two bales arrive</div>

  {testblock(10, "Abdul", "✅ Received now means “the rest”",
    "Open the card (My Tasks or 📋 Transfers) and tap <b>✅ Received</b>.",
    "The card seals to <b>📦 … — receipt pending 📸</b> and the prompt asks for a photo of <b>the remaining 2 bale(s)</b>.",
    card(C_RSEAL2, (), who="Abdul — the card, sealed") + card(C_RPHOTO2, B_RPHOTO, who="Abdul — photo prompt"),
    note="Two bales left, so the tick door was still offered on the card; with ONE bale left it would not be (a single option is navigation, not selection). Both routes are fine here. "
         "The prompt says stock goes live when the photo arrives; it waits for an admin to confirm (TEST 11).")}
""")

P.append(f"""
  {testblock(11, "Abdul + owner", "Send the photo, the owner confirms Receipt 2 — the transfer closes “in 2 deliveries”",
    "Abdul: photograph the two bales and send it. Owner: open <b>📥 Receipt 2 to confirm</b> → <b>🛂 Confirm Receipt 2</b> → <b>✅ Confirm receipt</b>.",
    "Abdul: <b>📦 … — receipt 2 reported</b> · <b>2 bale(s): 5802, 5803 · 1 received earlier</b>. The owner's card lists <b>5801 ✅, 5802 🛂, 5803 🛂</b> and both receipts. "
    "After the confirm, Abdul and the dispatcher get <b>receipt 2 confirmed by</b> · <b>✅ on time</b> · <b>Every bale is received — the transfer is closed.</b> · <b>Nothing is held: the supply can be raised at Kano office now.</b>; "
    "the other admins get <b>received ✅ (all 3, in 2 deliveries)</b> + <b>✅ Received by Abdul</b>.",
    card(C_TOCONFIRM2, B_TOCONFIRM2, who="Owner's phone") + card(C_CLOSED2, B_CLOSED2, who="Abdul and the dispatcher, after the confirm"),
    warn="Sheet check: all three bales <b>available · Kano office</b>. ApprovalQueue column E → <b>approved</b>, G has the time, H names the admin who released the dispatch (not the one who confirmed the receipts). "
         "Transactions → a second row, qty <b>2</b> (two rows in total for this transfer). BaleMovements → a <b>receive</b> line per bale, dated each bale's own delivery day.")}

  {testblock(12, "Abdul + owner", "Closed everywhere; the record keeps both deliveries",
    "Abdul: open 📋 Transfers. Owner: on any card of this transfer tap <b>🔍 View details</b>.",
    "📋 Transfers: <b>None — everything is settled</b> (or the row is gone). View details: <b>received ✅</b>, <b>✅ Received by Abdul</b> and the date, <b>📅 Needed by</b> … <b>✅ on time</b>, and two lines "
    "<b>📦 Delivery 1: 1 bale(s) · … · Abdul</b> and <b>📦 Delivery 2: 2 bale(s) · … · Abdul</b>. <b>📎 Receipt 1</b> and <b>📎 Receipt 2</b> open each delivery's photo; 🛂 Approvals → ✅❌ Decided lists it as received.",
    card(C_LIST_EMPTY, B_LIST_EMPTY, who="📋 Transfers") + card(C_DETAIL2, B_DETAIL, who="Owner — View details"))}
""")

# ── Part D — reject after a partial delivery ────────────────────────────
P.append(f"""
  <div class="ph">Part D — a second transfer: one bale arrives, then the rest is refused</div>
  <div class="small" style="margin-bottom:3mm">Repeat Part A for a NEW three-bale load (in the example: <b>{REF2}</b>, bales 5804, 5805, 5806) and TESTS 5–8 for one bale (5804). Then:</div>

  {testblock(13, "Abdul", "⚠️ Reject — the card tells you exactly what will move",
    "On the redrawn card (one bale ✅, two on the road) tap <b>⚠️ Reject</b>. Read the confirm screen. Do NOT tap Yes yet.",
    "<b>The records will return 2 bale(s) to Lagos</b> … <b>The 1 bale(s) already received stay at Kano office.</b> Two buttons: <b>⚠️ Yes — reject the transfer</b> and <b>↩ Back</b>. "
    "Tap <b>↩ Back</b> once: the card returns unchanged, with all its buttons.",
    card(C_REJQ, B_REJQ, who="Abdul"),
    warn="Reject is for goods that are NOT being accepted at your store. In this test the two bales are a stand-in for goods that never came.")}

  {testblock(14, "Abdul", "Confirm the reject",
    "Tap <b>⚠️ Reject</b> again, then <b>⚠️ Yes — reject the transfer</b>.",
    "<b>❌ … rejected — 2 bale(s) reverted to Lagos. 1 bale(s) received earlier stay at Kano office.</b> The list still shows <b>5804 ✅</b>. "
    "Owner: <b>🚚 … rejected ❌</b> with <b>❌ Closed by</b> … <b>2 bale(s) back at Lagos · 1 kept at Kano office</b> and the date.",
    card(C_REJDONE, B_REJDONE, who="Abdul") + card(C_ADMIN_REJ, B_ADMIN_REJ, who="Owner's phone"),
    warn="Sheet check: 5804 stays <b>available · Kano office</b>; 5805 and 5806 → <b>available · Lagos</b>. ApprovalQueue column E → <b>rejected</b>, H names the admin who released the dispatch and Abdul (<b>Office + Abdul</b> in the example).")}
""")

P.append(f"""
  {testblock(15, "Owner", "The closed record says what stayed and what went home",
    "Tap <b>🔍 View details</b> on the rejected card. Then open 🛂 Approvals → 🚚 Transfers (or ✅❌ Decided).",
    "<b>closed ❌</b> · <b>❌ Closed by</b> … <b>2 bale(s) back at Lagos · 1 kept at Kano office</b> · the line <b>✅ 1 received at Kano office · ↩ 2 returned to Lagos (5805, 5806)</b> · <b>📦 Delivery 1</b>. "
    "Nowhere does it say “still on the road”. The row in the inbox reads <b>… · ❌ LAG▸KAN · 1/3B</b> — the split survives the close.",
    card(C_DETAIL_REJ, B_DETAIL_REJ, who="Owner — View details"))}

  {testblock(16, "Abdul", "Nothing is left waiting on you",
    "Open 📋 Transfers and My Tasks.",
    "📋 Transfers: <b>None — everything is settled</b> (or that row is gone). My Tasks: no 🚚 Transfers waiting on you entry for it. No reminder card for it arrives later.",
    card(C_LIST_EMPTY, B_LIST_EMPTY, who="📋 Transfers"))}

  <div class="ph" style="margin-top:4mm">Part E — quick guard checks (any live load, 2 minutes)</div>

  {testblock(17, "Abdul", "↩ Not now on the picker drops the ticks and nothing moves",
    "Open <b>📦 Only some arrived</b>, tick one bale, then tap <b>↩ Not now</b>.",
    "The picker message disappears; the card is redrawn where it stands with all its buttons; the sheet is unchanged. Open the picker again: every chip is <b>⬜</b> again (the tick was not kept).",
    "", note="Also try ↩ Not now on the photo prompt after a Confirm: nothing is received.")}
""")

P.append(f"""
  {testblock(18, "Abdul", "An old picker copy cannot tick into the live one",
    "Open the picker from the card. Without closing it, open the SAME transfer from 📋 Transfers and tap <b>📦 Only some arrived</b> again (a second picker appears). "
    "Now tap a chip on the FIRST (older) picker.",
    "The bot answers <b>🚚 That card belongs to an earlier step — it was replaced. Use the current … card.</b> and the older chip does nothing. "
    "Ticks on the newer picker count; ↩ Not now on the older one leaves the newer one's ticks alone.",
    card(C_STALE, B_STALE, who="Abdul"))}

  {testblock(19, "Anyone who is NOT Abdul and not an admin", "The card is Abdul's alone",
    "From another employee's phone (not the dispatcher's, not the requester's), open 📋 Transfers and tap the transfer's row.",
    "A pop-up: <b>This card is for the assigned person only.</b> The card does not open, so none of its buttons can be tapped; nothing changes. "
    "(The owner, as admin, CAN open it and act in Abdul's seat — the card then says <b>👤 You are acting for Abdul — this is their card</b>.)",
    card(C_STRANGER, (), who="Other phone — pop-up"),
    note="A button on an old copy of the card answers <b>This action is for the assigned person only.</b>")}

  {testblock(20, "Abdul (optional)", "Ticking EVERY bale is the ordinary receipt",
    "On a fresh load, open <b>📦 Only some arrived</b>, tick ALL the bales, Confirm, send the photo.",
    "The report goes to the admins like any other (<b>receipt 1 reported</b>). Once an admin confirms it Abdul reads <b>Every bale is received — the transfer is closed.</b> with no “in N deliveries”; "
    "View details shows no 📦 Delivery lines; Transactions has ONE row for the whole load.",
    "")}
</section>""")

# ── report page ──────────────────────────────────────────────────────────
ROWS = [
 ("1", "Raise a 3-bale transfer to Abdul's store"), ("2", "Dispatcher ticks 3 bales, load photo"),
 ("3", "Owner approves the parked dispatch"), ("4", "Incoming card has the 📦 Only some arrived door"),
 ("5", "Picker opens as a new message, all ⬜, no Confirm"), ("6", "One tick → Confirm → photo prompt; sheet unchanged"),
 ("7", "Photo → receipt 1 reported, nothing moves, card waits"), ("8", "Owner confirms receipt 1 → 1 live, 2 in transit, all told"),
 ("9", "📋 Transfers and My Tasks read 1/3B"), ("10", "✅ Received asks for the remaining 2"),
 ("11", "Photo + owner confirms → closed in 2 deliveries; 2 txn rows"), ("12", "Record keeps Delivery 1 and Delivery 2"),
 ("13", "Reject confirm: 2 back / 1 stays; Back returns card"), ("14", "Reject: 2 bales back at Lagos, 1 stays; row rejected"),
 ("15", "Closed record: 1 received · 2 returned; row ❌ 1/3B"), ("16", "Nothing waiting on Abdul"),
 ("17", "Not now drops ticks, moves nothing"), ("18", "Old picker copy is refused"), ("19", "Other phone is refused"),
 ("20", "All ticked = one receipt, closed once confirmed (optional)"),
]
trs = "".join(f'<tr><td class="n">{n}</td><td>{html.escape(t)}</td><td class="v">☐ PASS &nbsp; ☐ FAIL</td><td></td></tr>' for n, t in ROWS)
P.append(f"""
<section class="page">
  <div class="ph">Report — fill in and send to the owner</div>
  <table class="rep">
    <thead><tr><th>#</th><th>Test</th><th>Result</th><th>Notes (what you saw instead)</th></tr></thead>
    <tbody>{trs}</tbody>
  </table>
  <div class="sign">
    <div class="sbox">Bale numbers used — load 1: __________ · __________ · __________ &nbsp;&nbsp; load 2: __________ · __________ · __________</div>
    <div class="sbox">References (as printed on the cards, e.g. {REF}): load 1 __________ &nbsp; load 2 __________ &nbsp;&nbsp; Date: ____________</div>
    <div class="sbox">Receiver (Abdul) signature: ______________________ &nbsp;&nbsp; Dispatcher: ______________________ &nbsp;&nbsp; Owner: ______________________</div>
  </div>

  <div class="known">
    <div class="kt">Known and expected — do NOT report these as faults</div>
    <ul>
      <li><b>The tick list starts empty.</b> The owner's first idea was "all ticked, untick the missing"; business rule 2 forbids pre-ticked chips, so you tick what arrived. The owner can change this rule.</li>
      <li><b>With one bale left there is no tick door</b> — ✅ Received is the only button, and it receives that one bale.</li>
      <li><b>A transfer with the same bale number twice</b> shows no tick door and says so on the card; it is received in one go.</li>
      <li><b>The reminder keeps coming</b> for a partly received transfer until the last bale is confirmed or it is rejected. That is intended.</li>
      <li><b>The Transactions date</b> on each delivery's row is the day the load LEFT the store (the dispatch date); the delivery day is on the BaleMovements line and in View details.</li>
      <li><b>Dispatch is still one load.</b> A dispatcher cannot send a transfer in parts — only the receipt is split.</li>
    </ul>
  </div>
  <div class="foot">Questions during the test: stop and ask the owner. Do not repeat a failed test, do not use Mark-as-done, and never fix the sheet by hand to make a test pass.</div>
</section>""")

CSS = """
@page { size: A4; margin: 9mm 9mm; }
* { box-sizing: border-box; }
body { margin:0; font-family:"DejaVu Sans","Segoe UI",Arial,sans-serif; color:#16202a; font-size:10.4pt; line-height:1.4; }
.page { page-break-after: always; }
.page:last-child { page-break-after: auto; }
h1 { font-size:26pt; margin:1mm 0 1mm; letter-spacing:-.5px; }
.brand { font-size:8.2pt; letter-spacing:2.4px; text-transform:uppercase; color:#7d8b99; font-weight:700; }
.sub { font-size:12.2pt; color:#3d4b59; }
.meta { font-size:9pt; color:#4a5866; padding:1.6mm 0; border-top:1px solid #e2e8ee; border-bottom:1px solid #e2e8ee; margin:2.4mm 0 3.6mm; }
.ph { font-size:12.4pt; font-weight:700; color:#0e2a47; border-bottom:2.4px solid #0e2a47; padding-bottom:1.2mm; margin-bottom:3.2mm; page-break-after:avoid; }
.ph + .small { page-break-after:avoid; }
.small { font-size:8.8pt; color:#5d6b79; }

.who { display:flex; gap:5mm; margin-bottom:3.4mm; }
.wbox { flex:1; border:1px solid #dde4ea; border-radius:3mm; padding:3mm 3.6mm; background:#fbfcfd; }
.wt, .wt2 { font-weight:700; color:#0e2a47; margin-bottom:1.6mm; }
.wbox p { margin:0 0 1.2mm; font-size:9pt; }

.newlines { border:1px solid #b9d3ea; background:#eef6ff; border-radius:3mm; padding:2.4mm 3.6mm; margin-bottom:3.4mm; font-size:9.4pt; }
.danger { border:2.4px solid #a3232a; background:#fff6f6; border-radius:3mm; padding:3.2mm 4mm; margin-bottom:3.4mm; }
.dt { font-weight:800; color:#8c1f24; letter-spacing:.6px; margin-bottom:1.4mm; }
.db { font-size:9.2pt; color:#40282a; }

.what { border:1px solid #dde4ea; border-radius:3mm; padding:3mm 3.6mm; background:#f4f7fa; margin-bottom:3.4mm; }
.what p { margin:0 0 1.6mm; font-size:9.2pt; }
.cando { display:flex; gap:3.4mm; }
.can, .cant { flex:1; border-radius:2mm; padding:2mm 2.6mm; font-size:8.8pt; }
.can { background:#e5f4ec; border:1px solid #8ecfae; }
.cant { background:#fdeeee; border:1px solid #e2a3a6; }
.report { border:1px dashed #93a3b2; border-radius:2.4mm; padding:2.8mm 3.4mm; font-size:9.6pt; background:#fff; }

.grid { width:100%; border-collapse:collapse; font-size:8.6pt; margin-bottom:3.4mm; }
.grid th { background:#0e2a47; color:#fff; text-align:left; padding:1.8mm 2.4mm; font-size:8.6pt; }
.grid td { border-bottom:1px solid #dde4ea; padding:1.4mm 2.2mm; vertical-align:top; }
.grid td.k { width:42mm; font-weight:700; color:#0e2a47; }
.two { display:flex; gap:5mm; }
.half { flex:1; border:1px solid #dde4ea; border-radius:3mm; padding:3mm 3.6mm; background:#fbfcfd; }
.p { margin:0 0 2mm; font-size:9pt; }
.ul { margin:0; padding-left:5mm; font-size:8.8pt; } .ul li { margin-bottom:1mm; }

/* test blocks */
.test { border:1px solid #dde4ea; border-radius:3mm; margin-bottom:2.2mm; page-break-inside:avoid; overflow:hidden; }
.thead { background:#0e2a47; color:#fff; padding:2mm 3mm; display:flex; align-items:center; gap:3mm; }
.tnum { font-weight:800; font-size:9.4pt; letter-spacing:1px; background:#1d6fa5; padding:.8mm 2.4mm; border-radius:1.4mm; white-space:nowrap; }
.twho { font-size:8.6pt; background:#ffffff22; padding:.8mm 2.2mm; border-radius:1.4mm; white-space:nowrap; }
.ttitle { font-weight:700; font-size:10.6pt; }
.tbody { display:flex; gap:3.4mm; padding:2mm 3mm; }
.tbody.col { display:block; }
.cols { display:flex; gap:4mm; } .cols .c { flex:1; } .cols .see2 .lab.see { margin-top:0; }
.cardrow { display:flex; gap:2mm; margin-top:2mm; align-items:flex-start; } .cardrow .tg { flex:1; margin-bottom:0; }
.tleft { flex:1.15; } .tright { flex:1; }
.lab { font-size:8pt; font-weight:800; letter-spacing:1.2px; margin-bottom:1mm; }
.lab.do { color:#1d6fa5; } .lab.see { color:#1c6b45; margin-top:1.8mm; }
.txtblk { font-size:8.7pt; }
.tnote { margin-top:1.4mm; font-size:8.3pt; background:#eef6ff; border-left:3px solid #1d6fa5; padding:1.6mm 2.4mm; }
.twarn { margin-top:1.4mm; font-size:8.3pt; background:#fff4f4; border-left:3px solid #a3232a; padding:1.6mm 2.4mm; }
.verdict { margin-top:1.4mm; padding-top:1mm; border-top:1px dashed #cfdae4; font-size:9.4pt; }
.box { font-weight:800; margin-right:5mm; }
.box.pass { color:#1c6b45; } .box.fail { color:#8c1f24; }
.notes { color:#7d8b99; font-size:8.6pt; }

/* telegram */
.tg { background:#0e1621; border-radius:2.4mm; padding:1.8mm; margin-bottom:1.8mm; }
.tgwho { color:#8fa3b5; font-size:6.8pt; letter-spacing:.6px; text-transform:uppercase; margin:0 0 1mm .4mm; }
.bubble { background:#182533; border-radius:2mm; padding:1.6mm 2mm .8mm; }
.txt { color:#e9eef3; font-size:6.7pt; line-height:1.26; word-wrap:break-word; white-space:pre-wrap; }
.txt b { color:#fff; } .dim, .txt i { color:#8fa3b5; font-style:italic; }
.txt code { background:#0e1621; border-radius:1mm; padding:0 .8mm; font-family:"DejaVu Sans Mono",monospace; font-size:7.4pt; color:#a9c7e4; }
.time { text-align:right; color:#6d8298; font-size:6.6pt; margin-top:.6mm; }
.krow { display:flex; gap:.8mm; margin-top:.7mm; }
.kbtn { flex:1; background:#22303f; color:#e9eef3; text-align:center; font-size:6.3pt; padding:.6mm .5mm; border-radius:1.2mm; }
.pic { height:18mm; border-radius:1.6mm; margin-bottom:1.4mm; overflow:hidden; }
.mocklabel { height:100%; background:linear-gradient(160deg,#8a9a6a,#6d7b52); position:relative; display:flex; align-items:center; justify-content:center; }
.mocklabel .lbl { color:#1a2a3b; font-weight:800; font-size:6.6pt; line-height:1.5; background:rgba(255,255,255,.55); padding:1.2mm 2.2mm; border-radius:1mm; }
.mocklabel span { position:absolute; bottom:0; left:0; right:0; background:rgba(8,14,22,.8); color:#c9d6e2; font-size:6.8pt; text-align:center; padding:.6mm 0; }

/* report */
.rep { width:100%; border-collapse:collapse; font-size:9pt; }
.rep th { background:#0e2a47; color:#fff; text-align:left; padding:1.8mm 2.4mm; font-size:8.6pt; }
.rep td { border-bottom:1px solid #dde4ea; padding:.8mm 2.2mm; }
.rep .n { width:8mm; font-weight:700; color:#1d6fa5; }
.rep .v { width:30mm; font-weight:700; white-space:nowrap; }
.rep td:last-child { width:56mm; }
.sign { margin-top:3.4mm; }
.sbox { border:1px solid #dde4ea; border-radius:2mm; padding:2.2mm 3.4mm; margin-bottom:1.8mm; font-size:9.2pt; background:#fbfcfd; }
.known { margin-top:3.4mm; border:1px solid #dde4ea; border-radius:3mm; padding:3mm 3.6mm; background:#f4f7fa; }
.kt { font-weight:700; color:#0e2a47; margin-bottom:1.6mm; }
.known ul { margin:0; padding-left:5mm; font-size:8.6pt; } .known li { margin-bottom:.9mm; }
.foot { margin-top:3.4mm; font-size:8.4pt; color:#7d8b99; border-top:1px solid #e2e8ee; padding-top:1.6mm; }
"""

HTML_TEXT = f"<!doctype html><html><head><meta charset='utf-8'><title>TRF-21 — Receiving a transfer in parts</title><style>{CSS}</style></head><body>{''.join(P)}</body></html>"
check_quotes(HTML_TEXT)
OUT_DIR.mkdir(parents=True, exist_ok=True)
OUT.write_text(HTML_TEXT, encoding="utf-8")
print("wrote", OUT)
if not ARGS.no_pdf:
    _pdf = OUT_DIR / f"{NAME}.pdf"
    K.print_pdf(OUT, _pdf)
    print(f"wrote {_pdf} ({K.check_pdf(_pdf, MAX_PAGES)} pages)")
