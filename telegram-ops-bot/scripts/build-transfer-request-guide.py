#!/usr/bin/env python3
"""TRF — the office guide "Sending bales to another store"
(docs/TRF_TRANSFER_REQUEST_GUIDE.html + .pdf, A4, at most 5 pages).

Rebuild (from telegram-ops-bot/, after any wording change in the transfer flow):
    python3 scripts/build-transfer-request-guide.py

How it works
  1. It runs `node scripts/trf-guide-capture/capture.js request` once. The run
     drives the bot's real code offline (fake Telegram, fake Sheets, a fixed
     clock: Monday 14-Dec-2026, made-up stock, people and customers) through
     the guide's worked example and prints every card the bot drew, as JSON.
  2. EVERY card on the pages is drawn from that JSON (text as sent, legacy
     Telegram Markdown read the way Telegram reads it, the buttons row by row).
     No card text is kept in this file.
  3. Every button the page's own sentences name (btn) and every phrase they
     quote from a card (say) must be on a captured card, or the build stops.
  4. Checks that stop the build: see check_capture() — among them, the typed
     line loads 869, 843 and 874 from Lagos and is raised for Sample Buyer Ltd
     on the day 3 days ahead; the quantity screen offers every number up to
     11 and All 12; a store outside the person's area shows no customer; the
     📋 list never prints the customer's name; the late notice goes to the
     person who raised it and to the admins; the AI was never asked.
  5. Chromium prints the PDF; pdfinfo / pdftotext check it has at most 5
     pages and no empty page.

Worked example: Amina (Kano office) asks for 3 bales of 9006 · Shade 3 from
Lagos, numbers 869, 843 and 874, for the customer Sample Buyer Ltd, needed in
3 days. Abdul sends from Lagos, Musa receives at Kano office. Every name of a
person or customer is made up.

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

NAME = "TRF_TRANSFER_REQUEST_GUIDE"
MAX_PAGES = 5
die = K.die


def check_capture(d):
    c = d["cards"]
    if d["intentCalls"]:
        die("the AI text parser was reached")
    if d["t1"]["lines"] != [{"design": "9006", "shade": "3", "qty": 3, "bales": ["869", "843", "874"]}]:
        die(f"the typed line did not load 869, 843 and 874 of 9006 · Shade 3: {d['t1']['lines']}")
    if d["t1"]["expectedOn"] != "2026-12-17" or d["due"] != "17-Dec-2026":
        die(f"the typed transfer is not needed on 17-Dec-2026: {d['t1']['expectedOn']}")
    if "Dispatcher: *Abdul*" not in c["confirmA"]["text"] or "Receiver: *Musa*" not in c["confirmA"]["text"]:
        die("the confirm card does not name Abdul and Musa")
    if [r for r in c["w3Qty"]["buttons"]][:3] != [["1", "2", "3", "4", "5"], ["6", "7", "8", "9", "10"], ["11"]]:
        die(f"the quantity screen no longer offers every number: {c['w3Qty']['buttons']}")
    if any("👤" in b and "Customer" not in b for row in c["whoForOutside"]["buttons"] for b in row):
        die("a store outside the person's area showed a customer")
    if d["listHasName"] or "Sample Buyer" in c["list"]["text"]:
        die("the 📋 list printed the customer's name")
    if "Needed by" in c["confirmStock"]["text"]:
        die("store stock asked for a date")
    if sorted(d["lateTo"]) != sorted(["amina", "777", "888"]):
        die(f"the late notice did not go to the person who raised it and the admins only: {d['lateTo']}")
    if d["t1After"] != "2026-12-21":
        die("the date change was not saved")
    if "Who is it for?" not in c["whoFor"]["text"] or "Expected supply date" not in c["date"]["text"]:
        die("the typed line did not pass through 'Who is it for?' and the date")
    if "Destination: *Kano office*" not in c["typedMove"]["text"]:
        die("the shorter typed line no longer finds Kano office")
    if not any(m["text"].startswith("📅 *Expected supply date*") for m in d["doorAfterSubmit"]):
        die("after the new customer's Submit the transfer did not come back at the date")


def build(d):
    C = K.Cards(d)
    c = C.get
    btn, say, card = C.btn, C.say, K.card
    ref = d["t1"]["ref"]
    due, due_week = d["due"], d["dueWeek"]

    def step(n, title, lead, right, tip=None, warn=None, wide=False):
        """Text on the left, the cards on the right (two a row when `wide`)."""
        t = [f'<div class="step{" wide" if wide else ""}"><div class="sleft">',
             f'<div class="snum">{n}</div><div class="stitle">{title}</div>',
             f'<div class="slead">{lead}</div>']
        if tip:
            t.append(f'<div class="tip">{tip}</div>')
        if warn:
            t.append(f'<div class="warn">{warn}</div>')
        t.append('</div><div class="sright">' + right + "</div></div>")
        return "".join(t)

    def path(*bits):
        return '<div class="path">' + ' <span class="arr">›</span> '.join(f"<span>{html.escape(b)}</span>" for b in bits) + "</div>"

    P = []
    # ── page 1: cover ───────────────────────────────────────────────────
    P.append(f"""
<div class="page">
<div class="brand">AtFactoryPrice · Black Panther bot · office guide</div>
<h1>🚚 Sending bales to another store</h1>
<div class="sub">How to ask the bot to send bales from one store to another: which bales, for which customer, and by when.</div>
<div class="for">For office staff: anyone with the 🚚 Transfer Stock tile can raise one. Example used throughout: Amina at Kano office asks for 3 bales of 9006 · Shade 3 from Lagos, numbers 869, 843 and 874, for the customer Sample Buyer Ltd, needed in 3 days. Abdul sends from Lagos, Musa receives at Kano office. Every card in this guide is the bot's own, drawn by its code.</div>

<div class="golden">
  <div class="gtitle">THE ONE RULE</div>
  <div class="gbody">You type the bale numbers. The bot never chooses bales for you.</div>
  <div class="gwhy">Your numbers are shown to Abdul as {say("📌 Ordered")} when he packs the load. If one of your bales is gone, the card tells you, and a person decides what replaces it.</div>
</div>

<div class="two">
  <div class="box"><div class="btitle">Two ways to do it</div>
    <p><b>A · Type one line</b>: <code>{html.escape(d["typedLine"])}</code>. Fastest when you have the numbers. The bot reads this line itself.</p>
    <p><b>B · Tap through</b>: 📦 Inventory › 🔁 Move Stock › 🚚 Transfer Stock, then store, design, shade, how many, where to. Several designs and shades fit in one request.</p>
    <p>Both ways then ask <b>Who is it for?</b> and, for a customer, <b>by when</b>.</p>
  </div>
  <div class="box"><div class="btitle">Before you start</div>
    <ul>
      <li>Have the bale numbers ready (way A).</li>
      <li>All bales of one request must be in the same store. Two stores = two requests.</li>
      <li>Know who the goods are for: a customer of the receiving store, or stock for the store.</li>
      <li>Store names as the bot spells them: Lagos, IDUMOTA, Kano office.</li>
    </ul>
  </div>
</div>

<div class="map"><div class="mtitle">What happens after you send</div>
  <div class="mrow">
    <div class="mstep"><b>🔴</b>Sent<br>by you</div><div class="marr">→</div>
    <div class="mstep"><b>🚚</b>Packed<br>Abdul ticks bales + photo</div><div class="marr">→</div>
    <div class="mstep"><b>🛂</b>Admin<br>checks it</div><div class="marr">→</div>
    <div class="mstep"><b>🟡</b>On the road</div><div class="marr">→</div>
    <div class="mstep"><b>📦</b>Arrived<br>Musa reports + photo</div><div class="marr">→</div>
    <div class="mstep last"><b>🟢</b>Done<br>admin confirms</div>
  </div>
</div>

<div class="step" style="margin-top:5mm">
  <div class="sleft"><div class="btitle" style="font-size:12.5pt">Where is it? Any time</div>
    <div class="slead">📦 Inventory › 🔁 Move Stock › 📋 Transfers lists every open transfer: who it is waiting on and for how long. When it is for a customer the line ends {say("👤 by 17-Dec")}: the day it is needed. The customer's name is never on this list.</div>
    <div class="slead">The request number is the date · number of the day, here <b>{html.escape(ref)}</b>. Use it when you ask about a transfer.</div>
  </div>
  <div class="sright">{card(c("list"))}</div>
</div>
</div>
""")

    # ── page 2: way A ───────────────────────────────────────────────────
    P.append(f"""
<div class="page">
<div class="ph">Way A · type the bale numbers</div>
<p class="lead">One message: the word <b>Transfer</b>, the bale numbers, then <b>to</b> and the store.</p>
{step(1, "Type the line, check the card",
      "<b>Transfer</b> (or <b>Move</b>) must be the first word. Separate the numbers with commas or spaces. Do not type the store the bales are in: the bot knows. "
      "The card shows what it found, by design and shade. A bale it could not find is listed with the reason: sold, on the road, in another store, or not on record. "
      f"Tap {btn('➡ Continue')}.",
      K.typed(d["typedLine"]) + card(c("typedReview")), wide=True,
      tip=f"Also fine: <code>{html.escape(d['typedMove'])}</code>. With no store at the end the button says {btn('➡ Pick destination')} and the bot asks where to.")}
{step(2, "Who is it for? By when?",
      f"When the receiving store has more than one person, first tap who receives ({btn('👤 Musa')}); Lagos has only Abdul, so he is filled in. "
      f"Then <b>Who is it for?</b>: tap the customer ({btn('👤 Sample Buyer Ltd')}). The list is the receiving store's customers; 🆕 means they have not bought yet. The other answers are on page 4. "
      f"Then the day the customer expects the goods at Kano office: {btn('📅 In 3 days (Thu 17-Dec-2026)')}, another day, or {btn('🗓 Pick from calendar')}.",
      card(c("whoFor")) + card(c("date"), who="After tapping the customer"), wide=True)}
{step(3, "Send",
      f"The card now says for whom and by when. Tap {btn('✅ Send')}.",
      card(c("confirmA")),
      warn="Nothing moves yet. The bales stay in the store until Abdul packs the load.")}
</div>
""")

    # ── page 3: way B ───────────────────────────────────────────────────
    P.append(f"""
<div class="page">
<div class="ph">Way B · tap through</div>
<p class="lead">Use it when you know the design and shade but not the bale numbers. Abdul picks the bales when he packs.</p>
{path("🏠 Menu", "📦 Inventory", "🔁 Move Stock", "🚚 Transfer Stock")}
{step(1, "Store, design, shade, how many",
      "Which store are the bales in? Then the design, then the shade: the number in brackets is how many bales are there. "
      f"Then how many: every number up to 20 that is below the stock is a button (above 20: 25, 30, 40, 50 …), and {btn('All 12')} takes all of them.",
      card(c("w1Stores")) + card(c("w2Designs")) + card(c("w2Shades")) + card(c("w3Qty")), wide=True)}
{step(2, "The goods so far, and where to",
      f"The card lists your request. {btn('➕ Add more goods')} shows the other shades of the same design ({btn('🎨 Another design')} for another one); "
      f"the number beside a shade is what is still free. Add as many lines as you need. {btn('🗑 Remove a line')} takes one out; ⬅ Back undoes the last thing you added. "
      f"Then tap the store that receives them. The same screens as way A follow: who receives, <b>Who is it for?</b>, the date, then {btn('✅ Send')}.",
      card(c("w5MoreShades")) + card(c("w6Goods2")), wide=True,
      tip="Way A is better when you have the numbers: Abdul then sees exactly which bales you want.")}
</div>
""")

    # ── page 4: who is it for ───────────────────────────────────────────
    P.append(f"""
<div class="page">
<div class="ph">Who is it for? · every answer</div>
<div class="ans"><b>👤 A customer</b> · tap the name. {btn('🌐 All customers')} lists the customers of every store in your own area. The date is asked next. The customer cannot be changed after Send.</div>
{step("🏬", "Stock for the store",
      f"Tap {btn('🏬 Store stock, no customer')}. No date is asked; {btn('📅 Add needed-by date')} adds one if you want it.",
      card(c("confirmStock")))}
{step("🌍", "The receiving store is not in your area",
      "You only see the customers of the stores in your own area. For another store the screen shows no names and says who names the customer: "
      f"choose {btn('📨 Name later')} or store stock.",
      card(c("whoForOutside")))}
{step("❔", "The customer is not on the list",
      f"Tap {btn('❔ Not listed')}. {btn('📨 Name later')} sends the transfer now; the customer is named on it afterwards (page 5). "
      f"{btn('➕ New customer')} adds them now: their name, then a phone number or a photo of their business card (at least one of the two), then {btn('✅ Submit for Approval')}. "
      "The transfer comes straight back at the date and goes out marked as waiting. An admin approves the customer as usual, and everyone on the transfer is told. "
      f"{btn('⬅️ Back to transfer')} on the customer's screens returns to Who is it for? with nothing lost.",
      card(c("notListed")) + card(c("confirmNew"), who="After ✅ Submit for Approval and the day"), wide=True)}
</div>
""")

    # ── page 5: after you send ──────────────────────────────────────────
    P.append(f"""
<div class="page">
<div class="ph">After you send</div>
{step(1, "Your receipt, and the date",
      f"Your confirm card becomes this receipt, with the request number <b>{html.escape(ref)}</b>. "
      f"{btn('🔍 View details')} opens the transfer at any time, also from 📋 Transfers. "
      f"There, {btn('📅 Change needed-by date')} moves the day: you can move it until the day has passed, after that only an admin can. Everyone on the transfer gets one line.",
      card(c("receiptA"), who="Your receipt") + card(c("changedLine"), who="The others, after you move the date"), wide=True)}
{step(2, "Name the customer later; Abdul's card",
      f"A transfer sent with Name later carries {btn('👤 Name the customer')}. Pick the name and tap {btn('✅ Yes, name')}: "
      f"{say('It cannot be changed afterwards.')} You may name it when the receiving store is in your area; so may its receiver and any admin. "
      "Abdul's card carries the same two lines under the route. When the transfer is for a customer, Musa is told at once that the goods are coming.",
      card(c("nameAsk"), who="Naming the customer") + card(c("dispatcherCard"), who="Abdul's phone"), wide=True)}
<div class="box"><div class="btitle">Quick answers</div>
  <div class="qa">
  <div class="qleft"><ul>
    <li><b>A bale is missing from the card</b>: read the reason next to it. Fix the number, or raise a second request for the other store.</li>
    <li><b>Abdul packed different bales</b>: allowed. What he packs is what moves.</li>
    <li><b>I want to cancel</b>, or the customer is wrong: there is no cancel button after Send. Ask Abdul to tap {btn('❌ Decline')} before he dispatches, then raise it again.</li>
    <li><b>{say("This load is already open")}</b>: the same goods are already ordered. The card says for whom and by when, and whom to ask. If the two orders are for two different customers on the list, you may tap {btn('⧉ Send as a second order')}; the admins are told.</li>
    <li><b>The goods are late</b>: if they are not at the store by the end of the day, one notice goes to you and the admins in the first hour after midnight.</li>
    <li><b>The bot answers {say("I work with the chips, not sentences.", bold=False)}</b> Your line did not start with Transfer or Move. Retype it, or tap 🏠 Menu.</li>
  </ul></div>
  <div class="qright">{card(c("alreadyOpen"))}{card(c("lateNotice"), time="00:10")}</div>
  </div>
</div>
</div>
""")

    title = "Sending bales to another store"
    return (f"<!doctype html><html lang='en'><head><meta charset='utf-8'><title>{title}</title>"
            f"<style>{CSS}</style></head><body>{''.join(P)}</body></html>")


CSS = """
@page { size: A4; margin: 9mm 10mm; }
* { box-sizing: border-box; }
body { margin:0; font-family:"DejaVu Sans","Segoe UI",Arial,sans-serif; color:#16202a; font-size:9.7pt; line-height:1.33; background:#fff; }
.page { page-break-after: always; }
.page:last-child { page-break-after: auto; }
h1 { font-size:25pt; margin:2mm 0 1mm; letter-spacing:-.5px; }
.brand { font-size:8.4pt; letter-spacing:2.4px; text-transform:uppercase; color:#7d8b99; font-weight:700; }
.sub { font-size:12.6pt; color:#3d4b59; margin-bottom:2mm; }
.for { font-size:9.2pt; color:#4a5866; padding:1.6mm 0 0; border-top:1px solid #e2e8ee; }
.ph { margin-top:1mm; font-size:12.6pt; font-weight:700; color:#0e2a47; border-bottom:2.4px solid #0e2a47; padding-bottom:1.4mm; margin-bottom:3mm; }
.lead { margin:0 0 2.6mm; color:#31404e; }
.golden { margin:4mm 0; border:2.4px solid #b8860b; background:#fffaf0; border-radius:4mm; padding:3.4mm 5mm; }
.gtitle { font-size:9pt; letter-spacing:2.4px; font-weight:800; color:#8a6508; }
.gbody { font-size:15pt; font-weight:700; margin:1.2mm 0 1.6mm; color:#1d1502; }
.gwhy { font-size:9.4pt; color:#4a4231; }
.two { display:flex; gap:5mm; margin:4mm 0; }
.box { flex:1; border:1px solid #dde4ea; border-radius:3mm; padding:3mm 4mm; background:#fbfcfd; }
.btitle { font-weight:700; color:#0e2a47; margin-bottom:1.4mm; }
.box p { margin:0 0 1.6mm; }
.box ul { margin:0 0 1mm; padding-left:5mm; }
.box li { margin-bottom:.9mm; }
.map { margin-top:3mm; border:1px solid #dde4ea; border-radius:3mm; padding:3mm 4mm; background:#f4f7fa; }
.mtitle { font-weight:700; color:#0e2a47; margin-bottom:2mm; }
.mrow { display:flex; align-items:center; gap:1.4mm; }
.mstep { flex:1; text-align:center; background:#fff; border:1px solid #cfdae4; border-radius:2mm; padding:2mm .8mm; font-size:8.4pt; }
.mstep b { display:block; font-size:12pt; color:#1d6fa5; }
.mstep.last { background:#e5f4ec; border-color:#8ecfae; }
.marr { color:#93a3b2; font-size:11pt; }
.step { display:flex; gap:4mm; margin-bottom:2.8mm; page-break-inside:avoid; }
.sleft { flex:1.05; }
.sright { flex:1; }
.snum { display:inline-block; min-width:9mm; height:9mm; line-height:9mm; text-align:center; border-radius:4.5mm; background:#0e2a47; color:#fff; font-weight:800; font-size:12pt; padding:0 1mm; }
.stitle { display:inline-block; font-size:12.2pt; font-weight:700; margin-left:2.4mm; vertical-align:middle; color:#0e2a47; }
.slead { margin-top:2mm; color:#31404e; }
.path { margin:1mm 0 3mm; display:flex; flex-wrap:wrap; gap:1.4mm; align-items:center; }
.path span { background:#eef3f8; border:1px solid #d3dde7; border-radius:1.6mm; padding:1mm 2.2mm; font-size:9.4pt; font-weight:600; color:#123; }
.path .arr { background:none; border:none; color:#93a3b2; padding:0; }
.tip { margin-top:2.4mm; font-size:9.6pt; background:#eef6ff; border-left:3px solid #1d6fa5; padding:1.6mm 2.6mm; border-radius:0 2mm 2mm 0; }
.warn { margin-top:2.4mm; font-size:9.6pt; background:#fff4f4; border-left:3px solid #a3232a; padding:1.6mm 2.6mm; border-radius:0 2mm 2mm 0; }
.btn { display:inline-block; background:#eef3f8; border:1px solid #cfdae4; border-radius:1.4mm; padding:0 1.2mm; font-size:9.2pt; font-weight:600; white-space:nowrap; }
.tg { background:#0e1621; border-radius:3mm; padding:1.6mm; max-width:80mm; margin-bottom:1.6mm; page-break-inside:avoid; }
.tgwho { color:#8fa3b5; font-size:7.4pt; margin:0 0 1mm .6mm; }
.bubble { background:#182533; border-radius:2.4mm; padding:2mm 2.6mm 1.1mm; }
.bubble.me { background:#2b5278; }
.txt { color:#e9eef3; font-size:7.7pt; line-height:1.32; overflow-wrap:anywhere; }
.txt b { color:#fff; }
.txt i { color:#8fa3b5; }
.txt code { background:#0e1621; border-radius:1mm; padding:0 .8mm; font-family:"DejaVu Sans Mono",monospace; font-size:7.8pt; color:#a9c7e4; }
.txt .link { color:#6ab3f3; }
.time { text-align:right; color:#6d8298; font-size:6.8pt; margin-top:.6mm; }
.krow { display:flex; gap:1.1mm; margin-top:1mm; }
.kbtn { flex:1; background:#22303f; color:#e9eef3; text-align:center; font-size:7.3pt; padding:.9mm .6mm; border-radius:1.6mm; }
.cardnote { font-size:8.2pt; color:#5d6b79; margin:1mm 0 2mm; }
.qa { display:flex; gap:4mm; }
.qleft { flex:1.15; } .qright { flex:1; }
.qa ul { font-size:9.3pt; }

.step.wide .sleft { flex:0 0 32%; }
.step.wide .sright { flex:1; display:flex; flex-wrap:wrap; gap:2mm; align-content:flex-start; align-items:flex-start; }
.step.wide .sright .tg { width:calc(50% - 1mm); max-width:none; margin:0; }
.ans { margin:0 0 3mm; }
"""


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--json")
    ap.add_argument("--save-json")
    ap.add_argument("--out-dir")
    ap.add_argument("--no-pdf", action="store_true")
    a = ap.parse_args()
    d = K.run_capture("request", a.json, a.save_json)
    check_capture(d)
    out_dir = pathlib.Path(a.out_dir) if a.out_dir else K.DOCS
    out_dir.mkdir(parents=True, exist_ok=True)
    html_path = out_dir / f"{NAME}.html"
    html_path.write_text(build(d), encoding="utf-8")
    print("wrote", html_path)
    if a.no_pdf:
        return
    pdf_path = out_dir / f"{NAME}.pdf"
    K.print_pdf(html_path, pdf_path)
    pages = K.check_pdf(pdf_path, MAX_PAGES)
    print(f"wrote {pdf_path} ({pages} pages)")


if __name__ == "__main__":
    main()
