"""Shared pieces of the two transfer guides' build scripts.

    scripts/build-transfer-request-guide.py  → docs/TRF_TRANSFER_REQUEST_GUIDE.{html,pdf}
    scripts/build-transfer-receipt-guide.py  → docs/TRF-21_PARTIAL_RECEIPT_GUIDE.{html,pdf}

Both run scripts/trf-guide-capture/capture.js (the bot's real code, offline,
on made-up stock and people) and draw every Telegram card from its JSON. This
module holds what they share: running the capture, reading legacy Telegram
Markdown the way Telegram reads it, the checks that stop a build when the
page's words name a button or a phrase the bot did not draw, and printing /
checking the PDF.

Standard library only (plus node, Chromium, pdfinfo / pdftotext).
"""
import html
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

BOT = pathlib.Path(__file__).resolve().parents[2]
DOCS = BOT / "docs"


def die(msg):
    sys.stderr.write(f"\nBUILD STOPPED: {msg}\n")
    raise SystemExit(1)


# ══════════════════════════════════════════════════════════════════════════
# 1. The capture
# ══════════════════════════════════════════════════════════════════════════
def run_capture(guide, json_file=None, save_file=None):
    """Run the capture for `guide` ('request' | 'receipt') and return its JSON."""
    if json_file:
        return json.loads(pathlib.Path(json_file).read_text(encoding="utf-8"))
    print(f"capture: node scripts/trf-guide-capture/capture.js {guide}", file=sys.stderr)
    with tempfile.TemporaryFile(mode="w+b") as out:
        p = subprocess.run(["node", "scripts/trf-guide-capture/capture.js", guide], cwd=str(BOT),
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


class Cards:
    """The captured cards, and the checks on what the page's words quote."""

    def __init__(self, doc, extra=()):
        self.doc = doc
        self.cards = doc.get("cards", {})
        self.labels = set()
        self.texts = []
        for c in list(self.cards.values()) + [c for c in extra if c]:
            self._add(c)

    def _add(self, c):
        self.texts.append(visible(c["text"], c.get("mode", "")))
        for row in c.get("buttons", []):
            self.labels.update(row)

    def get(self, name):
        if name not in self.cards:
            die(f'the guide needs the card "{name}", which is missing from the capture')
        return self.cards[name]

    def btn(self, label):
        """A button the page's words name: it must be on a captured card."""
        if label not in self.labels:
            die(f'the page names a button the bot did not draw: "{label}"')
        return f'<span class="btn">{html.escape(label)}</span>'

    def say(self, phrase, bold=True):
        """A phrase the page's words quote from a card: it must be on a captured card (as the person sees it)."""
        if not any(phrase in t for t in self.texts):
            die(f'the page quotes "{phrase}", which is on no captured card')
        e = html.escape(phrase)
        return f"<b>{e}</b>" if bold else e


# ══════════════════════════════════════════════════════════════════════════
# 2. Legacy Telegram Markdown, read the way Telegram reads it
#    (a port of test/helpers/telegramMarkdown.js#parse)
# ══════════════════════════════════════════════════════════════════════════
def _parse(s):
    """[(kind, text, url)] runs: kind = '' | bold | italic | code | pre | text_link."""
    runs, plain, i, n = [], "", 0, len(s)
    while i < n:
        c = s[i]
        if c == "\\" and i + 1 < n and s[i + 1] in "_*`[":
            plain += s[i + 1]
            i += 2
            continue
        if c not in "_*`[":
            plain += c
            i += 1
            continue
        end = "]" if c == "[" else c
        pre = False
        i += 1
        if c == "`" and s[i:i + 2] == "``":
            pre = True
            i += 2
        body = ""
        while i < n and (s[i] != end or (pre and s[i + 1:i + 3] != "``")):
            body += s[i]
            i += 1
        if i >= n:
            die(f"a captured card does not parse as Telegram Markdown: {s!r}")
        i += 3 if pre else 1
        if plain:
            runs.append(("", plain, None))
            plain = ""
        if c == "[":
            if i < n and s[i] == "(":
                close = s.find(")", i)
                if close == -1:
                    runs.append(("", body + s[i:], None))
                    i = n
                else:
                    runs.append(("text_link", body, s[i + 1:close]))
                    i = close + 1
            else:
                runs.append(("", body, None))
            continue
        kind = {"*": "bold", "_": "italic", "`": "pre" if pre else "code"}[c]
        if body:
            runs.append((kind, body, None))
    if plain:
        runs.append(("", plain, None))
    return runs


def visible(text, mode="Markdown"):
    if mode != "Markdown":
        return text
    return "".join(t for _, t, _ in _parse(text))


def md(text, mode="Markdown"):
    """The card's text as the phone shows it, in HTML."""
    if mode != "Markdown":
        return html.escape(text).replace("\n", "<br>")
    out = []
    for kind, t, url in _parse(text):
        e = html.escape(t)
        if kind == "bold":
            e = f"<b>{e}</b>"
        elif kind == "italic":
            e = f"<i>{e}</i>"
        elif kind in ("code", "pre"):
            e = f"<code>{e}</code>"
        elif kind == "text_link":
            e = f'<span class="link">{e}</span>'
        out.append(e)
    return "".join(out).replace("\n", "<br>")


def card(c, time="09:41", who=None, me=False, photo=None, note=None):
    """One Telegram message drawn from a captured card {text, buttons, mode}."""
    p = ['<div class="tg">']
    if who:
        p.append(f'<div class="tgwho">{html.escape(who)}</div>')
    p.append('<div class="bubble me">' if me else '<div class="bubble">')
    if photo:
        p.append(f'<div class="pic">{photo}</div>')
    if c.get("text"):
        p.append(f'<div class="txt">{md(c["text"], c.get("mode", ""))}</div>')
    p.append(f'<div class="time">{time}</div></div>')
    for row in c.get("buttons", []):
        p.append('<div class="krow">' + "".join(f'<div class="kbtn">{html.escape(b)}</div>' for b in row) + "</div>")
    p.append("</div>")
    if note:
        p.append(f'<div class="cardnote">{note}</div>')
    return "".join(p)


def typed(text, time="09:40", who=None):
    """A message the person types (right-hand bubble)."""
    return card({"text": text, "buttons": [], "mode": ""}, time=time, who=who, me=True)


# ══════════════════════════════════════════════════════════════════════════
# 3. Printing and checking the PDF
# ══════════════════════════════════════════════════════════════════════════
def chromium():
    for c in [os.environ.get("CHROMIUM"), shutil.which("chromium"), shutil.which("chromium-browser"),
              shutil.which("google-chrome"), *sorted(pathlib.Path("/opt/pw-browsers").glob("chromium-*/chrome-linux*/chrome"))]:
        if c and pathlib.Path(c).exists():
            return str(c)
    die("no Chromium found (set CHROMIUM=/path/to/chrome)")


def print_pdf(html_path, pdf_path):
    p = subprocess.run([chromium(), "--headless", "--no-sandbox", "--disable-gpu", "--no-pdf-header-footer",
                        f"--print-to-pdf={pdf_path}", str(html_path)], capture_output=True, timeout=180)
    if p.returncode != 0 or not pathlib.Path(pdf_path).exists():
        sys.stderr.write(p.stderr.decode("utf-8", "replace")[-2000:])
        die("Chromium did not print the PDF")


def check_pdf(pdf_path, max_pages):
    """Page count within the limit and no page without text. Returns the page count."""
    if not shutil.which("pdfinfo"):
        print("check: pdfinfo not installed — page count NOT checked", file=sys.stderr)
        return None
    info = subprocess.run(["pdfinfo", str(pdf_path)], capture_output=True, text=True).stdout
    m = re.search(r"^Pages:\s+(\d+)", info, re.M)
    if not m:
        die("pdfinfo did not report a page count")
    pages = int(m.group(1))
    if pages > max_pages:
        die(f"the PDF has {pages} pages; at most {max_pages} are allowed")
    if shutil.which("pdftotext"):
        for n in range(1, pages + 1):
            t = subprocess.run(["pdftotext", "-f", str(n), "-l", str(n), str(pdf_path), "-"],
                               capture_output=True, text=True).stdout
            if len(t.strip()) < 40:
                die(f"page {n} of the PDF is empty")
    else:
        print("check: pdftotext not installed — empty pages NOT checked", file=sys.stderr)
    return pages
