#!/usr/bin/env python3
"""AUD-D2 — the one-page note the owner reads before he says "deploy".

Writes (A4 portrait, exactly ONE page):
    docs/AUD-D2_DEPLOY_NOTE.html + docs/AUD-D2_DEPLOY_NOTE.pdf

Rebuild (from telegram-ops-bot/, after any wording change in the bot):
    python3 scripts/build-aud-d2-deploy-note.py

How it works
  1. It runs scripts/aud-d2-capture/capture.js once with node. The run drives
     the bot's real code offline (fake Telegram, fake Sheets, a fixed clock,
     made-up stock and counts) and prints the cards the bot sent, as JSON.
  2. Every card on the page is taken from that JSON, and every button or
     figure the page's own words quote must be found on a captured card.
  3. Checks that stop the build: the Lagos card arrives in the bales view and
     the Kano card in the thans view; the admins' button names the unit in
     force (Lagos, Kano, after the change, after the change back); an
     employee has no such button; the Ask writes no setting; the asker is not
     sent the request and cannot approve it; the approval writes exactly one
     Settings row and the change back rewrites that same row; no sheet gains
     a column; the next audit of the store arrives in the new unit; no design
     is flagged by the capture's own counts; the auditor is shown no book
     figure; the PDF has exactly one page with text on it.

Options
    --json FILE      read the capture's JSON from FILE instead of running it
    --save-json FILE also save the capture's JSON there
    --out-dir DIR    write the HTML and PDF to DIR instead of docs/
    --no-pdf         write the HTML only

Standard library only (plus node for the capture, Chromium to print, and
pdfinfo / pdftotext for the page checks).
"""
import argparse
import glob
import html
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

BOT = pathlib.Path(__file__).resolve().parents[1]
DOCS = BOT / "docs"
NAME = "AUD-D2_DEPLOY_NOTE"
# The gate on the code this note describes (branch tip f6d8de77 and the docs after it).
TESTS = "4,441"
# The group of the approvals inbox the request is listed under (checked against the source).
INBOX_GROUP = "🏭 Warehouse & labels"


def die(msg):
    sys.stderr.write(f"\nBUILD STOPPED: {msg}\n")
    raise SystemExit(1)


# ══════════════════════════════════════════════════════════════════════════
# 1. The capture
# ══════════════════════════════════════════════════════════════════════════
def run_capture(json_file=None, save_file=None):
    if json_file:
        return json.loads(pathlib.Path(json_file).read_text(encoding="utf-8"))
    print("capture: node scripts/aud-d2-capture/capture.js", file=sys.stderr)
    with tempfile.TemporaryFile(mode="w+b") as out:
        p = subprocess.run(["node", "scripts/aud-d2-capture/capture.js"], cwd=str(BOT),
                           stdout=out, stderr=subprocess.PIPE, env=dict(os.environ))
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


def check_capture(d):
    """What the page SAYS must be what the bot DID in the capture."""
    lagos, kano, after = d["lagos"]["card"], d["kano"]["card"], d["after"]["card"]
    if "sealed bales + loose thans, as counted" not in lagos["text"]:
        die("the Lagos card did not arrive in the bales view")
    if lagos["buttons"] != [["🔁 Show both"]]:
        die(f"the Lagos card's chip is {lagos['buttons']}")
    if "Counted vs book · in thans" not in kano["text"]:
        die("the Kano card did not arrive in the thans view")
    if "Counted vs book · in thans" not in after["text"]:
        die("after the approval the store's next audit did not arrive in thans")
    for scene in ("lagos", "kano", "after"):
        for line in d[scene]["auditor"]:
            if re.search(r"\bbook\b|Audit delta", line):
                die(f"the auditor was shown a book figure in scene {scene}")
    if d["employeeHasRow"]:
        die("an employee was offered the admins' row")
    rows = (d["row"], d["kanoRow"], d["rowAfter"], d["rowBack"])
    if rows != ("📐 Audit report: in bales", "📐 Audit report: in thans", "📐 Audit report: in thans", "📐 Audit report: in bales"):
        die(f"the admins' button does not name the unit in force: {rows}")
    if any("flagged" in d[scene]["card"]["text"] or any("Flagged" in line for line in d[scene]["auditor"]) for scene in ("lagos", "kano", "after")):
        die("the capture's own counts flagged a design")
    back = d["back"]
    if back["status"] != "approved" or back["rows"] != [["AUDIT_UNIT.IDUMOTA", "bales"]]:
        die(f"the change back did not rewrite the same Settings row: {back}")
    if d["rowsBeforeAsk"] or d["rowsAfterAsk"]:
        die("a Settings row existed before the approval")
    if d["logAtAsk"] != ["approval_queued"]:
        die(f"the Ask wrote other AuditLog lines than its own: {d['logAtAsk']}")
    if "audit_unit_changed" not in d["approved"]["log"]:
        die(f"the approval did not log the change: {d['approved']['log']}")
    if d["askerGotRequest"] or not d["thirdGotRequest"]:
        die("the request did not go to the other admins only")
    own = d["ownApprove"]
    if own["status"] != "pending" or own["rows"] or "cannot approve your own request" not in own["toast"]:
        die(f"the asker's own Approve was not refused cleanly: {own}")
    ok = d["approved"]
    if ok["status"] != "approved" or ok["rows"] != [["AUDIT_UNIT.IDUMOTA", "thans"]]:
        die(f"the approval did not write exactly one Settings row: {ok['rows']}")
    if len(ok["third"]) != 1 or not ok["third"][0].startswith("📐 Audit report unit changed"):
        die(f"the third admin was not told once: {ok['third']}")
    for name, width in d["shapeBefore"].items():
        if d["shapeAfter"].get(name) != width:
            die(f"sheet {name} changed its columns ({width} → {d['shapeAfter'].get(name)})")
    if d["intentCalls"]:
        die("the AI text parser was reached")
    inbox = (BOT / "src" / "flows" / "approvalsInboxFlow.js").read_text(encoding="utf-8")
    group = re.search(r"label: '([^']*)', actions: \[[^\]]*'set_audit_unit'", inbox)
    if not group or group.group(1) != INBOX_GROUP:
        die(f"the request is not listed under {INBOX_GROUP} in the approvals inbox")


# ══════════════════════════════════════════════════════════════════════════
# 2. Rendering
# ══════════════════════════════════════════════════════════════════════════
LABELS = set()   # every button label the capture saw
TEXTS = []       # every card text the capture saw


def collect(d):
    for key in ("unitCard", "unitCardAfter", "askerCard", "request"):
        TEXTS.append(d[key]["text"])
        for row in d[key]["buttons"]:
            LABELS.update(row)
    for scene in ("lagos", "kano", "after"):
        TEXTS.append(d[scene]["card"]["text"])
        for row in d[scene]["card"]["buttons"]:
            LABELS.update(row)
    LABELS.update([d["row"], d["kanoRow"], d["rowAfter"], d["rowBack"]])
    TEXTS.extend(d["approved"]["third"] + d["approved"]["asker"] + d["approved"]["approver"])


def btn(label):
    """A button named in the page's own words: it must exist on a captured card."""
    if label not in LABELS:
        die(f'the page names a button the bot did not draw: "{label}"')
    return f'<span class="btn">{html.escape(label)}</span>'


def fig(text):
    """A figure or phrase quoted from a card: it must be on a captured card."""
    if not any(text in t for t in TEXTS):
        die(f'the page quotes "{text}", which is on no captured card')
    return f"<code>{html.escape(text)}</code>"


def md2(text):
    """The little MarkdownV2 the approval message uses: *bold* and \\-escapes."""
    out = html.escape(text)
    out = re.sub(r"\*([^*\n]+)\*", r"<b>\1</b>", out)
    out = re.sub(r"\\([_*\[\]()~`>#+\-=|{}.!])", r"\1", out)
    if re.search(r"(?<![\w])[_`~]|\\", out):
        die(f"the approval message carries markup this builder does not render: {text!r}")
    return out


def bubble(caption, card_text, buttons=None, markdown=False, cls="", note=""):
    body = md2(card_text) if markdown else html.escape(card_text)
    rows = ""
    for row in buttons or []:
        rows += '<div class="krow">' + "".join(f'<span class="key">{html.escape(b)}</span>' for b in row) + "</div>"
    foot = f'<div class="note">{html.escape(note)}</div>' if note else ""
    return (f'<div class="phone {cls}"><div class="cap">{caption}</div>'
            f'<div class="msg">{body}</div>{rows}{foot}</div>')


def build(d):
    lagos = d["lagos"]["card"]
    # The note under the example card reads its last line for the owner: it must be that card's.
    if "Store: 📉 1B short · 📉 1t short · 📈 2t over · net 📈 1t" not in lagos["text"]:
        die("the example card's Store line changed: rewrite the note under the card")
    unit = d["unitCard"]
    req = d["request"]
    notice = d["approved"]["third"][0]
    row = d["row"]
    ask = unit["buttons"][0][0]
    setting = " = ".join(d["approved"]["rows"][0])

    left = f"""
<h2><span class="n">1</span>What you will see <span class="soft">(admins only)</span></h2>
<ul>
  <li>The 📊 Audit delta card of a <b>Lagos</b> store arrives in <b>bales</b>. A <b>Kano</b> store's card still arrives in <b>thans</b>.</li>
  <li>Each design reads as it is held (see the card): sealed bales in B, bales with loose thans as B + t. A bale opened since the last count is never forced into bales.</li>
  <li>The card keeps its one chip and still cycles the three views.</li>
  <li>On every card: bales come before thans on the Store line, a zero part is not printed ({fig("12B")}, never <code>12B + 0t</code>), a long list of bale sizes is folded, and the card always fits one Telegram message (a very long card used to be refused and reach nobody).</li>
</ul>

<h2><span class="n">2</span>New: two admins can move one store</h2>
<ul>
  <li>Where: 🔍 Warehouse Audit, the city, the store, then the admins' button {btn(row)} and {btn(ask)}.</li>
  <li>One admin asks. A <b>different</b> admin approves. Your own Approve is refused.</li>
  <li>Nothing changes until the approval. Then every admin is told.</li>
  <li>One request per store at a time, listed in 🛂 Approvals under {html.escape(INBOX_GROUP)}.</li>
</ul>

<h2><span class="n">3</span>What does not change</h2>
<p class="tight">The count itself · the match or recount decision · what the auditor is told (no book figure) · the 🚩 flag card · 📐 Display Units · every sale, stock and report screen · every sheet's columns.</p>

<h2><span class="n">4</span>What is written</h2>
<p class="tight">The Ask writes only the request (ApprovalQueue and AuditLog sheets). The approval writes one row in the Settings sheet, <code>{html.escape(setting)}</code>, marks the request approved and adds its AuditLog lines. No new sheet, column or database table.</p>
"""

    right = (
        bubble("Your card for IDUMOTA · example counts", lagos["text"], lagos["buttons"],
               note="Only designs that differ from the book are listed. The net is per unit: here 1B short, and the loose thans 1t over in all.")
        + bubble("The switch, on the store's audit screen", unit["text"], unit["buttons"])
        + '<div class="pair">'
        + bubble("What the other admin is sent", req["text"], req["buttons"], markdown=True, cls="half")
        + bubble("What every other admin is told", notice, cls="half")
        + "</div>"
    )

    check = f"""
<h2><span class="n">5</span>Your check after the deploy <span class="soft">(about 10 minutes)</span></h2>
<ol>
  <li>Open 🔍 Warehouse Audit, Lagos, IDUMOTA: the button reads {btn(d["row"])}. Kano office reads {btn(d["kanoRow"])}.</li>
  <li>On IDUMOTA tap that button, then {btn(ask)}. Musa is sent the request, you are not. Settings has no new row yet.</li>
  <li>In 🛂 Approvals tap ✅ Approve on your own request: refused. Musa approves: Settings gains one row and every admin is told. Open IDUMOTA again: the button reads {btn(d["rowAfter"])}.</li>
  <li>Musa asks it back to bales and you approve. The same row then says <code>bales</code>.</li>
  <li>At Abdul's next real AUDIT message for IDUMOTA (not a tap-pad count), the card's second line ends {fig("sealed bales + loose thans, as counted")}. Send no made-up count: it is a real audit, and a design that differs twice in one day is flagged 🚩 and locked until an admin clears it.</li>
</ol>
"""

    know = f"""
<h2><span class="n">6</span>Before you say go</h2>
<ul>
  <li>This deploy carries only this change. Nothing to set up first.</li>
  <li>A row typed by hand in the Settings sheet is followed too: protect those rows.</li>
  <li>Tested offline only: {TESTS} tests pass; five review rounds found no major fault. Your check is its first real run.</li>
  <li>If an approval answers with an error, even one that begins “Approved but execution failed”, the request is still waiting in 🛂 Approvals. Approve again a minute later, or send me a screenshot.</li>
  <li>To go back: the switch moves a store back. To remove the whole change, tell me: I put back today's version (reject any waiting request first).</li>
</ul>
"""

    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>AUD-D2 · What changes at the deploy</title>
<style>{CSS}</style></head><body>
<header>
  <div>
    <div class="eyebrow">AUD-D2 · the audit report in the store's unit</div>
    <h1>What changes when you say “deploy”</h1>
  </div>
  <div class="status"><b>Not live yet.</b> Built and tested offline.<br>Waiting for your go · {html.escape(d["date"])}</div>
</header>
<main>
  <section class="left">{left}</section>
  <section class="right">{right}</section>
</main>
<footer>
  <section>{check}</section>
  <section>{know}</section>
</footer>
<p class="fine">The cards on this page are the bot's own, captured offline with made-up stock and counts.
Full record: <code>telegram-ops-bot/specs/AUD-D2_AUDIT_REPORT_UNIT.md</code>.
<b>Your go is the word “deploy”. Nothing is live until then.</b></p>
</body></html>
"""


CSS = """
@page { size: A4; margin: 8mm 10mm 7mm 10mm; }
@font-face { font-family: "Emoji"; src: local("Noto Color Emoji");
  unicode-range: U+1F000-1FAFF, U+2600-27BF, U+2B00-2BFF, U+2300-23FF, U+FE0F, U+200D; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { font-family: "Emoji", "DejaVu Sans", Arial, sans-serif; color: #17212b; font-size: 8.5pt; line-height: 1.36; }
header { display: flex; justify-content: space-between; align-items: flex-end; gap: 6mm;
  border-bottom: 0.7mm solid #0f5c55; padding-bottom: 2.2mm; margin-bottom: 2.6mm; }
.eyebrow { font-size: 7.4pt; letter-spacing: .09em; text-transform: uppercase; color: #0f5c55; font-weight: bold; }
h1 { margin: .6mm 0 0 0; font-size: 16.5pt; line-height: 1.12; letter-spacing: -.01em; white-space: nowrap; }
.status { font-size: 8pt; text-align: right; background: #fff4d6; border: .3mm solid #e2b93b; border-radius: 1.6mm;
  padding: 1.6mm 2.6mm; white-space: nowrap; }
main { display: grid; grid-template-columns: 1.05fr .95fr; gap: 5mm; align-items: start; }
footer { display: grid; grid-template-columns: 1.16fr .84fr; gap: 5mm; align-items: start;
  border-top: .3mm solid #c9d3dc; margin-top: 2.4mm; padding-top: .4mm; }
h2 { font-size: 10pt; margin: 2.5mm 0 1.1mm 0; color: #0b3f3b; }
h2 .n { display: inline-block; min-width: 4.4mm; height: 4.4mm; line-height: 4.4mm; text-align: center; font-size: 7.6pt;
  background: #0f5c55; color: #fff; border-radius: 50%; position: relative; top: -.3mm; margin-right: 1.5mm; }
h2 .soft { font-weight: normal; color: #5a6b7a; font-size: 8pt; }
ul, ol { margin: 0; padding-left: 4.4mm; }
li { margin: 0 0 .9mm 0; }
p.tight { margin: 0; }
code { font-family: "Emoji", "DejaVu Sans Mono", monospace; font-size: .92em; background: #eef2f6; border-radius: .8mm; padding: 0 .5mm; white-space: nowrap; }
.btn { display: inline-block; border: .25mm solid #9db4c7; background: #f3f8fc; border-radius: 1.2mm; padding: 0 1.2mm;
  font-size: .94em; white-space: nowrap; }
.phone { border: .3mm solid #c9d3dc; border-radius: 2mm; background: #f7f9fb; padding: 1.5mm 2mm 1.8mm 2mm; margin-bottom: 2mm;
  break-inside: avoid; }
.cap { font-size: 7.1pt; text-transform: uppercase; letter-spacing: .07em; color: #5a6b7a; font-weight: bold; margin-bottom: 1mm; }
.msg { white-space: pre-wrap; font-size: 7.25pt; line-height: 1.33; background: #fff; border: .25mm solid #dde4ea; border-radius: 1.6mm;
  padding: 1.4mm 1.9mm; }
.krow { display: flex; gap: 1mm; margin-top: 1mm; }
.key { flex: 1; text-align: center; font-size: 7.4pt; border: .25mm solid #9db4c7; background: #eaf2f9; border-radius: 1.2mm; padding: .7mm 1mm; }
.note { font-size: 7.3pt; color: #44525f; margin-top: 1.1mm; line-height: 1.3; }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 2mm; }
.pair .phone { margin-bottom: 0; }
.half .msg { font-size: 7.1pt; }
.fine { margin: 2.2mm 0 0 0; font-size: 7.6pt; color: #44525f; border-top: .3mm solid #c9d3dc; padding-top: 1.5mm; }
"""


# ══════════════════════════════════════════════════════════════════════════
# 3. Printing and the page checks
# ══════════════════════════════════════════════════════════════════════════
def chromium():
    for c in sorted(glob.glob("/opt/pw-browsers/chromium-*/chrome-linux/chrome"), reverse=True):
        if os.access(c, os.X_OK):
            return c
    if os.access("/opt/pw-browsers/chromium", os.X_OK):
        return "/opt/pw-browsers/chromium"
    for name in ("chromium", "chromium-browser", "google-chrome"):
        p = shutil.which(name)
        if p:
            return p
    die("no Chromium found (looked in /opt/pw-browsers and on PATH for chromium)")


def print_pdf(html_path, pdf_path):
    exe = chromium()
    pdf = pathlib.Path(pdf_path)
    if pdf.exists():
        pdf.unlink()  # a run that writes nothing can never leave the old PDF looking fresh
    p = subprocess.run([exe, "--headless=new", "--no-sandbox", "--disable-gpu", "--no-pdf-header-footer",
                        f"--print-to-pdf={pdf_path}", str(html_path)], capture_output=True, text=True)
    if p.returncode != 0 or not pdf.exists():
        sys.stderr.write(p.stderr[-3000:])
        die(f"Chromium could not print {html_path}")
    print("wrote", pdf_path)


def check_pdf(pdf_path):
    info = subprocess.run(["pdfinfo", str(pdf_path)], capture_output=True, text=True)
    m = re.search(r"^Pages:\s+(\d+)", info.stdout, re.M)
    if not m:
        die("pdfinfo could not read the PDF")
    if int(m.group(1)) != 1:
        die(f"the note must be ONE page; it is {m.group(1)}")
    text = subprocess.run(["pdftotext", "-layout", str(pdf_path), "-"], capture_output=True, text=True).stdout
    for must in ("What changes when you say", "Audit delta", "IDUMOTA", "AUDIT_UNIT.IDUMOTA = thans", "Before you say go",
                 "Send no made-up count", "Nothing is live until then"):
        if must not in text:
            die(f'the printed page lost the words "{must}"')
    print("page check: 1 page,", len(text.split()), "words")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--json")
    ap.add_argument("--save-json")
    ap.add_argument("--out-dir")
    ap.add_argument("--no-pdf", action="store_true")
    args = ap.parse_args()

    d = run_capture(args.json, args.save_json)
    check_capture(d)
    collect(d)
    doc = build(d)
    out = pathlib.Path(args.out_dir) if args.out_dir else DOCS
    out.mkdir(parents=True, exist_ok=True)
    hp = out / f"{NAME}.html"
    hp.write_text(doc, encoding="utf-8")
    print("wrote", hp)
    if not args.no_pdf:
        pp = out / f"{NAME}.pdf"
        print_pdf(hp, pp)
        check_pdf(pp)


if __name__ == "__main__":
    main()
