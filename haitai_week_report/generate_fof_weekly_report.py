#!/usr/bin/env python3
"""
低波稳健FOF 1号 产品周报生成器（单文件版）

从一份净值文件（CSV 或 Excel）生成手机浏览与 PDF 打印适用的单页周报（PNG + PDF）。
可独立复制到其他项目使用，依赖见 requirements.txt。

用法:
    python generate_fof_weekly_report.py 衡颐海泰1号_团队净值_2026-06-30.csv
    python generate_fof_weekly_report.py nav.xlsx -o ./output
"""

from __future__ import annotations

import argparse
import re
import glob
import json
import os
import sys
from pathlib import Path

import matplotlib

# Headless/server render — must be set before pyplot import.
matplotlib.use("Agg")

import matplotlib.dates as mdates
import matplotlib.pyplot as plt
from matplotlib.ticker import FixedLocator
import numpy as np
import pandas as pd
from matplotlib.font_manager import FontProperties, fontManager
from matplotlib.patches import FancyBboxPatch, Polygon as MplPolygon, Rectangle, Wedge, Circle
from matplotlib.lines import Line2D

# ── 配色（中国基金惯例：红涨绿跌，融入高端金色与深红） ──────────────────────────
C_PRIMARY = "#8C1D1D"
C_PRIMARY_DARK = "#5C0A0A"
C_ACCENT = "#D32F2F"
C_GOLD = "#C5A059"
C_UP = "#E53935"
C_DOWN = "#2E7D32"
C_BG = "#F8FAFC"
C_CARD = "#FFFFFF"
C_GRAY = "#F1F5F9"
C_TEXT = "#1E293B"
C_TEXT_LIGHT = "#64748B"
C_BORDER = "#E2E8F0"

PRODUCT_NAME = "海泰1号"
REPORT_TITLE = "低波稳健FOF 1号"
PRODUCT_TAGLINE = "低波动 · 稳健运作 · FOF策略"
# Previous default labeled every curve report as 强势股, including FOF products.
LEGACY_STRONG_STOCK_TAGLINE = "低波动 · 稳健运作 · 强势股策略"


def resolve_strategy_phrase(
    strategy_label: str | None = None,
    product_name: str | None = None,
    report_title: str | None = None,
) -> str:
    """Short strategy name for the header and 要点. FOF products stay FOF."""
    label = (strategy_label or "").strip()
    blob = f"{product_name or ''} {report_title or ''}"
    if "FOF" in blob.upper() or "FOF" in label.upper():
        return "FOF策略"
    if not label:
        return "策略"
    return label if label.endswith("策略") else f"{label}策略"

REPORT_KIND_LABELS: dict[str, dict[str, str]] = {
    "weekly": {
        "kind_name": "产品周报",
        "period_name": "本周",
        "period_return": "本周收益",
        "period_broadcast": "本周业绩播报",
        "period_range_label": "本周区间",
        "period_highlights": "本周要点",
        "file_suffix": "周报",
    },
    "monthly": {
        "kind_name": "产品月报",
        "period_name": "本月",
        "period_return": "本月收益",
        "period_broadcast": "本月业绩播报",
        "period_range_label": "本月区间",
        "period_highlights": "本月要点",
        "file_suffix": "月报",
    },
    "holding": {
        "kind_name": "持有期报告",
        "period_name": "持有期",
        "period_return": "持有期收益",
        "period_broadcast": "持有期业绩播报",
        "period_range_label": "持有期区间",
        "period_highlights": "持有期要点",
        "file_suffix": "持有期报告",
    },
}


def normalize_report_kind(kind: str | None) -> str:
    normalized = (kind or "weekly").strip().lower()
    return normalized if normalized in REPORT_KIND_LABELS else "weekly"


def normalize_report_layout(layout: str | None, report_kind: str | None = "weekly") -> str:
    normalized = (layout or "").strip().lower()
    if normalized in ("curve", "review"):
        return normalized
    return "review" if normalize_report_kind(report_kind) == "monthly" else "curve"


# Monthly report palette — landscape investor-letter style (distinct from weekly red portrait card)
M_NAVY = "#1A365D"
M_NAVY_MID = "#2C5282"
M_GOLD = "#C9A227"
M_GOLD_PALE = "#F0E6C8"
M_BG_MONTHLY = "#EEF2F7"
M_PANEL = "#FFFFFF"
M_BORDER_M = "#CBD5E1"

# Non-weekend A-share market holidays (SSE/SZSE closed). Keep local — never fetch via akshare.
# Cover the typical report window for this product (2023–2027).
_CN_MARKET_HOLIDAYS = frozenset(
    {
        # 2023
        "2023-01-02",
        "2023-01-23", "2023-01-24", "2023-01-25", "2023-01-26", "2023-01-27",
        "2023-04-05",
        "2023-05-01", "2023-05-02", "2023-05-03",
        "2023-06-22", "2023-06-23",
        "2023-09-29",
        "2023-10-02", "2023-10-03", "2023-10-04", "2023-10-05", "2023-10-06",
        # 2024
        "2024-01-01",
        "2024-02-09", "2024-02-12", "2024-02-13", "2024-02-14", "2024-02-15", "2024-02-16",
        "2024-04-04", "2024-04-05",
        "2024-05-01", "2024-05-02", "2024-05-03",
        "2024-06-10",
        "2024-09-16", "2024-09-17",
        "2024-10-01", "2024-10-02", "2024-10-03", "2024-10-04", "2024-10-07",
        # 2025
        "2025-01-01",
        "2025-01-28", "2025-01-29", "2025-01-30", "2025-01-31", "2025-02-03", "2025-02-04",
        "2025-04-04",
        "2025-05-01", "2025-05-02", "2025-05-05",
        "2025-05-31",
        "2025-10-01", "2025-10-02", "2025-10-03", "2025-10-06", "2025-10-07", "2025-10-08",
        # 2026
        "2026-01-01", "2026-01-02",
        "2026-02-16", "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20", "2026-02-23",
        "2026-04-06",
        "2026-05-01", "2026-05-04", "2026-05-05",
        "2026-06-19",
        "2026-09-25",
        "2026-10-01", "2026-10-02", "2026-10-05", "2026-10-06", "2026-10-07",
        # 2027 (partial / expected)
        "2027-01-01",
    }
)


def count_cn_trading_days(start: pd.Timestamp, end: pd.Timestamp) -> int:
    """统计首尾日期之间（含首尾）的 A 股交易日数量（本地日历，不访问网络）。"""
    start = pd.Timestamp(start).normalize()
    end = pd.Timestamp(end).normalize()
    if end < start:
        return 0
    days = pd.bdate_range(start, end)
    return int(sum(d.strftime("%Y-%m-%d") not in _CN_MARKET_HOLIDAYS for d in days))


def _parse_pct(val) -> float:
    if pd.isna(val) or str(val).strip() in ("--", ""):
        return np.nan
    return float(str(val).replace("%", "").strip()) / 100


def _fill_csi300_from_akshare(df: pd.DataFrame) -> pd.DataFrame:
    """用 akshare 补齐缺失的沪深300收盘价（仅在本地数据完全缺失时作为最后手段）。"""
    missing = df["csi300"].isna()
    if not missing.any():
        return df

    # Allow ops to force offline generation (akshare remote calls often hang).
    if os.environ.get("FOF_REPORT_DISABLE_AKSHARE", "").strip() in ("1", "true", "yes"):
        return df

    try:
        import akshare as ak
    except ImportError:
        return df

    try:
        index_df = ak.stock_zh_index_daily(symbol="sh000300")
    except Exception as exc:  # noqa: BLE001 — network/source failures should not hang the report
        print(f"[warn] akshare 补齐沪深300失败: {exc}", file=sys.stderr)
        return df

    index_df["date"] = pd.to_datetime(index_df["date"])
    bench_map = index_df.set_index("date")["close"]

    out = df.copy()
    for idx in out.index[missing]:
        date = out.at[idx, "date"]
        if date in bench_map.index:
            out.at[idx, "csi300"] = float(bench_map.loc[date])
    return out


def load_nav_data(file_path: str) -> pd.DataFrame:
    """加载净值文件，自动补齐沪深300并推导日收益率。"""
    if file_path.lower().endswith(".csv"):
        raw = pd.read_csv(file_path)
        col_map = {
            raw.columns[0]: "date",
            raw.columns[1]: "unit_nav",
            raw.columns[2]: "cum_nav",
            raw.columns[3]: "adj_nav",
            raw.columns[4]: "pct_chg",
        }
        if len(raw.columns) > 5:
            col_map[raw.columns[5]] = "csi300"
        df = raw.rename(columns=col_map)
    else:
        df = pd.read_excel(file_path)
        col_map = {
            df.columns[0]: "date",
            df.columns[1]: "unit_nav",
            df.columns[2]: "cum_nav",
            df.columns[3]: "adj_nav",
            df.columns[4]: "pct_chg",
        }
        if len(df.columns) > 5:
            col_map[df.columns[5]] = "csi300"
        df = df.rename(columns=col_map)

    df["date"] = pd.to_datetime(df["date"])
    df = df.sort_values("date").reset_index(drop=True)

    if "csi300" not in df.columns:
        df["csi300"] = np.nan

    # Node already injects benchmark prices into the CSV. Prefer local fill/ffill —
    # never block report generation on a remote akshare download for a few gaps.
    df["csi300"] = pd.to_numeric(df["csi300"], errors="coerce")
    df["csi300"] = df["csi300"].ffill().bfill()
    if df["csi300"].isna().all():
        df = _fill_csi300_from_akshare(df)
        df["csi300"] = df["csi300"].ffill().bfill()

    still_missing = df["csi300"].isna()
    if still_missing.any():
        missing_dates = df.loc[still_missing, "date"].dt.strftime("%Y-%m-%d").tolist()
        raise ValueError(f"无法补齐沪深300数据: {missing_dates[:5]}{'...' if len(missing_dates) > 5 else ''}")

    df["daily_ret"] = df["pct_chg"].apply(_parse_pct)
    df["daily_ret"] = df["daily_ret"].fillna(df["adj_nav"].pct_change())
    return df


# Retained for reference; the Sharpe display uses annualized return / volatility
# (no risk-free subtraction) to match the historical reports.
RISK_FREE_RATE = 0.02


def normalize_nav_frequency(freq: str | None) -> str:
    normalized = (freq or "weekly").strip().lower()
    if normalized in ("daily", "weekly", "monthly"):
        return normalized
    return "weekly"


# Launch prints a few days after 成立 are still par. 0.997 vs 1.0000 makes
# 运作以来 disagree with 最新净值/1 (investors read 初始净值 as 1.0000).
PAR_OPENING_NAV = 1.0
PAR_OPENING_TOLERANCE = 0.005


def _snap_opening_nav_to_par(sampled: pd.DataFrame) -> pd.DataFrame:
    """Use 1.0000 as the first weekly/monthly point when the opening print is still par."""
    if sampled.empty or "adj_nav" not in sampled.columns:
        return sampled
    opening = float(sampled["adj_nav"].iloc[0])
    if not np.isfinite(opening) or opening <= 0:
        return sampled
    if abs(opening - PAR_OPENING_NAV) > PAR_OPENING_TOLERANCE:
        return sampled
    if abs(opening - PAR_OPENING_NAV) <= 1e-12:
        return sampled
    sampled = sampled.copy()
    sampled.loc[sampled.index[0], "adj_nav"] = PAR_OPENING_NAV
    for col in ("unit_nav", "cum_nav"):
        if col in sampled.columns:
            sampled.loc[sampled.index[0], col] = PAR_OPENING_NAV
    return sampled


def periods_per_year_for_frequency(freq: str | None) -> int:
    normalized = normalize_nav_frequency(freq)
    if normalized == "daily":
        return 252
    if normalized == "monthly":
        return 12
    return 52


def _trading_day_nav(df: pd.DataFrame) -> pd.DataFrame:
    """Drop Saturday/Sunday forward-fills, matching the product page."""
    work = df.sort_values("date").copy()
    if work.empty:
        return work
    trading = work[work["date"].dt.weekday < 5]
    return trading if not trading.empty else work


def apply_nav_frequency(df: pd.DataFrame, freq: str | None) -> pd.DataFrame:
    """Sample NAV the same way as the product page frequency filter.

    Weekly keeps the last trading day of each Monday-start week.
    Monthly keeps the last trading day of each calendar month.
    Daily keeps every trading day. The kept row keeps its real date, so a
    report that ends mid-week still includes that week.

    For weekly/monthly, keep the first trading-day NAV as the anchor, then
    the last trading day of each later week or month (Friday / month-end).
    A launch print still within 0.5% of par is treated as 1.0000 so 运作以来
    matches 最新净值 against the 初始净值 investors see. Series that do not
    open near 1 keep their real first NAV.
    """
    normalized = normalize_nav_frequency(freq)
    work = _trading_day_nav(df)
    if work.empty:
        return work

    if normalized == "weekly":
        monday = work["date"] - pd.to_timedelta(work["date"].dt.weekday, unit="D")
        work = work.assign(_bucket=monday.dt.normalize())
        sampled = work.groupby("_bucket", sort=True).tail(1)
    elif normalized == "monthly":
        work = work.assign(_bucket=work["date"].dt.to_period("M").astype(str))
        sampled = work.groupby("_bucket", sort=True).tail(1)
    else:
        sampled = work

    sampled = sampled.drop(columns="_bucket", errors="ignore")
    if normalized in ("weekly", "monthly") and not sampled.empty:
        first = work.drop(columns="_bucket", errors="ignore").iloc[[0]]
        first_date = pd.Timestamp(first["date"].iloc[0]).normalize()
        sampled_first = pd.Timestamp(sampled["date"].iloc[0]).normalize()
        if first_date != sampled_first:
            sampled = pd.concat([first, sampled], ignore_index=True)
            sampled = sampled.drop_duplicates(subset=["date"], keep="first")
    sampled = sampled.sort_values("date").reset_index(drop=True)
    if normalized in ("weekly", "monthly"):
        sampled = _snap_opening_nav_to_par(sampled)
    sampled["daily_ret"] = sampled["adj_nav"].pct_change()
    sampled["pct_chg"] = sampled["daily_ret"].apply(
        lambda x: f"{x * 100:+.2f}%" if pd.notna(x) else "--"
    )
    return sampled


def compute_interval_returns(df: pd.DataFrame, fund_name: str = PRODUCT_NAME) -> list[dict]:
    """按年计算各月收益率、胜率与全年收益。"""
    work = df.copy()
    work["year"] = work["date"].dt.year
    work["month"] = work["date"].dt.month

    eom = work.groupby(["year", "month"], as_index=False).last()
    eom = eom.sort_values(["year", "month"]).reset_index(drop=True)
    eom["prev_nav"] = eom["adj_nav"].shift(1)
    eom["ret"] = eom["adj_nav"] / eom["prev_nav"] - 1.0

    min_year = int(work["year"].min())
    max_year = int(work["year"].max())
    rows: list[dict] = []

    for year in range(max_year, min_year - 1, -1):
        year_eom = eom[eom["year"] == year]
        row: dict = {"year": year, "fund": fund_name}
        month_rets: list[float] = []

        for month in range(1, 13):
            month_row = year_eom[year_eom["month"] == month]
            if month_row.empty:
                row[month] = None
                continue

            ret = month_row.iloc[0]["ret"]
            if pd.isna(ret):
                # Inception month has no previous month-end. The product page
                # uses the first point inside that month as the base.
                month_points = work[(work["year"] == year) & (work["month"] == month)]
                start_nav = float(month_points["adj_nav"].iloc[0]) if not month_points.empty else 0.0
                end_nav = float(month_points["adj_nav"].iloc[-1]) if not month_points.empty else 0.0
                ret = end_nav / start_nav - 1.0 if start_nav > 0 else float("nan")
            if pd.isna(ret):
                row[month] = None
            else:
                row[month] = float(ret)
                month_rets.append(float(ret))

        row["win_rate"] = (
            sum(1 for r in month_rets if r > 0) / len(month_rets) if month_rets else None
        )
        row["annual"] = float(np.prod([1 + r for r in month_rets]) - 1) if month_rets else None
        if month_rets:
            rows.append(row)

    return rows


_SCRIPT_DIR = Path(__file__).resolve().parent
_FONTS_DIR = _SCRIPT_DIR / "fonts"

_CN_FONT_CANDIDATE_NAMES = [
    "Noto Sans CJK SC",
    "Noto Sans SC",
    "Source Han Sans SC",
    "WenQuanYi Micro Hei",
    "WenQuanYi Zen Hei",
    "Microsoft YaHei",
    "SimHei",
    "SimSun",
    "PingFang SC",
]

_CN_FONT_FILE_KEYWORDS = (
    "notosanscjk",
    "notosanssc",
    "sourcehansans",
    "wqy",
    "microhei",
    "zenhei",
    "simhei",
    "yahei",
    "simsun",
    "pingfang",
)


def _is_usable_font_path(path: str | os.PathLike[str]) -> bool:
    candidate = str(path)
    if not candidate or not os.path.isfile(candidate):
        return False
    lower = candidate.lower()
    return "dejavu" not in lower and lower.endswith((".ttf", ".ttc", ".otf"))


def _can_load_font_path(path: str | os.PathLike[str]) -> bool:
    candidate = str(path)
    if not _is_usable_font_path(candidate):
        return False
    try:
        if os.path.getsize(candidate) < 100_000:
            return False
    except OSError:
        return False
    try:
        fontManager.addfont(candidate)
        return True
    except Exception:
        pass
    try:
        FontProperties(fname=candidate).get_name()
        return True
    except Exception:
        return False


def _legacy_font_paths() -> list[str]:
    return [
        "C:/Windows/Fonts/msyh.ttc",
        "C:/Windows/Fonts/msyhbd.ttc",
        "C:/Windows/Fonts/simhei.ttf",
        "C:/Windows/Fonts/simsun.ttc",
        "/System/Library/Fonts/PingFang.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
        "/usr/share/fonts/wqy-microhei/wqy-microhei.ttc",
    ]


def _iter_font_search_dirs() -> list[str]:
    dirs = [
        str(_FONTS_DIR),
        os.environ.get("FOF_REPORT_FONT_DIR", ""),
        "/usr/share/fonts",
        "/usr/local/share/fonts",
        os.path.expanduser("~/.local/share/fonts"),
        os.path.expanduser("~/.fonts"),
        "C:/Windows/Fonts",
        "/System/Library/Fonts",
        "/Library/Fonts",
    ]
    return [d for d in dirs if d and os.path.isdir(d)]


def _collect_cn_font_candidates() -> list[str]:
    candidates: list[str] = []
    seen: set[str] = set()

    def add(path: str | os.PathLike[str] | None) -> None:
        if not path:
            return
        normalized = os.path.normpath(str(path))
        if normalized in seen:
            return
        seen.add(normalized)
        candidates.append(normalized)

    for path in _legacy_font_paths():
        add(path)

    env_path = os.environ.get("FOF_REPORT_FONT_PATH", "").strip()
    add(env_path)
    add(_FONTS_DIR / "NotoSansSC-Regular.otf")

    for search_dir in _iter_font_search_dirs():
        if search_dir == str(_FONTS_DIR):
            continue
        if not os.path.isdir(search_dir):
            continue
        for root, _, files in os.walk(search_dir):
            for filename in files:
                lower = filename.lower()
                if not lower.endswith((".ttf", ".ttc", ".otf")):
                    continue
                if any(key in lower for key in _CN_FONT_FILE_KEYWORDS):
                    add(os.path.join(root, filename))

    for name in _CN_FONT_CANDIDATE_NAMES:
        try:
            add(fontManager.findfont(FontProperties(family=name), fallback_to_default=False))
        except Exception:
            continue

    return candidates


def find_cn_font_path() -> str | None:
    for path in _collect_cn_font_candidates():
        if _can_load_font_path(path):
            return path
    return None


def _cjk_face_names(path: str) -> list[tuple[int, str]]:
    """Family name of every face in a font file. A TTC has one face per language."""
    from matplotlib import ft2font

    try:
        first = ft2font.FT2Font(path)
    except Exception:
        return []
    count = max(1, int(getattr(first, "num_faces", 1) or 1))
    names: list[tuple[int, str]] = []
    for index in range(count):
        try:
            face = first if index == 0 else ft2font.FT2Font(path, face_index=index)
        except Exception:
            continue
        name = str(getattr(face, "family_name", "") or "").strip()
        if name:
            names.append((index, name))
    return names


def _simplified_family_rank(name: str) -> int:
    """Prefer a Simplified Chinese face over the Japanese one in the same file.

    Noto Sans CJK and Source Han ship JP, KR, SC, TC, and HK in one collection.
    Face 0 is Japanese. Shared characters such as 置 and 暴 then use Japanese
    shapes even though the text is simplified.
    """
    low = (name or "").strip().lower()
    if not low:
        return 0
    if any(token in low for token in (" cjk jp", " cjk kr", " cjk tc", " cjk hk", "japanese", "korean")):
        return 0
    if low.endswith((" jp", " kr", " tc", " hk")) or " traditional" in low:
        return 0
    if "cjk sc" in low or low.endswith(" sc") or "sans sc" in low or "简体" in name:
        return 100
    if "yahei" in low and "ui" not in low:
        return 90
    if any(token in low for token in ("simhei", "simsun", "pingfang", "wqy", "wenquan", "micro hei", "source han sans cn")):
        return 80
    if "yahei" in low:
        return 70
    return 0


def _best_simplified_family(path: str) -> str | None:
    ranked = [
        (_simplified_family_rank(name), name)
        for _index, name in _cjk_face_names(path)
        if _simplified_family_rank(name) > 0
    ]
    if not ranked:
        return None
    ranked.sort(key=lambda item: item[0], reverse=True)
    return ranked[0][1]


def _register_font_file(path: str) -> None:
    try:
        fontManager.addfont(path)
    except Exception:
        pass


def _bold_sibling_paths(path: str) -> list[str]:
    """Bold file that sits next to a regular CJK font, when the family ships one."""
    folder = os.path.dirname(path)
    stem, ext = os.path.splitext(os.path.basename(path))
    names: list[str] = []
    if os.path.basename(path).lower() == "msyh.ttc":
        names.append("msyhbd.ttc")
    for regular, bold in (("Regular", "Bold"), ("regular", "bold")):
        if regular in stem:
            names.append(stem.replace(regular, bold) + ext)
    found: list[str] = []
    seen: set[str] = set()
    for name in names:
        candidate = os.path.join(folder, name)
        key = os.path.normcase(candidate)
        if key in seen or not os.path.isfile(candidate):
            continue
        seen.add(key)
        found.append(candidate)
    return found


def _family_is_registered(family: str) -> bool:
    want = (family or "").strip().lower()
    if not want:
        return False
    for entry in fontManager.ttflist:
        if (entry.name or "").strip().lower() == want:
            return True
    return False


def _font_for_report(path: str) -> FontProperties:
    """Open a Simplified Chinese face, and leave weight free so bold can resolve.

    A Noto / Source Han collection stores Japanese in face 0. Pinning that
    file with ``fname`` draws 与 and 复 with the Japanese shapes. Asking for
    the SC family by name uses the simplified face, and a later bold weight
    can still find the bold file instead of being ignored.
    """
    _register_font_file(path)
    for sibling in _bold_sibling_paths(path):
        _register_font_file(sibling)
    best = _best_simplified_family(path)
    if best and _family_is_registered(best):
        return FontProperties(family=best)
    return FontProperties(fname=path)


def _prefer_smooth_cjk_outlines() -> None:
    """Draw CJK from the outline, not from YaHei's small-size bitmap strikes.

    At the report's point size those strikes turn 与 and 复 into a jagged
    second style. NO_BITMAP keeps one simplified outline for every character.
    """
    from matplotlib.backends import backend_agg
    from matplotlib.ft2font import LoadFlags

    if getattr(backend_agg.get_hinting_flag, "_fof_no_bitmap", False):
        return
    original = backend_agg.get_hinting_flag

    def _hinting_without_bitmaps():
        return original() | LoadFlags.NO_BITMAP

    _hinting_without_bitmaps._fof_no_bitmap = True  # type: ignore[attr-defined]
    backend_agg.get_hinting_flag = _hinting_without_bitmaps


def configure_cn_font() -> tuple[FontProperties | None, FontProperties | None]:
    path = find_cn_font_path()
    matplotlib.rcParams["axes.unicode_minus"] = False
    # locl in Source Han / Noto CJK follows this tag. zh-Hans keeps 与 and 复
    # on the simplified shapes even if a collection opens on the Japanese face.
    # Matplotlib 3.10 on the report host has no text.language key. Assigning it
    # raises and aborts every holdings report, so only set it when it exists.
    if "text.language" in matplotlib.rcParams:
        matplotlib.rcParams["text.language"] = "zh-Hans"
    if not path:
        return None, None

    _prefer_smooth_cjk_outlines()
    fp = _font_for_report(path)
    try:
        family = fp.get_name()
    except Exception:
        family = os.path.basename(path)

    matplotlib.rcParams["font.sans-serif"] = [family, "DejaVu Sans"]
    matplotlib.rcParams["font.family"] = "sans-serif"

    fp_bold = fp.copy()
    try:
        fp_bold.set_weight("bold")
    except Exception:
        pass
    return fp, fp_bold


def get_cn_font() -> FontProperties | None:
    fp, _ = configure_cn_font()
    return fp


def find_nav_file(base_dir: str) -> str:
    patterns = [
        os.path.join(base_dir, "*团队净值*.csv"),
        os.path.join(base_dir, "*净值*.csv"),
        os.path.join(base_dir, "*净值*.xlsx"),
        os.path.join(base_dir, "*.csv"),
        os.path.join(base_dir, "*.xlsx"),
    ]
    for pattern in patterns:
        files = sorted(glob.glob(pattern), key=os.path.getmtime, reverse=True)
        if files:
            return files[0]
    raise FileNotFoundError(f"未找到净值数据文件: {base_dir}")


def risk_return_series(nav: pd.Series, nav_frequency: str | None = None) -> tuple[pd.Series, int]:
    """Build return series and annualization factor for risk metrics."""
    nav = nav.sort_index()
    periods_per_year = periods_per_year_for_frequency(nav_frequency)
    if len(nav) <= 1:
        return nav.pct_change().dropna(), periods_per_year
    return nav.pct_change().dropna(), periods_per_year


def load_benchmark_calendar(nav_file: str) -> pd.Series | None:
    """Daily benchmark closes written next to nav.csv for monthly reports."""
    path = Path(nav_file).with_name("benchmark.csv")
    if not path.is_file():
        return None
    frame = pd.read_csv(path)
    if frame.empty or len(frame.columns) < 2:
        return None
    frame = frame.rename(columns={frame.columns[0]: "date", frame.columns[1]: "close"})
    frame["date"] = pd.to_datetime(frame["date"], errors="coerce").dt.normalize()
    frame["close"] = pd.to_numeric(frame["close"], errors="coerce")
    frame = frame.dropna(subset=["date", "close"])
    frame = frame[frame["close"] > 0].sort_values("date").drop_duplicates("date", keep="last")
    if frame.empty:
        return None
    return frame.set_index("date")["close"]


def calendar_benchmark_return(
    prices: pd.Series,
    period_start: pd.Timestamp,
    period_end: pd.Timestamp,
) -> float | None:
    """Index return over a calendar window, independent of each product's NAV dates.

    End is the last close on or before period_end. Start is the last close
    strictly before period_start, so 9/1–9/30 is the August close to the
    September close.
    """
    series = pd.to_numeric(prices, errors="coerce").dropna()
    series = series[series > 0].sort_index()
    if series.empty:
        return None
    series.index = pd.to_datetime(series.index).normalize()
    period_start = pd.Timestamp(period_start).normalize()
    period_end = pd.Timestamp(period_end).normalize()
    covered = series[series.index <= period_end]
    prior = series[series.index < period_start]
    if covered.empty or prior.empty:
        return None
    end_px = float(covered.iloc[-1])
    start_px = float(prior.iloc[-1])
    if start_px <= 0:
        return None
    print(
        "[compute_metrics] calendar benchmark "
        f"{prior.index[-1].date()} {start_px:.4f} -> "
        f"{covered.index[-1].date()} {end_px:.4f}"
    )
    return end_px / start_px - 1.0



def nav_level_on_or_before(df: pd.DataFrame, as_of: pd.Timestamp, column: str) -> float | None:
    """Last available value of `column` on or before as_of."""
    if df is None or df.empty or column not in df.columns:
        return None
    work = df[df["date"] <= pd.Timestamp(as_of).normalize()]
    if work.empty:
        return None
    value = float(work[column].iloc[-1])
    if not np.isfinite(value) or value == 0:
        return None
    return value


def holding_period_simple_return(
    df: pd.DataFrame,
    start: pd.Timestamp,
    end: pd.Timestamp,
    column: str = "adj_nav",
) -> float | None:
    """Holding-period return: end_NAV / start_NAV - 1.

    Start NAV is the point on the start date, or the last available point on
    or before that date if the start date itself has no print. End NAV is the
    last point on or before the end date. This is not the weekly/monthly
    prior-close convention.
    """
    if df is None or df.empty or column not in df.columns:
        return None
    start = pd.Timestamp(start).normalize()
    end = pd.Timestamp(end).normalize()
    window = df[df["date"] <= end]
    if window.empty:
        return None
    start_val = nav_level_on_or_before(window, start, column)
    if start_val is None:
        after = window[window["date"] >= start]
        if after.empty:
            return None
        start_val = float(after[column].iloc[0])
        if not np.isfinite(start_val) or start_val == 0:
            return None
    end_val = float(window[column].iloc[-1])
    if not np.isfinite(end_val) or end_val == 0:
        return None
    return end_val / start_val - 1.0


def holding_period_max_drawdown(
    df: pd.DataFrame,
    start: pd.Timestamp,
    end: pd.Timestamp,
    column: str = "adj_nav",
) -> float | None:
    """Peak-to-trough max drawdown on the holding-period NAV path.

    The peak is reset at the start of the window: NAV on the start date, or
    the last available point on or before that date if the start date itself
    has no print. This is not the since-inception / full-history max DD.
    """
    if df is None or df.empty or column not in df.columns:
        return None
    start = pd.Timestamp(start).normalize()
    end = pd.Timestamp(end).normalize()
    window = df[df["date"] <= end]
    if window.empty:
        return None
    prior = window[window["date"] <= start]
    if not prior.empty:
        path = window[window["date"] >= prior["date"].iloc[-1]][column]
    else:
        after = window[window["date"] >= start]
        if after.empty:
            return None
        path = after[column]
    wealth = pd.to_numeric(path, errors="coerce")
    wealth = wealth[np.isfinite(wealth) & (wealth > 0)]
    if wealth.empty:
        return None
    roll_max = wealth.cummax()
    drawdown = (wealth - roll_max) / roll_max
    return float(drawdown.min()) if not drawdown.empty else 0.0


def compute_metrics(
    df: pd.DataFrame,
    as_of_date: pd.Timestamp | None = None,
    nav_frequency: str | None = None,
    week_begin: pd.Timestamp | None = None,
    report_kind: str | None = "weekly",
    period_benchmark: pd.Series | None = None,
    inception_date: pd.Timestamp | None = None,
    operating_end: pd.Timestamp | None = None,
) -> dict:
    work = df.copy()
    if as_of_date is not None:
        as_of_date = pd.Timestamp(as_of_date).normalize()
        work = work[work["date"] <= as_of_date].copy()
        if work.empty:
            raise ValueError(f"截至 {as_of_date.date()} 无净值数据")

    series = work.set_index("date")["adj_nav"]
    bench = work.set_index("date")["csi300"]

    start_nav = float(series.iloc[0])
    end_nav = float(series.iloc[-1])
    total_return = end_nav / start_nav - 1.0

    returns, periods_per_year = risk_return_series(series, nav_frequency)
    volatility = returns.std(ddof=1) * np.sqrt(periods_per_year) if len(returns) > 1 else 0.0

    wealth = series / start_nav
    roll_max = wealth.cummax()
    drawdown = (wealth - roll_max) / roll_max
    max_drawdown = float(drawdown.min()) if not drawdown.empty else 0.0

    win_rate = (returns > 0).sum() / len(returns) if len(returns) > 0 else 0.0
    max_daily_gain = returns.max() if len(returns) > 0 else 0.0
    max_daily_loss = returns.min() if len(returns) > 0 else 0.0

    bench_nav = bench.sort_index()
    bench_returns = bench_nav.pct_change().dropna()
    bench_start = float(bench_nav.iloc[0])
    bench_end = float(bench_nav.iloc[-1])

    ref_date = pd.Timestamp(as_of_date).normalize() if as_of_date is not None else work["date"].iloc[-1]
    kind = normalize_report_kind(report_kind)
    if week_begin is not None:
        week_begin = pd.Timestamp(week_begin).normalize()
        week_mask = (work["date"] >= week_begin) & (work["date"] <= ref_date)
        week_df = work[week_mask]
        if len(week_df) < 1:
            week_df = work.tail(5)
        week_start = week_begin
        week_end = ref_date
        print(f"[compute_metrics] explicit range: week_start={week_start.date()} week_end={week_end.date()} week_df_len={len(week_df)}")
    elif kind == "monthly":
        month_start = ref_date.replace(day=1)
        week_mask = (work["date"] >= month_start) & (work["date"] <= ref_date)
        week_df = work[week_mask]
        if len(week_df) < 1:
            week_df = work.tail(5)
        week_start = month_start
        week_end = ref_date
        print(f"[compute_metrics] monthly default range: week_start={week_start.date()} week_end={week_end.date()} week_df_len={len(week_df)}")
    else:
        ref_iso_week = ref_date.isocalendar()[1]
        ref_iso_year = ref_date.isocalendar()[0]
        week_mask = work["date"].apply(
            lambda d: d.isocalendar()[1] == ref_iso_week and d.isocalendar()[0] == ref_iso_year
        )
        week_df = work[week_mask]
        if len(week_df) < 1:
            week_df = work.tail(5)
        week_start = week_df["date"].iloc[0]
        week_end = week_df["date"].iloc[-1]
    week_start_loc = work.index.get_loc(week_df.index[0])
    # Weekly/monthly reports use the prior close (last NAV before the window).
    # Holding-period reports use end / start - 1, with start = NAV on the
    # chosen start date (or last available NAV on or before that date).
    if kind == "holding":
        holding_ret = holding_period_simple_return(work, week_start, week_end, "adj_nav")
        holding_bench = holding_period_simple_return(work, week_start, week_end, "csi300")
        if holding_ret is not None:
            week_return = holding_ret
        elif week_start_loc > 0:
            prior_row = work.iloc[week_start_loc - 1]
            week_return = float(week_df["adj_nav"].iloc[-1] / prior_row["adj_nav"] - 1)
        else:
            week_return = float(week_df["adj_nav"].iloc[-1] / week_df["adj_nav"].iloc[0] - 1)
        if holding_bench is not None:
            week_bench = holding_bench
        elif week_start_loc > 0:
            prior_row = work.iloc[week_start_loc - 1]
            week_bench = float(week_df["csi300"].iloc[-1] / prior_row["csi300"] - 1)
        else:
            week_bench = float(week_df["csi300"].iloc[-1] / week_df["csi300"].iloc[0] - 1)
    elif week_start_loc > 0:
        prior_row = work.iloc[week_start_loc - 1]
        week_return = float(week_df["adj_nav"].iloc[-1] / prior_row["adj_nav"] - 1)
        week_bench = float(week_df["csi300"].iloc[-1] / prior_row["csi300"] - 1)
    else:
        week_return = float(week_df["adj_nav"].iloc[-1] / week_df["adj_nav"].iloc[0] - 1)
        week_bench = float(week_df["csi300"].iloc[-1] / week_df["csi300"].iloc[0] - 1)
    # Monthly 沪深300本月 is the calendar window (e.g. 8/31 close → 9/30 close),
    # not the product's resampled NAV dates. Otherwise two September reports
    # quote different index returns.
    if kind == "monthly" and period_benchmark is not None:
        calendar_bench = calendar_benchmark_return(period_benchmark, week_start, week_end)
        if calendar_bench is not None:
            week_bench = calendar_bench
    week_excess = week_return - week_bench

    report_year = int(ref_date.year)
    prev_year_df = work[work["date"].dt.year == report_year - 1]
    if not prev_year_df.empty:
        ytd_start_nav = float(prev_year_df["adj_nav"].iloc[-1])
        ytd_start_bench = float(prev_year_df["csi300"].iloc[-1])
        ytd_return = float(work["adj_nav"].iloc[-1] / ytd_start_nav - 1)
        ytd_bench = float(work["csi300"].iloc[-1] / ytd_start_bench - 1)
    else:
        ytd_df = work[work["date"].dt.year == report_year]
        if len(ytd_df) > 1:
            ytd_return = float(ytd_df["adj_nav"].iloc[-1] / ytd_df["adj_nav"].iloc[0] - 1)
            ytd_bench = float(ytd_df["csi300"].iloc[-1] / ytd_df["csi300"].iloc[0] - 1)
        else:
            ytd_return = total_return
            ytd_bench = float(bench.iloc[-1] / bench.iloc[0] - 1)

    bench_total = float(bench.iloc[-1] / bench.iloc[0] - 1)
    excess_total = total_return - bench_total

    week_high_nav = float(week_df["adj_nav"].max())
    week_high_date = week_df.loc[week_df["adj_nav"].idxmax(), "date"]
    prior_df = work[work["date"] < week_start]
    prior_max_nav = float(prior_df["adj_nav"].max()) if not prior_df.empty else float("-inf")
    is_week_all_time_high = week_high_nav > prior_max_nav + 1e-9

    # 成立日期 is the product establishment date when the caller has one.
    # It can be earlier than the first NAV point. Otherwise use the first
    # trading-day NAV, not the first weekly or monthly sample.
    first_nav_date = pd.Timestamp(work["date"].iloc[0]).normalize()
    if inception_date is not None:
        inception = pd.Timestamp(inception_date).normalize()
    else:
        inception = first_nav_date
    # 运作天数 / 年化收益 share one span. Official 成立日期 may be earlier
    # than the first print (keep counting from 成立日期). It may also be
    # later when the file includes predecessor / 同策略 history (e.g. 荣熙共赢
    # established 2026-01-20 but NAV starts 2020-03-30). In that case count
    # from the first NAV used in total_return; otherwise (end/start) is
    # annualized over a short stub and explodes (58.96% over 193 days → 83%).
    # Weekly/monthly sampling must not shrink this to the kept points.
    if operating_end is not None:
        span_end = pd.Timestamp(operating_end).normalize()
    elif as_of_date is not None:
        span_end = pd.Timestamp(as_of_date).normalize()
    else:
        span_end = work["date"].iloc[-1]
    span_start = min(inception, first_nav_date)
    if span_end < span_start:
        span_end = span_start

    # 年化收益: (1+R)^(252/n)-1 with n = 运作天数 (trading days span_start→cutoff inclusive).
    # Keep total_return from first→last NAV of the (possibly weekly) series; do NOT use weekly point count.
    trading_days_n = max(1, count_cn_trading_days(span_start, span_end))
    annual_return = (end_nav / start_nav) ** (252 / trading_days_n) - 1.0
    bench_trading_days_n = max(1, count_cn_trading_days(bench_nav.index[0], bench_nav.index[-1]))
    bench_annual_return = (bench_end / bench_start) ** (252 / bench_trading_days_n) - 1.0
    annual_excess = annual_return - bench_annual_return
    # Sharpe here follows the house convention of annualized return over
    # annualized volatility (no risk-free subtraction), matching the historical
    # reference reports (e.g. 20.57% / 7.09% = 2.90).
    sharpe = annual_return / volatility if volatility > 0 else 0.0
    calmar = annual_return / abs(max_drawdown) if max_drawdown < 0 else 0.0

    return {
        "start_date": inception,
        # Report as-of date (selected week/month end), not last NAV observation.
        # Sparse/weekly series can end earlier than the chosen period end; the
        # header "数据截至" should still reflect the user-selected cutoff.
        "end_date": ref_date,
        "week_start": week_start,
        "week_end": week_end,
        "start_nav": start_nav,
        "end_nav": end_nav,
        "total_return": total_return,
        "annual_return": annual_return,
        "volatility": volatility,
        "max_drawdown": max_drawdown,
        "sharpe": sharpe,
        "calmar": calmar,
        "week_return": week_return,
        "week_bench": week_bench,
        "week_excess": week_excess,
        "ytd_return": ytd_return,
        "ytd_bench": ytd_bench,
        "bench_total": bench_total,
        "excess_total": excess_total,
        "trading_days": trading_days_n,
        "win_rate": win_rate,
        "max_daily_gain": max_daily_gain,
        "max_daily_loss": max_daily_loss,
        "annual_excess": annual_excess,
        "week_df": week_df,
        "week_high_nav": week_high_nav,
        "week_high_date": week_high_date,
        "is_week_all_time_high": is_week_all_time_high,
    }


def fmt_pct(val: float, signed: bool = True) -> str:
    if signed:
        return f"{val * 100:+.2f}%"
    return f"{val * 100:.2f}%"


def build_highlights(
    metrics: dict,
    benchmark_label: str = "沪深300",
    report_kind: str | None = "weekly",
    strategy_phrase: str = "FOF策略",
) -> list[str]:
    labels = REPORT_KIND_LABELS[normalize_report_kind(report_kind)]
    period_name = labels["period_name"]
    wr = metrics["week_return"]
    wb = metrics["week_bench"]
    we = metrics["week_excess"]
    tr = metrics["total_return"]
    md = metrics["max_drawdown"]
    week_high_nav = metrics["week_high_nav"]
    week_high_date = metrics["week_high_date"]
    is_new_high = metrics["is_week_all_time_high"]
    week_end = metrics["week_end"]
    weekday = ["一", "二", "三", "四", "五", "六", "日"][week_high_date.weekday()]
    kind = normalize_report_kind(report_kind)
    if kind == "monthly":
        day_label = f"{week_high_date.day}日"
        range_label = "月内"
    elif kind == "holding":
        day_label = f"{week_high_date.month}月{week_high_date.day}日"
        range_label = "持有期内"
    else:
        day_label = f"周{weekday}"
        range_label = "周内"

    if wr >= 0:
        line1 = f"• 策略表现：{period_name}净值累计上涨{wr * 100:.2f}%，"
    else:
        line1 = f"• 策略表现：{period_name}净值累计下跌{abs(wr) * 100:.2f}%，"

    if is_new_high:
        line2 = f"  {day_label}升至{week_high_nav:.4f}，创运作以来阶段新高。"
    elif wr < 0 and pd.Timestamp(week_high_date).normalize() == pd.Timestamp(week_end).normalize():
        line2 = f"  {day_label}净值{week_high_nav:.4f}。"
    else:
        line2 = f"  {day_label}升至{week_high_nav:.4f}（{range_label}最高）。"

    if we >= 0:
        line3 = f"• 市场环境：{benchmark_label}{period_name}{wb * 100:+.2f}%，"
        line4 = f"  策略跑赢基准{we * 100:.2f}个百分点，超额能力突出。"
    elif wb >= 0:
        line3 = f"• 市场环境：{benchmark_label}{period_name}强势+{wb * 100:.2f}%，"
        line4 = f"  产品低beta特征显现，稳健参与上涨，控制波动。"
    else:
        line3 = f"• 市场环境：{benchmark_label}{period_name}下跌{abs(wb) * 100:.2f}%，"
        line4 = f"  产品随市场同步调整，继续严控波动、稳健运作。"

    line5 = f"• 运作情况：运作以来累计{tr * 100:+.2f}%，最大回撤"
    phrase = (strategy_phrase or "策略").strip() or "策略"
    line6 = f"  {md * 100:.2f}%，{phrase}持续稳健运作。"

    return [line1, line2, line3, line4, line5, line6]


# Prefer a line break after these; do not include closing quotes, so
# “政策效果验证”与“企业…” stays on one phrase when it still fits.
_CJK_BREAK_AFTER = set("，。；、！？,.;）)】》 ")
# If a line would end in 的/之 plus one leftover character, break before 的/之.
_CJK_DONT_SPLIT_AFTER = set("的之")

_VIEW_HEADING_RE = re.compile(r"(【[^】]+】)")
_VIEW_ENUM_RE = re.compile(
    r"(?<!\d)(\d{1,2})[.．、](?=\s*[\u4e00-\u9fffA-Za-z“「【])"
)


def wrap_cjk(text: str, width: int, first_width: int | None = None) -> list[str]:
    """Wrap on character count, preferring a break after punctuation.

    first_width applies only to the first line (used for a hanging prefix).
    """
    cleaned = (text or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if not cleaned or width <= 0:
        return []
    closing = set("，。；、！？,.;）)”’」』】》")
    opening = set("“「『【（(")
    lines: list[str] = []
    use_first = True
    for para in cleaned.split("\n"):
        rest = para.strip()
        if not rest:
            continue
        while rest:
            limit = first_width if use_first and first_width else width
            use_first = False
            limit = max(1, limit)
            if len(rest) <= limit:
                lines.append(rest)
                break
            window = rest[:limit]
            cut = limit
            min_punct = max(4, limit // 3)
            for i, ch in enumerate(window):
                if ch in _CJK_BREAK_AFTER and i >= min_punct:
                    cut = i + 1
            # Never start the next line with a closing quote or comma.
            while cut < len(rest) and rest[cut] in closing:
                cut += 1
            tail = rest[cut:]
            if tail and tail[0] not in closing:
                extra = 0
                while extra < 2 and extra < len(tail) and tail[extra] not in closing:
                    extra += 1
                if extra < len(tail) and tail[extra] in closing:
                    cut = cut + extra + 1
                elif extra == len(tail):
                    cut = cut + extra
            # If this cut lands inside “…” and the closer is nearby, take it.
            open_i = rest.rfind("“", 0, cut)
            close_i = rest.rfind("”", 0, cut)
            if open_i > close_i:
                nxt = rest.find("”", cut)
                if nxt >= 0 and nxt - (limit - 1) <= 6:
                    cut = nxt + 1
                    while cut < len(rest) and rest[cut] in closing:
                        cut += 1
            # Don't end a line on an opening quote or bracket.
            while cut > min_punct and rest[cut - 1] in opening:
                cut -= 1
            # Don't end a line with 的/之; keep "的中高比例" together on the next line.
            if (
                cut >= 2
                and cut < len(rest)
                and rest[cut - 1] in _CJK_DONT_SPLIT_AFTER
            ):
                new_cut = cut - 1
                if new_cut >= max(1, limit * 2 // 3):
                    cut = new_cut
            elif (
                cut >= 2
                and cut < len(rest)
                and rest[cut - 2] in _CJK_DONT_SPLIT_AFTER
                and rest[cut - 1] not in closing
            ):
                new_cut = cut - 2
                if new_cut >= max(1, limit * 2 // 3):
                    cut = new_cut
            if cut <= 0 or cut >= len(rest):
                cut = min(len(rest), max(1, limit))
            lines.append(rest[:cut].strip())
            rest = rest[cut:].strip()
    return lines


def _split_manager_view_blocks(text: str) -> list[tuple[str, str]]:
    """Split 观点 into headings, numbered items, and body paragraphs."""
    cleaned = (text or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if not cleaned:
        return []
    cleaned = _VIEW_HEADING_RE.sub(lambda m: "\n" + m.group(1) + "\n", cleaned)
    cleaned = _VIEW_ENUM_RE.sub(lambda m: "\n" + m.group(1) + ". ", cleaned)
    blocks: list[tuple[str, str]] = []
    for raw in cleaned.split("\n"):
        part = " ".join(raw.split())
        if not part:
            continue
        if re.fullmatch(r"【[^】]+】", part):
            blocks.append(("heading", part))
            continue
        enum = re.match(r"(\d{1,2})[.．、]\s*(.*)$", part)
        if enum:
            marker = f"{enum.group(1)}. "
            body = enum.group(2).strip()
            blocks.append(("item", marker + body))
            continue
        blocks.append(("body", part))
    return blocks


def format_manager_view_lines(text: str, wrap_width: int = 22, prefix: str = "• 基金经理观点：") -> list[str]:
    """Render 基金经理观点 with headings and 1. 2. 3. items on their own lines."""
    blocks = _split_manager_view_blocks(text)
    if not blocks:
        return []
    lines = [prefix]
    for kind, chunk in blocks:
        if kind == "heading":
            lines.append(f"  {chunk}")
            continue
        if kind == "item":
            marker, _, body = chunk.partition(" ")
            marker = marker if marker.endswith(" ") else marker + " "
            # "1. " hangs; wrapped body aligns under the text, not the number.
            inner_width = max(8, wrap_width - len(marker))
            wrapped = wrap_cjk(body, inner_width) if body else []
            if not wrapped:
                lines.append("  " + marker.strip())
                continue
            lines.append("  " + marker + wrapped[0])
            pad = "  " + " " * len(marker)
            for ln in wrapped[1:]:
                lines.append(pad + ln)
            continue
        for ln in wrap_cjk(chunk, wrap_width):
            lines.append(f"  {ln}")
    return lines


def build_holdings_highlights(
    metrics: dict,
    strategy_phrase: str = "FOF策略",
    manager_view: str = "",
    report_kind: str | None = "weekly",
    wrap_width: int = 22,
) -> list[str]:
    """Same 要点 as the curve weekly, with 市场环境 replaced by 基金经理观点.

    Headings like 【宏观与市场定调】 and numbered points stay on their own lines;
    the full comment is wrapped and not truncated.
    """
    base = build_highlights(
        metrics,
        report_kind=report_kind,
        strategy_phrase=strategy_phrase,
    )
    prefix = "• 基金经理观点："
    view_lines = format_manager_view_lines(manager_view, wrap_width=wrap_width, prefix=prefix)
    if not view_lines:
        empty_period = REPORT_KIND_LABELS[normalize_report_kind(report_kind)]["period_name"]
        view_lines = [f"• 基金经理观点：{empty_period}暂无。"]
    return base[:2] + view_lines + base[4:6]


# Long-view essay: full-width commentary under a compact chart + pie row.
_LONGVIEW_WRAP = 46
_LONGVIEW_BODY_PT = 9.5
_LONGVIEW_HEAD_PT = 11.5


# A bare line this short is a section title. A longer bare line is a subtitle
# that collects the 「名称：」 lines under it.
_LONGVIEW_HEADING_UNITS = 12
_LONGVIEW_MARKER_RE = re.compile(
    r"^(?:"
    r"[（(]\s*(?:\d{1,2}|[一二三四五六七八九十]{1,3})\s*[)）]\s*"
    r"|\d{1,2}\s*[.．、)）](?!\d)\s*"
    r"|(?:第\s*)?[一二三四五六七八九十]{1,3}\s*[、.．]\s*"
    r"|[•·●▪\-—*]\s+"
    r")"
)
_LONGVIEW_INLINE_MARKER_RE = re.compile(
    r"(?<![\d（(])(?:"
    r"[（(]\s*\d{1,2}\s*[)）]\s*"
    r"|\d{1,2}\s*[.．、)）](?!\d)\s*"
    r"|(?:第\s*)?[一二三四五六七八九十]{1,3}\s*[、.．]\s*"
    r")(?=[\u4e00-\u9fffA-Za-z“「【])"
)


def _longview_units(text: str) -> int:
    return len(re.sub(r"\s+", "", text or ""))


def _split_lead_in(text: str) -> tuple[str, str]:
    """Bold the short label before the first colon. The rest stays body text."""
    matched = re.match(r"^([^：:]{2,16}[：:])\s*(.*)$", (text or "").strip())
    if not matched:
        return "", (text or "").strip()
    return matched.group(1), matched.group(2).strip()


def _is_longview_title_item(body: str) -> bool:
    """A short numbered line with no colon is a subtitle, same red as a lead-in."""
    body = (body or "").strip()
    return bool(body) and len(body) <= 28 and "：" not in body and ":" not in body


def _longview_heading_label(text: str) -> str | None:
    """A short bare line, or 【标题】, is a section. A name plus a sentence is not."""
    part = " ".join((text or "").split())
    if not part:
        return None
    bracket = re.fullmatch(r"【([^】]+)】", part)
    if bracket:
        return bracket.group(1).strip()
    if _split_lead_in(part)[0]:
        return None
    if re.search(r"[。！？；]$", part):
        return None
    if "：" in part or ":" in part:
        return None
    if _longview_units(part) <= _LONGVIEW_HEADING_UNITS:
        return part
    return None


def _is_longview_subtitle(text: str) -> bool:
    part = " ".join((text or "").split())
    if not part or _split_lead_in(part)[0]:
        return False
    if re.search(r"[。！？；]$", part):
        return False
    units = _longview_units(part)
    return _LONGVIEW_HEADING_UNITS < units <= 28


def _strip_longview_marker(line: str) -> tuple[str, str]:
    matched = _LONGVIEW_MARKER_RE.match(line)
    if not matched:
        return "", line.strip()
    return matched.group(0).strip(), line[matched.end():].strip()


def _is_longview_child_marker(marker: str) -> bool:
    return bool(marker) and marker[:1] in "•·●▪-*—"


def _keeps_following_bullets(body: str) -> bool:
    """A sentence ending in a colon introduces the dashed lines written under it."""
    return (body or "").rstrip().endswith(("：", ":"))


def _explode_longview_lines(text: str) -> list[str]:
    cleaned = (text or "").replace("\r\n", "\n").replace("\r", "\n")
    cleaned = _VIEW_HEADING_RE.sub(lambda m: "\n" + m.group(1) + "\n", cleaned)
    cleaned = _LONGVIEW_INLINE_MARKER_RE.sub(lambda m: "\n" + m.group(0), cleaned)
    lines: list[str] = []
    for raw in cleaned.split("\n"):
        part = " ".join(raw.split())
        if part:
            lines.append(part)
    return lines


def _merge_hanging_labels(rows: list[tuple[str, str]]) -> list[tuple[str, str]]:
    """「市场走势：」 on its own line joins the paragraph underneath."""
    merged: list[tuple[str, str]] = []
    index = 0
    while index < len(rows):
        marker, body = rows[index]
        lead, rest = _split_lead_in(body)
        if lead and not rest and index + 1 < len(rows):
            next_marker, next_body = rows[index + 1]
            next_lead, _next_rest = _split_lead_in(next_body)
            if (
                not next_marker
                and not next_lead
                and _longview_heading_label(next_body) is None
                and not _is_longview_subtitle(next_body)
            ):
                merged.append((marker, lead + next_body))
                index += 2
                continue
        merged.append((marker, body))
        index += 1
    return merged


def _structure_longview_blocks(text: str) -> list[tuple[str, str]]:
    """Turn loose notes into the report's sections, numbered points, and sub-points.

    A line of up to 12 characters is a red section, whether it is bare, 【】,
    or written as 一、 / 1. The same section's 「名称：正文」 lines become
    1. 2. 3. even when the numbers were omitted, written as 1、 （1） or -.
    A longer bare line, such as 「下一步 FOF 组合调仓与投资策略」, is a numbered
    subtitle and the following unnamed 「名称：」 lines sit under it.
    A dashed line under a sentence that already ends with a colon stays with
    that sentence. 「权益配置：」 keeps its label and does not take the next number.
    """
    rows = _merge_hanging_labels([
        _strip_longview_marker(line) for line in _explode_longview_lines(text)
    ])
    blocks: list[tuple[str, str]] = []
    number = 0
    subtitle_open = False
    lead_in_open = False

    def add_point(body: str, as_title: bool) -> None:
        nonlocal number, subtitle_open, lead_in_open
        number += 1
        blocks.append(("item", f"{number}. {body}"))
        subtitle_open = as_title
        lead_in_open = (not as_title) and _keeps_following_bullets(body)

    for marker, body in rows:
        if not body:
            continue
        heading = _longview_heading_label(body)
        if heading is not None and not _is_longview_subtitle(body):
            blocks.append(("heading", heading))
            number = 0
            subtitle_open = False
            lead_in_open = False
            continue
        if _is_longview_subtitle(body):
            add_point(body, True)
            continue
        if subtitle_open and (not marker or _is_longview_child_marker(marker)):
            blocks.append(("body", body))
            continue
        if lead_in_open and _is_longview_child_marker(marker):
            blocks.append(("body", body))
            continue
        add_point(body, False)
    return blocks


def _longview_runs(text: str, empty_label: str) -> list:
    """Visual lines for the essay. Each line is (kind, payload)."""
    blocks = _structure_longview_blocks(text)
    if not blocks:
        return [("line", "body", [("body", f"{empty_label}暂无。")])]

    runs: list = []
    indent_next = False
    started = False
    for kind, chunk in blocks:
        if started:
            runs.append(("gap", 0.11 if kind == "heading" else 0.055))
        started = True
        if kind == "heading":
            runs.append(("head", chunk))
            indent_next = False
            continue
        if kind == "item":
            marker, _, body = chunk.partition(" ")
            marker = (marker or "").strip()
            body = body.strip()
            marker_label = marker if marker.endswith(".") else f"{marker}."
            if _is_longview_title_item(body):
                inner = max(12, _LONGVIEW_WRAP - len(marker_label) - 1)
                wrapped = wrap_cjk(body, inner) or [""]
                for index, line in enumerate(wrapped):
                    if index == 0:
                        runs.append(("line", "item", [("marker", marker_label + " "), ("title", line)]))
                    else:
                        runs.append(("line", "item-cont", [("title", line)], marker_label + " "))
                indent_next = True
            else:
                lead, rest = _split_lead_in(body)
                inner = max(12, _LONGVIEW_WRAP - len(marker_label) - 1)
                first_w = max(8, inner - len(lead))
                wrapped = wrap_cjk(rest, inner, first_width=first_w) if rest else []
                pieces: list[tuple[str, str]] = [("marker", marker_label + " ")]
                if lead:
                    pieces.append(("lead", lead))
                if wrapped:
                    pieces.append(("body", wrapped[0]))
                runs.append(("line", "item", pieces))
                for line in wrapped[1:]:
                    runs.append(("line", "item-cont", [("body", line)], marker_label + " "))
                indent_next = _keeps_following_bullets(body)
            continue

        lead, rest = _split_lead_in(chunk)
        slot = "sub" if indent_next else "body"
        inner = _LONGVIEW_WRAP - (3 if slot == "sub" else 0)
        source = rest if lead else chunk
        first_w = max(8, inner - len(lead)) if lead else inner
        wrapped = wrap_cjk(source, inner, first_width=first_w) if source else []
        if lead and not wrapped:
            runs.append(("line", slot, [("lead", lead)]))
        elif lead:
            first_pieces: list[tuple[str, str]] = [("lead", lead)]
            if wrapped:
                first_pieces.append(("body", wrapped[0]))
            runs.append(("line", slot, first_pieces))
            for line in wrapped[1:]:
                runs.append(("line", slot, [("body", line)]))
        else:
            for line in wrapped or [chunk]:
                runs.append(("line", slot, [("body", line)]))
    return runs


def _longview_runs_height(runs: list) -> float:
    height = 0.0
    for run in runs:
        if run[0] == "gap":
            height += float(run[1])
        elif run[0] == "head":
            height += 0.28
        else:
            height += 0.205
    return height


def _longview_performance_blurb(metrics: dict, strategy_phrase: str, report_kind: str | None) -> str:
    labels = REPORT_KIND_LABELS[normalize_report_kind(report_kind)]
    period_name = labels["period_name"]
    wr = float(metrics.get("week_return") or 0)
    tr = float(metrics.get("total_return") or 0)
    md = float(metrics.get("max_drawdown") or 0)
    end_nav = float(metrics.get("end_nav") or 0)
    week_high_nav = float(metrics.get("week_high_nav") or end_nav)
    week_high_date = metrics.get("week_high_date")
    kind = normalize_report_kind(report_kind)
    day_label = ""
    if week_high_date is not None:
        ts = pd.Timestamp(week_high_date)
        if kind == "weekly":
            day_label = "周" + ["一", "二", "三", "四", "五", "六", "日"][ts.weekday()]
        elif kind == "monthly":
            day_label = f"{ts.day}日"
        else:
            day_label = f"{ts.month}月{ts.day}日"
    direction = "上涨" if wr >= 0 else "下跌"
    if metrics.get("is_week_all_time_high") and day_label:
        high_bit = f"，{day_label}升至{week_high_nav:.4f}，创运作以来阶段新高"
    else:
        high_bit = f"，最新净值 {end_nav:.4f}"
    phrase = (strategy_phrase or "策略").strip() or "策略"
    return (
        f"{period_name}净值累计{direction}{abs(wr) * 100:.2f}%{high_bit}。"
        f"运作以来累计{tr * 100:+.2f}%，最大回撤 {md * 100:.2f}%，{phrase}持续稳健运作。"
    )


def _longview_file_suffix(kind: str) -> str:
    return {
        "monthly": "月报_持仓版l",
        "holding": "持有期报告_持仓版l",
        "weekly": "周报_持仓版l",
    }.get(kind, "周报_持仓版l")


class _InchPage:
    def __init__(self, fig_w: float, fig_h: float):
        self.w = fig_w
        self.h = fig_h

    def x(self, inches: float) -> float:
        return inches / self.w

    def y(self, inches: float) -> float:
        return inches / self.h


def _lv_text(ax, page: _InchPage, x_in: float, y_in: float, text: str, fp, size=12, color=C_TEXT, weight="normal", ha="left", va="center", zorder=3):
    draw_text(
        ax, page.x(x_in), page.y(y_in), text, fp,
        size=size, color=color, weight=weight, ha=ha, va=va, zorder=zorder,
    )


def _lv_card(ax, page: _InchPage, x: float, y: float, w: float, h: float):
    ax.add_patch(FancyBboxPatch(
        (page.x(x + 0.015), page.y(y - 0.015)), page.x(w), page.y(h),
        boxstyle=f"round,pad=0,rounding_size={page.x(0.08)}",
        facecolor="#000000", edgecolor="none", alpha=0.03,
        transform=ax.transAxes, clip_on=False, zorder=1,
    ))
    ax.add_patch(FancyBboxPatch(
        (page.x(x), page.y(y)), page.x(w), page.y(h),
        boxstyle=f"round,pad=0,rounding_size={page.x(0.08)}",
        facecolor=C_CARD, edgecolor=C_BORDER, linewidth=0.8,
        transform=ax.transAxes, clip_on=False, zorder=2,
    ))


def _lv_section_title(ax, page: _InchPage, x: float, top: float, title: str, fp):
    """Title sitting just inside the top of a card. `top` is the card's top edge, inches from the bottom."""
    _lv_text(ax, page, x + 0.16, top - 0.22, title, fp, size=12, color=C_PRIMARY, weight="bold", va="center")
    ax.add_patch(Rectangle(
        (page.x(x + 0.08), page.y(top - 0.30)), page.x(0.045), page.y(0.15),
        transform=ax.transAxes, color=C_PRIMARY, clip_on=False, zorder=3,
    ))


def _draw_longview_holdings(fig, ax, page: _InchPage, x: float, y: float, w: float, h: float, slices: list[dict], fp):
    """Name and share beside each slice, with a leader line, same as 持仓版."""
    if not slices:
        _lv_text(ax, page, x + w / 2, y + h * 0.42, "暂无二级策略持仓", fp, size=10, color=C_TEXT_LIGHT, ha="center")
        return
    # Title and the valuation hint use the top of the card.
    draw_strategy_donut(
        fig,
        [
            page.x(x + 0.02),
            page.y(y + 0.04),
            page.x(w - 0.04),
            page.y(max(0.4, h - 0.58)),
        ],
        slices,
        fp,
    )


def _text_width_in(text: str, size: float) -> float:
    units = 0.0
    for ch in text:
        if "\u4e00" <= ch <= "\u9fff" or ch in "，。；、！？：:“”''（）【】《》":
            units += 1.0
        elif ch == " ":
            units += 0.33
        else:
            units += 0.55
    return units * (size / 72.0) * 1.05


def _draw_rich_line(ax, page: _InchPage, x_in: float, y_in: float, pieces: list[tuple[str, str]], fp, size: float):
    cursor = x_in
    for role, text in pieces:
        if not text:
            continue
        if role == "marker":
            color, weight = C_PRIMARY, "bold"
        elif role == "lead":
            color, weight = C_PRIMARY, "bold"
        elif role == "title":
            color, weight = C_PRIMARY, "bold"
        else:
            color, weight = C_TEXT, "normal"
        _lv_text(ax, page, cursor, y_in, text, fp, size=size, color=color, weight=weight, ha="left", va="center")
        cursor += _text_width_in(text, size)


def _draw_longview_interval_table(ax, page: _InchPage, x: float, y: float, w: float, h: float, rows: list[dict], fp):
    _lv_card(ax, page, x, y, w, h)
    _lv_section_title(ax, page, x, y + h, "区间收益率", fp)
    headers = ["年份"] + [f"{month}月" for month in range(1, 13)] + ["胜率", "全年"]
    n_cols = len(headers)
    body = list(rows) or [{"year": "—"}]
    n_body = len(body)
    top_pad = 0.40
    bottom_pad = 0.08
    side_pad = 0.08
    table_h = max(0.2, h - top_pad - bottom_pad)
    row_h = table_h / (n_body + 1)
    table_x = x + side_pad
    table_w = w - side_pad * 2
    col_w = table_w / n_cols
    header_bottom = y + bottom_pad + n_body * row_h

    for index, header in enumerate(headers):
        cell_x = table_x + index * col_w
        ax.add_patch(Rectangle(
            (page.x(cell_x), page.y(header_bottom)), page.x(col_w), page.y(row_h),
            transform=ax.transAxes, facecolor=C_GRAY, edgecolor=C_BORDER,
            linewidth=0.4, clip_on=False, zorder=3,
        ))
        _lv_text(
            ax, page, cell_x + col_w / 2, header_bottom + row_h / 2, header, fp,
            size=7, color=C_TEXT, weight="bold", ha="center",
        )

    for row_index, row in enumerate(body):
        cell_bottom = header_bottom - (row_index + 1) * row_h
        bg = C_CARD if row_index % 2 == 0 else C_GRAY
        values: list[tuple[str, str]] = [(str(row.get("year", "—")), C_TEXT)]
        for month in range(1, 13):
            val = row.get(month)
            if val is None:
                values.append(("—", C_TEXT_LIGHT))
            else:
                values.append((f"{float(val) * 100:.2f}%", ret_color(float(val))))
        win = row.get("win_rate")
        values.append((f"{float(win) * 100:.2f}%" if win is not None else "—", C_TEXT))
        annual = row.get("annual")
        values.append((
            f"{float(annual) * 100:.2f}%" if annual is not None else "—",
            ret_color(float(annual)) if annual is not None else C_TEXT,
        ))
        for index in range(n_cols):
            cell_x = table_x + index * col_w
            ax.add_patch(Rectangle(
                (page.x(cell_x), page.y(cell_bottom)), page.x(col_w), page.y(row_h),
                transform=ax.transAxes, facecolor=bg, edgecolor=C_BORDER,
                linewidth=0.3, clip_on=False, zorder=3,
            ))
        for index, (text, color) in enumerate(values):
            weight = "bold" if index >= n_cols - 2 and text != "—" else "normal"
            _lv_text(
                ax, page, table_x + index * col_w + col_w / 2, cell_bottom + row_h / 2,
                text, fp, size=6.5, color=color, weight=weight, ha="center",
            )


def _make_longview_report(
    ctx: dict,
    *,
    output_dir: str,
    product_name: str,
    report_title: str,
    product_tagline: str,
    strategy_phrase: str = "FOF策略",
    manager_view: str = "",
    strategy_slices: list[dict] | None = None,
    holdings_as_of: str | None = None,
) -> tuple[str, str]:
    """Holdings report with room for a long 基金经理观点.

    Compact statistics sit on the left with the strategy pie beside them.
    The cumulative curve is full width, and the commentary grows the page.
    """
    labels = REPORT_KIND_LABELS[ctx["kind"]]
    plot_df = ctx["plot_df"]
    interval_rows = ctx["interval_rows"]
    metrics = ctx["metrics"]
    fp, fp_bold = configure_cn_font()
    if fp is None:
        raise RuntimeError(
            "未找到可用的中文字体。请在服务器执行: bash scripts/deploy/setup-haitai-week-report.sh"
        )
    title_fp = fp_bold or fp

    fig_w = 7.5
    margin = 0.28
    content_w = fig_w - margin * 2
    runs = _longview_runs(manager_view, labels["period_name"])
    blurb = _longview_performance_blurb(metrics, strategy_phrase, ctx["kind"])
    blurb_lines = wrap_cjk(blurb, 52) or [blurb]
    blurb_h = 0.12 + len(blurb_lines) * 0.175 + 0.10
    essay_h = 0.40 + blurb_h + 0.12 + _longview_runs_height(runs) + 0.32
    n_body = max(len(interval_rows), 1)
    table_h = 0.40 + 0.08 + (n_body + 1) * 0.205
    header_h = 0.76
    banner_h = 0.34
    stats_pie_h = 3.45
    chart_h = 3.55

    cursor = 0.0
    cursor += header_h + 0.10
    banner_from_top = cursor
    cursor += banner_h + 0.11
    band_from_top = cursor
    cursor += stats_pie_h + 0.12
    chart_from_top = cursor
    cursor += chart_h + 0.12
    table_from_top = cursor
    cursor += table_h + 0.12
    essay_from_top = cursor
    # Room under the last line so it is not covered by the footer bar.
    cursor += essay_h + 0.22
    footer_h = 0.52
    fig_h = cursor + footer_h

    def from_top(inches: float) -> float:
        return fig_h - inches

    page = _InchPage(fig_w, fig_h)
    fig = plt.figure(figsize=(fig_w, fig_h), facecolor=C_BG)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.axis("off")

    for y_coord in np.linspace(0.08, 1.0, 42):
        alpha = (y_coord - 0.08) / 0.92 * 0.035
        ax.add_patch(Rectangle(
            (0, y_coord), 1, 0.012, transform=ax.transAxes,
            color="#94A3B8", alpha=alpha, zorder=0, clip_on=False,
        ))

    header_bottom = from_top(header_h)
    ax.add_patch(Rectangle(
        (0, page.y(header_bottom)), 1, page.y(header_h),
        transform=ax.transAxes, color=C_PRIMARY, clip_on=False, zorder=2,
    ))
    ax.add_patch(Rectangle(
        (0, page.y(header_bottom - 0.028)), 1, page.y(0.028),
        transform=ax.transAxes, color=C_GOLD, clip_on=False, zorder=3,
    ))
    for offset in np.linspace(-0.15, 1.15, 18):
        ax.plot(
            [offset, offset + 0.10],
            [page.y(header_bottom), 1.0],
            transform=ax.transAxes, color="white", alpha=0.045, linewidth=0.8, clip_on=True, zorder=3,
        )

    week_range = (
        f"{metrics['week_start'].strftime('%Y.%m.%d')}"
        f" – {metrics['week_end'].strftime('%Y.%m.%d')}"
    )
    report_date = metrics["end_date"].strftime("%Y年%m月%d日")
    _lv_text(ax, page, 0.36, header_bottom + 0.46, report_title, title_fp, size=20, color="white", weight="bold")
    _lv_text(ax, page, 0.36, header_bottom + 0.18, labels["kind_name"], fp, size=12, color="#FFCDD2")
    _lv_text(ax, page, fig_w - 0.36, header_bottom + 0.46, report_date, fp, size=11, color="white", ha="right")
    _lv_text(
        ax, page, fig_w - 0.36, header_bottom + 0.18,
        f"数据截至 {metrics['end_date'].strftime('%Y-%m-%d')}",
        fp, size=9, color="#FFCDD2", ha="right",
    )

    banner_top = from_top(banner_from_top)
    banner_bottom = banner_top - banner_h
    ax.add_patch(FancyBboxPatch(
        (page.x(margin), page.y(banner_bottom)), page.x(content_w), page.y(banner_h),
        boxstyle=f"round,pad=0,rounding_size={page.x(0.06)}",
        facecolor="white", edgecolor=C_GOLD, linewidth=0.8,
        transform=ax.transAxes, clip_on=False, zorder=3,
    ))
    ax.add_patch(Rectangle(
        (page.x(margin), page.y(banner_bottom)), page.x(0.055), page.y(banner_h),
        transform=ax.transAxes, color=C_PRIMARY, clip_on=False, zorder=4,
    ))
    _lv_text(
        ax, page, margin + 0.16, banner_bottom + banner_h / 2,
        f"{labels['period_broadcast']}（{week_range}）",
        title_fp, size=10, color=C_PRIMARY, weight="bold",
    )
    _lv_text(
        ax, page, fig_w - margin - 0.12, banner_bottom + banner_h / 2,
        product_tagline, fp, size=9.5, color=C_TEXT_LIGHT, ha="right",
    )

    band_top = from_top(band_from_top)
    band_bottom = band_top - stats_pie_h
    pie_w = 3.40
    gap_x = 0.08
    stats_w = content_w - pie_w - 0.12
    kpi_w = (stats_w - gap_x) / 2
    kpi_row_h = (stats_pie_h - gap_x * 2) / 3
    nav_card = ("最新净值", f"{metrics['end_nav']:.4f}", C_TEXT)
    stat_items = [
        (labels["period_return"], fmt_pct(metrics["week_return"]), ret_color(metrics["week_return"])),
        ("今年以来", fmt_pct(metrics["ytd_return"]), ret_color(metrics["ytd_return"])),
        ("运作以来", fmt_pct(metrics["total_return"]), ret_color(metrics["total_return"])),
        nav_card,
        ("年化波动", fmt_pct(metrics["volatility"], signed=False), C_TEXT),
        ("最大回撤", fmt_pct(metrics["max_drawdown"]), C_DOWN if metrics["max_drawdown"] < 0 else C_TEXT),
    ]
    for index, (label, value, color) in enumerate(stat_items):
        col = index % 2
        row = index // 2
        card_x = margin + col * (kpi_w + gap_x)
        row_top = band_top - row * (kpi_row_h + gap_x)
        row_bottom = row_top - kpi_row_h
        _lv_card(ax, page, card_x, row_bottom, kpi_w, kpi_row_h)
        _lv_text(ax, page, card_x + kpi_w / 2, row_bottom + kpi_row_h * 0.66, label, fp, size=8, color=C_TEXT_LIGHT, ha="center")
        _lv_text(ax, page, card_x + kpi_w / 2, row_bottom + kpi_row_h * 0.32, value, title_fp, size=12, color=color, weight="bold", ha="center")

    pie_x = margin + stats_w + 0.12
    _lv_card(ax, page, pie_x, band_bottom, pie_w, stats_pie_h)
    _lv_section_title(ax, page, pie_x, band_top, "持仓饼图", title_fp)
    pie_hint = "二级策略 · 按持仓市值"
    if holdings_as_of:
        pie_hint = f"{pie_hint} · 估值日 {holdings_as_of}"
    _lv_text(ax, page, pie_x + 0.14, band_top - 0.46, pie_hint, fp, size=7.5, color=C_TEXT_LIGHT)

    chart_top = from_top(chart_from_top)
    chart_card_bottom = chart_top - chart_h
    _lv_card(ax, page, margin, chart_card_bottom, content_w, chart_h)
    _lv_section_title(ax, page, margin, chart_top, "累计收益率走势", title_fp)
    chart_left = margin + 0.48
    chart_bottom = chart_card_bottom + 0.36
    chart_width = content_w - 0.66
    chart_height = chart_h - 0.82
    chart_ax = fig.add_axes([
        page.x(chart_left), page.y(chart_bottom), page.x(chart_width), page.y(chart_height),
    ])
    chart_ax.set_facecolor(C_CARD)
    start_nav = float(plot_df["adj_nav"].iloc[0])
    fund_cum = (plot_df.set_index("date")["adj_nav"] / start_nav - 1) * 100
    chart_ax.plot(fund_cum.index, fund_cum.values, color=C_UP, linewidth=2.0, label=product_name, zorder=3)
    chart_ax.fill_between(fund_cum.index, fund_cum.values, 0, color=C_UP, alpha=0.08, zorder=2)
    chart_ax.axvspan(
        metrics["week_start"], metrics["week_end"],
        color=C_UP, alpha=0.12, label=labels["period_range_label"], zorder=0,
    )
    x_min, x_max = _history_x_limits(fund_cum.index)
    chart_ax.set_xlim(x_min, x_max)
    y_lo = min(0.0, float(fund_cum.min()))
    y_hi = float(fund_cum.max())
    y_span = max(y_hi - y_lo, 1.0)
    chart_ax.set_ylim(y_lo - y_span * 0.03, y_hi + y_span * 0.18)
    last_date = fund_cum.index[-1]
    last_val = float(fund_cum.values[-1])
    chart_ax.plot(last_date, last_val, marker="o", color=C_UP, markersize=4.5, zorder=5)
    chart_ax.annotate(
        f"{last_val:+.2f}%",
        xy=(last_date, last_val),
        xytext=(-8, 7),
        textcoords="offset points",
        fontsize=8,
        fontproperties=fp,
        color="white",
        weight="bold",
        ha="right",
        va="bottom",
        clip_on=False,
        bbox=dict(boxstyle="round,pad=0.18", facecolor=C_UP, edgecolor="none", alpha=0.95),
        zorder=6,
    )
    chart_ax.axhline(0, color=C_BORDER, linewidth=0.8)
    chart_ax.grid(True, alpha=0.15, linestyle=":", color="#94A3B8")
    date_locator, date_formatter = _history_date_ticks(fund_cum.index)
    chart_ax.xaxis.set_major_locator(date_locator)
    chart_ax.xaxis.set_major_formatter(date_formatter)
    chart_ax.tick_params(axis="x", labelsize=7.5, colors=C_TEXT_LIGHT, pad=2)
    chart_ax.tick_params(axis="y", labelsize=7.5, colors=C_TEXT_LIGHT)
    for tick_label in list(chart_ax.get_xticklabels()) + list(chart_ax.get_yticklabels()):
        tick_label.set_fontproperties(fp)
    for spine_name in ("top", "right"):
        chart_ax.spines[spine_name].set_visible(False)
    chart_ax.spines["left"].set_color(C_BORDER)
    chart_ax.spines["bottom"].set_color(C_BORDER)
    ylabel_kwargs = dict(transform=chart_ax.transAxes, fontsize=8, color=C_TEXT_LIGHT, ha="left", va="top", zorder=10)
    ylabel_kwargs["fontproperties"] = fp
    chart_ax.text(0.02, 0.96, "收益率 (%)", **ylabel_kwargs)
    legend_kwargs = dict(
        loc="upper left", bbox_to_anchor=(0.16, 1.0), fontsize=8,
        framealpha=0.95, facecolor="white", edgecolor=C_BORDER,
    )
    legend_kwargs["prop"] = fp
    chart_ax.legend(**legend_kwargs)

    pie_slices = strategy_slices or []
    _draw_longview_holdings(fig, ax, page, pie_x, band_bottom, pie_w, stats_pie_h, pie_slices, fp)

    table_top = from_top(table_from_top)
    _draw_longview_interval_table(
        ax, page, margin, table_top - table_h, content_w, table_h, interval_rows, fp,
    )

    essay_top = from_top(essay_from_top)
    essay_bottom = essay_top - essay_h
    _lv_card(ax, page, margin, essay_bottom, content_w, essay_h)
    _lv_section_title(ax, page, margin, essay_top, "基金经理观点", title_fp)
    blurb_top = essay_top - 0.42
    blurb_bottom = blurb_top - blurb_h
    ax.add_patch(FancyBboxPatch(
        (page.x(margin + 0.12), page.y(blurb_bottom)), page.x(content_w - 0.24), page.y(blurb_h),
        boxstyle=f"round,pad=0,rounding_size={page.x(0.05)}",
        facecolor=C_GRAY, edgecolor="none",
        transform=ax.transAxes, clip_on=False, zorder=3,
    ))
    for index, line in enumerate(blurb_lines):
        _lv_text(
            ax, page, margin + 0.26, blurb_top - 0.16 - index * 0.175,
            line, fp, size=8.5, color=C_TEXT,
        )

    text_x = margin + 0.22
    sub_indent = 0.20
    y_cursor = blurb_bottom - 0.16
    for run in runs:
        kind = run[0]
        if kind == "gap":
            y_cursor -= float(run[1])
            continue
        if kind == "head":
            y_cursor -= 0.14
            ax.add_patch(Rectangle(
                (page.x(text_x), page.y(y_cursor - 0.07)), page.x(0.045), page.y(0.14),
                transform=ax.transAxes, color=C_PRIMARY, clip_on=False, zorder=3,
            ))
            _lv_text(ax, page, text_x + 0.10, y_cursor, run[1], title_fp, size=_LONGVIEW_HEAD_PT, color=C_PRIMARY, weight="bold")
            y_cursor -= 0.14
            continue
        y_cursor -= 0.102
        slot = run[1]
        pieces = run[2]
        line_x = text_x + (sub_indent if slot == "sub" else 0.0)
        if slot == "item-cont":
            line_x += _text_width_in(run[3], _LONGVIEW_BODY_PT)
        _draw_rich_line(ax, page, line_x, y_cursor, pieces, fp, _LONGVIEW_BODY_PT)
        y_cursor -= 0.103

    ax.add_patch(Rectangle(
        (0, 0), 1, page.y(footer_h),
        transform=ax.transAxes, color=C_PRIMARY, clip_on=False, zorder=4,
    ))
    ax.add_patch(Rectangle(
        (0, page.y(footer_h - 0.015)), 1, page.y(0.015),
        transform=ax.transAxes, color=C_GOLD, clip_on=False, zorder=5,
    ))
    disclaimer = "本报告仅供合格投资者及合作渠道参考，不构成投资建议。过往业绩不代表未来表现，市场有风险，投资需谨慎。"
    # The red bar is zorder 4. Text at the default zorder sits underneath it,
    # which is why the disclaimer disappeared.
    _lv_text(
        ax, page, fig_w / 2, footer_h * 0.46, disclaimer, fp,
        size=8, color="white", ha="center", zorder=7,
    )

    ax.add_patch(Rectangle(
        (page.x(0.08), page.y(0.08)), page.x(fig_w - 0.16), page.y(fig_h - 0.16),
        transform=ax.transAxes, facecolor="none", edgecolor=C_GOLD, linewidth=0.6,
        clip_on=False, zorder=6,
    ))

    return _save_report_figure(
        fig, output_dir, report_title, metrics["end_date"], _longview_file_suffix(ctx["kind"]),
    )


# Match the product-page 二级策略 pie: named colors win, otherwise palette by slice order.
_STRATEGY_NAMED_COLORS = {
    "组合策略": "#1A73E8",
    "股票多头": "#D93025",
    "期货策略": "#FBBC04",
    "股票对冲": "#9333ea",
    "套利策略": "#22c55e",
    "多资产策略": "#14b8a6",
    "债券策略": "#8B5CF6",
    "期权策略": "#EC4899",
    "其他": "#78716C",
    "未配置": "#9ca3af",
}
_STRATEGY_PALETTE = [
    "#D93025", "#FBBC04", "#9333ea", "#22c55e", "#14b8a6",
    "#EC4899", "#1A73E8", "#8B5CF6", "#78716C",
]


def strategy_slice_color(name: str, index: int) -> str:
    return _STRATEGY_NAMED_COLORS.get(name) or _STRATEGY_PALETTE[index % len(_STRATEGY_PALETTE)]


def load_report_variant_file(path: str | None) -> dict:
    empty = {"manager_view": "", "slices": [], "valuation_date": ""}
    if not path:
        return empty
    try:
        with open(path, encoding="utf-8-sig") as fh:
            data = json.load(fh)
    except (OSError, json.JSONDecodeError) as exc:
        print(f"[warn] 无法读取版式数据 {path}: {exc}", file=sys.stderr)
        return empty
    if not isinstance(data, dict):
        return empty
    slices: list[dict] = []
    for item in data.get("slices") or []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        try:
            value = float(item.get("value") or 0)
        except (TypeError, ValueError):
            value = 0.0
        if name and value > 0:
            slices.append({"name": name, "value": value})
    slices.sort(key=lambda item: item["value"], reverse=True)
    as_of = str(data.get("valuation_date") or "").strip()[:10]
    return {
        "manager_view": str(data.get("manager_view") or "").strip(),
        "slices": slices,
        "valuation_date": as_of,
    }


def draw_strategy_donut(fig, rect: list[float], slices: list[dict], fp) -> None:
    """Donut of 二级策略 weights with outside name+share labels, clipped inside rect."""
    left, bottom, width, height = rect
    if width <= 0 or height <= 0 or not slices:
        return

    values = [float(item["value"]) for item in slices]
    names = [str(item["name"]) for item in slices]
    total = sum(values) or 1.0
    colors = [strategy_slice_color(name, i) for i, name in enumerate(names)]

    pie_ax = fig.add_axes([left, bottom, width, height])
    pie_ax.set_facecolor("none")
    pie_ax.axis("off")

    # Smaller ring than the product page so leader+label stay inside this card.
    ring_outer = 1.0
    ring_inner_ratio = 30 / 48
    wedges, _ = pie_ax.pie(
        values,
        colors=colors,
        startangle=90,
        counterclock=False,
        wedgeprops={
            "width": ring_outer * (1 - ring_inner_ratio),
            "edgecolor": "white",
            "linewidth": 0.8,
        },
        radius=ring_outer,
        center=(0, 0),
    )
    axes_limit = 2.70
    pie_ax.set_xlim(-axes_limit, axes_limit)
    pie_ax.set_ylim(-axes_limit, axes_limit)
    pie_ax.set_aspect("equal", adjustable="box")

    fontsize = 6.5
    font_props = None
    if fp is not None:
        font_props = fp.copy()
        font_props.set_size(fontsize)

    fig_w, fig_h = fig.get_size_inches()
    side_in = min(width * fig_w, height * fig_h)

    def _text_width(label: str) -> float:
        em = 0.0
        for ch in label:
            if "\u4e00" <= ch <= "\u9fff":
                em += 1.0
            elif ch == " ":
                em += 0.35
            else:
                em += 0.55
        inches = em * (fontsize / 72.0) * 1.08
        return inches / (side_in / (2 * axes_limit)) if side_in else 0.0

    entries: list[tuple[float, float, str, str]] = []
    for wedge, name, value, color in zip(wedges, names, values, colors):
        ang = (wedge.theta1 + wedge.theta2) / 2.0
        theta = np.deg2rad(ang)
        x = float(np.cos(theta))
        y = float(np.sin(theta))
        label = f"{name} {value / total * 100:.1f}%"
        entries.append((x, y, label, color))

    r0 = 1.05
    pad = 0.10
    x_bound = axes_limit - pad
    y_limit = axes_limit - 0.20
    min_gap = 0.32

    def _layout(side_right: bool) -> list[tuple[tuple[float, float, str, str], float, float]]:
        side = [item for item in entries if (item[0] >= 0) == side_right]
        side.sort(key=lambda item: item[1], reverse=True)
        ys = [item[1] * 1.25 for item in side]
        for i in range(1, len(ys)):
            if ys[i - 1] - ys[i] < min_gap:
                ys[i] = ys[i - 1] - min_gap
        if ys and ys[-1] < -y_limit:
            delta = -y_limit - ys[-1]
            ys = [y + delta for y in ys]
        if ys and ys[0] > y_limit:
            delta = ys[0] - y_limit
            ys = [y - delta for y in ys]
        placed: list[tuple[tuple[float, float, str, str], float, float]] = []
        for item, ty in zip(side, ys):
            tw = _text_width(item[2])
            if side_right:
                x_text = min(1.38, x_bound - tw)
            else:
                x_text = max(-1.38, -x_bound + tw)
            placed.append((item, ty, x_text))
        return placed

    for side_right in (True, False):
        sx = 1.0 if side_right else -1.0
        for (x, y, label, color), ty, x_text in _layout(side_right):
            x0, y0 = x * r0, y * r0
            # Keep the horizontal elbow just before the text, still inside the ring gap.
            if side_right:
                x_elbow = min(max(x0 + 0.12, 1.18), max(x_text - 0.04, 1.12))
            else:
                x_elbow = max(min(x0 - 0.12, -1.18), min(x_text + 0.04, -1.12))
            pie_ax.plot(
                [x0, x_elbow, x_text],
                [y0, ty, ty],
                color=color,
                linewidth=0.8,
                solid_capstyle="round",
                clip_on=True,
                zorder=3,
            )
            text_kw = dict(
                ha="left" if side_right else "right",
                va="center",
                color="#52525b",
                fontsize=fontsize,
                clip_on=True,
                zorder=4,
            )
            if font_props is not None:
                text_kw["fontproperties"] = font_props
            pie_ax.text(x_text, ty, label, **text_kw)

def ret_color(val: float) -> str:
    if val > 0:
        return C_UP
    if val < 0:
        return C_DOWN
    return C_TEXT


def draw_text(ax, x, y, text, fp, size=12, color=C_TEXT, weight="normal", ha="left", va="center", zorder=3):
    if fp is not None:
        # Copy the selected face. Reopening the file by path loads face 0,
        # which is Japanese in a Noto CJK collection.
        font_props = fp.copy()
        font_props.set_size(size)
        if weight != "normal":
            font_props.set_weight(weight)
        ax.text(
            x, y, text,
            fontproperties=font_props, fontsize=size, color=color, ha=ha, va=va,
            zorder=zorder, clip_on=False,
        )
        return
    ax.text(
        x, y, text, fontsize=size, color=color, weight=weight, ha=ha, va=va,
        zorder=zorder, clip_on=False,
    )


def draw_kpi_card(ax, x, y, w, h, label, value, fp, value_color=None):
    shadow = FancyBboxPatch(
        (x + 0.002, y - 0.002), w, h,
        boxstyle="round,pad=0.008,rounding_size=0.015",
        facecolor="#000000", edgecolor="none", alpha=0.03,
        transform=ax.transAxes, clip_on=False,
    )
    ax.add_patch(shadow)

    card = FancyBboxPatch(
        (x, y), w, h,
        boxstyle="round,pad=0.008,rounding_size=0.015",
        facecolor=C_CARD, edgecolor=C_BORDER, linewidth=0.8,
        transform=ax.transAxes, clip_on=False,
    )
    ax.add_patch(card)

    draw_text(ax, x + w / 2, y + h * 0.68, label, fp, size=10, color=C_TEXT_LIGHT, ha="center")
    draw_text(
        ax, x + w / 2, y + h * 0.30, value, fp,
        size=16, color=value_color or C_TEXT, weight="bold", ha="center",
    )


def draw_interval_returns_table(
    ax,
    x: float,
    y: float,
    w: float,
    h: float,
    rows: list[dict],
    fp,
    fp_bold,
):
    draw_container_card(ax, x, y, w, h, "区间收益率", fp_bold, fp)

    headers = ["年份"] + [f"{m}月" for m in range(1, 13)] + ["胜率", "全年"]
    n_cols = len(headers)
    table_x = x + 0.012
    table_y = y + 0.012
    table_w = w - 0.024
    table_h = h - 0.038
    col_w = table_w / n_cols
    row_h = table_h / (len(rows) + 1)

    for i, header in enumerate(headers):
        cx = table_x + i * col_w
        cy = table_y + table_h - row_h
        ax.add_patch(
            Rectangle(
                (cx, cy), col_w, row_h,
                transform=ax.transAxes, facecolor=C_GRAY, edgecolor=C_BORDER,
                linewidth=0.5, clip_on=False,
            )
        )
        draw_text(
            ax, cx + col_w / 2, cy + row_h / 2, header, fp,
            size=6.5, color=C_TEXT, weight="bold", ha="center",
        )

    for r_idx, row in enumerate(rows):
        cy = table_y + table_h - (r_idx + 2) * row_h
        bg = C_CARD if r_idx % 2 == 0 else C_GRAY
        for i in range(n_cols):
            cx = table_x + i * col_w
            ax.add_patch(
                Rectangle(
                    (cx, cy), col_w, row_h,
                    transform=ax.transAxes, facecolor=bg, edgecolor=C_BORDER,
                    linewidth=0.3, clip_on=False, alpha=0.5 if bg == C_GRAY else 1.0,
                )
            )

        values: list[tuple[str, str]] = [(str(row["year"]), C_TEXT)]
        for month in range(1, 13):
            val = row.get(month)
            if val is None:
                values.append(("-", C_TEXT_LIGHT))
            else:
                values.append((f"{val * 100:.2f}%", ret_color(val)))

        win = row.get("win_rate")
        values.append((f"{win * 100:.2f}%" if win is not None else "-", C_TEXT))
        annual = row.get("annual")
        values.append(
            (
                f"{annual * 100:.2f}%" if annual is not None else "-",
                ret_color(annual) if annual is not None else C_TEXT,
            )
        )

        for i, (text, color) in enumerate(values):
            cx = table_x + i * col_w
            weight = "bold" if i >= n_cols - 2 and text != "-" else "normal"
            draw_text(
                ax, cx + col_w / 2, cy + row_h / 2, text, fp,
                size=6, color=color, weight=weight, ha="center",
            )


def draw_container_card(ax, x, y, w, h, title, fp_bold, fp):
    shadow = FancyBboxPatch(
        (x + 0.003, y - 0.003), w, h,
        boxstyle="round,pad=0.01,rounding_size=0.015",
        facecolor="#000000", edgecolor="none", alpha=0.03,
        transform=ax.transAxes, clip_on=False,
    )
    ax.add_patch(shadow)

    card = FancyBboxPatch(
        (x, y), w, h,
        boxstyle="round,pad=0.01,rounding_size=0.015",
        facecolor=C_CARD, edgecolor=C_BORDER, linewidth=0.8,
        transform=ax.transAxes, clip_on=False,
    )
    ax.add_patch(card)

    accent = Rectangle(
        (x + 0.015, y + h - 0.024), 0.006, 0.015,
        transform=ax.transAxes, color=C_PRIMARY, clip_on=False,
    )
    ax.add_patch(accent)

    draw_text(
        ax, x + 0.026, y + h - 0.017, title, fp_bold or fp,
        size=12, weight="bold", color=C_PRIMARY,
    )


def ensure_integrated_horse() -> str:
    dst_path = Path(__file__).parent / "integrated_horse.png"
    if dst_path.exists():
        return str(dst_path)
    
    src_path = Path(__file__).parent / "generated_galloping_horse.png"
    if not src_path.exists():
        workspace_assets = Path(__file__).parent.parent / "assets"
        for p in workspace_assets.glob("*generated_galloping_horse*.png"):
            src_path = p
            break
            
    if not src_path.exists():
        return ""
        
    try:
        from PIL import Image, ImageDraw, ImageFilter
        img = Image.open(src_path).convert('RGBA')
        w, h = img.size
        horse_resized = img.resize((480, int(480 * h / w)), Image.Resampling.LANCZOS)
        bw, bh = horse_resized.size

        mask = Image.new('L', (bw, bh), 0)
        draw = ImageDraw.Draw(mask)
        pad = 8
        draw.rounded_rectangle([pad, pad, bw - pad, bh - pad], radius=24, fill=255)
        mask = mask.filter(ImageFilter.GaussianBlur(8))

        horse_resized.putalpha(mask)

        border_layer = Image.new('RGBA', (bw, bh), (0, 0, 0, 0))
        bdraw = ImageDraw.Draw(border_layer)
        bdraw.rounded_rectangle([pad+3, pad+3, bw - pad - 3, bh - pad - 3], radius=20, outline=(250, 240, 137, 240), width=3)

        horse_final = Image.alpha_composite(horse_resized, border_layer)
        horse_final.save(dst_path)
        return str(dst_path)
    except Exception as exc:
        print(f"[ensure_integrated_horse warning]: {exc}")
        return ""


def ensure_gold_header_seal() -> str:
    art_path = Path(__file__).parent / "gold_header_seal.png"
    if art_path.exists():
        return str(art_path)
    
    try:
        from PIL import Image, ImageDraw, ImageFont

        W, H = 600, 200
        img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
        draw = ImageDraw.Draw(img)

        GOLD_LIGHT = (250, 240, 137, 255)
        GOLD_MAIN  = (212, 160, 23, 255)

        sx, sy, sw, sh = 420, 30, 130, 130
        draw.rounded_rectangle([sx, sy, sx+sw, sy+sh], radius=16, outline=GOLD_LIGHT, width=3)
        draw.rounded_rectangle([sx+4, sy+4, sx+sw-4, sy+sh-4], radius=12, outline=GOLD_MAIN, width=1)

        font_seal = None
        font_sub = None
        try:
            font_seal = ImageFont.truetype('simhei.ttf', 44)
            font_sub  = ImageFont.truetype('simhei.ttf', 20)
        except:
            pass

        if font_seal:
            draw.text((sx+18, sy+14), '丙', fill=GOLD_LIGHT, font=font_seal)
            draw.text((sx+70, sy+14), '午', fill=GOLD_LIGHT, font=font_seal)
            draw.text((sx+18, sy+66), '马', fill=GOLD_LIGHT, font=font_seal)
            draw.text((sx+70, sy+66), '年', fill=GOLD_LIGHT, font=font_seal)

        if font_sub:
            draw.text((230, 60), '丙午马年 · 龙马精神', fill=GOLD_LIGHT, font=font_sub)
            draw.text((230, 95), '岁在丙午 · 祥瑞开新', fill=(250, 240, 137, 200), font=font_sub)

        img.save(art_path)
        return str(art_path)
    except Exception as exc:
        print(f"[ensure_gold_header_seal] warning: {exc}")
        return ""


def _extract_recent_monthly_returns(interval_rows: list[dict], end_date: pd.Timestamp) -> list[tuple[str, float | None]]:
    """Last 12 calendar months ending at end_date, for the monthly bar chart."""
    by_ym: dict[tuple[int, int], float | None] = {}
    for row in interval_rows:
        year = int(row["year"])
        for month in range(1, 13):
            val = row.get(month)
            by_ym[(year, month)] = float(val) if val is not None else None

    out: list[tuple[str, float | None]] = []
    cursor = pd.Timestamp(end_date.year, end_date.month, 1)
    for _ in range(12):
        key = (int(cursor.year), int(cursor.month))
        label = cursor.strftime("%y/%m")
        out.append((label, by_ym.get(key)))
        cursor = cursor - pd.DateOffset(months=1)
    out.reverse()
    return out


def _history_index(dates: pd.Series | pd.DatetimeIndex) -> pd.DatetimeIndex:
    index = pd.DatetimeIndex(pd.to_datetime(pd.Series(dates))).dropna().sort_values().unique()
    return pd.DatetimeIndex(index)


def _history_x_limits(dates: pd.Series | pd.DatetimeIndex) -> tuple[pd.Timestamp, pd.Timestamp]:
    """Keep the line across the card. A fixed two-week pad leaves a blank tail on a new fund."""
    index = _history_index(dates)
    start = pd.Timestamp(index[0])
    end = pd.Timestamp(index[-1])
    span_days = max(int((end - start).days), 1)
    pad_days = max(2, min(12, int(round(span_days * 0.04))))
    return start - pd.Timedelta(days=pad_days), end + pd.Timedelta(days=pad_days)


def _history_date_ticks(dates: pd.Series | pd.DatetimeIndex):
    """Pick x ticks that sit on the line and stay readable.

    A new fund is only a few weeks long. A Monday grid plus empty margin puts
    the labels off the points. Short histories use the observation dates.
    Longer histories step out so a multi-year chart does not pile up labels.
    """
    index = _history_index(dates)
    start = pd.Timestamp(index[0])
    end = pd.Timestamp(index[-1])
    span_days = max(int((end - start).days), 1)
    if span_days < 100:
        count = len(index)
        step = 1 if count <= 8 else max(1, int(round(count / 6)))
        chosen = list(index[::step])
        if index[-1] not in chosen:
            chosen.append(index[-1])
        if len(chosen) >= 2:
            gap_days = int((chosen[-1] - chosen[-2]).days)
            if gap_days < max(3, span_days / 12) and len(chosen) > 3:
                chosen.pop(-2)
        return FixedLocator(mdates.date2num(pd.DatetimeIndex(chosen).to_pydatetime())), mdates.DateFormatter("%m/%d")
    if span_days >= 365 * 4:
        return mdates.YearLocator(), mdates.DateFormatter("%Y")
    if span_days >= 365 * 2:
        return mdates.MonthLocator(bymonth=(1, 7)), mdates.DateFormatter("%Y/%m")
    if span_days >= 400:
        return mdates.MonthLocator(interval=4), mdates.DateFormatter("%Y/%m")
    if span_days >= 140:
        return mdates.MonthLocator(interval=2), mdates.DateFormatter("%Y/%m")
    return mdates.MonthLocator(), mdates.DateFormatter("%m/%d")


def _review_history_table_layout(n_years: int) -> dict:
    """Place the full-history monthly table under the cumulative chart."""
    n_rows = max(n_years, 1) + 1
    table_top = 0.232
    table_floor = 0.100
    row_h = min(0.018, (table_top - table_floor) / n_rows)
    tbl_h = row_h * n_rows
    font = 6.5 if row_h >= 0.015 else (5.6 if row_h >= 0.011 else 4.6)
    return {
        "y": table_top - tbl_h,
        "h": tbl_h,
        "row_h": row_h,
        "font": font,
        "top": table_top,
    }


def _draw_review_history_table(
    ax,
    interval_rows: list[dict],
    layout: dict,
    *,
    fp,
    fp_bold,
    up: str,
    down: str,
    ink: str,
    dim: str,
    border: str,
    header_bg: str,
    white: str,
    zebra: str,
) -> None:
    """Year × month returns, most recent year on the first row."""
    rows = list(interval_rows)
    headers = ["年份"] + [f"{m}月" for m in range(1, 13)] + ["全年"]
    n_cols = len(headers)
    x, y, w = 0.076, layout["y"], 0.868
    row_h = layout["row_h"]
    tbl_h = layout["h"]
    font = layout["font"]
    col_w = w / n_cols

    ax.add_patch(FancyBboxPatch(
        (x, y), w, tbl_h,
        boxstyle="round,pad=0.002,rounding_size=0.004",
        facecolor=white, edgecolor=border, linewidth=0.8,
        transform=ax.transAxes, clip_on=False, zorder=3,
    ))
    ax.add_patch(Rectangle(
        (x, y + tbl_h - row_h), w, row_h,
        transform=ax.transAxes, facecolor=header_bg, edgecolor="none",
        clip_on=False, zorder=3,
    ))
    ax.add_patch(Rectangle(
        (x, y + tbl_h - row_h), w, 0.001,
        transform=ax.transAxes, color=border, clip_on=False, zorder=4,
    ))
    # Separate the year total from the monthly cells.
    ax.add_patch(Rectangle(
        (x + (n_cols - 1) * col_w, y), 0.001, tbl_h,
        transform=ax.transAxes, color=border, clip_on=False, zorder=4,
    ))

    for i, header in enumerate(headers):
        draw_text(
            ax, x + i * col_w + col_w / 2, y + tbl_h - row_h / 2, header,
            fp_bold or fp, size=font, color=dim, ha="center", va="center", weight="bold",
        )

    if not rows:
        draw_text(ax, x + w / 2, y + row_h / 2, "—", fp, size=font, color=dim, ha="center")
        return

    for r_idx, row in enumerate(rows):
        row_bottom = y + tbl_h - (r_idx + 2) * row_h
        if r_idx % 2 == 1:
            ax.add_patch(Rectangle(
                (x, row_bottom), w, row_h,
                transform=ax.transAxes, facecolor=zebra, edgecolor="none",
                clip_on=False, zorder=3,
            ))
        cy = row_bottom + row_h / 2
        cells: list[tuple[str, str, str]] = [(str(row["year"]), ink, "bold")]
        for month in range(1, 13):
            val = row.get(month)
            if val is None:
                cells.append(("—", dim, "normal"))
            else:
                color = up if val > 0 else (down if val < 0 else ink)
                cells.append((f"{val * 100:+.2f}%", color, "normal"))
        annual = row.get("annual")
        if annual is None:
            cells.append(("—", dim, "bold"))
        else:
            color = up if annual > 0 else (down if annual < 0 else ink)
            cells.append((f"{annual * 100:+.2f}%", color, "bold"))
        for i, (text, color, weight) in enumerate(cells):
            draw_text(
                ax, x + i * col_w + col_w / 2, cy, text,
                fp_bold if weight == "bold" else fp,
                size=font, color=color, ha="center", va="center", weight=weight,
            )


def _coerce_inception_date(value: str | pd.Timestamp | None) -> pd.Timestamp | None:
    if value is None or str(value).strip() == "":
        return None
    parsed = pd.to_datetime(value, errors="coerce")
    if pd.isna(parsed):
        return None
    return pd.Timestamp(parsed).normalize()


def _prepare_report_context(
    nav_file: str,
    *,
    week_begin: str | None,
    week_end: str | None,
    product_name: str,
    nav_frequency: str | None,
    report_kind: str,
    inception_date: str | pd.Timestamp | None = None,
) -> dict:
    kind = normalize_report_kind(report_kind)
    raw_df = load_nav_data(nav_file)
    as_of = pd.Timestamp(week_end).normalize() if week_end else None
    report_week_begin = pd.Timestamp(week_begin).normalize() if week_begin else None
    if as_of is not None:
        if raw_df.empty or as_of < raw_df["date"].min() or as_of > raw_df["date"].max():
            raise ValueError(
                f"所选日期 {as_of.date()} 超出净值区间 "
                f"{raw_df['date'].min().date()} ~ {raw_df['date'].max().date()}"
            )
        # Cut before weekly/monthly folding. Otherwise the last days of the
        # report month sit in a week labeled with the next Friday (9/28–9/30
        # → 10/2) and drop out of a report that ends on the 30th.
        raw_df = raw_df[raw_df["date"] <= as_of].copy()
    if report_week_begin is not None and as_of is not None and report_week_begin > as_of:
        raise ValueError(
            f"报告开始日期 {report_week_begin.date()} 不能晚于结束日期 {as_of.date()}"
        )
    # Absolute tip NAV for 最新净值 — never the renormalized wealth index.
    true_end_nav = float(raw_df["adj_nav"].iloc[-1]) if len(raw_df) > 0 else 1.0
    # Product establishment date wins. Otherwise the first trading-day NAV,
    # before weekly/monthly folding. Weekend forward-fills are not a start date.
    official_inception = _coerce_inception_date(inception_date)
    trading_raw = _trading_day_nav(raw_df)
    inception_date = official_inception if official_inception is not None else pd.Timestamp(
        trading_raw["date"].iloc[0]
    ).normalize()
    operating_end = pd.Timestamp(trading_raw["date"].iloc[-1]).normalize()
    if as_of is not None and as_of < operating_end:
        operating_end = as_of
    # Metrics / YTD / risk follow nav_frequency (weekly series for 周频, daily for 日频).
    # Chart sampling uses the same frequency. 运作天数 still uses calendar
    # trading sessions via operating_end (not the resampled point count).
    freq = normalize_nav_frequency(nav_frequency)
    metrics_df = apply_nav_frequency(raw_df, freq)
    plot_df = apply_nav_frequency(raw_df, freq)
    if as_of is not None:
        plot_df = plot_df[plot_df["date"] <= as_of].copy()
        metrics_df = metrics_df[metrics_df["date"] <= as_of].copy()
        daily_plot_df = raw_df[raw_df["date"] <= as_of].copy()
    else:
        daily_plot_df = raw_df.copy()
    # Month / YTD cells use the same frequency series as the risk KPIs.
    interval_rows = compute_interval_returns(metrics_df, fund_name=product_name)
    period_benchmark = None
    if kind == "monthly":
        period_benchmark = load_benchmark_calendar(nav_file)
        if period_benchmark is None:
            period_benchmark = daily_plot_df.set_index("date")["csi300"]
    metrics = compute_metrics(
        metrics_df, as_of, freq, report_week_begin, report_kind=kind,
        period_benchmark=period_benchmark,
        inception_date=inception_date,
        operating_end=operating_end,
    )
    metrics["end_nav"] = true_end_nav
    metrics["nav_frequency"] = freq
    # Holding-period return must use trading-day NAVs (same source as 最新净值),
    # not the weekly/monthly resampled series and not the prior-close convention.
    if kind == "holding" and report_week_begin is not None:
        holding_src = trading_raw if not trading_raw.empty else raw_df
        if as_of is not None:
            holding_src = holding_src[holding_src["date"] <= as_of].copy()
        holding_end = as_of if as_of is not None else pd.Timestamp(holding_src["date"].iloc[-1]).normalize()
        holding_ret = holding_period_simple_return(
            holding_src, report_week_begin, holding_end, "adj_nav"
        )
        holding_bench = holding_period_simple_return(
            holding_src, report_week_begin, holding_end, "csi300"
        )
        if holding_ret is not None:
            metrics["week_return"] = holding_ret
            if holding_bench is not None:
                metrics["week_bench"] = holding_bench
            metrics["week_excess"] = metrics["week_return"] - metrics["week_bench"]
        # 持有期最大回撤 / 产品最大回撤 follow nav_frequency (weekly series
        # for 周频, daily for 日频). Do not hardcode trading-day NAV; 持有期收益
        # still uses trading-day start/end levels above.
        mdd_src = metrics_df if not metrics_df.empty else holding_src
        holding_mdd = holding_period_max_drawdown(
            mdd_src, report_week_begin, holding_end, "adj_nav"
        )
        if holding_mdd is not None:
            metrics["holding_max_drawdown"] = holding_mdd
        if not mdd_src.empty:
            product_start = pd.Timestamp(mdd_src["date"].iloc[0]).normalize()
            product_mdd = holding_period_max_drawdown(
                mdd_src, product_start, holding_end, "adj_nav"
            )
            if product_mdd is not None:
                metrics["max_drawdown"] = product_mdd
                annual_return = float(metrics.get("annual_return") or 0.0)
                metrics["calmar"] = (
                    annual_return / abs(product_mdd) if product_mdd < 0 else 0.0
                )

    cur_year = int(as_of.year) if as_of is not None else int(daily_plot_df["date"].dt.year.max())
    year_row = next((r for r in interval_rows if r["year"] == cur_year), None)
    if year_row and year_row.get("annual") is not None:
        metrics["ytd_return"] = float(year_row["annual"])

    return {
        "kind": kind,
        "plot_df": plot_df,
        "interval_rows": interval_rows,
        "metrics": metrics,
        "as_of": as_of,
        "nav_frequency": freq,
    }


def _save_report_figure(
    fig,
    output_dir: str,
    report_title: str,
    end_date: pd.Timestamp,
    file_suffix: str,
) -> tuple[str, str]:
    os.makedirs(output_dir, exist_ok=True)
    date_str = end_date.strftime("%Y%m%d")
    png_path = os.path.join(output_dir, f"{report_title}{file_suffix}_{date_str}.png")
    pdf_path = os.path.join(output_dir, f"{report_title}{file_suffix}_{date_str}.pdf")
    # dpi=150 is sharp enough for screen preview and much faster than 200 on small CPUs.
    fig.savefig(png_path, dpi=150, bbox_inches="tight", facecolor=fig.get_facecolor(), pad_inches=0.08)

    # Build PDF from the PNG instead of a second matplotlib render via PdfPages.
    try:
        from PIL import Image

        with Image.open(png_path) as img:
            img.convert("RGB").save(pdf_path, "PDF", resolution=150.0)
    except Exception as exc:  # noqa: BLE001
        print(f"[warn] PNG→PDF 转换失败，回退 matplotlib PdfPages: {exc}", file=sys.stderr)
        from matplotlib.backends.backend_pdf import PdfPages

        with PdfPages(pdf_path) as pdf:
            pdf.savefig(fig, bbox_inches="tight", facecolor=fig.get_facecolor(), pad_inches=0.08)

    plt.close(fig)
    return png_path, pdf_path


def _make_weekly_report(
    ctx: dict,
    *,
    output_dir: str,
    product_name: str,
    report_title: str,
    product_tagline: str,
    benchmark_label: str,
    strategy_phrase: str = "FOF策略",
    report_variant: str = "curve",
    manager_view: str = "",
    strategy_slices: list[dict] | None = None,
    holdings_as_of: str | None = None,
) -> tuple[str, str]:
    labels = REPORT_KIND_LABELS[ctx["kind"]]
    plot_df = ctx["plot_df"]
    interval_rows = ctx["interval_rows"]
    metrics = ctx["metrics"]

    fp, fp_bold = configure_cn_font()
    if fp is None:
        raise RuntimeError(
            "未找到可用的中文字体。请在服务器执行: bash scripts/deploy/setup-haitai-week-report.sh"
        )

    holdings_mode = (report_variant or "").strip().lower() == "holdings"
    # Holdings layout needs a taller page so the NAV chart stays readable
    # after the 本周要点 card grows with a long 基金经理观点.
    fig_w, fig_h = 7.5, (15.2 if holdings_mode else 12.5)
    fig = plt.figure(figsize=(fig_w, fig_h), facecolor=C_BG)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.axis("off")

    for y_coord in np.linspace(0.1, 1.0, 50):
        alpha = (y_coord - 0.1) / 0.9 * 0.04
        rect = Rectangle(
            (0, y_coord), 1, 0.02, transform=ax.transAxes,
            color="#94A3B8", alpha=alpha, zorder=-10, clip_on=False,
        )
        ax.add_patch(rect)

    ax.add_patch(
        Rectangle(
            (0.015, 0.015), 0.97, 0.97, transform=ax.transAxes,
            facecolor="none", edgecolor=C_GOLD, linewidth=0.5, clip_on=False, zorder=10,
        )
    )

    week_range = (
        f"{metrics['week_start'].strftime('%Y.%m.%d')}"
        f" – {metrics['week_end'].strftime('%Y.%m.%d')}"
    )
    report_date = metrics["end_date"].strftime("%Y年%m月%d日")

    ax.add_patch(Rectangle((0, 0.915), 1, 0.085, transform=ax.transAxes, color=C_PRIMARY, clip_on=False))
    ax.add_patch(Rectangle((0, 0.911), 1, 0.004, transform=ax.transAxes, color=C_GOLD, clip_on=False))

    for offset in np.linspace(-0.2, 1.2, 20):
        ax.plot(
            [offset, offset + 0.12], [0.915, 1.0], transform=ax.transAxes,
            color="white", alpha=0.04, linewidth=0.8, clip_on=True,
        )

    draw_text(ax, 0.06, 0.962, report_title, fp_bold or fp, size=22, color="white", weight="bold")
    draw_text(ax, 0.06, 0.932, labels["kind_name"], fp, size=13, color="#FFCDD2")
    draw_text(ax, 0.94, 0.962, report_date, fp, size=11, color="white", ha="right")
    draw_text(
        ax, 0.94, 0.932,
        f"数据截至 {metrics['end_date'].strftime('%Y-%m-%d')}",
        fp, size=9, color="#FFCDD2", ha="right",
    )

    ax.add_patch(Rectangle((0.042, 0.872), 0.92, 0.03, transform=ax.transAxes, color="black", alpha=0.02, clip_on=False))
    ax.add_patch(Rectangle((0.04, 0.875), 0.92, 0.03, transform=ax.transAxes, facecolor="white", edgecolor=C_GOLD, linewidth=0.8, clip_on=False))
    ax.add_patch(Rectangle((0.04, 0.875), 0.008, 0.03, transform=ax.transAxes, color=C_PRIMARY, clip_on=False))

    draw_text(ax, 0.06, 0.89, f"{labels['period_broadcast']}（{week_range}）", fp_bold or fp, size=10, color=C_PRIMARY, weight="bold")
    draw_text(ax, 0.94, 0.89, product_tagline, fp, size=10, color=C_TEXT_LIGHT, ha="right")

    holdings_mode = (report_variant or "").strip().lower() == "holdings"
    holdings_highlights: list[str] = []
    if holdings_mode:
        holdings_highlights = build_holdings_highlights(
            metrics,
            strategy_phrase=strategy_phrase,
            manager_view=manager_view,
            report_kind=ctx["kind"],
        )

    kpi_row1_y = 0.795
    kpi_h = 0.072
    gap = 0.025
    x0 = 0.04
    # 4-card span used by the unchanged curve template: 4 * 0.21 + 3 * 0.025 = 0.915
    kpi_span = 4 * 0.21 + 3 * 0.025
    n_cols = 3 if holdings_mode else 4
    kpi_w = (kpi_span - (n_cols - 1) * gap) / n_cols

    nav_card = ("最新净值", f"{metrics['end_nav']:.4f}", C_TEXT)
    row1 = [
        (labels["period_return"], fmt_pct(metrics["week_return"]), ret_color(metrics["week_return"])),
        ("今年以来", fmt_pct(metrics["ytd_return"]), ret_color(metrics["ytd_return"])),
        ("运作以来", fmt_pct(metrics["total_return"]), ret_color(metrics["total_return"])),
    ]
    if not holdings_mode:
        row1.append(nav_card)
    for i, (label, value, color) in enumerate(row1):
        draw_kpi_card(ax, x0 + i * (kpi_w + gap), kpi_row1_y, kpi_w, kpi_h, label, value, fp, color)

    kpi_row2_y = 0.712
    if holdings_mode:
        row2 = [
            nav_card,
            ("年化波动", fmt_pct(metrics["volatility"], signed=False), C_TEXT),
            ("最大回撤", fmt_pct(metrics["max_drawdown"]), C_DOWN if metrics["max_drawdown"] < 0 else C_TEXT),
        ]
    else:
        if ctx["kind"] == "holding":
            holding_mdd = metrics.get("holding_max_drawdown", metrics["max_drawdown"])
            row2 = [
                ("夏普比率", f"{metrics['sharpe']:.2f}", C_PRIMARY),
                ("持有期最大回撤", fmt_pct(holding_mdd), C_DOWN if holding_mdd < 0 else C_TEXT),
                ("产品最大回撤", fmt_pct(metrics["max_drawdown"]), C_DOWN if metrics["max_drawdown"] < 0 else C_TEXT),
                ("持有期超额收益", fmt_pct(metrics["week_excess"]), ret_color(metrics["week_excess"])),
            ]
        else:
            row2 = [
                ("夏普比率", f"{metrics['sharpe']:.2f}", C_PRIMARY),
                ("年化波动", fmt_pct(metrics["volatility"], signed=False), C_TEXT),
                ("最大回撤", fmt_pct(metrics["max_drawdown"]), C_DOWN if metrics["max_drawdown"] < 0 else C_TEXT),
                ("超额收益", fmt_pct(metrics["excess_total"]), ret_color(metrics["excess_total"])),
            ]
    for i, (label, value, color) in enumerate(row2):
        draw_kpi_card(ax, x0 + i * (kpi_w + gap), kpi_row2_y, kpi_w, kpi_h, label, value, fp, color)

    if holdings_mode:
        # Footer occupies y=0..0.06; FancyBbox pad/shadow extend ~0.013 below bottom_y.
        # Keep the monthly table and 本周要点 close to their 12.5-inch physical
        # size; the extra page height goes to the NAV chart.
        def _inch(h12: float) -> float:
            return h12 * 12.5 / fig_h

        bottom_y = 0.088
        n_hl = max(len(holdings_highlights), 1)
        table_h = _inch(0.125)
        gap_table, gap_chart = _inch(0.012), _inch(0.016)
        chart_top = 0.68
        desired_bottom_h = max(_inch(0.25), 0.048 + n_hl * _inch(0.015))
        min_chart_h = _inch(0.20)
        max_bottom_h = chart_top - min_chart_h - gap_chart - table_h - gap_table - bottom_y
        bottom_h = min(max(desired_bottom_h, _inch(0.22)), max_bottom_h)
        table_bottom = bottom_y + bottom_h + gap_table
        table_top = table_bottom + table_h
        chart_bottom = table_top + gap_chart
    else:
        chart_top = 0.68
        chart_bottom = 0.41
        table_top = 0.39
        table_bottom = 0.255
        bottom_y = 0.095
        bottom_h = 0.14
    chart_left = 0.08
    chart_right = 0.92
    chart_title = "累计收益率走势" if holdings_mode else f"累计收益率走势（对比{benchmark_label}）"

    draw_container_card(
        ax, 0.04, chart_bottom, 0.92, chart_top - chart_bottom,
        chart_title, fp_bold, fp,
    )

    chart_ax = fig.add_axes([
        chart_left, chart_bottom + 0.02, chart_right - chart_left, chart_top - chart_bottom - 0.05,
    ])
    chart_ax.set_facecolor(C_CARD)

    start_nav = float(plot_df["adj_nav"].iloc[0])
    fund_cum = (plot_df.set_index("date")["adj_nav"] / start_nav - 1) * 100

    chart_ax.plot(fund_cum.index, fund_cum.values, color=C_UP, linewidth=2.2, label=product_name, zorder=3)
    chart_ax.fill_between(fund_cum.index, fund_cum.values, 0, color=C_UP, alpha=0.08, zorder=2)
    if not holdings_mode:
        bench_cum = (plot_df.set_index("date")["csi300"] / plot_df["csi300"].iloc[0] - 1) * 100
        chart_ax.plot(
            bench_cum.index, bench_cum.values, color="#64748B", linewidth=1.5,
            linestyle="--", label=benchmark_label, zorder=1,
        )
    chart_ax.axvspan(metrics["week_start"], metrics["week_end"], color=C_UP, alpha=0.12, label=labels["period_range_label"], zorder=0)

    last_date = fund_cum.index[-1]
    last_val = fund_cum.values[-1]
    chart_ax.plot(last_date, last_val, marker="o", color=C_UP, markersize=5, zorder=5)
    chart_ax.annotate(
        f"{last_val:+.2f}%",
        xy=(last_date, last_val),
        xytext=(8, 0),
        textcoords="offset points",
        fontsize=8,
        fontproperties=fp,
        color="white",
        weight="bold",
        va="center",
        bbox=dict(boxstyle="round,pad=0.2", facecolor=C_UP, edgecolor="none", alpha=0.95),
        zorder=6,
    )

    chart_ax.axhline(0, color=C_BORDER, linewidth=0.8, linestyle="-", alpha=0.8)
    chart_ax.grid(True, alpha=0.15, linestyle=":", color="#94A3B8")

    date_locator, date_formatter = _history_date_ticks(fund_cum.index)
    chart_ax.xaxis.set_major_locator(date_locator)
    chart_ax.xaxis.set_major_formatter(date_formatter)
    chart_ax.tick_params(axis="x", labelsize=8, colors=C_TEXT_LIGHT, rotation=0, pad=2)
    chart_ax.tick_params(axis="y", labelsize=8, colors=C_TEXT_LIGHT)
    chart_ax.spines["top"].set_visible(False)
    chart_ax.spines["right"].set_visible(False)
    chart_ax.spines["left"].set_color(C_BORDER)
    chart_ax.spines["bottom"].set_color(C_BORDER)

    ylabel_kwargs = dict(transform=chart_ax.transAxes, fontsize=8, color=C_TEXT_LIGHT, ha="left", va="top", zorder=10)
    if fp:
        ylabel_kwargs["fontproperties"] = fp
    chart_ax.text(0.02, 0.88, "收益率 (%)", **ylabel_kwargs)

    legend_kwargs = dict(
        loc="upper left", bbox_to_anchor=(0.15, 1.0), fontsize=8,
        framealpha=0.95, facecolor="white", edgecolor=C_BORDER,
    )
    if fp:
        legend_kwargs["prop"] = fp
    chart_ax.legend(**legend_kwargs)

    draw_interval_returns_table(
        ax, 0.04, table_bottom, 0.92, table_top - table_bottom,
        interval_rows, fp, fp_bold,
    )

    if holdings_mode:
        draw_container_card(ax, 0.04, bottom_y, 0.44, bottom_h, labels["period_highlights"], fp_bold, fp)
        line_step = 0.016
        if holdings_highlights:
            line_step = min(0.016, (bottom_h - 0.050) / len(holdings_highlights))
        text_size = 8.5 if line_step >= 0.013 else 7.5
        for i, line in enumerate(holdings_highlights):
            draw_text(
                ax, 0.06, bottom_y + bottom_h - 0.042 - i * line_step,
                line, fp, size=text_size, color=C_TEXT,
            )

        draw_container_card(ax, 0.52, bottom_y, 0.44, bottom_h, "持仓饼图", fp_bold, fp)
        pie_hint = "二级策略 · 按持仓市值"
        if holdings_as_of:
            pie_hint = f"{pie_hint} · 估值日 {holdings_as_of}"
        draw_text(
            ax, 0.546, bottom_y + bottom_h - 0.040, pie_hint,
            fp, size=7.5, color=C_TEXT_LIGHT,
        )
        pie_slices = strategy_slices or []
        if pie_slices:
            draw_strategy_donut(
                fig,
                [0.538, bottom_y + 0.016, 0.404, max(0.12, bottom_h - 0.070)],
                pie_slices,
                fp,
            )
        else:
            draw_text(
                ax, 0.74, bottom_y + bottom_h * 0.42, "暂无二级策略持仓",
                fp, size=10, color=C_TEXT_LIGHT, ha="center",
            )
    else:
        draw_container_card(ax, 0.04, bottom_y, 0.44, bottom_h, labels["period_highlights"], fp_bold, fp)
        highlights = build_highlights(
            metrics, benchmark_label, report_kind=ctx["kind"], strategy_phrase=strategy_phrase,
        )
        for i, line in enumerate(highlights):
            draw_text(ax, 0.06, bottom_y + bottom_h - 0.042 - i * 0.016, line, fp, size=8.5, color=C_TEXT)

        draw_container_card(ax, 0.52, bottom_y, 0.44, bottom_h, "核心指标一览", fp_bold, fp)
        table_items = [
            ("成立日期", metrics["start_date"].strftime("%Y-%m-%d")),
            ("运作天数", f"{metrics['trading_days']} 个交易日"),
            ("初始净值", f"{float(metrics['start_nav']):.4f}"),
            ("年化收益", fmt_pct(metrics["annual_return"])),
            ("卡玛比率", f"{metrics['calmar']:.2f}"),
            (
                {"daily": "日度胜率", "weekly": "周度胜率", "monthly": "月度胜率"}.get(
                    metrics.get("nav_frequency") or ctx.get("nav_frequency") or "weekly",
                    "日度胜率",
                ),
                fmt_pct(metrics["win_rate"], signed=False),
            ),
        ]
        for i, (label, value) in enumerate(table_items):
            row_y = bottom_y + bottom_h - 0.042 - i * 0.016
            if i % 2 == 0:
                ax.add_patch(
                    Rectangle(
                        (0.535, row_y - 0.005), 0.41, 0.012, transform=ax.transAxes,
                        color=C_GRAY, alpha=0.5, clip_on=False,
                    )
                )
            draw_text(ax, 0.55, row_y, label, fp, size=8, color=C_TEXT_LIGHT)

            val_color = C_TEXT
            if "收益" in label:
                try:
                    val_color = ret_color(float(value.replace("%", "").replace("+", "")) / 100)
                except ValueError:
                    pass
            draw_text(ax, 0.93, row_y, value, fp, size=8, color=val_color, weight="bold", ha="right")

    ax.add_patch(Rectangle((0, 0), 1, 0.06, transform=ax.transAxes, color=C_PRIMARY, clip_on=False))
    disclaimer = "本报告仅供合格投资者及合作渠道参考，不构成投资建议。过往业绩不代表未来表现，市场有风险，投资需谨慎。"
    draw_text(ax, 0.5, 0.03, disclaimer, fp, size=7.5, color="white", ha="center")

    return _save_report_figure(
        fig, output_dir, report_title, metrics["end_date"],
        "月报曲线版" if ctx["kind"] == "monthly" else labels["file_suffix"],
    )


def _make_monthly_report(
    ctx: dict,
    *,
    output_dir: str,
    product_name: str,
    report_title: str,
    product_tagline: str,
    benchmark_label: str,
    strategy_phrase: str = "FOF策略",
) -> tuple[str, str]:
    """Light Chinese-style monthly report — red accents, horse-year motif, seal stamp."""
    labels = REPORT_KIND_LABELS["monthly"]
    plot_df = ctx["plot_df"]
    interval_rows = ctx["interval_rows"]
    metrics = ctx["metrics"]
    end_date = metrics["end_date"]
    month_label = end_date.strftime("%Y年%m月")
    period_range = (
        f"{metrics['week_start'].strftime('%Y.%m.%d')} – {metrics['week_end'].strftime('%Y.%m.%d')}"
    )

    fp, fp_bold = configure_cn_font()
    if fp is None:
        raise RuntimeError(
            "未找到可用的中文字体。请在服务器执行: bash scripts/deploy/setup-haitai-week-report.sh"
        )

    # ── Chinese New Year (Horse) palette ────────────────────────────────────
    C_BG        = "#FEF9F7"   # warm paper white
    C_WHITE     = "#FFFFFF"
    C_RED       = "#C0282E"   # 朱砂红 Chinese vermillion
    C_RED_DEEP  = "#7B1D1D"   # deep lacquer red (header)
    C_RED_MID   = "#9B2C2C"
    C_RED_LIGHT = "#FED7D7"   # blush
    C_RED_PALE  = "#FFF5F5"   # near-white blush (tile bg)
    C_GOLD      = "#B7791F"   # antique gold
    C_GOLD_PALE = "#FAF089"   # pale gold
    C_DOWN      = "#276749"   # forest green (negative; Chinese: green = down)
    C_INK       = "#1A202C"   # near-black ink
    C_DIM       = "#718096"
    C_BORDER    = "#E2E8F0"

    def ch_color(val: float) -> str:
        return C_RED if val > 0 else (C_DOWN if val < 0 else C_INK)

    month_ret = metrics["week_return"]

    # Figure: 9×13 inches portrait
    # x-units span 9"; y-units span 13"
    FIG_W, FIG_H = 9.0, 13.0

    fig = plt.figure(figsize=(FIG_W, FIG_H), facecolor=C_BG)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.axis("off")

    # ── Background: faint diagonal texture lines ────────────────────────────
    for xi in np.arange(-0.3, 1.3, 0.055):
        ax.plot([xi, xi + 1.0], [0.07, 0.88], color=C_RED,
                alpha=0.025, linewidth=0.6, transform=ax.transAxes,
                clip_on=True, zorder=0)

    # ── Large "马" watermark ─────────────────────────────────────────────────
    ax.text(
        0.76, 0.48, "马",
        transform=ax.transAxes,
        fontsize=310, color=C_RED_LIGHT, alpha=0.18,
        ha="center", va="center", weight="bold",
        rotation=-12, zorder=0,
        fontproperties=fp_bold or fp,
    )

    # ── HEADER: deep-red band with wavy bottom edge ──────────────────────────
    wave_xs = np.linspace(0, 1, 200)
    wave_ys = 0.875 - 0.008 * np.sin(wave_xs * 8 * np.pi + 0.3)
    header_verts = (
        [(0, 1.01), (1, 1.01), (1, wave_ys[-1])]
        + list(zip(wave_xs[::-1], wave_ys[::-1]))
    )
    ax.add_patch(MplPolygon(header_verts, closed=True, transform=ax.transAxes,
                            facecolor=C_RED_DEEP, edgecolor="none",
                            clip_on=False, zorder=1))
    ax.add_patch(Rectangle((0, 0.994), 1, 0.006, transform=ax.transAxes,
                            color=C_GOLD, clip_on=False, zorder=2))
    ax.plot(wave_xs, wave_ys, transform=ax.transAxes,
            color=C_GOLD, linewidth=1.4, clip_on=False, zorder=2, alpha=0.7)
    for xi in np.arange(0.03, 0.65, 0.040):
        ax.text(xi, 0.978, "◆", transform=ax.transAxes,
                color=C_GOLD_PALE, alpha=0.28, fontsize=4.5,
                ha="center", va="center", clip_on=False, zorder=2)

    # Header text (left side)
    draw_text(ax, 0.05, 0.962, report_title,
              fp_bold or fp, size=21, color="white", weight="bold")
    draw_text(ax, 0.05, 0.910,
              labels["kind_name"] + "  ·  " + month_label,
              fp, size=11.5, color=C_GOLD_PALE)
    draw_text(ax, 0.05, 0.886, f"数据截至 {end_date.strftime('%Y年%m月%d日')}",
              fp, size=8.5, color="#FFCDD2")

    # ── GENERATED HORSE ARTWORK (Integrated softly into top-right header) ───
    horse_art_file = ensure_integrated_horse()
    if horse_art_file and os.path.exists(horse_art_file):
        try:
            horse_img = plt.imread(horse_art_file)
            ax.imshow(horse_img, extent=[0.76, 0.95, 0.880, 0.988], zorder=4, aspect='auto')
        except Exception as e:
            print(f"[imshow integrated horse warning]: {e}")

    draw_text(ax, 0.68, 0.942, "丙午马年", fp_bold or fp, size=13, color=C_GOLD_PALE, ha="center", weight="bold")
    draw_text(ax, 0.68, 0.910, "龙马精神 · 祥瑞开新", fp, size=8, color=C_GOLD_PALE, ha="center")

    # ── HERO CARD: ring KPI + 6 stat tiles ──────────────────────────────────
    ax.add_patch(FancyBboxPatch(
        (0.04, 0.630), 0.92, 0.224,
        boxstyle="round,pad=0.006,rounding_size=0.012",
        facecolor=C_WHITE, edgecolor=C_BORDER, linewidth=0.8,
        transform=ax.transAxes, clip_on=False, zorder=2,
    ))
    ax.add_patch(Rectangle((0.040, 0.630), 0.007, 0.224,
                            transform=ax.transAxes, color=C_RED,
                            clip_on=False, zorder=3))
    ax.add_patch(Rectangle((0.040, 0.848), 0.920, 0.006,
                            transform=ax.transAxes, color=C_RED,
                            clip_on=False, zorder=3))

    # Circular ring KPI (left column — labels kept inside ring only)
    ring_cx, ring_cy, ring_r = 0.145, 0.748, 0.060
    ax.add_patch(Wedge(
        (ring_cx, ring_cy), ring_r, 0, 360, width=0.022,
        transform=ax.transAxes, facecolor=C_RED_LIGHT,
        edgecolor=C_BORDER, linewidth=0.4, clip_on=False, zorder=4,
    ))
    arc_pct = min(abs(month_ret) / 0.50, 1.0)
    arc_deg = arc_pct * 270.0
    arc_col = ch_color(month_ret)
    if arc_deg > 1:
        ax.add_patch(Wedge(
            (ring_cx, ring_cy), ring_r, 90, 90 - arc_deg,
            width=0.022, transform=ax.transAxes,
            facecolor=arc_col, edgecolor="none", clip_on=False, zorder=5,
        ))
    draw_text(ax, ring_cx, ring_cy + 0.012, "本月收益",
              fp, size=7.5, color=C_DIM, ha="center")
    draw_text(ax, ring_cx, ring_cy - 0.014, fmt_pct(month_ret),
              fp_bold or fp, size=13, color=arc_col, weight="bold", ha="center")
    # Excess / benchmark below the ring (outside the wedge)
    bench_line_y = ring_cy - ring_r - 0.022
    draw_text(
        ax, ring_cx, bench_line_y,
        f"超额 {fmt_pct(metrics['week_excess'])} · {benchmark_label} {fmt_pct(metrics['week_bench'])}",
        fp, size=6.5, color=C_DIM, ha="center",
    )

    # 6 stat tiles (2 rows × 3 cols) — span full width to the right of ring
    tile_items = [
        ("今年以来",   fmt_pct(metrics["ytd_return"]),              ch_color(metrics["ytd_return"])),
        ("运作以来",   fmt_pct(metrics["total_return"]),            ch_color(metrics["total_return"])),
        ("最新净值",   f"{metrics['end_nav']:.4f}",                C_INK),
        ("夏普比率",   f"{metrics['sharpe']:.2f}",                 C_RED_MID),
        ("最大回撤",   fmt_pct(metrics["max_drawdown"]),            ch_color(metrics["max_drawdown"])),
        ("年化波动率", fmt_pct(metrics["volatility"], signed=False), C_DIM),
    ]
    tile_x0, tile_x1 = 0.265, 0.945
    th, tgy = 0.081, 0.012
    tgx = 0.014
    tw = (tile_x1 - tile_x0 - 2 * tgx) / 3
    row1_y, row2_y = 0.760, 0.760 - th - tgy
    for i, (lbl, val, col) in enumerate(tile_items):
        ci, ri = i % 3, i // 3
        tx = tile_x0 + ci * (tw + tgx)
        ty = row1_y if ri == 0 else row2_y
        ax.add_patch(FancyBboxPatch(
            (tx, ty), tw, th,
            boxstyle="round,pad=0.003,rounding_size=0.006",
            facecolor=C_RED_PALE, edgecolor=C_RED_LIGHT, linewidth=0.6,
            transform=ax.transAxes, clip_on=False, zorder=3,
        ))
        ax.add_patch(Rectangle(
            (tx, ty + th - 0.005), tw, 0.005,
            transform=ax.transAxes, color=C_RED, clip_on=False, zorder=4,
        ))
        draw_text(ax, tx + tw / 2, ty + th - 0.024, lbl,
                  fp, size=7.5, color=C_DIM, ha="center")
        draw_text(ax, tx + tw / 2, ty + 0.027, val,
                  fp_bold or fp, size=11.5, color=col, weight="bold", ha="center")

    # ── 12-MONTH BAR CHART (left block) ─────────────────────────────────────
    ax.add_patch(FancyBboxPatch(
        (0.04, 0.420), 0.54, 0.188,
        boxstyle="round,pad=0.006,rounding_size=0.012",
        facecolor=C_WHITE, edgecolor=C_BORDER, linewidth=0.8,
        transform=ax.transAxes, clip_on=False, zorder=2,
    ))
    ax.add_patch(Rectangle((0.040, 0.420), 0.007, 0.188,
                            transform=ax.transAxes, color=C_RED,
                            clip_on=False, zorder=3))
    draw_text(ax, 0.076, 0.592, "近12个月月度收益",
              fp_bold or fp, size=10, color=C_RED_DEEP, weight="bold")

    bar_ax = fig.add_axes([0.073, 0.452, 0.490, 0.118])
    bar_ax.set_facecolor(C_WHITE)
    monthly_bars = _extract_recent_monthly_returns(interval_rows, end_date)
    # Compact labels: "25/7" instead of "25/07" to reduce overlap
    x_labels = []
    for lbl, _ in monthly_bars:
        if "/" in lbl:
            yr, mo = lbl.split("/", 1)
            x_labels.append(f"{yr}/{int(mo)}")
        else:
            x_labels.append(lbl)
    y_vals   = [item[1] * 100 if item[1] is not None else 0 for item in monthly_bars]
    bar_cols = [ch_color(v / 100) if item[1] is not None else C_BORDER
                for v, item in zip(y_vals, monthly_bars)]
    bar_ax.bar(range(len(x_labels)), y_vals, color=bar_cols,
               width=0.68, edgecolor="none", zorder=3)
    bar_ax.axhline(0, color=C_BORDER, linewidth=0.8, zorder=4)
    bar_ax.set_xticks(range(len(x_labels)))
    bar_ax.set_xticklabels(x_labels, fontsize=5, color=C_DIM, rotation=45, ha="right")
    bar_ax.tick_params(axis="x", pad=1)
    bar_ax.tick_params(axis="y", labelsize=6, colors=C_DIM)
    for sp in bar_ax.spines.values():
        sp.set_color(C_BORDER)
        sp.set_alpha(0.5)
    bar_ax.spines["top"].set_visible(False)
    bar_ax.spines["right"].set_visible(False)
    bar_ax.set_facecolor(C_WHITE)
    bar_ax.grid(axis="y", alpha=0.12, linestyle=":", color=C_DIM)
    for label in bar_ax.get_xticklabels():
        if fp:
            label.set_fontproperties(fp)

    # ── REVIEW PANEL (right block) ───────────────────────────────────────────
    ax.add_patch(FancyBboxPatch(
        (0.60, 0.420), 0.36, 0.188,
        boxstyle="round,pad=0.006,rounding_size=0.012",
        facecolor=C_WHITE, edgecolor=C_RED, linewidth=1.0,
        transform=ax.transAxes, clip_on=False, zorder=2,
    ))
    ax.add_patch(FancyBboxPatch(
        (0.60, 0.570), 0.36, 0.038,
        boxstyle="round,pad=0.004,rounding_size=0.008",
        facecolor=C_RED, edgecolor="none",
        transform=ax.transAxes, clip_on=False, zorder=3,
    ))
    draw_text(ax, 0.780, 0.590, f"{month_label}  回顾",
              fp_bold or fp, size=10, color="white", weight="bold", ha="center")
    draw_text(ax, 0.614, 0.560, period_range, fp, size=7, color=C_DIM)
    highlights = build_highlights(
        metrics, benchmark_label, report_kind="monthly", strategy_phrase=strategy_phrase,
    )
    # Six lines: the max-drawdown figure is on the last line. Keep it inside the card.
    highlight_top = 0.546
    highlight_step = 0.022 if len(highlights) > 5 else 0.027
    for i, line in enumerate(highlights):
        txt_col = C_INK if i % 2 == 0 else C_DIM
        draw_text(ax, 0.612, highlight_top - i * highlight_step, line, fp, size=7.5, color=txt_col)

    # ── CUMULATIVE CHART ─────────────────────────────────────────────────────
    history_layout = _review_history_table_layout(len(interval_rows))
    cum_card_bottom = history_layout["y"] - 0.010
    cum_card_h = 0.397 - cum_card_bottom
    ax.add_patch(FancyBboxPatch(
        (0.04, cum_card_bottom), 0.92, cum_card_h,
        boxstyle="round,pad=0.006,rounding_size=0.012",
        facecolor=C_WHITE, edgecolor=C_BORDER, linewidth=0.8,
        transform=ax.transAxes, clip_on=False, zorder=2,
    ))
    ax.add_patch(Rectangle((0.040, cum_card_bottom), 0.007, cum_card_h,
                            transform=ax.transAxes, color=C_RED,
                            clip_on=False, zorder=3))
    draw_text(ax, 0.076, 0.379,
              f"累计收益率（{product_name}  vs  {benchmark_label}）",
              fp_bold or fp, size=10, color=C_RED_DEEP, weight="bold")

    cum_ax = fig.add_axes([0.078, 0.278, 0.868, 0.078])
    cum_ax.set_facecolor(C_WHITE)
    start_nav = float(plot_df["adj_nav"].iloc[0])
    fund_cum  = (plot_df.set_index("date")["adj_nav"] / start_nav - 1) * 100
    bench_cum = (plot_df.set_index("date")["csi300"] / plot_df["csi300"].iloc[0] - 1) * 100
    cum_ax.fill_between(fund_cum.index, fund_cum.values, 0,
                        color=C_RED, alpha=0.08, zorder=2)
    cum_ax.plot(fund_cum.index, fund_cum.values,
                color=C_RED, linewidth=2.2, label=product_name, zorder=3)
    cum_ax.plot(bench_cum.index, bench_cum.values,
                color=C_DIM, linewidth=1.4, linestyle="--",
                label=benchmark_label, zorder=1, alpha=0.75)
    cum_ax.axvspan(metrics["week_start"], metrics["week_end"],
                   color=C_GOLD, alpha=0.12, zorder=0)
    cum_ax.axhline(0, color=C_BORDER, linewidth=0.7)
    last_y = fund_cum.values[-1]
    last_x = fund_cum.index[-1]
    cum_ax.annotate(
        f"{last_y:+.1f}%", xy=(last_x, last_y),
        xytext=(-42, 10), textcoords="offset points",
        fontsize=9, color=C_RED, weight="bold", fontproperties=fp,
        arrowprops=dict(arrowstyle="-", color=C_RED, alpha=0.45, lw=0.8),
    )
    # Trim x-axis to data range (avoid empty space past last date)
    x_min = fund_cum.index.min()
    x_max = fund_cum.index.max()
    x_pad = pd.Timedelta(days=20)
    cum_ax.set_xlim(x_min - x_pad, x_max + x_pad)
    date_locator, date_formatter = _history_date_ticks(fund_cum.index)
    cum_ax.xaxis.set_major_locator(date_locator)
    cum_ax.xaxis.set_major_formatter(date_formatter)
    cum_ax.tick_params(axis="both", labelsize=8, colors=C_DIM)
    cum_ax.tick_params(axis="x", pad=2)
    for sp in cum_ax.spines.values():
        sp.set_color(C_BORDER)
        sp.set_alpha(0.5)
    cum_ax.spines["top"].set_visible(False)
    cum_ax.spines["right"].set_visible(False)
    cum_ax.set_facecolor(C_WHITE)
    cum_ax.grid(alpha=0.10, linestyle=":", color=C_DIM)
    for label in cum_ax.get_xticklabels():
        if fp:
            label.set_fontproperties(fp)
    legend_elements = [
        Line2D([0], [0], color=C_RED, lw=2, label=product_name),
        Line2D([0], [0], color=C_DIM, lw=1.4, linestyle="--", label=benchmark_label),
    ]
    legend_kw = dict(handles=legend_elements, loc="upper left",
                     fontsize=7, framealpha=0.9, facecolor=C_WHITE, edgecolor=C_BORDER)
    if fp:
        legend_kw["prop"] = fp
    cum_ax.legend(**legend_kw)

    # ── MONTHLY RETURN TABLE (full history, below cumulative chart) ────────
    draw_text(ax, 0.076, history_layout["top"] + 0.014, "月度收益明细",
              fp_bold or fp, size=8, color=C_RED_DEEP, weight="bold")
    _draw_review_history_table(
        ax, interval_rows, history_layout,
        fp=fp, fp_bold=fp_bold,
        up=C_RED, down=C_DOWN, ink=C_INK, dim=C_DIM,
        border=C_BORDER, header_bg=C_RED_PALE, white=C_WHITE, zebra=C_RED_PALE,
    )

    # ── FOOTER ──────────────────────────────────────────────────────────────
    ax.add_patch(Rectangle((0, 0), 1, 0.078, transform=ax.transAxes,
                            color=C_RED_DEEP, clip_on=False, zorder=1))
    ax.add_patch(Rectangle((0, 0.076), 1, 0.003, transform=ax.transAxes,
                            color=C_GOLD, clip_on=False, zorder=2))
    for xi in np.arange(0.03, 1.0, 0.040):
        ax.text(xi, 0.056, "◆", transform=ax.transAxes,
                color=C_GOLD_PALE, alpha=0.18, fontsize=4.5,
                ha="center", va="center", clip_on=False, zorder=2)
    disclaimer = (
        "本报告仅供合格投资者及合作渠道参考，不构成投资建议。"
        "过往业绩不代表未来表现，市场有风险，投资需谨慎。"
    )
    draw_text(ax, 0.50, 0.044, disclaimer, fp, size=7, color="#FFCDD2", ha="center")
    draw_text(ax, 0.50, 0.022, product_tagline, fp, size=7.5, color=C_GOLD_PALE, ha="center")

    return _save_report_figure(fig, output_dir, report_title, end_date, labels["file_suffix"])


def make_report(
    nav_file: str,
    output_dir: str | None = None,
    *,
    week_begin: str | None = None,
    week_end: str | None = None,
    product_name: str = PRODUCT_NAME,
    report_title: str = REPORT_TITLE,
    product_tagline: str | None = None,
    strategy_label: str | None = None,
    benchmark_label: str = "沪深300",
    nav_frequency: str | None = "weekly",
    report_kind: str | None = "weekly",
    report_layout: str | None = None,
    report_variant: str | None = None,
    variant_file: str | None = None,
    inception_date: str | None = None,
) -> tuple[str, str]:
    kind = normalize_report_kind(report_kind)
    layout = normalize_report_layout(report_layout, kind)
    variant = (report_variant or "curve").strip().lower()
    if variant not in ("curve", "holdings", "longview"):
        variant = "curve"
    variant_payload = load_report_variant_file(variant_file) if variant in ("holdings", "longview") else {
        "manager_view": "",
        "slices": [],
        "valuation_date": "",
    }
    print(
        f"[make_report] week_begin={week_begin!r} week_end={week_end!r} "
        f"nav_frequency={nav_frequency!r} report_kind={kind!r} report_layout={layout!r} "
        f"report_variant={variant!r}"
    )
    output_dir = output_dir or str(Path(nav_file).parent)

    ctx = _prepare_report_context(
        nav_file,
        week_begin=week_begin,
        week_end=week_end,
        product_name=product_name,
        nav_frequency=nav_frequency,
        report_kind=kind,
        inception_date=inception_date,
    )
    metrics = ctx["metrics"]
    strategy_phrase = resolve_strategy_phrase(strategy_label, product_name, report_title)
    tagline = (product_tagline or "").strip()
    # Preserve an explicit generation override (incl. 中/高波动). Only fill when
    # empty or still the old hard-coded 低波动 · 强势股 default.
    if not tagline or tagline == LEGACY_STRONG_STOCK_TAGLINE:
        tagline = f"低波动 · 稳健运作 · {strategy_phrase}"
    elif tagline == PRODUCT_TAGLINE and strategy_phrase != "FOF策略":
        tagline = f"低波动 · 稳健运作 · {strategy_phrase}"

    if variant == "longview":
        png_path, pdf_path = _make_longview_report(
            ctx,
            output_dir=output_dir,
            product_name=product_name,
            report_title=report_title,
            product_tagline=tagline,
            strategy_phrase=strategy_phrase,
            manager_view=str(variant_payload.get("manager_view") or ""),
            strategy_slices=list(variant_payload.get("slices") or []),
            holdings_as_of=str(variant_payload.get("valuation_date") or "") or None,
        )
    elif kind == "monthly" and layout == "review" and variant != "holdings":
        png_path, pdf_path = _make_monthly_report(
            ctx,
            output_dir=output_dir,
            product_name=product_name,
            report_title=report_title,
            product_tagline=tagline,
            benchmark_label=benchmark_label,
            strategy_phrase=strategy_phrase,
        )
    else:
        png_path, pdf_path = _make_weekly_report(
            ctx,
            output_dir=output_dir,
            product_name=product_name,
            report_title=report_title,
            product_tagline=tagline,
            benchmark_label=benchmark_label,
            strategy_phrase=strategy_phrase,
            report_variant=variant,
            manager_view=str(variant_payload.get("manager_view") or ""),
            strategy_slices=list(variant_payload.get("slices") or []),
            holdings_as_of=str(variant_payload.get("valuation_date") or "") or None,
        )

    print(f"净值文件: {os.path.basename(nav_file)}")
    print(f"数据区间: {metrics['start_date'].date()} ~ {metrics['end_date'].date()}")
    print(f"PNG 已生成: {png_path}")
    print(f"PDF 已生成: {pdf_path}")
    return png_path, pdf_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=f"{REPORT_TITLE} 周报生成器")
    parser.add_argument(
        "nav_file",
        nargs="?",
        help="净值文件路径（CSV 或 Excel）；省略时在脚本目录自动查找",
    )
    parser.add_argument(
        "-o", "--output",
        help="输出目录（默认与净值文件同目录）",
    )
    parser.add_argument(
        "--week-begin",
        help="报告周开始日期 (YYYY-MM-DD)，与 --week-end 一起指定报告覆盖区间",
    )
    parser.add_argument(
        "--week-end",
        help="报告周结束日期 (YYYY-MM-DD)，默认使用净值最新日期",
    )
    parser.add_argument(
        "--product-name",
        default=PRODUCT_NAME,
        help="图表与文案中的产品简称",
    )
    parser.add_argument(
        "--report-title",
        default=REPORT_TITLE,
        help="报告标题（页眉与文件名）",
    )
    parser.add_argument(
        "--product-tagline",
        default="",
        help="页眉右侧标语；留空时按产品策略生成",
    )
    parser.add_argument(
        "--strategy-label",
        default="",
        help="策略称呼，用于页眉标语与要点文案，例如 FOF策略",
    )
    parser.add_argument(
        "--benchmark-label",
        default="沪深300",
        help="基准名称（图表与文案）",
    )
    parser.add_argument(
        "--nav-frequency",
        default="weekly",
        choices=["daily", "weekly", "monthly"],
        help="净值频率：daily=日频, weekly=周频, monthly=月频",
    )
    parser.add_argument(
        "--report-kind",
        default="weekly",
        choices=["weekly", "monthly", "holding"],
        help="报告类型：weekly=周报, monthly=月报, holding=持有期报告",
    )
    parser.add_argument(
        "--report-layout",
        choices=["curve", "review"],
        help="月报版式：curve=竖版曲线, review=横版回顾",
    )
    parser.add_argument(
        "--inception-date",
        help="产品成立日期 (YYYY-MM-DD)，与产品页「产品成立时间」相同",
    )
    parser.add_argument(
        "--report-variant",
        default="curve",
        choices=["curve", "holdings", "longview"],
        help="曲线/持仓版式：curve=曲线, holdings=持仓饼图, longview=长观点（无基准、长文基金经理观点；周报/月报/持有期均可用）",
    )
    parser.add_argument(
        "--variant-file",
        help="持仓饼图版 JSON：manager_view、slices、valuation_date",
    )
    args = parser.parse_args(argv)

    nav_file = args.nav_file
    if not nav_file:
        nav_file = find_nav_file(str(Path(__file__).parent))

    nav_file = str(Path(nav_file).resolve())
    if not os.path.isfile(nav_file):
        print(f"错误: 找不到净值文件 {nav_file}", file=sys.stderr)
        return 1

    try:
        make_report(
            nav_file,
            args.output,
            week_begin=args.week_begin,
            week_end=args.week_end,
            product_name=args.product_name,
            report_title=args.report_title,
            product_tagline=args.product_tagline,
            strategy_label=args.strategy_label,
            benchmark_label=args.benchmark_label,
            nav_frequency=args.nav_frequency,
            report_kind=args.report_kind,
            report_layout=args.report_layout,
            report_variant=args.report_variant,
            variant_file=args.variant_file,
            inception_date=args.inception_date,
        )
    except Exception as exc:
        print(f"错误: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
