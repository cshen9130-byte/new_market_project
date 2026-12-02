#!/usr/bin/env python3
"""
Backfill Tonghuashun concept-index closes into derived_concept_index_daily.

The 打板 hot-theme chart reads this table. A full run starts at 2024-08-01 so
the 20-day heat window exists by 2024-09-20. --recent-days refreshes the tail.

  python scripts/ma/backfill_concept_index_daily.py
  python scripts/ma/backfill_concept_index_daily.py --recent-days 25
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

try:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

START_DEFAULT = "2024-08-01"


def _load_env() -> None:
    for base in (Path.cwd(), Path(__file__).resolve().parent, Path(__file__).resolve().parent.parent.parent):
        for fname in (".env.local", ".env"):
            f = base / fname
            if not f.is_file():
                continue
            for line in f.read_text(encoding="utf-8", errors="ignore").splitlines():
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, _, v = line.partition("=")
                os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))
    os.environ.setdefault("TQDM_DISABLE", "1")


def _today() -> datetime:
    return datetime.now(ZoneInfo("Asia/Shanghai")).replace(tzinfo=None)


def _parse_date(value) -> str | None:
    if value is None:
        return None
    if hasattr(value, "strftime"):
        return value.strftime("%Y-%m-%d")
    text = str(value).strip().replace("/", "-")
    if len(text) >= 10 and text[4] == "-":
        return text[:10]
    if len(text) == 8 and text.isdigit():
        return f"{text[:4]}-{text[4:6]}-{text[6:8]}"
    return None


def _db():
    import psycopg2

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


def _ensure(conn) -> None:
    with conn.cursor() as cur:
        cur.execute("""
            CREATE TABLE IF NOT EXISTS derived_concept_index_daily (
              trade_date  DATE NOT NULL,
              board_name  VARCHAR(100) NOT NULL,
              close       NUMERIC(16,4),
              change_pct  NUMERIC(10,4),
              source      VARCHAR(60),
              fetched_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              PRIMARY KEY (trade_date, board_name)
            )
        """)
        cur.execute("""
            CREATE INDEX IF NOT EXISTS derived_concept_index_daily_name_idx
              ON derived_concept_index_daily (board_name, trade_date DESC)
        """)
    conn.commit()


def _names(ak) -> list[str]:
    df = ak.stock_board_concept_name_ths()
    if df is None or df.empty:
        return []
    col = "name" if "name" in df.columns else df.columns[0]
    out = []
    for value in df[col].tolist():
        text = str(value).strip()
        if text:
            out.append(text)
    return out


def _closes(df) -> list[tuple[str, float]]:
    if df is None or df.empty:
        return []
    date_c = close_c = None
    for col in df.columns:
        name = str(col)
        if name in {"日期", "date", "Date"}:
            date_c = col
        elif name in {"收盘价", "收盘", "close", "Close"}:
            close_c = col
    if date_c is None or close_c is None:
        return []
    work = df[[date_c, close_c]].copy()
    try:
        work = work.sort_values(date_c)
    except Exception:
        pass
    rows = []
    for _, row in work.iterrows():
        day = _parse_date(row[date_c])
        try:
            close = float(row[close_c])
        except Exception:
            continue
        if day and close > 0:
            rows.append((day, close))
    return rows


def main() -> int:
    _load_env()
    parser = argparse.ArgumentParser()
    parser.add_argument("--start", default=START_DEFAULT)
    parser.add_argument("--recent-days", type=int, default=0)
    parser.add_argument("--sleep", type=float, default=0.05)
    args = parser.parse_args()

    end = _today()
    if args.recent_days > 0:
        start = (end - timedelta(days=max(10, args.recent_days))).strftime("%Y-%m-%d")
    else:
        start = args.start
    end_s = end.strftime("%Y-%m-%d")

    import akshare as ak
    from psycopg2.extras import execute_values

    names = _names(ak)
    if not names:
        print(json.dumps({"error": "no concept names"}, ensure_ascii=False))
        return 1

    conn = _db()
    ok = 0
    failed = 0
    written = 0
    try:
        _ensure(conn)
        for index, name in enumerate(names, start=1):
            try:
                df = ak.stock_board_concept_index_ths(
                    symbol=name,
                    start_date=start.replace("-", ""),
                    end_date=end_s.replace("-", ""),
                )
                closes = _closes(df)
                records = []
                prev = None
                for day, close in closes:
                    if day < start or day > end_s:
                        prev = close
                        continue
                    change = None if not prev else round((close / prev - 1) * 100, 4)
                    records.append((day, name[:100], round(close, 4), change, "ths_concept_index"))
                    prev = close
                if records:
                    with conn.cursor() as cur:
                        execute_values(
                            cur,
                            """
                            INSERT INTO derived_concept_index_daily
                              (trade_date, board_name, close, change_pct, source, fetched_at)
                            VALUES %s
                            ON CONFLICT (trade_date, board_name) DO UPDATE
                              SET close = EXCLUDED.close,
                                  change_pct = EXCLUDED.change_pct,
                                  source = EXCLUDED.source,
                                  fetched_at = NOW()
                            """,
                            records,
                            template="(%s, %s, %s, %s, %s, NOW())",
                            page_size=500,
                        )
                    conn.commit()
                    written += len(records)
                ok += 1
            except Exception as exc:
                failed += 1
                conn.rollback()
                sys.stderr.write(f"{name}: {exc}\n")
            if args.sleep > 0:
                time.sleep(args.sleep)
            if index % 20 == 0:
                sys.stderr.write(f"progress {index}/{len(names)} ok={ok} err={failed} rows={written}\n")
    finally:
        conn.close()

    print(json.dumps({
        "boards": len(names),
        "ok": ok,
        "failed": failed,
        "rows": written,
        "start": start,
        "end": end_s,
    }, ensure_ascii=False))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
