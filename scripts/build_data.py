"""Turn EIA-860M spreadsheets into the small JSON files the website reads.

Writes to site/data/:
  index.json          available reporting periods, newest first
  YYYY-MM.json        MW by technology and date for one reporting period
  YYYY-MM.units.json  individual projects, for the most recent periods only

Existing periods are skipped, so a monthly run downloads only what is new.

  python scripts/build_data.py              # fetch whatever is missing
  python scripts/build_data.py --limit 25   # only consider the newest 25
  python scripts/build_data.py --force      # rebuild even if present
"""
import argparse
import io
import json
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd
import requests

BASE = 'https://www.eia.gov/electricity/data/eia860m/'
OUT = Path(__file__).resolve().parent.parent / 'site' / 'data'
MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july',
          'august', 'september', 'october', 'november', 'december']
SHEETS = {
    'Operating': ('Operating Year', 'Operating Month'),
    'Planned': ('Planned Operation Year', 'Planned Operation Month'),
}
MW = 'Nameplate Capacity (MW)'
FIRST = '2016-04'        # earlier files have no nameplate capacity column
KEEP_UNITS = 13          # periods that keep a project list (the big files)
MONTHLY_YEARS = 5        # keep month detail this many years before the report
UNIT_YEARS = 3           # project lists start this many years before the report


def fetch(url, tries=4):
    for attempt in range(tries):
        try:
            r = requests.get(url, timeout=90)
            r.raise_for_status()
            return r
        except requests.RequestException:
            if attempt == tries - 1:
                raise
            time.sleep(2 ** (attempt + 1))


def list_periods(html, today=None):
    """Return {'YYYY-MM': url}, newest first, excluding future months."""
    today = today or datetime.now(timezone.utc)
    found = {}
    pattern = r'((?:archive/)?xls/([a-z]+)_generator(\d{4})\.xlsx)'
    for path, month, year in re.findall(pattern, html, flags=re.I):
        if month.lower() in MONTHS:
            key = f'{year}-{MONTHS.index(month.lower()) + 1:02d}'
            if FIRST <= key <= f'{today:%Y-%m}':
                found.setdefault(key, BASE + path)
    return dict(sorted(found.items(), reverse=True))


def read_sheet(book, sheet):
    """Read one sheet, finding the header row (its position varies by year)."""
    raw = book.parse(sheet, header=None, dtype=object)
    is_header = raw.head(10).apply(
        lambda row: {'Plant Name', 'Technology'} <= {str(v).strip() for v in row}, axis=1)
    if not is_header.any():
        raise ValueError(f'no header row in sheet {sheet!r}')
    top = is_header.idxmax()
    df = raw.iloc[top + 1:].copy()
    df.columns = [str(c).strip() for c in raw.iloc[top]]

    year_col, month_col = SHEETS[sheet]
    df['year'] = pd.to_numeric(df[year_col], errors='coerce')
    df['month'] = pd.to_numeric(df[month_col], errors='coerce')
    df['mw'] = pd.to_numeric(df[MW], errors='coerce')
    # Footnote rows have no date, so they drop out here.
    df = df.dropna(subset=['year', 'month', 'mw'])
    df = df.astype({'year': int, 'month': int})
    # EIA leaves the technology blank on a handful of real units.
    df['Technology'] = df['Technology'].fillna('Not specified').astype(str).str.strip()
    return df


def convert(content, key):
    """Return (summary, units) dicts for one workbook."""
    book = pd.ExcelFile(io.BytesIO(content), engine='openpyxl')
    frames = {s: read_sheet(book, s) for s in SHEETS}
    techs = sorted(set().union(*(f['Technology'] for f in frames.values())))
    index = {t: i for i, t in enumerate(techs)}
    report_year = int(key[:4])

    summary = {'period': key, 'techs': techs}
    units = []
    for sheet, df in frames.items():
        df = df.assign(t=df['Technology'].map(index))
        # Old years only need annual detail; month 0 means "whole year".
        monthly = df['year'] >= report_year - MONTHLY_YEARS
        grouped = (df.assign(m=df['month'].where(monthly, 0))
                   .groupby(['t', 'year', 'm'])['mw'].sum())
        # Each row: [technology index, year, month, MW]
        summary[sheet] = [[int(t), int(y), int(m), round(float(v), 1)]
                          for (t, y, m), v in grouped.items()]

        recent = df[df['year'] >= report_year - UNIT_YEARS].copy()
        cols = ['Plant Name', 'Entity Name', 'County', 'Plant State', 'Status']
        for c in cols:
            recent[c] = recent[c].fillna('').astype(str).str.strip() if c in recent else ''
        # Merge a plant's identical units (e.g. ten turbines) into one project.
        for vals, mw in recent.groupby(cols + ['t', 'year', 'month'])['mw'].sum().items():
            units.append([*vals[:5], *map(int, vals[5:]), round(float(mw), 1)])
    units.sort(key=lambda u: -u[-1])
    return summary, {'period': key, 'units': units}


def dump(path, obj):
    path.write_text(json.dumps(obj, separators=(',', ':'), ensure_ascii=False),
                    encoding='utf-8')


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--limit', type=int, help='only consider the newest N periods')
    ap.add_argument('--force', action='store_true', help='rebuild existing periods')
    args = ap.parse_args()

    OUT.mkdir(parents=True, exist_ok=True)
    periods = list_periods(fetch(BASE).text)
    if not periods:
        sys.exit('No spreadsheet links found; the EIA page may have changed.')

    published = 0
    failed = []
    for key, url in periods.items():
        if args.limit and published >= args.limit:
            break
        path, units_path = OUT / f'{key}.json', OUT / f'{key}.units.json'
        want_units = published < KEEP_UNITS
        if path.exists() and (units_path.exists() or not want_units) and not args.force:
            published += 1
            continue
        try:
            content = fetch(url).content
            # EIA answers unpublished months with a web page, not a 404.
            if not content.startswith(b'PK'):
                print(f'{key}: not published')
                continue
            summary, units = convert(content, key)
        except Exception as e:  # one odd old file must not block the rest
            print(f'{key}: FAILED: {e}')
            failed.append(key)
            continue
        dump(path, summary)
        if want_units:
            dump(units_path, units)
        published += 1
        print(f'{key}: ok')

    keys = sorted((p.stem for p in OUT.glob('????-??.json')), reverse=True)
    if not keys:
        sys.exit('No data was built.')
    for key in keys[KEEP_UNITS:]:
        (OUT / f'{key}.units.json').unlink(missing_ok=True)
    dump(OUT / 'index.json', {
        'periods': keys,
        'units': [k for k in keys if (OUT / f'{k}.units.json').exists()],
    })
    print(f'{len(keys)} periods, latest {keys[0]}')
    # A failure newer than everything we have means the site is going stale.
    if failed and max(failed) > keys[0]:
        sys.exit(f'Could not read the newest file ({max(failed)}).')


if __name__ == '__main__':
    main()
