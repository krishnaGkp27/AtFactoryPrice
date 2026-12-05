#!/usr/bin/env python3
"""
CAT-T2 — builds docs/SAMPLE_CATALOGUE_COUNT_TEMPLATE.xlsx: the sheet an office
fills in to report the sample catalogues of ONE place (owner, 05-Dec-2026: "I
want sheet where I need to update the sample catalogue in places. Give me
template for my office staff").

What the bot keeps (nothing here changes it):
  CatalogStock   Design | CatalogSize | Warehouse | TotalQty | InOfficeQty |
                 WithCustomersQty | WithMarketersQty | UpdatedAt
                 one row per design x size (Big / Small) x place
  CatalogLedger  one row per hand-out (who holds what)

The workbook:
  HOW TO FILL   the steps, the colours, one worked example
  COUNT         one line per design: how many Big and Small are in the office
                now (typed); with customers / with marketers / total fill by
                themselves from sheet OUT
  OUT           one line per person holding a catalogue: design, size, how
                many, customer or marketer, name, phone, date given
  FOR THE BOT   the same count as rows of the CatalogStock tab, same columns,
                same order, no gaps (formulas only; nobody types here)
  CALC          hidden working sheet behind FOR THE BOT

Rules the formulas keep:
  - a design is compared as trimmed text, so a space typed after it, 9006
    typed as a number on one sheet and as text on the other, or 202/201 never
    split one design in two or get read as a date;
  - a Check that says OK means the line is counted; anything else names what
    to correct;
  - FOR THE BOT lists a design + size once its in-office cell is typed (0
    included) or a copy is out, and stays empty until the Place is chosen.

Every formula is an Excel-2007 one (SUMPRODUCT, INDEX, SMALL, IFERROR, TRIM,
TEXT), so the file works the same in Excel, Google Sheets, WPS and LibreOffice.

Offline, zero credentials. Needs openpyxl (pip install openpyxl).
Usage:
  python3 scripts/build-catalogue-count-template.py            # writes docs/SAMPLE_CATALOGUE_COUNT_TEMPLATE.xlsx
  python3 scripts/build-catalogue-count-template.py --out <path>
  python3 scripts/build-catalogue-count-template.py --places "Lagos,IDUMOTA,Kano office,New store"
"""

import argparse
import os

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Protection, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.pagebreak import Break

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_OUT = os.path.join(HERE, '..', 'docs', 'SAMPLE_CATALOGUE_COUNT_TEMPLATE.xlsx')

# The words the bot itself uses. A place is spelled as the Inventory sheet
# spells its warehouse; a size is the bot's own Big / Small.
DEFAULT_PLACES = ['Lagos', 'IDUMOTA', 'Kano office']
SIZES = ['Big', 'Small']
HOLDERS = ['Customer', 'Marketer']
# The CatalogStock header, in the bot's order (catalogStockRepository.HEADERS).
BOT_HEADERS = ['Design', 'CatalogSize', 'Warehouse', 'TotalQty', 'InOfficeQty',
               'WithCustomersQty', 'WithMarketersQty', 'UpdatedAt']

DESIGN_ROWS = 100          # lines on COUNT
OUT_ROWS = 200             # lines on OUT
COUNT_FIRST = 5            # first data row on COUNT (rows 3-4 are the header)
COUNT_LAST = COUNT_FIRST + DESIGN_ROWS - 1
OUT_FIRST = 4              # first data row on OUT (row 3 is the header)
OUT_LAST = OUT_FIRST + OUT_ROWS - 1
BOT_HEAD = 5               # header row on FOR THE BOT
BOT_FIRST = BOT_HEAD + 1   # first data row on FOR THE BOT
LINES = DESIGN_ROWS * 2    # one Big and one Small line per design
CALC_FIRST = 2
CALC_LAST = CALC_FIRST + LINES - 1

PLACE_CELL = '$C$2'        # COUNT: the place
DATE_CELL = '$I$2'         # COUNT: the date counted

FONT = 'Arial'
YELLOW = PatternFill('solid', start_color='FFF2CC')   # you type here
GREY = PatternFill('solid', start_color='EDEDED')     # fills by itself
HEAD = PatternFill('solid', start_color='1F3864')
BAND = PatternFill('solid', start_color='D9E2F3')
THIN = Side(style='thin', color='808080')
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
UNLOCKED = Protection(locked=False)


def font(**kw):
    return Font(name=FONT, size=kw.pop('size', 10), **kw)


def put(ws, ref, value=None, *, bold=False, size=10, fill=None, color=None, align='left',
        wrap=False, border=True, fmt=None, unlocked=False, italic=False, valign='center', indent=0):
    """Write one cell with the house look. Returns the cell."""
    c = ws[ref]
    if value is not None:
        c.value = value
    c.font = font(bold=bold, size=size, color=color, italic=italic)
    c.alignment = Alignment(horizontal=align, vertical=valign, wrap_text=wrap, indent=indent)
    if fill is not None:
        c.fill = fill
    if border:
        c.border = BOX
    if fmt:
        c.number_format = fmt
    if unlocked:
        c.protection = UNLOCKED
    return c


def head(ws, ref, text, **kw):
    return put(ws, ref, text, bold=True, fill=HEAD, color='FFFFFF', align='center', wrap=True, **kw)


def label(ws, ref, text):
    """A field's name beside its box: right-aligned, one space off the border."""
    return put(ws, ref, text, bold=True, align='right', border=False, indent=1)


def box_range(ws, rng):
    """Borders on every cell of a merged range (a merge keeps only the anchor's value)."""
    for row in ws[rng]:
        for c in row:
            c.border = BOX


def protect(ws):
    """Lock the formulas, leave the yellow cells open. No password: it guards
    against a slip of the finger, not against a person."""
    ws.protection.sheet = True
    ws.protection.formatColumns = False   # widening a column stays allowed
    ws.protection.formatRows = False


def print_setup(ws, title_rows, landscape=True):
    ws.page_setup.orientation = 'landscape' if landscape else 'portrait'
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.print_title_rows = title_rows
    ws.page_margins.left = ws.page_margins.right = 0.4
    ws.page_margins.top = ws.page_margins.bottom = 0.5
    ws.oddFooter.center.text = '&A  ·  page &P of &N'
    ws.oddFooter.center.size = 8


def t(ref):
    """A cell or range as trimmed text."""
    return f'TRIM({ref}&"")'


COUNT_DESIGNS = f'$B${COUNT_FIRST}:$B${COUNT_LAST}'


# ── COUNT ──────────────────────────────────────────────────────────────────
def out_sum(row, size, holder):
    """Catalogues of this line's design and size that sheet OUT lists with a
    customer / a marketer."""
    return (f'=IF({t(f"$B{row}")}="","",SUMPRODUCT('
            f'({t(f"OUT!$B${OUT_FIRST}:$B${OUT_LAST}")}={t(f"$B{row}")})'
            f'*({t(f"OUT!$C${OUT_FIRST}:$C${OUT_LAST}")}="{size}")'
            f'*({t(f"OUT!$E${OUT_FIRST}:$E${OUT_LAST}")}="{holder}"),'
            f'OUT!$D${OUT_FIRST}:$D${OUT_LAST}))')


def count_check(r):
    """What is wrong with this line, or OK. The order is the order a person
    would correct it in."""
    return (f'=IF({t(f"$B{r}")}="",IF(COUNTA(C{r},G{r},L{r})=0,"","Write the design"),'
            f'IF(OR({PLACE_CELL}="",{DATE_CELL}=""),"Write Place and Date at the top",'
            f'IF(OR(C{r}="",G{r}=""),"Write Big and Small (0 if none)",'
            f'IF(OR(NOT(ISNUMBER(C{r})),NOT(ISNUMBER(G{r}))),"Whole numbers only",'
            f'IF(OR(C{r}<0,G{r}<0,C{r}<>INT(C{r}),G{r}<>INT(G{r})),"Whole numbers only",'
            f'IF(SUMPRODUCT(--({t(COUNT_DESIGNS)}={t(f"$B{r}")}))>1,"Design written twice","OK"))))))')


def build_count(ws, places):
    ws.title = 'COUNT'
    widths = {'A': 5, 'B': 14, 'C': 11, 'D': 11, 'E': 12, 'F': 9, 'G': 11, 'H': 11, 'I': 11, 'J': 9, 'K': 30, 'L': 24}
    for col, w in widths.items():
        ws.column_dimensions[col].width = w

    ws.merge_cells('A1:L1')
    put(ws, 'A1', 'SAMPLE CATALOGUE COUNT   ·   one file for one place   ·   type in the yellow cells only',
        bold=True, size=12, border=False)
    ws.row_dimensions[1].height = 22

    ws.merge_cells('A2:B2')
    label(ws, 'A2', 'Place')
    ws.merge_cells('C2:D2')
    put(ws, 'C2', fill=YELLOW, unlocked=True, bold=True)
    box_range(ws, 'C2:D2')
    label(ws, 'E2', 'Your name')
    ws.merge_cells('F2:G2')
    put(ws, 'F2', fill=YELLOW, unlocked=True)
    box_range(ws, 'F2:G2')
    label(ws, 'H2', 'Date')
    ws.merge_cells('I2:J2')
    put(ws, 'I2', fill=YELLOW, unlocked=True, fmt='dd-mmm-yyyy')
    box_range(ws, 'I2:J2')
    put(ws, 'K2', 'Grey cells fill by themselves.', italic=True, border=False, indent=1)
    ws.row_dimensions[2].height = 22

    # Two header rows: the size on top, what is counted beneath.
    merged = ('A3:A4', 'B3:B4', 'K3:K4', 'L3:L4', 'C3:F3', 'G3:J3')
    for ref in merged:
        ws.merge_cells(ref)
    head(ws, 'A3', 'No.')
    head(ws, 'B3', 'Design')
    head(ws, 'C3', 'BIG catalogues')
    head(ws, 'G3', 'SMALL catalogues')
    head(ws, 'K3', 'Check')
    head(ws, 'L3', 'Remark')
    for cols in ('CDEF', 'GHIJ'):
        for col, text in zip(cols, ('In office now', 'With customers', 'With marketers', 'Total')):
            head(ws, f'{col}4', text)
    for ref in merged:
        box_range(ws, ref)
    ws.row_dimensions[3].height = 18
    ws.row_dimensions[4].height = 30

    for i in range(DESIGN_ROWS):
        r = COUNT_FIRST + i
        ws.row_dimensions[r].height = 18
        blank = f'{t(f"$B{r}")}=""'
        put(ws, f'A{r}', i + 1, align='center', fill=GREY)
        put(ws, f'B{r}', fill=YELLOW, unlocked=True, fmt='@', bold=True)
        put(ws, f'C{r}', fill=YELLOW, unlocked=True, align='center', fmt='0')
        put(ws, f'D{r}', out_sum(r, 'Big', 'Customer'), fill=GREY, align='center', fmt='0')
        put(ws, f'E{r}', out_sum(r, 'Big', 'Marketer'), fill=GREY, align='center', fmt='0')
        put(ws, f'F{r}', f'=IF({blank},"",SUM(C{r}:E{r}))', fill=GREY, align='center', fmt='0', bold=True)
        put(ws, f'G{r}', fill=YELLOW, unlocked=True, align='center', fmt='0')
        put(ws, f'H{r}', out_sum(r, 'Small', 'Customer'), fill=GREY, align='center', fmt='0')
        put(ws, f'I{r}', out_sum(r, 'Small', 'Marketer'), fill=GREY, align='center', fmt='0')
        put(ws, f'J{r}', f'=IF({blank},"",SUM(G{r}:I{r}))', fill=GREY, align='center', fmt='0', bold=True)
        put(ws, f'K{r}', count_check(r), fill=GREY)
        put(ws, f'L{r}', fill=YELLOW, unlocked=True)

    tr = COUNT_LAST + 1
    ws.merge_cells(f'A{tr}:B{tr}')
    put(ws, f'A{tr}', 'TOTAL', bold=True, fill=BAND, align='right', indent=1)
    box_range(ws, f'A{tr}:B{tr}')
    for col in 'CDEFGHIJ':
        put(ws, f'{col}{tr}', f'=SUM({col}{COUNT_FIRST}:{col}{COUNT_LAST})', bold=True, fill=BAND, align='center', fmt='0')
    put(ws, f'K{tr}', fill=BAND)
    put(ws, f'L{tr}', fill=BAND)

    # Only a place the bot knows: another spelling would be a second place there.
    place = DataValidation(type='list', formula1='"' + ','.join(places) + '"', allow_blank=True)
    place.errorStyle = 'stop'
    place.errorTitle = 'Place'
    place.error = 'Choose the place from the list. If your place is not in the list, tell the admin.'
    place.promptTitle = 'Place'
    place.prompt = 'Choose the place this count is for.'
    place.showErrorMessage = place.showInputMessage = True
    ws.add_data_validation(place)
    place.add('C2')

    whole = DataValidation(type='whole', operator='greaterThanOrEqual', formula1='0', allow_blank=True)
    whole.errorTitle = 'Number'
    whole.error = 'Write a whole number: 0, 1, 2, 3 ...'
    whole.showErrorMessage = True
    ws.add_data_validation(whole)
    whole.add(f'C{COUNT_FIRST}:C{COUNT_LAST}')
    whole.add(f'G{COUNT_FIRST}:G{COUNT_LAST}')

    ws.freeze_panes = f'C{COUNT_FIRST}'
    print_setup(ws, '1:4')
    protect(ws)


# ── OUT ────────────────────────────────────────────────────────────────────
def out_check(r):
    design_on_count = f'SUMPRODUCT(--({t("COUNT!" + COUNT_DESIGNS)}={t(f"B{r}")}))'
    size_ok = ','.join(f'{t(f"C{r}")}<>"{s}"' for s in SIZES)
    holder_ok = ','.join(f'{t(f"E{r}")}<>"{h}"' for h in HOLDERS)
    return (f'=IF({t(f"B{r}")}="",IF(COUNTA(C{r}:I{r})=0,"","Write the design"),'
            f'IF({design_on_count}=0,"Add this design on sheet COUNT",'
            f'IF(OR(C{r}="",D{r}="",E{r}="",{t(f"F{r}")}=""),"Fill size, how many, given to and name",'
            f'IF(OR(AND({size_ok}),AND({holder_ok})),"Choose size and given to from the list",'
            f'IF(NOT(ISNUMBER(D{r})),"How many: a whole number",'
            f'IF(OR(D{r}<1,D{r}<>INT(D{r})),"How many: a whole number","OK"))))))')


def build_out(ws):
    ws.title = 'OUT'
    widths = {'A': 5, 'B': 14, 'C': 9, 'D': 10, 'E': 12, 'F': 28, 'G': 18, 'H': 14, 'I': 22, 'J': 36}
    for col, w in widths.items():
        ws.column_dimensions[col].width = w

    ws.merge_cells('A1:J1')
    put(ws, 'A1', 'CATALOGUES OUT WITH PEOPLE   ·   one line for each person, design and size',
        bold=True, size=12, border=False)
    ws.row_dimensions[1].height = 22
    ws.merge_cells('A2:B2')
    label(ws, 'A2', 'Place')
    ws.merge_cells('C2:E2')
    put(ws, 'C2', f'=IF(COUNT!{PLACE_CELL}="","",COUNT!{PLACE_CELL})', fill=GREY, bold=True)
    box_range(ws, 'C2:E2')
    put(ws, 'F2', 'The place comes from sheet COUNT.', italic=True, border=False, indent=1)
    ws.row_dimensions[2].height = 22

    heads = ['No.', 'Design', 'Size', 'How many', 'Given to', 'Name', 'Phone', 'Date given', 'Remark', 'Check']
    for i, text in enumerate(heads):
        head(ws, f'{get_column_letter(i + 1)}3', text)
    ws.row_dimensions[3].height = 22

    for i in range(OUT_ROWS):
        r = OUT_FIRST + i
        ws.row_dimensions[r].height = 18
        put(ws, f'A{r}', i + 1, align='center', fill=GREY)
        put(ws, f'B{r}', fill=YELLOW, unlocked=True, fmt='@', bold=True)
        put(ws, f'C{r}', fill=YELLOW, unlocked=True, align='center')
        put(ws, f'D{r}', fill=YELLOW, unlocked=True, align='center', fmt='0')
        put(ws, f'E{r}', fill=YELLOW, unlocked=True, align='center')
        put(ws, f'F{r}', fill=YELLOW, unlocked=True)
        put(ws, f'G{r}', fill=YELLOW, unlocked=True, fmt='@')
        put(ws, f'H{r}', fill=YELLOW, unlocked=True, fmt='dd-mmm-yyyy', align='center')
        put(ws, f'I{r}', fill=YELLOW, unlocked=True)
        put(ws, f'J{r}', out_check(r), fill=GREY)

    size = DataValidation(type='list', formula1='"' + ','.join(SIZES) + '"', allow_blank=True)
    size.errorTitle = 'Size'
    size.error = 'Choose Big or Small.'
    size.showErrorMessage = True
    ws.add_data_validation(size)
    size.add(f'C{OUT_FIRST}:C{OUT_LAST}')

    holder = DataValidation(type='list', formula1='"' + ','.join(HOLDERS) + '"', allow_blank=True)
    holder.errorTitle = 'Given to'
    holder.error = 'Choose Customer or Marketer.'
    holder.showErrorMessage = True
    ws.add_data_validation(holder)
    holder.add(f'E{OUT_FIRST}:E{OUT_LAST}')

    qty = DataValidation(type='whole', operator='greaterThanOrEqual', formula1='1', allow_blank=True)
    qty.errorTitle = 'How many'
    qty.error = 'Write a whole number: 1, 2, 3 ...'
    qty.showErrorMessage = True
    ws.add_data_validation(qty)
    qty.add(f'D{OUT_FIRST}:D{OUT_LAST}')

    ws.freeze_panes = f'C{OUT_FIRST}'
    print_setup(ws, '1:3')
    protect(ws)


# ── CALC (hidden) and FOR THE BOT ──────────────────────────────────────────
def build_calc(ws):
    """One line per design and size, in COUNT's order: Big then Small. Column A
    carries the line's number when the line belongs on FOR THE BOT — the place
    is chosen, the design is written, and its in-office cell is typed (0
    included) or a copy is out — else nothing. FOR THE BOT lists the numbered
    lines only, so it has no gaps."""
    ws.title = 'CALC'
    for i, text in enumerate(['Line', *BOT_HEADERS]):
        put(ws, f'{get_column_letter(i + 1)}1', text, bold=True)
    for n in range(1, LINES + 1):
        r = CALC_FIRST + n - 1
        src = COUNT_FIRST + (n - 1) // 2
        big = n % 2 == 1
        office, cust, mkt, total = ('C', 'D', 'E', 'F') if big else ('G', 'H', 'I', 'J')
        ws[f'A{r}'] = (f'=IF(AND(COUNT!{PLACE_CELL}<>"",{t(f"COUNT!$B{src}")}<>"",'
                       f'OR(COUNT!{office}{src}<>"",N(COUNT!{total}{src})>0)),{n},"")')
        ws[f'B{r}'] = f'=IF($A{r}="","",{t(f"COUNT!$B{src}")})'
        ws[f'C{r}'] = f'=IF($A{r}="","","{"Big" if big else "Small"}")'
        ws[f'D{r}'] = f'=IF($A{r}="","",{t(f"COUNT!{PLACE_CELL}")})'
        ws[f'E{r}'] = f'=IF($A{r}="","",N(COUNT!{total}{src}))'
        ws[f'F{r}'] = f'=IF($A{r}="","",N(COUNT!{office}{src}))'
        ws[f'G{r}'] = f'=IF($A{r}="","",N(COUNT!{cust}{src}))'
        ws[f'H{r}'] = f'=IF($A{r}="","",N(COUNT!{mkt}{src}))'
        ws[f'I{r}'] = (f'=IF($A{r}="","",IF(COUNT!{DATE_CELL}="","",'
                       f'IF(ISNUMBER(COUNT!{DATE_CELL}),TEXT(COUNT!{DATE_CELL},"yyyy-mm-dd"),COUNT!{DATE_CELL}&"")))')
    ws.sheet_state = 'hidden'
    ws.protection.sheet = True


def build_bot(ws):
    ws.title = 'FOR THE BOT'
    widths = {'A': 14, 'B': 13, 'C': 16, 'D': 10, 'E': 13, 'F': 19, 'G': 19, 'H': 14}
    for col, w in widths.items():
        ws.column_dimensions[col].width = w
    ws.merge_cells('A1:H1')
    put(ws, 'A1', 'FOR THE ADMIN   ·   nobody types on this sheet', bold=True, size=12, border=False)
    ws.merge_cells('A2:H2')
    put(ws, 'A2', 'The count of sheet COUNT as rows of the bot\'s CatalogStock tab: same columns, same order. '
        'One design + size + place is ONE row there.', border=False, wrap=True, valign='top')
    ws.row_dimensions[2].height = 30
    # One line that says whether the count can be used.
    count_k = f'COUNT!$K${COUNT_FIRST}:$K${COUNT_LAST}'
    out_j = f'OUT!$J${OUT_FIRST}:$J${OUT_LAST}'
    bad = (f'(SUMPRODUCT(--({count_k}<>""),--({count_k}<>"OK"))'
           f'+SUMPRODUCT(--({out_j}<>""),--({out_j}<>"OK")))')
    ws.merge_cells('A3:H3')
    put(ws, 'A3', (f'=IF(COUNTIF({count_k},"OK")+{bad}=0,"",'
                   f'IF({bad}>0,"NOT READY: "&{bad}&" line(s) on COUNT or OUT do not say OK.",'
                   f'"READY: every Check says OK."))'), bold=True, border=False)
    for i, text in enumerate(BOT_HEADERS):
        head(ws, f'{get_column_letter(i + 1)}{BOT_HEAD}', text)
    lines = f'CALC!$A${CALC_FIRST}:$A${CALC_LAST}'
    for k in range(1, LINES + 1):
        r = BOT_FIRST + k - 1
        for i in range(len(BOT_HEADERS)):
            col = get_column_letter(i + 1)
            src = get_column_letter(i + 2)   # CALC holds the same fields one column to the right
            put(ws, f'{col}{r}', f'=IFERROR(INDEX(CALC!${src}${CALC_FIRST}:${src}${CALC_LAST},SMALL({lines},{k})),"")',
                fill=GREY, align='left' if i < 3 or i == 7 else 'center')
    ws.freeze_panes = f'A{BOT_FIRST}'
    print_setup(ws, None, landscape=False)
    # A whole-file print gives this sheet one short page, not 200 empty lines.
    ws.print_area = f'A1:H{BOT_HEAD}'
    protect(ws)


# ── HOW TO FILL ────────────────────────────────────────────────────────────
def build_guide(ws, places):
    ws.title = 'HOW TO FILL'
    for col, w in {'A': 4, 'B': 16, 'C': 13, 'D': 13, 'E': 13, 'F': 21, 'G': 17, 'H': 13}.items():
        ws.column_dimensions[col].width = w
    row = [1]

    def line(text='', *, bold=False, size=10, gap=False, height=None):
        r = row[0]
        if text:
            ws.merge_cells(f'A{r}:H{r}')
            put(ws, f'A{r}', text, bold=bold, size=size, border=False, wrap=True, valign='top')
            ws.row_dimensions[r].height = height or (16 if len(text) <= 110 else 30)
        row[0] += 1
        if gap:
            row[0] += 1

    def step(n, text):
        r = row[0]
        put(ws, f'A{r}', n, bold=True, border=False, align='center', valign='top')
        ws.merge_cells(f'B{r}:H{r}')
        put(ws, f'B{r}', text, border=False, wrap=True, valign='top')
        ws.row_dimensions[r].height = 16 if len(text) <= 105 else (30 if len(text) <= 235 else 44)
        row[0] += 1

    line('HOW TO FILL THE SAMPLE CATALOGUE COUNT', bold=True, size=14, height=24, gap=True)
    line('This file is the count of the sample catalogues of ONE place: how many are in the office now, '
         'and who is holding the rest.')
    line('Use one file for one place.', gap=True)

    line('Colours', bold=True, size=11)
    r = row[0]
    put(ws, f'B{r}', 'Yellow', fill=YELLOW, bold=True, align='center')
    ws.merge_cells(f'C{r}:H{r}')
    put(ws, f'C{r}', 'You type here.', border=False, indent=1)
    r += 1
    put(ws, f'B{r}', 'Grey', fill=GREY, bold=True, align='center')
    ws.merge_cells(f'C{r}:H{r}')
    put(ws, f'C{r}', 'Fills by itself. Do not type here.', border=False, indent=1)
    row[0] = r + 2

    line('Steps', bold=True, size=11)
    step(1, 'Open sheet COUNT. Choose your Place. Write your name and the date of the count.')
    step(2, 'Count the catalogues that are in the office NOW, design by design.')
    step(3, 'On COUNT, write one line for each design: the design number, how many BIG and how many SMALL are in '
            'the office. Write 0 when there is none. One design is one line only. A design with every catalogue '
            'out is written too, with 0 and 0.')
    step(4, 'Open sheet OUT. Write one line for each person who is holding a catalogue from your place: '
            'design, size, how many, customer or marketer, name, phone, date given.')
    step(5, 'Look at the Check columns on COUNT and on OUT. Every line you wrote must say OK.')
    step(6, 'Save the file with the place and the date in its name, for example: '
            'Catalogue count - Kano office - 05 Dec 2026. Send it to the admin. Leave sheet FOR THE BOT as it is.')
    row[0] += 1
    line('On paper: print sheets COUNT and OUT only. Write in the yellow boxes, leave the grey boxes empty, '
         'skip step 5, and give the pages to the person who types them into the file.', gap=True)

    line('Words', bold=True, size=11)
    step('·', 'Big / Small: the two catalogue sizes.')
    step('·', 'Place: ' + ', '.join(places[:-1]) + ' or ' + places[-1] + '. If your place is not in the list, tell the admin.')
    step('·', 'Design: the design number as the bot shows it, for example 9006, 9037-D, 202/201.')
    step('·', 'Customer: a buyer who was given a catalogue. Marketer: a marketer who took one on loan.')
    step('·', 'A catalogue you cannot find: write it in Remark on COUNT.')
    row[0] += 1

    line('Example (made-up figures)', bold=True, size=11)
    line('Kano office counts design 9006 and finds 9 Big and 22 Small in the office. One Big is with a customer. '
         'Two Small are with a marketer. Design 44200 has 4 Big in the office and no Small.')
    r = row[0]
    put(ws, f'B{r}', 'On sheet COUNT you type:', bold=True, border=False)
    r += 1
    for col, text in zip('BCD', ('Design', 'BIG in office now', 'SMALL in office now')):
        head(ws, f'{col}{r}', text)
    ws.row_dimensions[r].height = 30
    for vals in (('9006', 9, 22), ('44200', 4, 0)):
        r += 1
        put(ws, f'B{r}', vals[0], fill=YELLOW, bold=True, fmt='@')
        put(ws, f'C{r}', vals[1], fill=YELLOW, align='center')
        put(ws, f'D{r}', vals[2], fill=YELLOW, align='center')
    r += 2
    put(ws, f'B{r}', 'On sheet OUT you type:', bold=True, border=False)
    r += 1
    for col, text in zip('BCDEFGH', ('Design', 'Size', 'How many', 'Given to', 'Name', 'Phone', 'Date given')):
        head(ws, f'{col}{r}', text)
    for vals in (('9006', 'Big', 1, 'Customer', 'EXAMPLE CUSTOMER', '0800 000 0000', '12-Nov-2026'),
                 ('9006', 'Small', 2, 'Marketer', 'EXAMPLE MARKETER', '0800 000 0001', '20-Nov-2026')):
        r += 1
        for col, v in zip('BCDEFGH', vals):
            put(ws, f'{col}{r}', v, fill=YELLOW, fmt='@', align='left' if col in 'BFG' else 'center')
    r += 2
    put(ws, f'B{r}', 'The grey cells on COUNT then show:', bold=True, border=False)
    r += 1
    # COUNT's own shape: the size on top, the three grey figures beneath.
    ws.merge_cells(f'B{r}:B{r + 1}')
    head(ws, f'B{r}', 'Design')
    ws.merge_cells(f'C{r}:E{r}')
    head(ws, f'C{r}', 'BIG catalogues')
    ws.merge_cells(f'F{r}:H{r}')
    head(ws, f'F{r}', 'SMALL catalogues')
    for ref in (f'B{r}:B{r + 1}', f'C{r}:E{r}', f'F{r}:H{r}'):
        box_range(ws, ref)
    r += 1
    for cols in ('CDE', 'FGH'):
        for col, text in zip(cols, ('With customers', 'With marketers', 'Total')):
            head(ws, f'{col}{r}', text)
    ws.row_dimensions[r].height = 30
    for vals in (('9006', 1, 0, 10, 0, 2, 24), ('44200', 0, 0, 4, 0, 0, 0)):
        r += 1
        put(ws, f'B{r}', vals[0], fill=GREY, bold=True, fmt='@')
        for col, v in zip('CDEFGH', vals[1:]):
            put(ws, f'{col}{r}', v, fill=GREY, align='center', bold=col in 'EH')
    row[0] = r + 2

    # The admin's notes start their own printed page: page 1 is the staff's.
    ws.row_breaks.append(Break(id=row[0] - 1))
    line('For the admin', bold=True, size=11)
    step('·', 'Sheet FOR THE BOT shows this count as rows of the bot\'s CatalogStock tab: same columns, same order. '
              'Use it when its top line says READY.')
    step('·', 'One design + size + place is ONE row in CatalogStock. When the row is already there, type the new '
              'numbers over it. When it is not, copy the row from FOR THE BOT and paste it as values under the last '
              'row. A row of four zeros is needed only when CatalogStock already has that row.')
    step('·', 'Before you type over a row: open Return Catalog in the bot and return every hand-out it lists for '
              'this place that is NOT on sheet OUT.')
    step('·', 'The bot does not read the names on sheet OUT. The With customers and With marketers numbers you '
              'paste do not appear under By Customer / By Marketer and cannot be returned in the bot. When such a '
              'catalogue comes back, change the numbers in its row by hand.')

    ws.sheet_view.showGridLines = False
    print_setup(ws, None, landscape=False)


def build(out_path, places=None):
    places = places or DEFAULT_PLACES
    wb = Workbook()
    guide = wb.active
    build_guide(guide, places)
    build_count(wb.create_sheet(), places)
    build_out(wb.create_sheet())
    build_bot(wb.create_sheet())
    build_calc(wb.create_sheet())
    wb.active = 0
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    wb.save(out_path)
    return out_path


def main():
    ap = argparse.ArgumentParser(description='Build the sample catalogue count template (.xlsx).')
    ap.add_argument('--out', default=DEFAULT_OUT)
    ap.add_argument('--places', help='comma-separated place names, spelled as the bot spells them '
                                     f'(default: {", ".join(DEFAULT_PLACES)})')
    args = ap.parse_args()
    places = [p.strip() for p in args.places.split(',') if p.strip()] if args.places else None
    path = build(args.out, places)
    print(f'wrote {os.path.normpath(path)}')


if __name__ == '__main__':
    main()
