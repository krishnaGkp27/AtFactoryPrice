#!/usr/bin/env python3
"""EDB-4 — the one-page admins' guide "A sale entered on the wrong bale"
(docs/EDB-4_SALE_CORRECTION_GUIDE.html + .pdf, A4, exactly one page).

Rebuild (from telegram-ops-bot/, after any wording change in the door):
    python3 scripts/build-sale-correction-guide.py

How it works
  1. It runs `node scripts/edb4-capture/capture.js` once. The run drives the
     bot's real code offline (fake Telegram, fake Sheets, a fixed clock:
     Sunday 20-Dec-2026, made-up bales, buyers and people) through the worked
     example and prints every card the bot drew, as JSON.
  2. EVERY card on the page is drawn from that JSON (text as sent, Telegram
     Markdown read the way Telegram reads it, the buttons row by row). No card
     text is kept in this file.
  3. Every button the page's own sentences name (btn) and every phrase they
     quote from a card (say) must be on a captured card, or the build stops.
  4. Checks that stop the build: see check_capture() (one move_bale_sales
     request; the asker gets no approval card; the four sold rows carry 6148
     and four shelf rows of 6148 carry 6147, nothing else changed but their
     updated-at cell; the store's line does not speak of the sheet and names
     no customer; the AI was never asked).
  5. Chromium prints the PDF; pdfinfo / pdftotext check it is ONE page and
     not empty.

Worked example (spec specs/EDB-4_SALE_ON_WRONG_BALE.md, section 13): at Kano
office, container Feb26, design 9043-B shade 9, staff opened bale 6148 and
sold from it, and each sale was entered on 6147. Krishna (admin) types
`6147 to 6148`, sends the photo of 6147 and the request; Musa (admin)
approves; Office (admin) is told; Abdul (dispatch at Kano office) gets the
store's line. Every name is made up.

Options
    --json FILE      read the capture's JSON from FILE instead of running it
    --save-json FILE also save the capture's JSON there
    --out-dir DIR    write the HTML and PDF to DIR instead of docs/
    --no-pdf         write the HTML only
"""
import argparse
import html
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True   # no __pycache__ beside the scripts
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent / "trf-guide-capture"))
import guidekit as K  # noqa: E402

NAME = "EDB-4_SALE_CORRECTION_GUIDE"
MAX_PAGES = 1
CAPTURE = "scripts/edb4-capture/capture.js"
die = K.die


def run_capture(json_file=None, save_file=None):
    if json_file:
        return json.loads(pathlib.Path(json_file).read_text(encoding="utf-8"))
    print(f"capture: node {CAPTURE}", file=sys.stderr)
    with tempfile.TemporaryFile(mode="w+b") as out:
        p = subprocess.run(["node", CAPTURE], cwd=str(K.BOT), stdout=out, stderr=subprocess.PIPE,
                           env=dict(os.environ), timeout=600)
        out.seek(0)
        raw = out.read().decode("utf-8")
    if p.returncode != 0:
        sys.stderr.write(p.stderr.decode("utf-8", "replace")[-4000:])
        die(f"the capture exited {p.returncode}")
    try:
        doc = json.loads(raw)
    except ValueError as e:
        die(f"the capture did not print JSON ({e})")
    if save_file:
        pathlib.Path(save_file).write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
    return doc


def legacy(c):
    """A MarkdownV2 card rewritten as the legacy Markdown guidekit reads (same visible text)."""
    if c.get("mode") != "MarkdownV2":
        return c
    t = c["text"]
    if re.search(r"(?<!\\)(__|~|\|\||```)", t):
        die("a MarkdownV2 card uses an entity this guide cannot draw (underline, strike, spoiler, pre)")
    t = re.sub(r"\\(.)", lambda m: "\\" + m.group(1) if m.group(1) in "_*[`" else m.group(1), t)
    return {**c, "text": t, "mode": "Markdown"}


def check_capture(d):
    c = d["cards"]
    if d["intentCalls"]:
        die("the AI text parser was reached")
    if d.get("requestCount") != 1 or d["requestAction"] != "move_bale_sales":
        die(f"Send raised {d.get('requestCount')} request(s) of {d['requestAction']}, not one sale correction")
    if d["askerGotCard"]:
        die("the asker was sent the approval card")
    if d["status"] != "approved":
        die(f"the request is {d['status']}, not approved")
    before, after = d["rowsBefore"], d["rowsAfter"]
    sold = [i for i, r in enumerate(before) if r[0] == "6147" and r[2] == "sold"]
    shelf = [i for i, r in enumerate(before) if r[0] == "6148" and r[2] == "available"]
    if len(sold) != 4 or len(shelf) != 5:
        die(f"the worked example did not start as 4 sold thans on 6147 and 5 on the shelf on 6148: {before}")
    if any(after[i][0] != "6148" or after[i][2] != "sold" for i in sold):
        die(f"the four sold rows do not carry 6148: {after}")
    moved = [i for i in shelf if after[i][0] == "6147"]
    if len(moved) != 4 or any(after[i][2] != "available" for i in moved):
        die(f"four shelf rows of 6148 should now carry 6147: {after}")
    touched = set(sold) | set(moved)
    allowed = {(r, col) for r in touched for col in ("PackageNo", d["updatedAtColumn"])}
    changed = {(r, col) for r, col in d["changedCells"]}
    if changed != allowed:
        die(f"Inventory cells changed beyond the bale number and updated-at of the eight rows: {sorted(changed ^ allowed)}")
    line = c["storeLine"]["text"]
    if "sheet" in line.lower():
        die("the store's line speaks of the sheet")
    for b in d["buyers"]:
        if b.lower() in line.lower():
            die(f"the store's line names a customer ({b})")
    if not c["moveOpen"]["text"].startswith("🧾 Sale entered on the wrong bale"):
        die("something is drawn above the correction card's first line")
    r = c["refuseStores"]["text"]
    if "Sale entered on the wrong bale" in r or "two stores (Kano office, Lagos)" not in r \
            or "Both bales must be wholly in one store." not in r:
        die("the refusal is not the two-stores sentence")


def build(d):
    cards = {k: legacy(v) for k, v in d["cards"].items()}
    C = K.Cards({"cards": cards})
    c = C.get
    btn, say = C.btn, C.say

    def card(x, who=None, time="10:04", photo=None):
        return K.card(x, time=time, who=who, photo=photo)

    typed = d["typed"]
    first, second = typed.split(" to ")
    back = f"{second} to {first}"
    path = 'Open <span class="path">📦 Inventory</span>, then <span class="path">✏️ Edit Bale</span>'

    body = f"""
<div class="brand">AtFactoryPrice · Black Panther bot · for admins</div>
<h1>🧾 A sale entered on the wrong bale</h1>
<div class="when"><b>When to use it.</b> The cloth was sold from one bale, and the sale was entered on another bale of the same design and shade.
Example: at Kano office the staff opened bale 6148 and sold from it, but every sale was entered on 6147.
Every card below is the bot's own, drawn by its code.</div>

<div class="cols">
 <div class="col">
  <div class="sh plain">For the admin who asks</div>
  <div class="sh"><span class="n">1</span>Type the two numbers</div>
  <div class="st">{path}. Type the bale the sale was entered on first: <code>{html.escape(typed)}</code>. The card opens at once.</div>
  {K.typed(typed, time="10:01")}
  {card(c("moveOpen"), time="10:01")}
 </div>
 <div class="col">
  <div class="sh"><span class="n">2</span>Send one photo</div>
  <div class="st">One photo of that bale, {say("still packed, with its label", bold=False)}. A wrong one? Tap {btn("📷 Replace photo")}.</div>
  <div class="sh"><span class="n">3</span>Tap {btn("✅ Send for approval")}</div>
  <div class="st">Nothing changes yet.</div>
  {card(c("afterPhoto"), time="10:03")}
  {card(c("submitted"), time="10:04")}
 </div>
 <div class="col">
  <div class="sh plain">For the admin who approves</div>
  <div class="st">You get the photo, then the card. Look at the photo: the bale must be seen still packed. Read the sales listed on the card, then tap {btn("✅ Approve")} or {btn("❌ Reject")}.
  Your own request cannot be approved by you.</div>
  {card(c("musaPhoto"), who="Musa's phone", photo="📷 photo")}
  {card(c("musaCard"), time="10:04")}
 </div>
</div>

<div class="cols low">
 <div class="col">
  <div class="sh plain">What happens then</div>
  <div class="st">The first bale reads whole again. The second bale reads the sales.
  Customers, dates, rates and invoices stay as they are. Stock totals do not change. The admins are told, and the store gets one line.</div>
  {card(c("officeNotice"), who="Every other admin", time="10:05")}
  {card(c("storeLine"), who="Abdul, dispatch at Kano office", time="10:05")}
 </div>
 <div class="col">
  <div class="sh plain">When the bot says no</div>
  <div class="st">No card opens. The bot says why. It says no when:</div>
  <ul class="no">
   <li>the two bales are not in one store, or not of one design, one container and one receipt;</li>
   <li>the second bale is not whole on the shelf, or something was ever sold from it;</li>
   <li>a sold than has no than of the same number, shade and length in the second bale;</li>
   <li>a waiting request or an open transfer names either bale.</li>
  </ul>
  <div class="st">Typed the wrong way round, the bot says which way to type it.</div>
 </div>
 <div class="col">
  <div class="sh plain">One example</div>
  {card(c("refuseStores"), who="Than 5 of 6147 is in Lagos", time="10:07")}
  <div class="good"><b>Good to know.</b>
 Only admins can ask, and a second admin must approve.
 While the request waits, both bales are held: no sale, transfer or edit of either until it is approved or rejected.
 To undo, type the same two numbers the other way round (<code>{html.escape(back)}</code>), while neither bale has changed since.</div>
 </div>
</div>

"""
    title = "A sale entered on the wrong bale"
    return (f"<!doctype html><html lang='en'><head><meta charset='utf-8'><title>{title}</title>"
            f"<style>{CSS}</style></head><body>{body}</body></html>")


CSS = """
@page { size: A4; margin: 8mm 8mm; }
* { box-sizing: border-box; }
body { margin:0; font-family:"DejaVu Sans","Segoe UI",Arial,sans-serif; color:#16202a; font-size:8.4pt; line-height:1.3; background:#fff; }
h1 { font-size:18pt; margin:.6mm 0 1.2mm; letter-spacing:-.4px; }
.brand { font-size:7.4pt; letter-spacing:2.2px; text-transform:uppercase; color:#7d8b99; font-weight:700; }
.when { font-size:8.6pt; color:#31404e; padding:1.6mm 2.6mm; background:#fffaf0; border:1.6px solid #b8860b; border-radius:2.4mm; margin-bottom:2.4mm; }
.cols { display:flex; gap:3mm; }
.cols.low { margin-top:1.2mm; border-top:1px solid #e2e8ee; padding-top:1.8mm; }
.col { flex:1; min-width:0; }
.sh { font-size:10pt; font-weight:700; color:#0e2a47; margin:0 0 1mm; }
.sh.plain { border-bottom:2px solid #0e2a47; padding-bottom:.6mm; }
.n { display:inline-block; width:5.6mm; height:5.6mm; line-height:5.6mm; text-align:center; border-radius:2.8mm; background:#0e2a47; color:#fff; font-size:8.6pt; margin-right:1.6mm; }
.st { color:#31404e; margin:0 0 1.4mm; }
ul.no { margin:0 0 1.4mm; padding-left:4mm; color:#31404e; }
ul.no li { margin-bottom:.6mm; }
code { background:#eef3f8; border-radius:1mm; padding:0 .8mm; font-family:"DejaVu Sans Mono",monospace; font-size:8.2pt; }
.path { background:#eef3f8; border:1px solid #d3dde7; border-radius:1.2mm; padding:0 1.2mm; font-weight:600; white-space:nowrap; }
.btn { display:inline-block; background:#eef3f8; border:1px solid #cfdae4; border-radius:1.2mm; padding:0 1mm; font-size:8pt; font-weight:600; white-space:nowrap; }
.good { margin-top:1.6mm; font-size:8.1pt; page-break-inside:avoid; background:#eef6ff; border-left:3px solid #1d6fa5; padding:1.6mm 2.6mm; border-radius:0 2mm 2mm 0; }
.tg { background:#0e1621; border-radius:2.4mm; padding:1.2mm; margin-bottom:1.2mm; page-break-inside:avoid; }
.tgwho { color:#8fa3b5; font-size:6.6pt; margin:0 0 .6mm .4mm; }
.bubble { background:#182533; border-radius:2mm; padding:1.4mm 1.9mm .8mm; }
.bubble.me { background:#2b5278; }
.pic { background:#3a4b5c; color:#c9d6e2; text-align:center; font-size:7pt; padding:2.4mm 0; border-radius:1.4mm; margin-bottom:.8mm; }
.txt { color:#e9eef3; font-size:6.5pt; line-height:1.22; overflow-wrap:anywhere; }
.txt b { color:#fff; }
.txt i { color:#8fa3b5; }
.txt code { background:#0e1621; color:#a9c7e4; font-size:6.7pt; }
.time { text-align:right; color:#6d8298; font-size:5.8pt; margin-top:.3mm; }
.krow { display:flex; gap:.9mm; margin-top:.8mm; }
.kbtn { flex:1; background:#22303f; color:#e9eef3; text-align:center; font-size:6.4pt; padding:.7mm .4mm; border-radius:1.2mm; }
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
    pages = K.check_pdf(pdf_path, MAX_PAGES)
    if pages != 1:
        die(f"the PDF must be exactly one page, it has {pages}")
    print(f"wrote {pdf_path} ({pages} page)")


if __name__ == "__main__":
    main()
