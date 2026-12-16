#!/usr/bin/env python3
"""EDB-3 — the one-page admins' guide "Switching two bales"
(docs/EDB-3_BALE_SWITCH_GUIDE.html + .pdf, A4, exactly one page).

Rebuild (from telegram-ops-bot/, after any wording change in the switch door):
    python3 scripts/build-bale-switch-guide.py

How it works
  1. It runs `node scripts/edb3-capture/capture.js` once. The run drives the
     bot's real code offline (fake Telegram, fake Sheets, a fixed clock:
     Tuesday 15-Dec-2026, made-up bales and people) through the worked
     example and prints every card the bot drew, as JSON.
  2. EVERY card on the page is drawn from that JSON (text as sent, Telegram
     Markdown read the way Telegram reads it, the buttons row by row). No card
     text is kept in this file.
  3. Every button the page's own sentences name (btn) and every phrase they
     quote from a card (say) must be on a captured card, or the build stops.
  4. Checks that stop the build: see check_capture() (one switch_bales
     request; the asker gets no approval card; column A exchanged; the store's
     line does not speak of the sheet; the AI was never asked).
  5. Chromium prints the PDF; pdfinfo / pdftotext check it is ONE page and
     not empty.

Worked example (spec specs/EDB-3_BALE_SWITCH.md): at Kano office, container
Dec26, the record lists under 759 what is really in bale 756 and the other way
round. Krishna (admin) types `759 to 756`, sends both photos and the request;
Musa (admin) approves; Office (admin) is told; Abdul (dispatch at Kano office)
gets the store's line. Every name is made up.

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

NAME = "EDB-3_BALE_SWITCH_GUIDE"
MAX_PAGES = 1
CAPTURE = "scripts/edb3-capture/capture.js"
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
    if d["requestAction"] != "switch_bales":
        die(f"Send raised {d['requestAction']}, not a bale switch")
    if d["askerGotCard"]:
        die("the asker was sent the approval card")
    if d["status"] != "approved" or d["colABefore"] != ["759"] * 5 + ["756"] * 6 \
            or d["colAAfter"] != ["756"] * 5 + ["759"] * 6:
        die(f"the bale numbers were not exchanged: {d['colABefore']} -> {d['colAAfter']}")
    if "sheet" in c["storeLine"]["text"].lower():
        die("the store's line speaks of the sheet")
    if not c["switchOpen"]["text"].startswith("🔁 Switch two bales"):
        die("something is drawn above the switch card's first line")
    for k in ("refuseSold", "refuseWaiting"):
        if "🔁 Switch two bales" in c[k]["text"]:
            die(f"{k}: a refusal opened the switch card")


def build(d):
    cards = {k: legacy(v) for k, v in d["cards"].items()}
    C = K.Cards({"cards": cards})
    c = C.get
    btn, say = C.btn, C.say

    def card(x, who=None, time="10:04", photo=None):
        return K.card(x, time=time, who=who, photo=photo)

    def pic(x, who=None):
        """A picture the bot forwarded: a grey box for the photo, its caption beneath."""
        return card(x, who=who, photo="📷 photo")

    typed = d["typed"]
    path = 'Open <span class="path">📦 Inventory</span>, then <span class="path">✏️ Edit Bale</span>'

    body = f"""
<div class="brand">AtFactoryPrice · Black Panther bot · for admins</div>
<h1>🔁 Switching two bales</h1>
<div class="when"><b>When to use it.</b> The labels on two bales are right, but the bot lists under each number what is really inside the other bale.
A switch exchanges the two numbers, so each label reads its own cloth again. Example: bales 759 and 756 at Kano office.
Every card below is the bot's own, drawn by its code.</div>

<div class="cols">
 <div class="col">
  <div class="sh"><span class="n">1</span>Type the other number</div>
  <div class="st">{path}, then type <code>{html.escape(typed)}</code>. If the bot can switch the two, this card opens at once. Check both lines under {say("After the switch", bold=True)}.</div>
  {K.typed(typed, time="10:01")}
  {card(c("switchOpen"), time="10:01")}
 </div>
 <div class="col">
  <div class="sh"><span class="n">2</span>One photo of each bale</div>
  <div class="st">Show its label together with the cloth inside. One at a time: first 759, then 756. A wrong one? Tap {btn("📷 Replace 759 photo")}.</div>
  <div class="sh"><span class="n">3</span>Tap {btn("✅ Send for approval")}</div>
  <div class="st">It appears once both photos are in ({say("📷 759 ✅ · 📷 756 ✅", bold=False)}). Nothing changes yet.</div>
  {card(c("afterPhoto2"), time="10:03")}
  {card(c("submitted"), time="10:04")}
 </div>
 <div class="col">
  <div class="sh"><span class="n">4</span>Another admin approves</div>
  <div class="st">Every other admin gets both photos, then the card. Check each photo against the lines under After the switch: the shade, and the number of thans. Then {btn("✅ Approve")} or {btn("❌ Reject")}. You cannot approve your own.</div>
  <div class="pics">{pic(c("musaPhoto1"), who="Musa's phone")}{pic(c("musaPhoto2"))}</div>
  {card(legacy(c("musaCard")), time="10:04")}
 </div>
</div>

<div class="cols low">
 <div class="col">
  <div class="sh plain">What happens then</div>
  <div class="st">The two numbers are exchanged. The admins are told, and the store's dispatch and warehouse people get one line.</div>
  {card(c("officeNotice"), who="Every other admin", time="10:06")}
  {card(c("storeLine"), who="Abdul, dispatch at Kano office", time="10:06")}
 </div>
 <div class="col wide">
  <div class="sh plain">When the bot says no</div>
  <div class="st">No card opens. The bot says why under its answer. Two examples:</div>
  <div class="pair">{card(c("refuseSold"), who="A than of 756 was sold")}{card(c("refuseWaiting"), who="A waiting sale names 756")}</div>
  <div class="st">It also says no when a bale is on its way to another store, when the two are in different stores, came in different containers or on different receipts, or when the two bales already read the same.</div>
 </div>
</div>

<div class="good"><b>Good to know.</b>
 Only admins can do it, and a second admin must approve.
 While the request waits, both bales are held: no sale, transfer or edit of either until it is approved or rejected.
 Send the photos one at a time, never together.
 A wrong switch is undone by doing the same switch again; if the bot refuses that, tell the developer.</div>
"""
    title = "Switching two bales"
    return (f"<!doctype html><html lang='en'><head><meta charset='utf-8'><title>{title}</title>"
            f"<style>{CSS}</style></head><body>{body}</body></html>")


CSS = """
@page { size: A4; margin: 8mm 8mm; }
* { box-sizing: border-box; }
body { margin:0; font-family:"DejaVu Sans","Segoe UI",Arial,sans-serif; color:#16202a; font-size:8.4pt; line-height:1.3; background:#fff; }
h1 { font-size:19pt; margin:.6mm 0 1.2mm; letter-spacing:-.4px; }
.brand { font-size:7.4pt; letter-spacing:2.2px; text-transform:uppercase; color:#7d8b99; font-weight:700; }
.when { font-size:8.6pt; color:#31404e; padding:1.6mm 2.6mm; background:#fffaf0; border:1.6px solid #b8860b; border-radius:2.4mm; margin-bottom:2.4mm; }
.cols { display:flex; gap:3mm; }
.cols.low { margin-top:1.6mm; border-top:1px solid #e2e8ee; padding-top:1.8mm; }
.col { flex:1; min-width:0; }
.col.wide { flex:2; }
.sh { font-size:10pt; font-weight:700; color:#0e2a47; margin:0 0 1mm; }
.sh.plain { border-bottom:2px solid #0e2a47; padding-bottom:.6mm; }
.n { display:inline-block; width:5.6mm; height:5.6mm; line-height:5.6mm; text-align:center; border-radius:2.8mm; background:#0e2a47; color:#fff; font-size:8.6pt; margin-right:1.6mm; }
.st { color:#31404e; margin:0 0 1.4mm; }
code { background:#eef3f8; border-radius:1mm; padding:0 .8mm; font-family:"DejaVu Sans Mono",monospace; font-size:8.2pt; }
.path { background:#eef3f8; border:1px solid #d3dde7; border-radius:1.2mm; padding:0 1.2mm; font-weight:600; white-space:nowrap; }
.btn { display:inline-block; background:#eef3f8; border:1px solid #cfdae4; border-radius:1.2mm; padding:0 1mm; font-size:8pt; font-weight:600; white-space:nowrap; }
.pics { display:flex; gap:1.4mm; }
.pics .tg { flex:1; }
.pair { display:flex; gap:2mm; }
.pair .tg { flex:1; max-width:none; }
.good { margin-top:1.8mm; font-size:8.5pt; background:#eef6ff; border-left:3px solid #1d6fa5; padding:1.6mm 2.6mm; border-radius:0 2mm 2mm 0; }
.tg { background:#0e1621; border-radius:2.4mm; padding:1.2mm; margin-bottom:1.2mm; page-break-inside:avoid; }
.tgwho { color:#8fa3b5; font-size:6.6pt; margin:0 0 .6mm .4mm; }
.bubble { background:#182533; border-radius:2mm; padding:1.4mm 1.9mm .8mm; }
.bubble.me { background:#2b5278; }
.pic { background:#3a4b5c; color:#c9d6e2; text-align:center; font-size:7pt; padding:2.4mm 0; border-radius:1.4mm; margin-bottom:.8mm; }
.txt { color:#e9eef3; font-size:6.7pt; line-height:1.27; overflow-wrap:anywhere; }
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
