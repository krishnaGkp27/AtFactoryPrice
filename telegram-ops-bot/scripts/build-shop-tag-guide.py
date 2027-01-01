#!/usr/bin/env python3
"""TAG-1 — the two-page staff guide "Tag a customer's shop"
(docs/TAG-1_SHOP_TAG_GUIDE.html + .pdf, A4: page 1 for everyone who tags,
page 2 for the admins).

Rebuild (from telegram-ops-bot/, after any wording change on these screens):
    python3 scripts/build-shop-tag-guide.py

It runs `node scripts/tag1-capture/capture.js` once (the bot's real code,
offline, a fixed clock, made-up shops) and draws EVERY card from that JSON. No
card text is kept here. Every button the page's own sentences name (btn) and
every phrase they quote (say) must be on a captured card, or the build stops.
It also stops when a card shows a position, when the map can be forwarded, when
a card speaks of a sheet or a database, or when the PDF is not two pages.

Options: --json FILE · --save-json FILE · --out-dir DIR · --no-pdf
"""
import argparse
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent / "trf-guide-capture"))
import guidekit as K  # noqa: E402

NAME = "TAG-1_SHOP_TAG_GUIDE"
PAGES = 2
CAPTURE = "scripts/tag1-capture/capture.js"
die = K.die


def run_capture(json_file=None, save_file=None):
    if json_file:
        return json.loads(pathlib.Path(json_file).read_text(encoding="utf-8"))
    print(f"capture: node {CAPTURE}", file=sys.stderr)
    with tempfile.TemporaryFile(mode="w+b") as out:
        p = subprocess.run(["node", CAPTURE], cwd=str(K.BOT), stdout=out, stderr=subprocess.PIPE,
                           env=dict(os.environ), timeout=300)
        out.seek(0)
        raw = out.read().decode("utf-8")
    if p.returncode != 0:
        sys.stderr.write(p.stderr.decode("utf-8", "replace")[-4000:])
        die(f"the capture exited {p.returncode}")
    doc = json.loads(raw)
    if save_file:
        pathlib.Path(save_file).write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
    return doc


def check_capture(d):
    if d["intentCalls"]:
        die("the AI text parser was reached")
    for name, c in d["cards"].items():
        t = c["text"]
        for lat, lng in d["positions"]:
            if lat in t or lng in t:
                die(f'the card "{name}" shows a position')
        if re.search(r"\b(sheet|database|postgres)\b", t, re.I):
            die(f'the card "{name}" speaks of a sheet or a database')
    if dict(map(tuple, d["statuses"])).get(1) != "approved" or d["places"] != 2:
        die(f"the worked example did not end as expected: {d['statuses']}, {d['places']} places")
    if d["cards"]["receipt"]["buttons"]:
        die("the receipt carries a button")


def build(d):
    C = K.Cards(d)
    C.labels.add("📡 Share my position")  # Telegram's own button under the message box, drawn by the line that carries it
    c, btn, say = C.get, C.btn, C.say

    def card(name, who=None, time="10:41", photo=None):
        return K.card(c(name), time=time, who=who, photo=photo)

    share = K.card({"text": c("shareLine")["text"], "buttons": [["📡 Share my position"]], "mode": ""}, time="10:40")
    tile = '<span class="path">👥 CRM</span>, then <span class="path">🏪 Tag a Shop</span>'
    page1 = f"""
<div class="brand">AtFactoryPrice · Black Panther bot · for everyone who visits shops</div>
<h1>🏪 Tag a customer's shop</h1>
<div class="when"><b>Do it at the shop.</b> Three taps, and the company knows where the customer is. Every card below is the bot's own.</div>
<div class="cols">
 <div class="col">
  <div class="sh"><span class="n">1</span>Share where you stand</div>
  <div class="st">Open {tile}. Stand at the shop and tap {btn("📡 Share my position")}. Your phone asks for its OK: say yes.</div>
  {card("tile", time="10:40")}
  {share}
  <div class="st">It works on a phone only, in your own chat with the bot.</div>
 </div>
 <div class="col">
  <div class="sh"><span class="n">2</span>Whose shop is it?</div>
  <div class="st">Tap the customer. Not on this page? Tap {btn("Next ▶")} or type part of the name.</div>
  {card("ack")}
  {card("who")}
 </div>
 <div class="col">
  <div class="sh"><span class="n">3</span>Check and send</div>
  <div class="st">Tick what the shop sells if you know it, then tap {btn("✅ Send for approval")}.</div>
  {card("check")}
  {card("receipt", time="10:42")}
 </div>
</div>
<div class="cols low">
 <div class="col">
  <div class="sh plain">Many shops in one trip?</div>
  <div class="st">Tap {btn("➕ Save this, tag another")} at each shop. Send them together at the end. Nothing is lost if you stop or your phone goes off.</div>
  {card("tileSaved", time="11:06")}
 </div>
 <div class="col">
  <div class="sh plain">A shop that is not on the list?</div>
  <div class="st">Tap {btn("🆕 New customer")} or {btn("⏳ Add customer later")} and type the name on its signboard. Send it all the same. The customer is named on it later.</div>
  {card("newPrompt", time="11:15")}
  {card("newReceipt", time="11:15")}
 </div>
 <div class="col">
  <div class="sh plain">Good to know</div>
  <ul class="no">
   <li>Tag from the shop itself, not from the office. A forwarded position, a live position or a place picked on the map is not taken.</li>
   <li>One customer can have several shops: tag each one, and use {btn("✏️ Name this place")} to tell them apart.</li>
   <li>Wrong tap? {btn("⬅ Change customer")} or {btn("🗑 Delete")}, before you send it.</li>
   <li>You are told when an admin decides. See {btn("📨 My sent tags")}.</li>
   <li>A tag that is saved and never sent is deleted after 14 days. The bot reminds you in the mornings.</li>
   <li>📍 Mark Attendance is still its own button. Tagging a shop does not mark you present.</li>
  </ul>
 </div>
</div>
"""
    page2 = f"""
<div class="brand">AtFactoryPrice · Black Panther bot · for admins</div>
<h1>🏪 Approve a tagged shop</h1>
<div class="when"><b>One admin is enough, never the one who tagged.</b> A shop counts as the customer's place only after you approve it.</div>
<div class="cols">
 <div class="col">
  <div class="sh"><span class="n">1</span>Open it</div>
  <div class="st">Every admin gets this message. Tap {btn("📍 Open to approve")}.</div>
  {card("notice", time="10:42")}
  <div class="st">Later you find it under {btn("⏳ Waiting tags (3)")} on the tile, and in 🛂 Approvals.</div>
  {card("waiting", time="11:19")}
 </div>
 <div class="col">
  <div class="sh"><span class="n">2</span>Look at the map, tick what it sells</div>
  <div class="st">The ticks are yours to choose. What the employee ticked is only a hint.</div>
  {K.card({"text": "", "buttons": [], "mode": ""}, time="11:18", photo="🗺 the map of the shop")}
  {card("ticked", time="11:18")}
 </div>
 <div class="col">
  <div class="sh"><span class="n">3</span>Approve or reject</div>
  <div class="st">{btn("✅ Approve under Cashmere")} saves the place. {btn("❌ Reject")} asks one reason. The employee and the other admins see who decided.</div>
  {card("approved", who="Abdul's phone", time="11:19")}
  {card("rejectAsk", time="11:20")}
 </div>
</div>
<div class="cols low">
 <div class="col">
  <div class="sh plain">No customer on it yet?</div>
  <div class="st">Tap {btn("👤 Name the customer")} and pick the customer. A customer who is not in the system is added first, as always.</div>
  {card("unnamed", time="11:20")}
 </div>
 <div class="col">
  <div class="sh plain">Your own tag</div>
  <div class="st">Tag a shop yourself the same way. Tick at least one category, then {btn("✅ Save")}. It is saved at once, and the other admins are told.</div>
  {card("ownSaved", time="11:41")}
 </div>
 <div class="col">
  <div class="sh plain">Good to know</div>
  <ul class="no">
   <li>A shop near another one of the same customer is flagged, never refused. Look at the map before you approve.</li>
   <li>The map cannot be forwarded. It goes from your chat when the tag is decided.</li>
   <li>The bot shows where the phone was. It cannot prove that the person stood at the shop.</li>
   <li>Approved places are under {btn("🗂 Tagged shops (1)")} and on 👤 Customer Details. A wrong place can be removed there, with a reason.</li>
  </ul>
 </div>
</div>
"""
    return (f"<!doctype html><html lang='en'><head><meta charset='utf-8'><title>Tag a customer's shop</title>"
            f"<style>{CSS}</style></head><body><section>{page1}</section><section class='next'>{page2}</section></body></html>")


CSS = """
@page { size: A4; margin: 8mm 8mm; }
* { box-sizing: border-box; }
body { margin:0; font-family:"DejaVu Sans","Segoe UI",Arial,sans-serif; color:#16202a; font-size:9pt; line-height:1.34; background:#fff; }
section.next { break-before: page; }
h1 { font-size:20pt; margin:.6mm 0 1.6mm; letter-spacing:-.4px; }
.brand { font-size:7.4pt; letter-spacing:2px; text-transform:uppercase; color:#7d8b99; font-weight:700; }
.when { font-size:9.4pt; color:#31404e; padding:2mm 3mm; background:#fffaf0; border:1.6px solid #b8860b; border-radius:2.4mm; margin-bottom:3.4mm; }
.cols { display:flex; gap:4mm; }
.cols.low { margin-top:3mm; border-top:1px solid #e2e8ee; padding-top:3mm; }
.col { flex:1; min-width:0; }
.sh { font-size:11pt; font-weight:700; color:#0e2a47; margin:0 0 1.4mm; }
.sh.plain { border-bottom:2px solid #0e2a47; padding-bottom:.8mm; }
.n { display:inline-block; width:6.2mm; height:6.2mm; line-height:6.2mm; text-align:center; border-radius:3.1mm; background:#0e2a47; color:#fff; font-size:9.2pt; margin-right:1.8mm; }
.st { color:#31404e; margin:0 0 2mm; }
ul.no { margin:0 0 1.4mm; padding-left:4.4mm; color:#31404e; }
ul.no li { margin-bottom:1.3mm; }
.path { background:#eef3f8; border:1px solid #d3dde7; border-radius:1.2mm; padding:0 1.2mm; font-weight:600; white-space:nowrap; }
.btn { display:inline-block; background:#eef3f8; border:1px solid #cfdae4; border-radius:1.2mm; padding:0 1mm; font-size:8.4pt; font-weight:600; white-space:nowrap; }
.tg { background:#0e1621; border-radius:2.4mm; padding:1.5mm; margin-bottom:1.8mm; break-inside:avoid; }
.tgwho { color:#8fa3b5; font-size:7pt; margin:0 0 .6mm .4mm; }
.bubble { background:#182533; border-radius:2mm; padding:1.6mm 2.1mm 1mm; }
.pic { background:#3a4b5c; color:#c9d6e2; text-align:center; font-size:8pt; padding:5mm 0; border-radius:1.4mm; margin-bottom:.8mm; }
.txt { color:#e9eef3; font-size:7.6pt; line-height:1.3; overflow-wrap:anywhere; }
.time { text-align:right; color:#6d8298; font-size:6.2pt; margin-top:.3mm; }
.krow { display:flex; gap:1mm; margin-top:1mm; }
.kbtn { flex:1; background:#22303f; color:#e9eef3; text-align:center; font-size:7pt; padding:1mm .4mm; border-radius:1.2mm; }
"""


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--json")
    ap.add_argument("--save-json")
    ap.add_argument("--out-dir")
    ap.add_argument("--no-pdf", action="store_true")
    a = ap.parse_args()
    d = run_capture(a.json, a.save_json)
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
    pages = K.check_pdf(pdf_path, PAGES)
    if pages not in (None, PAGES):
        die(f"the PDF must be exactly {PAGES} pages, it has {pages}")
    print(f"wrote {pdf_path} ({pages} pages)")


if __name__ == "__main__":
    main()
