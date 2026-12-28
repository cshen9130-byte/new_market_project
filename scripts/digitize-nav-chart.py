"""Digitize a NAV / return line chart.

Usage:
  python digitize-nav-chart.py <image-or-pdf> [calib.json]

calib.json (optional):
  {
    "x_first": "2025-12-01",
    "x_last": "2026-09-19",
    "y_min": -2,
    "y_max": 12,
    "y_ticks": [12, 10, 8, 6, 4, 2, 0, -2],
    "axis": "return_pct"
  }

stdout: JSON object with plot calibration and one or more series.
"""
from __future__ import annotations

import json
import sys
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

import numpy as np
from PIL import Image


def render_pdf_png(path: Path, out_path: Path) -> None:
    import fitz

    doc = fitz.open(path)
    if doc.page_count < 1:
        raise ValueError("PDF 没有页面")
    page = doc[0]
    pix = page.get_pixmap(matrix=fitz.Matrix(2, 2), alpha=False)
    img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    img.save(out_path, format="PNG")


def load_rgb(path: Path) -> np.ndarray:
    suffix = path.suffix.lower()
    if suffix == ".pdf":
        import fitz

        doc = fitz.open(path)
        if doc.page_count < 1:
            raise ValueError("PDF 没有页面")
        page = doc[0]
        pix = page.get_pixmap(matrix=fitz.Matrix(2, 2), alpha=False)
        img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
        return np.asarray(img)
    img = Image.open(path).convert("RGB")
    return np.asarray(img)


def parse_iso(value: str) -> date | None:
    text = str(value or "")[:10]
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def rgb_to_hsv(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    arr = rgb.astype(np.float32) / 255.0
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    mx = arr.max(axis=2)
    mn = arr.min(axis=2)
    diff = mx - mn
    hue = np.zeros_like(mx)
    mask = diff > 1e-6
    r_eq = mask & (mx == r)
    g_eq = mask & (mx == g)
    b_eq = mask & (mx == b)
    hue[r_eq] = np.mod((g[r_eq] - b[r_eq]) / diff[r_eq], 6.0)
    hue[g_eq] = (b[g_eq] - r[g_eq]) / diff[g_eq] + 2.0
    hue[b_eq] = (r[b_eq] - g[b_eq]) / diff[b_eq] + 4.0
    hue = hue / 6.0
    sat = np.zeros_like(mx)
    sat[mx > 1e-6] = diff[mx > 1e-6] / mx[mx > 1e-6]
    return hue, sat, mx


def background_color(rgb: np.ndarray) -> np.ndarray:
    h, w, _ = rgb.shape
    samples = np.concatenate(
        [
            rgb[0:4, 0:4].reshape(-1, 3),
            rgb[0:4, w - 4 : w].reshape(-1, 3),
            rgb[h - 4 : h, 0:4].reshape(-1, 3),
            rgb[h - 4 : h, w - 4 : w].reshape(-1, 3),
        ],
        axis=0,
    )
    return np.median(samples, axis=0)


def detect_grid_rows(gray: np.ndarray, bg_luma: float) -> list[int]:
    h, w = gray.shape
    scores = np.zeros(h, dtype=np.int32)
    for y in range(1, h):
        diff = np.abs(gray[y] - gray[y - 1])
        scores[y] = int(np.count_nonzero(diff > 8))
    thresh = max(int(w * 0.25), 40)
    candidates = [y for y in range(1, h - 1) if scores[y] >= thresh]
    if not candidates:
        return []
    groups: list[list[int]] = [[candidates[0]]]
    for y in candidates[1:]:
        if y - groups[-1][-1] <= 2:
            groups[-1].append(y)
        else:
            groups.append([y])
    rows = [int(round(sum(g) / len(g))) for g in groups]
    # Keep the longest run of roughly even grid spacing; drop axis labels / sliders.
    if len(rows) >= 3:
        best: list[int] = []
        for i in range(len(rows)):
            run = [rows[i]]
            for j in range(i + 1, len(rows)):
                gap = rows[j] - run[-1]
                if len(run) == 1:
                    if 10 <= gap <= h * 0.35:
                        run.append(rows[j])
                    else:
                        break
                else:
                    median_gap = float(np.median(np.diff(run)))
                    if abs(gap - median_gap) <= max(5.0, median_gap * 0.28):
                        run.append(rows[j])
                    elif gap < median_gap * 0.55:
                        continue
                    else:
                        break
            if len(run) > len(best):
                best = run
        if len(best) >= 3:
            rows = best
    return rows


def detect_plot_box(rgb: np.ndarray, series_mask: np.ndarray, grid_rows: list[int]) -> dict[str, int]:
    h, w, _ = rgb.shape
    gray = rgb.mean(axis=2)
    bg = background_color(rgb)
    bg_luma = float(bg.mean())
    ys, xs = np.where(series_mask)
    if len(xs) < 20:
        left, right = int(w * 0.08), int(w * 0.98)
        top, bottom = int(h * 0.08), int(h * 0.82)
    else:
        left, right = int(xs.min()), int(xs.max())
        top, bottom = int(ys.min()), int(ys.max())

    if grid_rows:
        top = min(top, grid_rows[0])
        bottom = max(bottom, grid_rows[-1])

    # Expand left to the y-axis if a vertical rule sits just left of the series.
    search_left = max(0, left - 40)
    best_x, best_score = left, 0
    for x in range(search_left, left + 1):
        col = gray[:, x]
        if bg_luma >= 140:
            score = int(np.count_nonzero(col < bg_luma - 12))
        else:
            score = int(np.count_nonzero(col > bg_luma + 12))
        if score > best_score:
            best_score = score
            best_x = x
    if best_score > h * 0.25:
        left = min(left, best_x)

    return {
        "left": int(max(0, left)),
        "right": int(min(w - 1, right)),
        "top": int(max(0, top)),
        "bottom": int(min(h - 1, bottom)),
    }


def cluster_series(hue: np.ndarray, sat: np.ndarray, val: np.ndarray, mask: np.ndarray) -> list[dict]:
    ys, xs = np.where(mask)
    if len(xs) == 0:
        return []
    hues = hue[ys, xs]
    sats = sat[ys, xs]
    # Low-saturation dark/gray lines (benchmarks) get their own bucket.
    gray_line = sats < 0.18
    buckets: dict[int, list[int]] = defaultdict(list)
    for i, (hv, is_gray) in enumerate(zip(hues, gray_line)):
        if is_gray:
            buckets[-1].append(i)
        else:
            buckets[int(hv * 12) % 12].append(i)

    series = []
    min_pixels = max(40, int(mask.size * 0.00015))
    for key, idxs in buckets.items():
        if len(idxs) < min_pixels:
            continue
        idx = np.asarray(idxs)
        series.append(
            {
                "key": key,
                "xs": xs[idx],
                "ys": ys[idx],
                "sat": sats[idx],
                "count": int(len(idx)),
            }
        )
    series.sort(key=lambda item: item["count"], reverse=True)

    # Area fills share a hue with the line but are paler. Keep the sharper stroke.
    kept: list[dict] = []
    for item in series:
        item["sat_med"] = float(np.median(item["sat"]))
        item["y_span"] = int(item["ys"].max() - item["ys"].min()) if len(item["ys"]) else 0
        drop = False
        for prev in kept:
            same_hue = item["key"] == prev["key"] or (
                item["key"] >= 0 and prev["key"] >= 0 and min(abs(item["key"] - prev["key"]), 12 - abs(item["key"] - prev["key"])) <= 1
            )
            if same_hue and item["sat_med"] < prev["sat_med"] * 0.82:
                drop = True
                break
        if not drop:
            kept.append(item)
    chromatic = [item for item in kept if item["key"] >= 0 and item["sat_med"] >= 0.22]
    if chromatic:
        kept = chromatic
    kept.sort(key=lambda item: (item["sat_med"], item["count"]), reverse=True)
    return kept[:4]


def trace_series(xs: np.ndarray, ys: np.ndarray, sat: np.ndarray, x0: int, x1: int) -> list[tuple[int, float]]:
    by_x: dict[int, list[tuple[float, float]]] = defaultdict(list)
    for x, y, s in zip(xs.tolist(), ys.tolist(), sat.tolist()):
        if x0 <= x <= x1:
            by_x[int(x)].append((float(y), float(s)))
    traced: list[tuple[int, float]] = []
    last_y: float | None = None
    for x in range(x0, x1 + 1):
        pts = by_x.get(x)
        if not pts:
            continue
        sats = np.asarray([p[1] for p in pts])
        cutoff = float(np.quantile(sats, 0.65)) if len(pts) >= 4 else float(sats.min())
        strong = [p[0] for p in pts if p[1] >= cutoff]
        y = float(np.median(strong if strong else [p[0] for p in pts]))
        if last_y is not None and abs(y - last_y) > 40 and len(strong) >= 2:
            # Prefer continuity when a column also catches fill / another mark.
            near = [p[0] for p in pts if abs(p[0] - last_y) <= 18]
            if near:
                y = float(np.median(near))
        traced.append((x, y))
        last_y = y
    return traced


def calibrate_y(grid_rows: list[int], plot: dict[str, int], y_min: float, y_max: float, y_ticks: list[float]) -> tuple[float, float]:
    ticks = [float(v) for v in y_ticks if np.isfinite(v)]
    ticks_sorted = sorted(set(ticks), reverse=True)
    if grid_rows and len(ticks_sorted) >= 2 and abs(len(grid_rows) - len(ticks_sorted)) <= 1:
        n = min(len(grid_rows), len(ticks_sorted))
        top_y = float(grid_rows[0])
        bot_y = float(grid_rows[n - 1])
        top_v = float(ticks_sorted[0])
        bot_v = float(ticks_sorted[n - 1])
        if bot_y > top_y and top_v != bot_v:
            return top_y, (top_v - bot_v) / (bot_y - top_y)
    top_y = float(plot["top"])
    bot_y = float(plot["bottom"])
    if bot_y <= top_y:
        bot_y = top_y + 1
    if y_max == y_min:
        y_max = y_min + 1
    # Image y grows downward, values usually grow upward.
    return top_y, (y_max - y_min) / (bot_y - top_y)


def y_to_value(y: float, top_y: float, scale: float, y_max: float) -> float:
    return y_max - (y - top_y) * scale


def map_dates(traced: list[tuple[int, float]], start: date, end: date) -> list[tuple[str, float, int, float]]:
    if not traced:
        return []
    x0 = traced[0][0]
    x1 = traced[-1][0]
    span = max(1, (end - start).days)
    width = max(1, x1 - x0)
    by_date: dict[str, list[tuple[float, int, float]]] = defaultdict(list)
    for x, y in traced:
        t = (x - x0) / width
        d = start + timedelta(days=int(round(t * span)))
        by_date[d.isoformat()].append((y, x, t))
    out = []
    for iso, rows in sorted(by_date.items()):
        y = float(np.median([r[0] for r in rows]))
        x = int(round(float(np.median([r[1] for r in rows]))))
        out.append((iso, y, x, y))
    return out


def series_color(rgb: np.ndarray, xs: np.ndarray, ys: np.ndarray) -> list[int]:
    if len(xs) == 0:
        return [37, 99, 235]
    sample = rgb[ys, xs]
    med = np.median(sample, axis=0)
    return [int(med[0]), int(med[1]), int(med[2])]


def main() -> None:
    if len(sys.argv) < 2:
        print(json.dumps({"error": "missing image path"}))
        sys.exit(1)
    path = Path(sys.argv[1])
    if len(sys.argv) > 2 and sys.argv[2] == "--render-png":
        if len(sys.argv) < 4:
            print(json.dumps({"error": "missing preview path"}))
            sys.exit(1)
        render_pdf_png(path, Path(sys.argv[3]))
        print(json.dumps({"ok": True, "preview": sys.argv[3]}))
        return
    calib = {}
    if len(sys.argv) > 2:
        calib_path = Path(sys.argv[2])
        if calib_path.exists():
            calib = json.loads(calib_path.read_text(encoding="utf-8"))

    rgb = load_rgb(path)
    h, w, _ = rgb.shape
    hue, sat, val = rgb_to_hsv(rgb)
    bg = background_color(rgb)
    bg_luma = float(bg.mean())
    gray = rgb.mean(axis=2)

    dist = np.linalg.norm(rgb.astype(np.float32) - bg.astype(np.float32), axis=2)
    if bg_luma >= 140:
        series_mask = (sat > 0.16) & (val > 0.18) & (dist > 28)
        # Keep dark gray benchmark lines on light charts.
        gray_line = (sat <= 0.16) & (gray < bg_luma - 45) & (gray > 40)
        series_mask = series_mask | gray_line
    else:
        series_mask = (sat > 0.18) & (val > 0.25) & (dist > 28)
        gray_line = (sat <= 0.18) & (gray > bg_luma + 45)
        series_mask = series_mask | gray_line

    # Ignore outer margins where axis labels sit.
    series_mask[: max(2, int(h * 0.02)), :] = False
    series_mask[int(h * 0.92) :, :] = False
    series_mask[:, : max(2, int(w * 0.03))] = False

    grid_rows = detect_grid_rows(gray, bg_luma)
    plot = detect_plot_box(rgb, series_mask, grid_rows)
    clusters = cluster_series(hue, sat, val, series_mask)

    y_min = float(calib.get("y_min")) if calib.get("y_min") is not None else 0.0
    y_max = float(calib.get("y_max")) if calib.get("y_max") is not None else 1.0
    y_ticks = calib.get("y_ticks") if isinstance(calib.get("y_ticks"), list) else []
    if not y_ticks and np.isfinite(y_min) and np.isfinite(y_max):
        y_ticks = [y_max, y_min]
    ticks = [float(v) for v in y_ticks if str(v).strip() != ""]
    top_y, scale = calibrate_y(grid_rows, plot, y_min, y_max, ticks)
    ticks_sorted = sorted(set(ticks), reverse=True)
    if grid_rows and len(ticks_sorted) >= 2 and abs(len(grid_rows) - len(ticks_sorted)) <= 1:
        top_value = float(ticks_sorted[0])
    else:
        top_value = y_max

    start = parse_iso(str(calib.get("x_first") or "")) or date(2025, 1, 1)
    end = parse_iso(str(calib.get("x_last") or "")) or (start + timedelta(days=180))
    if end <= start:
        end = start + timedelta(days=120)

    series_out = []
    for i, cluster in enumerate(clusters):
        x_span = int(cluster["xs"].max() - cluster["xs"].min())
        if x_span < max(40, int(w * 0.18)):
            continue
        traced = trace_series(
            cluster["xs"],
            cluster["ys"],
            cluster["sat"],
            int(cluster["xs"].min()),
            int(cluster["xs"].max()),
        )
        if len(traced) < 12:
            continue
        dated = map_dates(traced, start, end)
        points = []
        for iso, y, x, _ in dated:
            value = y_to_value(y, top_y, scale, top_value)
            points.append([iso, round(float(value), 6), int(x), round(float(y), 2)])
        if len(points) < 8:
            continue
        color = series_color(rgb, cluster["xs"], cluster["ys"])
        series_out.append(
            {
                "id": f"series-{i + 1}",
                "color": color,
                "pixelCount": cluster["count"],
                "pointCount": len(points),
                "points": points,
            }
        )

    print(
        json.dumps(
            {
                "width": int(w),
                "height": int(h),
                "plot": plot,
                "gridRows": grid_rows,
                "yTopPixel": top_y,
                "yScale": scale,
                "series": series_out,
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
