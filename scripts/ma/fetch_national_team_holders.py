#!/usr/bin/env python3
"""
fetch_national_team_holders.py
==============================
Pull named 国家队 holder disclosures and upsert:

  raw_national_team_etf_holder
  raw_national_team_stock_holder

ETF top-10 holders: Sina / Caihui interim and annual reports.
Stock 十大流通股东: East Money datacenter, filtered by holder name.

Usage
-----
  python scripts/ma/fetch_national_team_holders.py
  python scripts/ma/fetch_national_team_holders.py --incremental
  python scripts/ma/fetch_national_team_holders.py --stocks-only
  python scripts/ma/fetch_national_team_holders.py --etfs-only

Progress goes to stderr; the last stdout line is JSON.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from datetime import date, datetime
from pathlib import Path

import psycopg2
import requests
from psycopg2.extras import execute_values

ROOT = Path(__file__).resolve().parents[2]
if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from national_team_universe import to_ts_code  # noqa: E402

try:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass


STOCK_HOLDERS = [
    ("中央汇金投资有限责任公司", "huijin"),
    ("中央汇金资产管理有限责任公司", "huijin_am"),
    ("中国证券金融股份有限公司", "zhengjin"),
    ("梧桐树投资平台有限责任公司", "wutongshu"),
    ("北京凤山投资有限责任公司", "fengshan"),
    ("北京坤藤投资有限责任公司", "kunteng"),
]

HOLDER_RULES = [
    ("huijin", ("中央汇金投资",)),
    ("huijin_am", ("中央汇金资产",)),
    ("zhengjin", ("中国证券金融",)),
    ("wutongshu", ("梧桐树投资",)),
    ("fengshan", ("北京凤山投资", "凤山投资")),
    ("kunteng", ("北京坤藤投资", "坤藤投资")),
]

CREATE_SQL = """
CREATE TABLE IF NOT EXISTS raw_national_team_etf_holder (
  report_date date NOT NULL,
  ts_code text NOT NULL,
  fund_name text,
  holder_name text NOT NULL,
  holder_group text,
  shares numeric,
  ratio numeric,
  rank integer,
  source text,
  fetched_at timestamptz DEFAULT now(),
  PRIMARY KEY (report_date, ts_code, holder_name)
);
CREATE INDEX IF NOT EXISTS idx_raw_nt_etf_holder_group
  ON raw_national_team_etf_holder (report_date, holder_group);

CREATE TABLE IF NOT EXISTS raw_national_team_stock_holder (
  report_date date NOT NULL,
  ts_code text NOT NULL,
  stock_name text,
  holder_name text NOT NULL,
  holder_group text NOT NULL,
  shares numeric,
  market_cap numeric,
  ratio numeric,
  hold_change text,
  rank integer,
  source text,
  fetched_at timestamptz DEFAULT now(),
  PRIMARY KEY (report_date, ts_code, holder_name)
);
CREATE INDEX IF NOT EXISTS idx_raw_nt_stock_holder_group
  ON raw_national_team_stock_holder (report_date, holder_group);
"""

SESSION = requests.Session()
SESSION.headers.update({"User-Agent": "Mozilla/5.0"})


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def load_env() -> None:
    for base in (ROOT, Path.cwd(), Path(__file__).resolve().parent):
        for fname in (".env.local", ".env"):
            f = base / fname
            if not f.is_file():
                continue
            for line in f.read_text(encoding="utf-8", errors="ignore").splitlines():
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip().strip("\"'"))


def connect():
    url = os.environ.get("DATABASE_URL")
    if url:
        return psycopg2.connect(url)
    return psycopg2.connect(
        host=os.environ.get("DB_HOST", "localhost"),
        port=int(os.environ.get("DB_PORT", "5432")),
        dbname=os.environ.get("DB_NAME", "market_data"),
        user=os.environ.get("DB_USER", "market_user"),
        password=os.environ.get("DB_PASSWORD", ""),
    )


def classify_holder(name: str | None) -> str | None:
    text = (name or "").replace(" ", "")
    if not text:
        return None
    for group, tokens in HOLDER_RULES:
        if any(token in text for token in tokens):
            return group
    return None


def parse_number(value) -> float | None:
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip().replace(",", "").replace("%", "")
    if not text or text in {"-", "--", "None"}:
        return None
    try:
        return float(text)
    except ValueError:
        return None


def get_json(url: str, *, referer: str, params: dict | None = None, attempts: int = 3):
    last_err = None
    for i in range(attempts):
        try:
            resp = SESSION.get(url, params=params, timeout=25, headers={"Referer": referer})
            resp.raise_for_status()
            return resp.json()
        except Exception as exc:
            last_err = exc
            time.sleep(0.6 * (i + 1))
    raise RuntimeError(f"GET failed {url}: {last_err}")


def get_text(url: str, *, referer: str, attempts: int = 3) -> str:
    last_err = None
    for i in range(attempts):
        try:
            resp = SESSION.get(url, timeout=25, headers={"Referer": referer})
            resp.raise_for_status()
            raw = resp.content
            for enc in ("utf-8", "gbk"):
                try:
                    return raw.decode(enc)
                except UnicodeDecodeError:
                    continue
            return raw.decode("utf-8", errors="replace")
        except Exception as exc:
            last_err = exc
            time.sleep(0.6 * (i + 1))
    raise RuntimeError(f"GET failed {url}: {last_err}")


def pool_etfs(conn) -> list[tuple[str, str]]:
    with conn.cursor() as cur:
        cur.execute("SELECT to_regclass('public.raw_national_team_etf_daily')")
        if not cur.fetchone()[0]:
            return []
        cur.execute(
            """
            SELECT DISTINCT ON (ts_code) ts_code, COALESCE(name, ts_code)
            FROM raw_national_team_etf_daily
            WHERE in_pool
            ORDER BY ts_code, trade_date DESC
            """
        )
        return [(r[0], r[1]) for r in cur.fetchall()]


def existing_etf_dates(conn) -> dict[str, set[date]]:
    out: dict[str, set[date]] = {}
    with conn.cursor() as cur:
        cur.execute("SELECT to_regclass('public.raw_national_team_etf_holder')")
        if not cur.fetchone()[0]:
            return out
        cur.execute("SELECT ts_code, report_date FROM raw_national_team_etf_holder")
        for code, report_date in cur.fetchall():
            out.setdefault(code, set()).add(report_date)
    return out


def sina_report_dates(symbol: str) -> list[str]:
    url = f"https://stock.finance.sina.com.cn/fundInfo/view/FundInfo_JJCYR.php?symbol={symbol}"
    html = get_text(url, referer="https://stock.finance.sina.com.cn/")
    dates = re.findall(r'<option value="(20\d{2}-\d{2}-\d{2})"', html)
    # unique, newest first
    seen = []
    for item in dates:
        if item not in seen:
            seen.append(item)
    return seen


def sina_holders(symbol: str, report_date: str) -> list[dict]:
    url = "https://stock.finance.sina.com.cn/fundInfo/api/openapi.php/CaihuiFundInfoService.getFundHolder"
    data = get_json(
        url,
        referer=f"https://stock.finance.sina.com.cn/fundInfo/view/FundInfo_JJCYR.php?symbol={symbol}",
        params={"symbol": symbol, "date": report_date},
    )
    rows = ((data.get("result") or {}).get("data") or [])
    out = []
    for i, row in enumerate(rows, start=1):
        name = str(row.get("cyrmc") or "").strip()
        if not name:
            continue
        out.append(
            {
                "holder_name": name,
                "shares": parse_number(row.get("cyfe")),
                "ratio": parse_number(row.get("zfeb")),
                "rank": i,
            }
        )
    return out


def fetch_etf_holders(conn, *, incremental: bool, start: str) -> int:
    funds = pool_etfs(conn)
    if not funds:
        log("No pool ETFs in raw_national_team_etf_daily.")
        return 0
    known = existing_etf_dates(conn) if incremental else {}
    payload = []
    ok = 0
    fail = 0
    for i, (ts_code, fund_name) in enumerate(funds, start=1):
        symbol = ts_code.split(".")[0]
        try:
            dates = [d for d in sina_report_dates(symbol) if d >= start]
        except Exception as exc:
            fail += 1
            log(f"ETF dates {ts_code} failed: {exc}")
            continue
        have = known.get(ts_code, set())
        for report_date in dates:
            day = datetime.strptime(report_date, "%Y-%m-%d").date()
            if incremental and day in have:
                continue
            try:
                holders = sina_holders(symbol, report_date)
            except Exception as exc:
                fail += 1
                log(f"ETF holders {ts_code} {report_date} failed: {exc}")
                continue
            for row in holders:
                payload.append(
                    (
                        day,
                        ts_code,
                        fund_name,
                        row["holder_name"],
                        classify_holder(row["holder_name"]),
                        row["shares"],
                        row["ratio"],
                        row["rank"],
                        "sina-caihui",
                        datetime.now(),
                    )
                )
            time.sleep(0.08)
        ok += 1
        if i % 10 == 0 or i == len(funds):
            log(f"ETF holders {i}/{len(funds)} funds, rows {len(payload)}")
        time.sleep(0.05)
    etf_deduped = {}
    for item in payload:
        etf_deduped[(item[0], item[1], item[3])] = item
    payload = list(etf_deduped.values())
    if payload:
        sql = """
        INSERT INTO raw_national_team_etf_holder (
          report_date, ts_code, fund_name, holder_name, holder_group,
          shares, ratio, rank, source, fetched_at
        ) VALUES %s
        ON CONFLICT (report_date, ts_code, holder_name) DO UPDATE SET
          fund_name = EXCLUDED.fund_name,
          holder_group = EXCLUDED.holder_group,
          shares = EXCLUDED.shares,
          ratio = EXCLUDED.ratio,
          rank = EXCLUDED.rank,
          source = EXCLUDED.source,
          fetched_at = EXCLUDED.fetched_at
        """
        with conn.cursor() as cur:
            execute_values(cur, sql, payload, page_size=500)
        conn.commit()
    log(f"ETF holder upsert {len(payload)} rows, funds ok {ok}, fail {fail}")
    return len(payload)


def eastmoney_holder_pages(holder_name: str, start: str) -> list[dict]:
    rows: list[dict] = []
    page = 1
    pages = 1
    filt = f'(HOLDER_NAME="{holder_name}")(END_DATE>=\'{start}\')'
    while page <= pages:
        data = get_json(
            "https://datacenter-web.eastmoney.com/api/data/v1/get",
            referer="https://data.eastmoney.com/",
            params={
                "reportName": "RPT_F10_EH_FREEHOLDERS",
                "columns": "ALL",
                "filter": filt,
                "pageNumber": page,
                "pageSize": 500,
                "sortColumns": "END_DATE",
                "sortTypes": "-1",
            },
        )
        result = data.get("result") or {}
        pages = int(result.get("pages") or 1)
        chunk = result.get("data") or []
        rows.extend(chunk)
        log(f"  {holder_name} page {page}/{pages} +{len(chunk)}")
        page += 1
        time.sleep(0.12)
    return rows


def fetch_stock_holders(conn, *, start: str) -> int:
    payload = []
    for holder_name, group in STOCK_HOLDERS:
        try:
            rows = eastmoney_holder_pages(holder_name, start)
        except Exception as exc:
            log(f"Stock holder {holder_name} failed: {exc}")
            continue
        for row in rows:
            code = str(row.get("SECURITY_CODE") or "").zfill(6)
            end = str(row.get("END_DATE") or "")[:10]
            if not code or not end:
                continue
            payload.append(
                (
                    end,
                    to_ts_code(code),
                    row.get("SECURITY_NAME_ABBR"),
                    holder_name,
                    group,
                    parse_number(row.get("HOLD_NUM")),
                    parse_number(row.get("HOLDER_MARKET_CAP")),
                    parse_number(row.get("HOLD_RATIO") or row.get("FREE_HOLDNUM_RATIO")),
                    str(row.get("HOLD_CHANGE") or row.get("HOLDER_STATE_NEW") or "") or None,
                    row.get("HOLDER_RANK"),
                    "eastmoney-freeholders",
                    datetime.now(),
                )
            )
    deduped = {}
    for item in payload:
        key = (item[0], item[1], item[3])
        prev = deduped.get(key)
        if prev is None or (item[5] or 0) >= (prev[5] or 0):
            deduped[key] = item
    payload = list(deduped.values())
    if payload:
        sql = """
        INSERT INTO raw_national_team_stock_holder (
          report_date, ts_code, stock_name, holder_name, holder_group,
          shares, market_cap, ratio, hold_change, rank, source, fetched_at
        ) VALUES %s
        ON CONFLICT (report_date, ts_code, holder_name) DO UPDATE SET
          stock_name = EXCLUDED.stock_name,
          holder_group = EXCLUDED.holder_group,
          shares = EXCLUDED.shares,
          market_cap = EXCLUDED.market_cap,
          ratio = EXCLUDED.ratio,
          hold_change = EXCLUDED.hold_change,
          rank = EXCLUDED.rank,
          source = EXCLUDED.source,
          fetched_at = EXCLUDED.fetched_at
        """
        with conn.cursor() as cur:
            execute_values(cur, sql, payload, page_size=500)
        conn.commit()
    log(f"Stock holder upsert {len(payload)} rows")
    return len(payload)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--incremental", action="store_true")
    parser.add_argument("--stocks-only", action="store_true")
    parser.add_argument("--etfs-only", action="store_true")
    parser.add_argument("--etf-start", default="2022-06-30")
    parser.add_argument("--stock-start", default="2019-01-01")
    args = parser.parse_args()

    load_env()
    conn = connect()
    try:
        with conn.cursor() as cur:
            cur.execute(CREATE_SQL)
        conn.commit()

        etf_rows = 0
        stock_rows = 0
        if not args.stocks_only:
            etf_rows = fetch_etf_holders(conn, incremental=args.incremental, start=args.etf_start)
        if not args.etfs_only:
            stock_rows = fetch_stock_holders(conn, start=args.stock_start)

        with conn.cursor() as cur:
            cur.execute("SELECT min(report_date), max(report_date), count(*) FROM raw_national_team_etf_holder")
            etf_min, etf_max, etf_count = cur.fetchone()
            cur.execute("SELECT min(report_date), max(report_date), count(*) FROM raw_national_team_stock_holder")
            stock_min, stock_max, stock_count = cur.fetchone()
        summary = {
            "ok": True,
            "etf_upserted": etf_rows,
            "stock_upserted": stock_rows,
            "etf_rows": int(etf_count or 0),
            "stock_rows": int(stock_count or 0),
            "etf_min": None if etf_min is None else etf_min.isoformat(),
            "etf_max": None if etf_max is None else etf_max.isoformat(),
            "stock_min": None if stock_min is None else stock_min.isoformat(),
            "stock_max": None if stock_max is None else stock_max.isoformat(),
        }
        print(json.dumps(summary, ensure_ascii=False))
        return 0
    except Exception as exc:
        conn.rollback()
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        return 1
    finally:
        conn.close()


if __name__ == "__main__":
    raise SystemExit(main())
