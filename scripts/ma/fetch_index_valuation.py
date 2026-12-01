#!/usr/bin/env python3
"""
fetch_index_valuation.py
========================
Month-end weighted and equal-weight PE/PB for the broad A-share indices
shown on 股票市场 → 估值.

Source: 乐咕乐股 via AkShare (stock_index_pe_lg / stock_index_pb_lg).
AkShare names 滚动市盈率 / 市净率 are the weighted series; 等权* are equal-weight.

Keep the index list in sync with INDEX_VALUATION_UNIVERSE in lib/ma/index-valuation.ts.

Usage
-----
  python scripts/ma/fetch_index_valuation.py
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

import pandas as pd
import psycopg2
from psycopg2.extras import execute_values

ROOT = Path(__file__).resolve().parents[2]

# (stored code, AkShare symbol). AkShare symbol is also the display name.
INDICES: list[tuple[str, str]] = [
    ("000016.SH", "上证50"),
    ("000300.SH", "沪深300"),
    ("000905.SH", "中证500"),
    ("000852.SH", "中证1000"),
    ("000906.SH", "中证800"),
    ("000903.SH", "中证100"),
    ("000015.SH", "上证红利"),
    ("399673.SZ", "创业板50"),
]

PE_COLS = {
    "日期": "date",
    "指数": "close",
    "滚动市盈率": "pe_ttm",
    "等权滚动市盈率": "pe_equal",
    "静态市盈率": "pe_lyr",
}
PB_COLS = {
    "日期": "date",
    "指数": "close_pb",
    "市净率": "pb",
    "等权市净率": "pb_equal",
    "市净率中位数": "pb_median",
}

CREATE_SQL = """
CREATE TABLE IF NOT EXISTS public.raw_index_valuation_monthly (
  trade_date date NOT NULL,
  index_code text NOT NULL,
  index_name text NOT NULL,
  close numeric,
  pe_ttm numeric,
  pe_equal numeric,
  pe_lyr numeric,
  pb numeric,
  pb_equal numeric,
  pb_median numeric,
  source text,
  fetched_at timestamptz DEFAULT now(),
  PRIMARY KEY (trade_date, index_code)
);
CREATE INDEX IF NOT EXISTS idx_raw_index_valuation_code
  ON public.raw_index_valuation_monthly (index_code, trade_date);
"""

INSERT_SQL = """
INSERT INTO public.raw_index_valuation_monthly (
  trade_date, index_code, index_name, close,
  pe_ttm, pe_equal, pe_lyr, pb, pb_equal, pb_median, source
) VALUES %s
ON CONFLICT (trade_date, index_code) DO UPDATE SET
  index_name = EXCLUDED.index_name,
  close = EXCLUDED.close,
  pe_ttm = EXCLUDED.pe_ttm,
  pe_equal = EXCLUDED.pe_equal,
  pe_lyr = EXCLUDED.pe_lyr,
  pb = EXCLUDED.pb,
  pb_equal = EXCLUDED.pb_equal,
  pb_median = EXCLUDED.pb_median,
  source = EXCLUDED.source,
  fetched_at = now()
"""


def _configure_stdio() -> None:
    try:
        if hasattr(sys.stdout, "reconfigure"):
            sys.stdout.reconfigure(encoding="utf-8")
        if hasattr(sys.stderr, "reconfigure"):
            sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass


def _log(msg: str) -> None:
    sys.stderr.write(msg + "\n")
    sys.stderr.flush()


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
        conn = psycopg2.connect(url)
    else:
        conn = psycopg2.connect(
            host=os.environ.get("DB_HOST", "localhost"),
            port=int(os.environ.get("DB_PORT", "5432")),
            dbname=os.environ.get("DB_NAME", "market_data"),
            user=os.environ.get("DB_USER", "market_user"),
            password=os.environ.get("DB_PASSWORD", ""),
        )
    conn.set_client_encoding("UTF8")
    return conn


def _safe_error(exc: Exception) -> str:
    text = str(exc)
    if "postgresql://" in text or "password" in text.lower() or "market_user" in text:
        return "database connection failed"
    return text[:300]


def _num(value: object) -> float | None:
    try:
        if pd.isna(value):
            return None
    except TypeError:
        pass
    try:
        number = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    if number != number:
        return None
    return number


def _rename(df: pd.DataFrame, mapping: dict[str, str], label: str) -> pd.DataFrame:
    missing = [col for col in mapping if col not in df.columns]
    if missing:
        raise RuntimeError(f"{label} columns missing {missing}; got {list(df.columns)}")
    out = df.rename(columns=mapping)
    keep = list(mapping.values())
    out = out[keep].copy()
    out["date"] = pd.to_datetime(out["date"], errors="coerce").dt.strftime("%Y-%m-%d")
    out = out[out["date"].notna() & (out["date"] != "NaT")]
    return out


def _pull(fn, symbol: str) -> pd.DataFrame:
    last = "empty frame"
    for attempt in range(4):
        try:
            frame = fn(symbol=symbol)
            if frame is not None and len(frame) > 0:
                time.sleep(0.6)
                return frame
            last = "empty frame"
        except Exception as exc:
            last = str(exc)[:200]
            _log(f"[index-valuation] {symbol} attempt {attempt + 1} failed: {last}")
        time.sleep(2.5 * (attempt + 1))
    raise RuntimeError(last)


def fetch_index(symbol: str) -> list[tuple]:
    import akshare as ak

    pe = _rename(_pull(ak.stock_index_pe_lg, symbol), PE_COLS, f"{symbol} PE")
    pb = _rename(_pull(ak.stock_index_pb_lg, symbol), PB_COLS, f"{symbol} PB")
    merged = pe.merge(pb, on="date", how="outer").sort_values("date")
    rows: list[tuple] = []
    for rec in merged.itertuples(index=False):
        pe_ttm = _num(getattr(rec, "pe_ttm", None))
        pe_equal = _num(getattr(rec, "pe_equal", None))
        pe_lyr = _num(getattr(rec, "pe_lyr", None))
        pb_v = _num(getattr(rec, "pb", None))
        pb_equal = _num(getattr(rec, "pb_equal", None))
        pb_median = _num(getattr(rec, "pb_median", None))
        if all(v is None for v in (pe_ttm, pe_equal, pe_lyr, pb_v, pb_equal, pb_median)):
            continue
        close = _num(getattr(rec, "close", None))
        if close is None:
            close = _num(getattr(rec, "close_pb", None))
        rows.append((
            rec.date,
            close,
            pe_ttm,
            pe_equal,
            pe_lyr,
            pb_v,
            pb_equal,
            pb_median,
        ))
    return rows


def main() -> int:
    _configure_stdio()
    load_env()
    parser = argparse.ArgumentParser(description="Fetch month-end A-share index PE/PB")
    parser.add_argument("--only", nargs="*", default=[], help="Index codes or AkShare names to fetch")
    args = parser.parse_args()
    wanted = set(args.only)
    selected = [item for item in INDICES if not wanted or item[0] in wanted or item[1] in wanted]
    errors: list[str] = []
    latest: list[dict] = []
    pending: list[tuple] = []

    try:
        import akshare  # noqa: F401
    except ImportError:
        print(json.dumps({"error": "akshare is not installed", "rows": 0}, ensure_ascii=False))
        return 1

    for code, symbol in selected:
        try:
            fetched = fetch_index(symbol)
        except Exception as exc:
            errors.append(f"{symbol}: {exc}")
            _log(f"[index-valuation] {symbol} failed: {exc}")
            continue
        if not fetched:
            errors.append(f"{symbol}: no rows")
            continue
        for row in fetched:
            pending.append((row[0], code, symbol, *row[1:], "legulegu"))
        last = fetched[-1]
        latest.append({
            "code": code,
            "name": symbol,
            "date": last[0],
            "pe_ttm": last[2],
            "pb": last[5],
            "rows": len(fetched),
        })
        _log(f"[index-valuation] {symbol} {len(fetched)} months through {last[0]} PE {last[2]} PB {last[5]}")

    if not pending:
        print(json.dumps({
            "error": errors[0] if errors else "no valuation rows",
            "errors": errors,
            "rows": 0,
        }, ensure_ascii=False))
        return 1

    try:
        conn = connect()
    except Exception as exc:
        print(json.dumps({"error": _safe_error(exc), "rows": 0}, ensure_ascii=False))
        return 1

    try:
        with conn.cursor() as cur:
            for stmt in CREATE_SQL.split(";"):
                sql = stmt.strip()
                if sql:
                    cur.execute(sql)
            execute_values(cur, INSERT_SQL, pending, page_size=500)
        conn.commit()
    except Exception as exc:
        conn.rollback()
        print(json.dumps({"error": _safe_error(exc), "rows": 0}, ensure_ascii=False))
        return 1
    finally:
        conn.close()

    print(json.dumps({
        "rows": len(pending),
        "indices": len(latest),
        "latest": latest,
        "errors": errors,
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(json.dumps({"error": _safe_error(exc), "rows": 0}, ensure_ascii=False))
        sys.exit(1)
