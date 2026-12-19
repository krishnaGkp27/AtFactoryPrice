#!/usr/bin/env python3
"""TRF-26 — the warehouse guide "Loading a transfer: complete bales and loose thans"
(docs/TRF-26_LOOSE_THANS_GUIDE.html + .pdf, A4, at most 2 pages, an infographic).

Rebuild (from telegram-ops-bot/, after any wording change in the transfer flow):
    python3 scripts/build-loose-thans-guide.py

How it works
  1. It runs `node scripts/trf-guide-capture/capture-loose.js` once. The run
     drives the bot's real code offline (fake Telegram that refuses what
     Telegram refuses, a fake Google Sheet under the REAL stock code, a fixed
     clock: Monday 14-Dec-2026, made-up stock and people named by their role)
     through the guide's worked example and prints every card the bot drew,
     as JSON.
  2. EVERY card on the pages is drawn from that JSON. No card text is kept
     in this file.
  3. Every button the page's own sentences name (btn) and every phrase they
     quote from a card (say) must be on a captured card, or the build stops.
  4. Checks that stop the build: see check_capture() and check_printed():
     no message was refused by the strict bot; the stock moved exactly as
     ticked (on the road after the approval, then at Lagos, nothing else
     touched); the AI was never asked; the order reads 3B + 9t; the next line
     opened by itself; the review of the second run carries the difference
     line; the tap count printed on page 1 is the count the capture measured;
     at most 2 pages and no empty page.
  5. Chromium prints the PDF; pdfinfo / pdftotext check it.

Worked example (every name is a role, every number made up): Admin One
orders everything of three lines from Kano office to Lagos for Customer A,
needed in 3 days. Dispatcher D loads it, Admin Two approves, Receiver R
receives it in two deliveries.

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
import shutil
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True   # no __pycache__ beside the scripts
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent / "trf-guide-capture"))
import guidekit as K  # noqa: E402

NAME = "TRF-26_LOOSE_THANS_GUIDE"
MAX_PAGES = 2
die = K.die


def run_capture(json_file=None, save_file=None):
    """Run capture-loose.js and return its JSON (guidekit.run_capture runs capture.js)."""
    if json_file:
        return json.loads(pathlib.Path(json_file).read_text(encoding="utf-8"))
    print("capture: node scripts/trf-guide-capture/capture-loose.js", file=sys.stderr)
    with tempfile.TemporaryFile(mode="w+b") as out:
        p = subprocess.run(["node", "scripts/trf-guide-capture/capture-loose.js"], cwd=str(K.BOT),
                           stdout=out, stderr=subprocess.PIPE, env=dict(os.environ), timeout=600)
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


def vis(c):
    return K.visible(c["text"], c.get("mode", ""))


def check_capture(d):
    c = d["cards"]
    if d.get("refused"):
        die(f"the strict bot refused a message: {d['refused']}")
    if d.get("intentCalls"):
        die("the AI text parser was reached")
    if d.get("stockMovedAsTicked") is not True or d.get("stockOnRoad") or d.get("stockAfterPart") or d.get("stockReceived"):
        die("the capture does not report that the stock moved exactly as ticked")
    if d.get("finalStatus") != "approved":
        die(f"the example transfer did not close as received: {d.get('finalStatus')}")
    if not isinstance(d.get("dispatcherTaps"), int) or d["dispatcherTaps"] != len(d.get("dispatcherTapLabels", [])):
        die("the capture did not measure the warehouse person's taps")
    if "· 3B + 9t" not in vis(c["orderReceipt"]):
        die("the order does not read 3B + 9t")
    if "line 2 of 3" not in vis(c["pick2"]) or "line 3 of 3" not in vis(c["pick3"]):
        die("the next line did not open by itself")
    if "⚠️ ordered 2B + 6t" not in vis(c["reviewDiffers"]):
        die("the review of a load that differs has no difference line")
    if "⚠️" in vis(c["review"]):
        die("the review of the load that matches the order carries a warning")
    for k in ("adminCardB", "adminCardT", "adminCardN", "receiverCard", "review", "seal"):
        if "Total thans: 24" not in vis(c[k]):
            die(f'the card "{k}" does not carry the total of thans')
    if "8803" in vis(c["receiverCard"]) or "8815" in vis(c["receiverCard"]):
        die("the receiver's card prints a loose than's bale number")


def line_of(c, needle):
    """The first line of a captured card (as the phone shows it) that holds `needle`."""
    for ln in vis(c).split("\n"):
        if needle in ln:
            return ln.strip()
    die(f'no line with "{needle}" on a captured card')


def build(d):
    C = K.Cards(d)
    c = C.get
    btn, say, card = C.btn, C.say, K.card

    def btn_start(prefix):
        """A button named by how it starts (its figure differs with the goods): one must be on a captured card."""
        if not any(lab.startswith(prefix) for lab in C.labels):
            die(f'the page names a button the bot did not draw: "{prefix} …"')
        return f'<span class="btn">{html.escape(prefix)}</span>'

    n_taps = d["dispatcherTaps"]

    def step(n, title, lead, right, cls=""):
        """One numbered step: the number and title, one or two short sentences, then the bot's cards."""
        return (f'<div class="step {cls}"><div class="shead"><div class="snum">{n}</div>'
                f'<div class="stitle">{title}</div></div><div class="slead">{lead}</div>'
                f'<div class="scards">{right}</div></div>')

    def snippet(label, lines):
        body = "<br>".join(html.escape(ln) for ln in lines)
        return f'<div class="snip"><div class="sniplab">{label}</div><div class="sniptxt">{body}</div></div>'

    # The legend's example figure, read from the order card.
    fig = say("2B + 6t")
    P = []

    # ── page 1: the warehouse person ────────────────────────────────────
    P.append(f"""
<div class="page">
<div class="brand">AtFactoryPrice · Black Panther bot · warehouse guide</div>
<h1>Loading a transfer: complete bales and loose thans</h1>

<div class="top">
  <div class="rule">
    <div class="rtitle">THE RULE</div>
    <div class="rbody">Tap what you load.</div>
    <div class="rline">A complete bale travels whole. It is never opened.</div>
    <div class="rline">Loose thans are counted.</div>
  </div>
  <div class="legend">
    <div class="ltitle">Read the signs</div>
    <div class="lrow"><span class="lsign">📦</span><span>{say("complete bale", bold=True)}: closed, every than inside.</span></div>
    <div class="lrow"><span class="lsign">🧵</span><span>{say("loose thans", bold=True)}: thans from an opened bale.</span></div>
    <div class="lrow"><span class="lfig">{fig}</span><span>= 2 complete bales and 6 loose thans.</span></div>
  </div>
</div>

<div class="grid">
{step(1, "Open your card. Accept.",
      f"The bot sends you the order. Tap {btn('✅ Accept & dispatch')}.",
      card(c("dispatcherCard")), "s1")}
{step(2, "Tap what you load, line by line.",
      f"Tap every complete bale you load ({btn('⬜ 📦 8801')}). "
      f"Then tap {btn('⬜ 🧵 All 6 loose thans')}. "
      f"Or tap one opened bale, or its {btn('➡️')} to tick single thans. "
      f"{say('Loaded:')} shows what you have. "
      "When the line matches the order, the next line opens by itself.",
      card(c("pick1Bales"), who="Line 1: two complete bales tapped"), "two")}
{step(3, "Read the review.",
      f"Check the totals, and the line that starts {say('Total thans')}. "
      f"If your load is less, more or another mix than the order, you see a line like {say('⚠️ ordered 2B + 6t')}. "
      "That is allowed. The admin sees it.",
      card(c("reviewDiffers"), who="A load that differs from the order"), "s3")}
{step(4, "Send the load photo.",
      f"Tap {btn('🚚 Dispatch')}, then send a photo of the load. "
      "An admin approves before the goods move.",
      card(c("photoPrompt")) + card(c("seal")), "two")}
</div>

<div class="ifs">
  <div class="count"><div>The whole load in this example:<br><b>{n_taps} taps</b> and <b>1 photo</b>.</div></div>
  <div class="if"><b>If a bale shows a lock</b> ({btn('🔒 📦 8802')}), it is held. Leave it.</div>
  <div class="if"><b>If you tapped wrong</b>, tap again to untick ({btn('✅ 📦 8801')} becomes {btn('⬜ 📦 8801')}).</div>
  <div class="if"><b>If you have fewer loose thans</b> than the card says, tap {btn('➡️')} beside the bale and tick the ones you have.</div>
</div>
</div>
""")

    # ── page 2: the admin, the receiver, the test ───────────────────────
    gray_t = line_of(c("adminCardT"), "3 - Gray")
    gray_n = [line_of(c("adminCardN"), "3 - Gray"), line_of(c("adminCardN"), "Bales: 8801"), line_of(c("adminCardN"), "Loose from: 8803")]
    P.append(f"""
<div class="page">
<div class="ph">What happens next</div>

<div class="cols">
  <div class="col">
    <div class="who">🛂 The admin approves</div>
    <div class="slead">A second admin checks the load and taps {btn('✅ Approve dispatch')}. Only then do the goods go on the road.
    {btn('🔁 Show in thans')} changes the view only. It changes nothing in the stock.</div>
    {card(c("adminCardB"), who="View 1: bales + thans")}
    {snippet("View 2 · after " + html.escape("🔁 Show in thans"), [gray_t])}
    {snippet("View 3 · after " + html.escape("🔁 Show bale numbers"), gray_n)}
  </div>
  <div class="col">
    <div class="who">📦 The receiver checks</div>
    <div class="slead">The receiver sees complete bales by number. Loose thans are one count, with no bale number.</div>
    {card(c("receiverCard"))}
  </div>
  <div class="col">
    <div class="who">☑️ Part delivery</div>
    <div class="slead">When only part arrives, tap {btn('📦 Only some arrived — tick them')}.
    Each complete bale is one tick. Each line's loose thans are one tick.</div>
    {card(c("tickList"), who="8801 and the Gray loose thans ticked")}
    <div class="slead small">An admin then taps {btn('🛂 Confirm Receipt 1')}. Only then do the goods count at the store.</div>
  </div>
</div>

<div class="test">
  <div class="ttitle">Test it once, with real goods</div>
  <ol>
    <li><b>An admin</b> opens 🚚 Transfer Stock, picks the store, a design with complete bales and an opened bale, taps {btn_start('✅ Everything')} (or picks the figures), the receiving store, the customer, the date, then {btn('✅ Send')}. <i>Look:</i> the order card counts in B + t.</li>
    <li><b>The warehouse person</b> taps {btn('✅ Accept & dispatch')}, then each complete bale and the loose thans actually loaded. <i>Look:</i> {say('Loaded:')} matches what is on the truck.</li>
    <li><b>The warehouse person</b> reads the review, taps {btn('🚚 Dispatch')} and sends the load photo. <i>Look:</i> the phone says {say('nothing moves until an admin approves', bold=False)}.</li>
    <li><b>An admin</b> opens the approval card, taps {btn('🔁 Show in thans')} and {btn('🔁 Show bale numbers')}, compares with the photo, taps {btn('✅ Approve dispatch')}.</li>
    <li><b>The receiver</b>, when part arrives: {btn('📦 Only some arrived — tick them')}, tick what is here, tap {btn_start('✅ Confirm')}, send a photo. <i>Look:</i> the rest stays on the road.</li>
    <li><b>An admin</b> taps {btn('🛂 Confirm Receipt 1')}, then {btn('✅ Confirm receipt')}. When the rest arrives, the receiver taps {btn('✅ Received')} and sends a photo; an admin confirms again.</li>
    <li><b>Everyone</b> checks that the line {say('Total thans')} is the same on the review, the admin's card and the receiver's card, and that the goods now show at the receiving store.</li>
  </ol>
</div>
</div>
""")

    title = "Loading a transfer: complete bales and loose thans"
    return (f"<!doctype html><html lang='en'><head><meta charset='utf-8'><title>{title}</title>"
            f"<style>{CSS}</style></head><body>{''.join(P)}</body></html>")


def check_printed(pdf_path, n_taps):
    """The tap count printed on page 1 is the one the capture measured."""
    if not shutil.which("pdftotext"):
        print("check: pdftotext not installed — the printed tap count NOT checked", file=sys.stderr)
        return
    t = subprocess.run(["pdftotext", "-f", "1", "-l", "1", str(pdf_path), "-"], capture_output=True, text=True).stdout
    found = re.findall(r"(\d+)\s+taps", t)
    if found != [str(n_taps)]:
        die(f"page 1 must print the measured tap count ({n_taps}) once; it prints {found}")


CSS = """
@page { size: A4; margin: 7mm 9mm; }
* { box-sizing: border-box; }
body { margin:0; font-family:"DejaVu Sans","Segoe UI",Arial,sans-serif; color:#16202a; font-size:10pt; line-height:1.32; background:#fff; }
.page { page-break-after: always; }
.page:last-child { page-break-after: auto; }
.brand { font-size:8pt; letter-spacing:2.2px; text-transform:uppercase; color:#7d8b99; font-weight:700; }
h1 { font-size:17.5pt; margin:.6mm 0 1.8mm; letter-spacing:-.4px; color:#0e2a47; line-height:1.15; }
.ph { font-size:15pt; font-weight:800; color:#0e2a47; border-bottom:2.4px solid #0e2a47; padding-bottom:1.2mm; margin:0 0 2.6mm; }
.top { display:flex; gap:4mm; margin-bottom:2.2mm; }
.rule { flex:1.1; border:2.4px solid #b8860b; background:#fffaf0; border-radius:4mm; padding:1.8mm 4mm; }
.rtitle { font-size:8.4pt; letter-spacing:2.4px; font-weight:800; color:#8a6508; }
.rbody { font-size:16pt; font-weight:800; color:#1d1502; margin:.6mm 0 .8mm; }
.rline { font-size:11pt; font-weight:600; color:#3a3222; }
.legend { flex:1; border:1px solid #cfdae4; background:#f4f7fa; border-radius:4mm; padding:1.8mm 4mm; }
.ltitle { font-weight:800; color:#0e2a47; margin-bottom:1mm; }
.lrow { display:flex; align-items:center; gap:2mm; margin:.8mm 0; font-size:10pt; }
.lsign { font-size:15pt; width:8mm; text-align:center; }
.lfig { background:#0e2a47; color:#fff; border-radius:1.6mm; padding:.4mm 1.8mm; font-weight:800; white-space:nowrap; }
.lfig b { color:#fff; }
.grid { display:grid; grid-template-columns:1fr 1fr; gap:2mm 4mm; }
.step { border-top:2px solid #0e2a47; padding-top:1.6mm; page-break-inside:avoid; }
.shead { display:flex; align-items:center; gap:2mm; }
.snum { flex:0 0 10mm; width:10mm; height:10mm; line-height:10mm; text-align:center; border-radius:5mm; background:#0e2a47; color:#fff; font-weight:800; font-size:15pt; }
.stitle { font-size:12.5pt; font-weight:800; color:#0e2a47; line-height:1.15; }
.slead { margin-top:1.2mm; color:#26333f; font-size:9.8pt; }
.slead.small { font-size:9pt; margin-top:1mm; }
.scards { margin-top:1.4mm; }
.count { flex:0 0 27%; text-align:center; font-size:10.5pt; background:#e5f4ec; border:1px solid #8ecfae; border-radius:3mm; padding:1.4mm; display:flex; flex-direction:column; justify-content:center; }
.ifs { display:flex; gap:2mm; margin-top:2mm; }
.if { flex:1; font-size:9pt; background:#eef6ff; border-left:3px solid #1d6fa5; border-radius:0 2mm 2mm 0; padding:1.6mm 2.4mm; font-size:9.4pt; }
.btn { display:inline-block; background:#eef3f8; border:1px solid #cfdae4; border-radius:1.4mm; padding:0 1.1mm; font-size:9pt; font-weight:600; white-space:nowrap; }
.tg { background:#0e1621; border-radius:3mm; padding:1.4mm; margin-bottom:1.6mm; page-break-inside:avoid; }
.tgwho { color:#8fa3b5; font-size:7.2pt; margin:0 0 .8mm .6mm; }
.bubble { background:#182533; border-radius:2.4mm; padding:1.8mm 2.4mm 1mm; }
.txt { color:#e9eef3; font-size:7.8pt; line-height:1.3; overflow-wrap:anywhere; }
.txt b { color:#fff; }
.txt i { color:#8fa3b5; }
.txt code { font-family:"DejaVu Sans Mono",monospace; color:#a9c7e4; }
.time { text-align:right; color:#6d8298; font-size:6.6pt; margin-top:.4mm; }
.krow { display:flex; gap:1mm; margin-top:.9mm; }
.kbtn { flex:1; background:#22303f; color:#e9eef3; text-align:center; font-size:7.4pt; padding:.8mm .5mm; border-radius:1.6mm; }
.cols { display:flex; gap:3mm; }
.col { flex:1; }
.who { font-size:11.5pt; font-weight:800; color:#0e2a47; }
.col .tg { margin-top:1.6mm; }
.snip { border:1px solid #cfdae4; border-radius:2mm; background:#f4f7fa; padding:1.2mm 2.4mm; margin-bottom:1.6mm; }
.sniplab { font-size:8pt; font-weight:700; color:#4a5866; }
.sniptxt { font-family:"DejaVu Sans Mono",monospace; font-size:8pt; white-space:pre-wrap; color:#16202a; }
.test { margin-top:2.4mm; border:2px solid #0e2a47; border-radius:3.4mm; padding:2.2mm 4mm 1mm; page-break-inside:avoid; }
.ttitle { font-size:13pt; font-weight:800; color:#0e2a47; }
.test ol { margin:1mm 0 1mm; padding-left:6mm; }
.test li { margin-bottom:1mm; font-size:9.6pt; }
.test i { color:#1d6fa5; font-style:normal; font-weight:700; }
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
    check_printed(pdf_path, d["dispatcherTaps"])
    print(f"wrote {pdf_path} ({pages} pages)")


if __name__ == "__main__":
    main()
