# -*- coding: utf-8 -*-
"""Chinese Word report: site traffic for the last two months, 2026-10-20 to 2026-12-19.

HTTP coverage is 20–31 Oct (prior extract) and 5–19 Dec (nginx still on disk).
1 Nov–4 Dec access logs have rotated off. Login history covers the full window.
"""
from __future__ import annotations

import sys
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
import generate_cn_traffic_report as g

OCT_RAW = ROOT / "reports" / "_october_traffic_raw"
DEC_RAW = ROOT / "reports" / "_two_month_traffic_raw"
g.CHART_DIR = ROOT / "reports" / "_two_month_traffic_charts"
OUT = ROOT / "reports"

WIN_START = "2026-10-20"
WIN_END = "2026-12-19"
GAP_START = "2026-11-01"
GAP_END = "2026-12-04"
OCT_START = "2026-10-20"
OCT_END = "2026-10-31"
DEC_START = "2026-12-05"
DEC_END = "2026-12-19"
SELFTEST = "__login_history_selftest__"


def read_tsv(path: Path, columns: list[str]) -> pd.DataFrame:
    df = pd.read_csv(path, sep="\t", header=None, names=columns, dtype=str, keep_default_na=False)
    return df.loc[df[columns[0]].str.strip().ne("") | df[columns[0]].eq("")].copy()


def load() -> dict:
    oct_daily = pd.read_csv(OCT_RAW / "daily.csv")
    oct_hourly = pd.read_csv(OCT_RAW / "hourly.csv")
    oct_daily["date"] = oct_daily["date"].astype(str)
    oct_hourly["date"] = oct_hourly["date"].astype(str)

    dec_daily = pd.read_csv(DEC_RAW / "daily.csv")
    dec_hourly = pd.read_csv(DEC_RAW / "hourly.csv")
    dec_daily["date"] = dec_daily["date"].astype(str)
    dec_hourly["date"] = dec_hourly["date"].astype(str)
    split = pd.read_csv(DEC_RAW / "daily_desk_split.csv")
    split["date"] = split["date"].astype(str)

    calendar = pd.DataFrame({"date": pd.date_range(WIN_START, WIN_END).strftime("%Y-%m-%d")})
    calendar["weekday"] = pd.to_datetime(calendar["date"]).dt.weekday
    covered = pd.concat(
        [
            oct_daily.assign(period="oct"),
            dec_daily.assign(period="dec"),
        ],
        ignore_index=True,
    )
    covered["gb"] = covered["bytes"] / (1024 ** 3)
    full = calendar.merge(covered, on="date", how="left")
    full["covered"] = full["all"].notna()
    full["gap"] = full["date"].between(GAP_START, GAP_END)
    full = full.merge(split[["date", "desk", "rest"]], on="date", how="left")
    full["desk"] = full["desk"].fillna(0)
    full["rest"] = np.where(full["period"].eq("dec"), full["rest"], full["all"])

    login = pd.read_csv(
        DEC_RAW / "login_window.tsv",
        sep="\t",
        header=None,
        names=["who", "ts", "success", "fail_reason", "user_agent", "ip"],
        dtype=str,
        keep_default_na=False,
    )
    users = pd.read_csv(
        DEC_RAW / "users.tsv",
        sep="\t",
        header=None,
        names=["name", "role", "created"],
        dtype=str,
        keep_default_na=False,
    )
    login["ts"] = pd.to_datetime(login["ts"])
    login["success"] = login["success"].str.lower().isin(["t", "true", "1"])
    login["who"] = login["who"].str.strip()
    login["who_norm"] = login["who"].str.lower()
    login["date"] = login["ts"].dt.strftime("%Y-%m-%d")
    login["month"] = login["ts"].dt.strftime("%Y-%m")
    login["device"] = login["user_agent"].map(g.classify_login_device)
    login["network"] = login["ip"].map(g.classify_login_net)
    login = login.loc[~login["who_norm"].eq(SELFTEST.lower())].copy()
    login = login.loc[login["date"].between(WIN_START, WIN_END)].copy()

    return {
        "full": full,
        "oct_daily": oct_daily,
        "dec_daily": dec_daily,
        "oct_hourly": oct_hourly,
        "dec_hourly": dec_hourly,
        "split": split,
        "paths": pd.read_csv(DEC_RAW / "top_paths.csv"),
        "pages": pd.read_csv(DEC_RAW / "top_pages.csv"),
        "status": pd.read_csv(DEC_RAW / "status.csv"),
        "devices": pd.read_csv(DEC_RAW / "devices.csv"),
        "ips": pd.read_csv(DEC_RAW / "ips.csv"),
        "mcp": pd.read_csv(DEC_RAW / "mcp_by_day.csv"),
        "status_day": pd.read_csv(DEC_RAW / "status_by_day.csv"),
        "hourly_rest": pd.read_csv(DEC_RAW / "hourly_rest.csv"),
        "err502_day": pd.read_csv(DEC_RAW / "err502_by_day.csv"),
        "err502_paths": pd.read_csv(DEC_RAW / "err502_paths.csv"),
        "summary": g.json.loads((DEC_RAW / "summary.json").read_text(encoding="utf-8")),
        "oct_summary": g.json.loads((OCT_RAW / "summary.json").read_text(encoding="utf-8")),
        "login": login,
        "users": users,
        "recent": pd.read_csv(DEC_RAW / "recent_pages.tsv", sep="\t", dtype=str, keep_default_na=False),
    }


def join_names(names: list[str]) -> str:
    names = [n for n in names if n]
    if not names:
        return "无"
    if len(names) == 1:
        return names[0]
    return "、".join(names[:-1]) + "和" + names[-1]


def shade_gap(ax, full: pd.DataFrame) -> None:
    gap_idx = np.flatnonzero(full["gap"].to_numpy())
    if len(gap_idx) == 0:
        return
    ax.axvspan(gap_idx.min() - 0.5, gap_idx.max() + 0.5, color="#E2E8F0", zorder=0)


def make_charts(d: dict) -> dict[str, Path]:
    g.configure_matplotlib()
    g.CHART_DIR.mkdir(parents=True, exist_ok=True)
    charts: dict[str, Path] = {}
    full = d["full"]
    login = d["login"]
    split = d["split"]
    hourly_rest = d["hourly_rest"]
    pages = d["pages"]
    status = d["status"]
    ips = d["ips"]

    labels = [pd.to_datetime(x).strftime("%m/%d") for x in full["date"]]
    x = np.arange(len(full))
    tick_idx = list(range(0, len(full), 3))
    if tick_idx[-1] != len(full) - 1:
        tick_idx.append(len(full) - 1)

    fig, ax = g.plt.subplots(figsize=(9.0, 4.0))
    rest = full["rest"].fillna(0).to_numpy(dtype=float)
    desk = full["desk"].fillna(0).to_numpy(dtype=float)
    covered = full["covered"].to_numpy()
    rest = np.where(covered, rest, 0)
    desk = np.where(covered, desk, 0)
    ax.bar(x, rest, color=g.C_NAVY, width=0.82, label="去掉量化台轮询后的请求")
    ax.bar(x, desk, bottom=rest, color=g.C_GOLD, width=0.82, label="量化台 desk 轮询")
    shade_gap(ax, full)
    ax.set_xticks(tick_idx)
    ax.set_xticklabels([labels[i] for i in tick_idx], **g.fp(), fontsize=7, rotation=45, ha="right")
    ax.legend(prop=g._CN_FONT, fontsize=8, frameon=False, loc="upper left")
    g.style_ax(ax, "近两个月按日请求量（灰带 = 11/1–12/4 日志已轮转）", "日期", "请求数")
    charts["daily"] = g.save_fig(fig, "cn_daily.png")

    named_ok = login.loc[login["success"] & login["who"].ne("")].copy()
    top_names = list(named_ok.groupby("who").size().sort_values(ascending=False).head(6).index)
    named_ok["who_plot"] = named_ok["who"].where(named_ok["who"].isin(top_names), "其他账号")
    by_day = (
        named_ok.groupby(["date", "who_plot"]).size().unstack(fill_value=0).reindex(full["date"], fill_value=0)
    )
    fig, ax = g.plt.subplots(figsize=(9.0, 4.0))
    bottom = np.zeros(len(by_day))
    order = [n for n in top_names if n in by_day.columns] + (["其他账号"] if "其他账号" in by_day.columns else [])
    for i, name in enumerate(order):
        vals = by_day[name].to_numpy(dtype=float)
        ax.bar(x, vals, bottom=bottom, color=g.PALETTE[i % len(g.PALETTE)], width=0.82, label=name)
        bottom += vals
    ax.set_xticks(tick_idx)
    ax.set_xticklabels([labels[i] for i in tick_idx], **g.fp(), fontsize=7, rotation=45, ha="right")
    ax.legend(prop=g._CN_FONT, fontsize=7, frameon=False, ncol=4, loc="upper left")
    g.style_ax(ax, "近两个月成功重新登录次数", "日期", "登录次数")
    charts["logins"] = g.save_fig(fig, "cn_logins.png")

    hours = np.arange(24)
    fig, ax = g.plt.subplots(figsize=(8.4, 3.5))
    page_h = hourly_rest.set_index("hour")["page"].reindex(hours, fill_value=0)
    hi = float(page_h.quantile(0.85))
    mid = float(page_h.median())
    bar_colors = [g.C_RED if v >= hi else (g.C_GOLD if v >= mid else g.C_TEAL) for v in page_h]
    ax.bar(hours, page_h.to_numpy(), color=bar_colors, width=0.72)
    ax.set_xticks(hours)
    g.style_ax(ax, "12 月 5–19 日页面请求按钟点合计", "小时（北京时间）", "页面请求数")
    charts["hourly"] = g.save_fig(fig, "cn_hourly_page.png")

    day_order = list(split["date"])
    mat = (
        d["dec_hourly"].pivot_table(index="date", columns="hour", values="page", aggfunc="sum")
        .reindex(index=day_order, columns=hours)
        .fillna(0)
    )
    fig, ax = g.plt.subplots(figsize=(8.6, 5.2))
    im = ax.imshow(mat.to_numpy(dtype=float), aspect="auto", cmap=g.plt.cm.Blues)
    ax.set_xticks(hours[::2])
    ax.set_yticks(range(len(day_order)))
    ax.set_yticklabels([g.date_label(day) for day in day_order], **g.fp(), fontsize=8)
    ax.set_xlabel("小时（北京时间）", **g.fp(), fontsize=9, color="#4A5568")
    ax.set_title("12 月 5–19 日页面请求热力图", **g.fp(), fontsize=12, color=g.C_NAVY, pad=10)
    ax.tick_params(colors="#4A5568", labelsize=8)
    cbar = fig.colorbar(im, ax=ax, fraction=0.03, pad=0.02)
    cbar.ax.tick_params(labelsize=7)
    cbar.set_label("页面请求", **g.fp(), fontsize=8)
    fig.tight_layout()
    charts["heatmap"] = g.save_fig(fig, "cn_heatmap.png")

    top_pages = pages.head(12).iloc[::-1]
    fig, ax = g.plt.subplots(figsize=(8.4, 4.6))
    ax.barh(np.arange(len(top_pages)), top_pages["hits"], color=g.C_NAVY, height=0.62)
    ax.set_yticks(np.arange(len(top_pages)))
    ax.set_yticklabels(list(top_pages["path"]), fontsize=8)
    g.style_ax(ax, "12 月 5–19 日页面路径", "命中次数", "")
    charts["pages"] = g.save_fig(fig, "cn_pages.png")

    st = status.sort_values("hits", ascending=False).head(10)
    fig, ax = g.plt.subplots(figsize=(8.4, 3.4))
    sc = [g.C_GREEN if s < 400 else (g.C_GOLD if s < 500 else g.C_RED) for s in st["status"]]
    ax.bar([str(s) for s in st["status"]], st["hits"], color=sc, width=0.7)
    g.style_ax(ax, "12 月 5–19 日 HTTP 状态码", "状态码", "命中次数")
    charts["status"] = g.save_fig(fig, "cn_status.png")

    top_ips = ips.head(8).iloc[::-1]
    fig, ax = g.plt.subplots(figsize=(8.4, 3.8))
    ax.barh(np.arange(len(top_ips)), top_ips["hits"], color=g.C_TEAL, height=0.58)
    ax.set_yticks(np.arange(len(top_ips)))
    ax.set_yticklabels(list(top_ips["ip"]), fontsize=8)
    g.style_ax(ax, "12 月 5–19 日请求量靠前的地址", "命中次数", "")
    charts["ips"] = g.save_fig(fig, "cn_ips.png")
    return charts


def build_doc(d: dict, charts: dict[str, Path]) -> Path:
    full = d["full"]
    oct_daily = d["oct_daily"]
    dec_daily = d["dec_daily"]
    split = d["split"]
    login = d["login"]
    users = d["users"]
    paths = d["paths"]
    pages = d["pages"]
    status = d["status"]
    ips = d["ips"]
    mcp = d["mcp"]
    summary = d["summary"]
    oct_summary = d["oct_summary"]
    hourly_rest = d["hourly_rest"]
    err502_day = d["err502_day"]
    err502_paths = d["err502_paths"]
    recent = d["recent"]

    oct_all = int(oct_daily["all"].sum())
    oct_prod = int(oct_daily["product"].sum())
    oct_page = int(oct_daily["page"].sum())
    oct_gb = float(oct_daily["bytes"].sum() / (1024 ** 3))
    dec_all = int(summary["hits_in_week"])
    dec_page = int(summary["page_hits"])
    dec_gb = float(summary["bytes_in_week"] / (1024 ** 3))
    desk_n = int(split["desk"].sum())
    rest_n = int(split["rest"].sum())
    rest_page = int(split["page"].sum())

    oct_work = oct_daily.loc[pd.to_datetime(oct_daily["date"]).dt.weekday < 5]
    oct_weekend = oct_daily.loc[pd.to_datetime(oct_daily["date"]).dt.weekday >= 5]
    split = split.copy()
    split["wd"] = pd.to_datetime(split["date"]).dt.weekday
    # 12/19 is Saturday and only through 15:38, exclude from weekend average.
    dec_work = split.loc[split["wd"] < 5]
    dec_weekend = split.loc[split["date"].isin(["2026-12-05", "2026-12-06", "2026-12-12", "2026-12-13"])]

    login_ok = int(login["success"].sum())
    login_fail = int((~login["success"]).sum())
    people = list(login.loc[login["success"]].groupby("who").size().sort_values(ascending=False).index)
    fail_only = [
        name for name in login.loc[~login["success"], "who"].unique()
        if name not in set(people)
    ]
    named = set(users["name"].str.lower())
    inactive = [n for n in users["name"] if n.lower() not in set(login["who_norm"])]
    new_users = users.loc[users["created"] >= f"{WIN_START} 00:00:00", "name"].tolist()
    cshen_ok = int(((login["who"] == "cshen") & login["success"]).sum())

    nov_login = login.loc[login["month"].eq("2026-11")]
    dec_login = login.loc[login["month"].eq("2026-12")]
    oct_login = login.loc[login["month"].eq("2026-10")]
    nov_people = sorted(nov_login.loc[nov_login["success"], "who"].unique())
    dec_people = sorted(dec_login.loc[dec_login["success"], "who"].unique())
    oct_people = sorted(oct_login.loc[oct_login["success"], "who"].unique())

    by_who = (
        login.groupby("who")
        .agg(events=("ts", "size"), ok=("success", "sum"), days=("date", "nunique"),
             first=("ts", "min"), last=("ts", "max"))
        .sort_values("events", ascending=False)
    )

    n_2xx = int(status.loc[status["status"].between(200, 299), "hits"].sum())
    n_404 = g.status_hits(status, 404)
    n_499 = g.status_hits(status, 499)
    n_500 = g.status_hits(status, 500)
    n_502 = g.status_hits(status, 502)
    n_304 = g.status_hits(status, 304)
    vercel_404 = int(paths.loc[paths["path"].astype(str).str.startswith("/_vercel/insights"), "hits"].sum())
    mcp_fund = int(mcp["mcp_fund"].sum())
    mcp_mom = int(mcp["mcp_mom"].sum())
    private_page = int(pages.loc[pages["path"].astype(str).str.startswith("/ma/dashboard/private-funds"), "hits"].sum())
    mom_page = int(pages.loc[pages["path"].astype(str).str.startswith("/ma/dashboard/mom-analysis"), "hits"].sum())
    account_page = int(pages.loc[pages["path"].eq("/ma/dashboard/account"), "hits"].sum())
    prefetch_pages = [
        "/ma/dashboard/all-weather", "/ma/dashboard/futures-market", "/ma/dashboard/options-market",
        "/ma/dashboard/macro-market", "/ma/dashboard/ai-knowledge", "/ma/dashboard/ai-researcher",
        "/ma/dashboard/realtime-quotes", "/ma/dashboard/stock-market", "/ma/dashboard/tools",
        "/ma/dashboard/event-calendar",
    ]
    prefetch_hits = int(pages.loc[pages["path"].isin(prefetch_pages), "hits"].sum())
    account_api = int(paths.loc[paths["path"].astype(str).str.startswith("/ma/api/account-risk"), "hits"].sum())
    mom_api = int(paths.loc[paths["path"].astype(str).str.startswith("/ma/api/mom-analysis"), "hits"].sum())

    page_hours = hourly_rest.sort_values("page", ascending=False).head(3)
    top_h_txt = "、".join(f"{int(r.hour):02d} 时（{g.fmt_int(r.page)}）" for r in page_hours.itertuples())
    err502_top = err502_day.sort_values("hits", ascending=False)
    err502_txt = "、".join(
        f"{g.date_label(str(r.date))} {g.fmt_int(r.hits)} 次" for r in err502_top.head(3).itertuples()
    )
    s502_top3 = int(err502_top.head(3)["hits"].sum())

    recent["visits"] = pd.to_numeric(recent["visits"], errors="coerce").fillna(0).astype(int)
    recent_titles = (
        recent.groupby("title")["visits"].sum().sort_values(ascending=False).head(8)
    )

    busiest_oct = oct_daily.loc[oct_daily["all"].idxmax()]
    busiest_rest = split.loc[split["rest"].idxmax()]
    quiet_dec = split.loc[split["date"].ne("2026-12-19")].sort_values("page").iloc[0]

    doc = g.Document()
    for sec in doc.sections:
        sec.top_margin = g.Cm(1.8)
        sec.bottom_margin = g.Cm(1.8)
        sec.left_margin = g.Cm(1.7)
        sec.right_margin = g.Cm(1.7)
        sec.page_width = g.Cm(21.0)
        sec.page_height = g.Cm(29.7)

    g.para(doc, "投研看板  ·  内部运营报告", size=10, color=g.GOLD, space_after=2)
    g.para(doc, "近两个月网站流量分析", size=22, bold=True, color=g.NAVY, space_after=4)
    g.para(
        doc,
        "数据来源：nginx access.log（含轮转文件）与 public.auth_login_history  ·  "
        "时区：Asia/Shanghai  ·  窗口：2026-10-20 至 2026-12-19  ·  "
        f"生成时间：{datetime.now().strftime('%Y-%m-%d %H:%M')}",
        size=9, color=g.MUTED, space_after=14,
    )

    g.heading(doc, "一、执行摘要", 1)
    g.para(
        doc,
        "这份报告看 2026 年 10 月 20 日到 12 月 19 日，一共 61 个自然日。"
        "登录表覆盖整段窗口。HTTP 访问日志只留下两截：10 月 20–31 日来自 11 月初已经落盘的汇总，"
        "12 月 5–19 日来自服务器上仍在的 access.log。11 月 1 日到 12 月 4 日的 access.log "
        "已按 14 天轮转丢掉，这 34 天的请求次数、页面和接口无法补回。灰带不是零流量。",
    )
    g.para(
        doc,
        f"登录表在这 61 天里记下 {len(login)} 次重新登录，成功 {login_ok}、失败 {login_fail}。"
        f"成功登进去的是 {len(people)} 个账号：{join_names(list(people))}。"
        f"其中 cshen 成功 {cshen_ok} 次，占成功登录的 {g.fmt_pct(cshen_ok, login_ok)}，"
        f"并且 52 天都有重新登录记录。10 月下旬成功登录 {len(oct_people)} 人，"
        f"11 月 {len(nov_people)} 人，12 月截至 19 日 {len(dec_people)} 人。"
        f"11 月 6 日新开 shicuiling 和 fumingtao；BEyondoubt 是 10 月 22 日开的，窗口内仍在使用。",
    )
    g.para(
        doc,
        f"10 月 20–31 日共 {g.fmt_int(oct_all)} 次请求、产品请求 {g.fmt_int(oct_prod)}、"
        f"页面 {g.fmt_int(oct_page)}、传输 {oct_gb:.2f} GB。"
        f"工作日日均 {g.fmt_int(oct_work['all'].mean())} 次，周末日均 {g.fmt_int(oct_weekend['all'].mean())} 次。"
        f"单日最高是 {g.date_label(str(busiest_oct['date']))}，{g.fmt_int(busiest_oct['all'])} 次。",
    )
    g.para(
        doc,
        f"12 月 5–19 日共 {g.fmt_int(dec_all)} 次请求、页面 {g.fmt_int(dec_page)}、传输 {dec_gb:.2f} GB，"
        f"来自 {g.fmt_int(summary['unique_ips'])} 个 IP。其中量化台 desk 轮询 {g.fmt_int(desk_n)} 次，"
        f"占该段的 {g.fmt_pct(desk_n, dec_all)}，从 12 月 14 日起出现。"
        f"去掉这批轮询后还剩 {g.fmt_int(rest_n)} 次，页面 {g.fmt_int(dec_page)}。"
        f"12 月工作日去掉轮询后日均 {g.fmt_int(dec_work['rest'].mean())} 次，"
        f"完整周末（5、6、12、13 日）日均 {g.fmt_int(dec_weekend['rest'].mean())} 次。"
        f"去掉轮询后最忙的是 {g.date_label(str(busiest_rest['date']))}，{g.fmt_int(busiest_rest['rest'])} 次。",
    )
    g.para(
        doc,
        f"12 月有意图的页面里，账户页 /ma/dashboard/account 以 {g.fmt_int(account_page)} 次排第一，"
        f"私募相关页合计 {g.fmt_int(private_page)} 次，MOM 分析相关页合计 {g.fmt_int(mom_page)} 次。"
        f"侧栏预取合计 {g.fmt_int(prefetch_hits)} 次。"
        f"基金数据 MCP {g.fmt_int(mcp_fund)} 次，MOM MCP {g.fmt_int(mcp_mom)} 次，"
        f"已经不是 10 月下旬那种单条路径压过页面的量级。"
        f"502 共 {g.fmt_int(n_502)} 次，集中在 {err502_txt}，主要打在实时行情 K 线、中金所和隐波接口上。",
        space_after=12,
    )

    g.heading(doc, "二、数据口径", 1)
    g.add_table(
        doc,
        ["项目", "取值"],
        [
            ["窗口", "2026-10-20 至 2026-12-19（北京时间，61 个自然日）"],
            ["HTTP：10/20–10/31", "2026-11-03 已落盘的日汇总（reports/_october_traffic_raw）"],
            ["HTTP：12/5–12/19", "服务器 /var/log/nginx/access.log 及轮转文件，采集于 2026-12-19 15:38"],
            ["HTTP 缺口", "11/1–12/4。nginx 仍只保留约 14 份日轮转，这 34 天原始行已不在磁盘上"],
            ["登录", "public.auth_login_history，10 月 20 日 0 时至 12 月 20 日 0 时，全窗口"],
            ["10/20–10/31 全部 / 产品 / 页面", f"{g.fmt_int(oct_all)} / {g.fmt_int(oct_prod)} / {g.fmt_int(oct_page)}"],
            ["12/5–12/19 全部 / desk 轮询 / 其余", f"{g.fmt_int(dec_all)} / {g.fmt_int(desk_n)} / {g.fmt_int(rest_n)}"],
            ["12/5–12/19 页面 / API / 心跳 / 静态 / 扫描",
             f"{g.fmt_int(summary['kind']['page'])} / {g.fmt_int(summary['kind']['api'])} / "
             f"{g.fmt_int(summary['kind']['heartbeat'])} / {g.fmt_int(summary['kind']['static'])} / "
             f"{g.fmt_int(summary['kind']['probe'])}"],
            ["传输", f"10 月下旬 {oct_gb:.2f} GB；12 月 5–19 日 {dec_gb:.2f} GB"],
            ["全窗口登录（成功 / 失败）", f"{len(login)}（{login_ok} / {login_fail}）"],
            ["在册账号 / 窗口内重新登录", f"{len(users)} / {len(people)}"],
        ],
        col_widths=[6.2, 10.8],
    )
    g.para(doc, "", space_after=6)
    g.para(
        doc,
        "一次 HTTP 请求不是一个人，也不是一次会话。心跳、行情 live、跟踪基金池、路由预取、MCP 和量化台轮询都会把次数抬高。"
        "登录表只在重新输入密码时写一行。保持登录的人不会出现在登录次数里，nginx 日志本身也没有用户名。"
        "12 月 19 日只统计到 15:38，当天数字不能和完整日直接比。"
        "路径、状态码、地址只描述 12 月 5–19 日。按日登录次数 61 天都可以用。",
        size=10, color=g.MUTED, space_after=12,
    )

    g.heading(doc, "三、登录：两个月里谁在进站", 1)
    g.para(
        doc,
        "登录是这 61 天里唯一完整的使用记录。工作日重新登录明显多于周末。"
        f"成功登录按星期分布是：一 {int(((login.success) & (login.ts.dt.weekday == 0)).sum())}、"
        f"二 {int(((login.success) & (login.ts.dt.weekday == 1)).sum())}、"
        f"三 {int(((login.success) & (login.ts.dt.weekday == 2)).sum())}、"
        f"四 {int(((login.success) & (login.ts.dt.weekday == 3)).sum())}、"
        f"五 {int(((login.success) & (login.ts.dt.weekday == 4)).sum())}、"
        f"六 {int(((login.success) & (login.ts.dt.weekday == 5)).sum())}、"
        f"日 {int(((login.success) & (login.ts.dt.weekday == 6)).sum())}。"
        "周末成功登录几乎都是 cshen 和 chenpeifeng。",
    )
    g.para(
        doc,
        f"没有重新登录记录的日期是 10 月 31 日、11 月 1 日、11 月 14 日、11 月 28–29 日、"
        f"12 月 5 日、12 月 12 日，以及采集时还没结束的 12 月 19 日。"
        f"11 月 6 日登录事件 68 次，其中失败 53 次，几乎全是 fumingtao 当天反复输错密码，"
        f"同一天下午才成功。11 月 18 日又有 12 次 incomplete。"
        f"12 月 14–15 日成功登录升到 49 和 58 次，和量化台轮询开始的日子重合，"
        f"其中大量是 mom-live-desk 和本机脚本在重新登录，不全是有人坐在浏览器前。",
    )
    g.add_picture(doc, charts["logins"], 6.5)
    g.caption(doc, "图 1. 全窗口成功重新登录。11 月没有 HTTP 日志，登录次数仍完整。")

    g.add_table(
        doc,
        ["月份", "登录事件", "成功", "失败", "成功账号数", "有登录的天数"],
        [
            ["10 月 20–31 日", str(len(oct_login)), str(int(oct_login.success.sum())),
             str(int((~oct_login.success).sum())), str(len(oct_people)), str(oct_login.date.nunique())],
            ["11 月", str(len(nov_login)), str(int(nov_login.success.sum())),
             str(int((~nov_login.success).sum())), str(len(nov_people)), str(nov_login.date.nunique())],
            ["12 月 1–19 日", str(len(dec_login)), str(int(dec_login.success.sum())),
             str(int((~dec_login.success).sum())), str(len(dec_people)), str(dec_login.date.nunique())],
        ],
        col_widths=[3.4, 2.4, 2.2, 2.2, 2.8, 3.0],
    )
    g.para(doc, "", space_after=8)
    g.para(
        doc,
        f"11 月成功登录的账号是 {join_names(nov_people)}。"
        f"12 月截至 19 日是 {join_names(dec_people)}。"
        f"chy、hcx、shicuiling、sunzhou、zzh 在 11 月出现过，12 月到采集时没有再重新登录。"
        f"BEyondoubt 最后一次成功登录是 12 月 1 日。",
        space_after=12,
    )

    g.heading(doc, "四、HTTP：能看见的两截", 1)
    g.para(
        doc,
        f"10 月 20–31 日仍是上班节奏。21 日 {g.fmt_int(int(oct_daily.loc[oct_daily.date.eq('2026-10-21'), 'all'].iloc[0]))} 次、"
        f"29 日 {g.fmt_int(int(oct_daily.loc[oct_daily.date.eq('2026-10-29'), 'all'].iloc[0]))} 次，是这 12 天的高峰。"
        f"24 日周六掉到 {g.fmt_int(int(oct_daily.loc[oct_daily.date.eq('2026-10-24'), 'all'].iloc[0]))} 次，"
        f"25 日周日又回到 {g.fmt_int(int(oct_daily.loc[oct_daily.date.eq('2026-10-25'), 'all'].iloc[0]))} 次、"
        f"页面 {g.fmt_int(int(oct_daily.loc[oct_daily.date.eq('2026-10-25'), 'page'].iloc[0]))}，不是纯扫描。"
        f"31 日周六页面只剩 {g.fmt_int(int(oct_daily.loc[oct_daily.date.eq('2026-10-31'), 'page'].iloc[0]))}。",
    )
    g.para(
        doc,
        "11 月 1 日到 12 月 4 日没有 HTTP 日志。登录显示这 34 天里工作日几乎天天有人重新输入密码，"
        f"11 月 9 日有 9 个账号成功登录，是全窗口人数最多的一天。"
        "11 月中旬已知的 MCP 拉数、办公室 WorkBuddy 轮询，只能沿用当时留下的片段记录，不能在本报告里重算整月请求量。",
    )
    g.para(
        doc,
        f"12 月 5 日周六只有 {g.fmt_int(int(split.loc[split.date.eq('2026-12-05'), 'all'].iloc[0]))} 次、"
        f"页面 {g.fmt_int(int(split.loc[split.date.eq('2026-12-05'), 'page'].iloc[0]))}。"
        f"6 日周日页面回到 {g.fmt_int(int(split.loc[split.date.eq('2026-12-06'), 'page'].iloc[0]))}。"
        f"7 日起恢复上班。14 日开始出现 desk 轮询 {g.fmt_int(int(split.loc[split.date.eq('2026-12-14'), 'desk'].iloc[0]))} 次，"
        f"15 日全天请求跳到 {g.fmt_int(int(split.loc[split.date.eq('2026-12-15'), 'all'].iloc[0]))}，"
        f"其中轮询 {g.fmt_int(int(split.loc[split.date.eq('2026-12-15'), 'desk'].iloc[0]))}，"
        f"去掉轮询后 {g.fmt_int(int(split.loc[split.date.eq('2026-12-15'), 'rest'].iloc[0]))}，"
        f"和前后工作日同一量级。所以 15–18 日的高峰是机器在拉量化台，页面次数并没有一起翻倍。",
    )

    day_rows = []
    for _, row in full.iterrows():
        label = g.date_label(row["date"])
        if not row["covered"]:
            day_rows.append([label, "日志已轮转", "—", "—", "—", "—"])
            continue
        if row["date"] >= DEC_START:
            day_rows.append([
                label,
                g.fmt_int(row["all"]),
                g.fmt_int(row["desk"]),
                g.fmt_int(row["rest"]),
                g.fmt_int(row["page"]),
                g.fmt_int(row["unique_ips"]),
            ])
        else:
            day_rows.append([
                label,
                g.fmt_int(row["all"]),
                "0",
                g.fmt_int(row["all"]),
                g.fmt_int(row["page"]),
                g.fmt_int(row["unique_ips"]),
            ])
    g.add_table(
        doc,
        ["日期", "全部", "desk 轮询", "其余", "页面", "IP"],
        day_rows,
        col_widths=[2.6, 2.4, 2.6, 2.4, 2.2, 2.0],
    )
    g.para(doc, "", space_after=6)
    g.add_picture(doc, charts["daily"], 6.5)
    g.caption(doc, "图 2. 按日请求量。金色是 12 月 14 日起的量化台轮询。灰带是 11 月 1 日至 12 月 4 日，日志已不在。")

    g.para(
        doc,
        f"12 月 5–19 日页面请求最高的三个钟点是 {top_h_txt}。"
        f"9 时和 14–15 时是白天高峰，21 时还有一截晚间页面。"
        f"0–6 时页面很少。热力图里 12 月 7 日、8 日、14 日的白天最深；"
        f"12 日周六整行很浅，页面只有 {g.fmt_int(int(split.loc[split.date.eq('2026-12-12'), 'page'].iloc[0]))}。",
    )
    g.add_picture(doc, charts["hourly"], 6.4)
    g.caption(doc, "图 3. 12 月页面请求按钟点合计。红色为该小时位于前 15%。")
    g.add_picture(doc, charts["heatmap"], 6.4)
    g.caption(doc, "图 4. 12 月 5–19 日页面热力图。19 日只到下午，所以晚间是空的。")

    g.heading(doc, "五、12 月在被用来做什么", 1)
    g.para(
        doc,
        f"这一节只看 12 月 5–19 日。全部请求里最大的四条路径都是量化台："
        f"/api/desk/quant/bridge/poll {g.fmt_int(int(paths.loc[paths.path.eq('/api/desk/quant/bridge/poll'), 'hits'].sum()))}、"
        f"bridge/result {g.fmt_int(int(paths.loc[paths.path.eq('/api/desk/quant/bridge/result'), 'hits'].sum()))}、"
        f"api/health {g.fmt_int(int(paths.loc[paths.path.eq('/api/desk/quant/api/health'), 'hits'].sum()))}、"
        f"api/runs {g.fmt_int(int(paths.loc[paths.path.eq('/api/desk/quant/api/runs'), 'hits'].sum()))}。"
        f"其后才是跟踪基金池、投资笔记、心跳和 MOM MCP。",
    )
    g.para(
        doc,
        f"页面侧，账户页 {g.fmt_int(account_page)} 次，已经高于私募首页 {g.fmt_int(int(pages.loc[pages.path.eq('/ma/dashboard/private-funds'), 'hits'].iloc[0]))} 次。"
        f"10 月 20–31 日账户页是 4,681 次、私募首页 8,816 次，排序反过来了。"
        f"MOM 分析页 {g.fmt_int(int(pages.loc[pages.path.eq('/ma/dashboard/mom-analysis'), 'hits'].iloc[0]))} 次，"
        f"MOM 每日风控页 {g.fmt_int(int(pages.loc[pages.path.eq('/ma/dashboard/mom-analysis/risk-report'), 'hits'].sum()))} 次，"
        f"单账户每日风控页 {g.fmt_int(int(pages.loc[pages.path.eq('/ma/dashboard/mom-analysis/account-risk-report'), 'hits'].sum()))} 次。"
        f"MOM API 合计 {g.fmt_int(mom_api)} 次，单账户风控 API {g.fmt_int(account_api)} 次。"
        f"侧栏行情、AI、工具、日历仍挤在同一档，合计 {g.fmt_int(prefetch_hits)} 次，是进站预取。",
    )
    g.add_picture(doc, charts["pages"], 6.4)
    g.caption(doc, "图 5. 12 月 5–19 日页面路径。账户页排在私募前面。")
    g.add_table(
        doc,
        ["页面", "命中"],
        [[str(r.path), g.fmt_int(r.hits)] for r in pages.head(12).itertuples()],
        col_widths=[12.0, 4.0],
    )
    g.para(doc, "", space_after=8)
    g.para(
        doc,
        "MCP 按日。基金数据 MCP 每天多在一两百到四百次，不再是 10 月下旬那种上万次。"
        "MOM MCP 在 11 日和 14–15 日更高。",
        size=10, color=g.MUTED, space_after=4,
    )
    g.add_table(
        doc,
        ["日期", "基金 MCP", "MOM MCP", "desk poll"],
        [
            [g.date_label(str(r.date)), g.fmt_int(r.mcp_fund), g.fmt_int(r.mcp_mom), g.fmt_int(r.desk_poll)]
            for r in mcp.sort_values("date").itertuples()
        ],
        col_widths=[3.6, 3.4, 3.4, 3.6],
    )
    g.para(doc, "", space_after=8)
    g.para(
        doc,
        "首页快速访问留下的是每人最近打开过的页面，visitCount 是累计值，不是这两个月的增量。"
        "仍能看出工作面： "
        + "、".join(f"{title} {g.fmt_int(n)}" for title, n in recent_titles.items())
        + "。跟踪产品、私募基金、尽调表格和 MOM 分析仍是打开最多的标题。",
        space_after=12,
    )

    g.heading(doc, "六、谁在登录", 1)
    g.para(
        doc,
        "人名只来自登录表：谁重新输入了密码、从哪类网络、用什么终端。"
        "办公室出口是共享 NAT，不能把该地址上的每一次请求都算成某一个人。"
        "没有重新登录的账号，可能仍保持着会话，这份报告不把他们写成没用过。",
    )
    who_rows = []
    for name, r in by_who.iterrows():
        grp = login.loc[login["who"].eq(name)]
        devices = "、".join(sorted(set(grp["device"])))
        who_rows.append([
            name or "（空）", int(r.events), int(r.ok), int(r.days), devices,
            r["first"].strftime("%m-%d %H:%M"), r["last"].strftime("%m-%d %H:%M"),
        ])
    g.add_table(
        doc,
        ["账号", "登录", "成功", "天数", "终端", "首次", "末次"],
        who_rows,
        col_widths=[2.6, 1.5, 1.5, 1.5, 3.4, 2.6, 2.6],
    )
    g.para(doc, "", space_after=8)
    g.para(
        doc,
        "登录 UA 里有一批被归到「其他」：mom-live-desk/1、Python-urllib、okhttp、curl。"
        "这些是量化台客户端和脚本，不是未知浏览器。Edge 仍是人工登录的主力。",
    )
    if new_users:
        created = users.loc[users["name"].isin(new_users), ["name", "role", "created"]]
        g.para(
            doc,
            "窗口内新开：" + "；".join(
                f"{r['name']}（{r.role}，{r.created}）" for _, r in created.iterrows()
            ) + "。",
        )
    if inactive:
        g.para(
            doc,
            f"在册但这两个月没有重新登录记录的账号：{join_names(inactive)}。"
            "其中有人可能一直保持着会话。",
        )
    if fail_only:
        g.para(
            doc,
            f"只出现在失败记录、且不算使用账号的是 {join_names([n or '空用户名' for n in fail_only])}。",
        )
    if login_fail:
        reasons = (
            login.loc[~login["success"]]
            .groupby(["who", "fail_reason"]).size()
            .reset_index(name="n")
            .sort_values("n", ascending=False)
        )
        g.para(doc, "失败登录：", size=11, bold=True, color=g.NAVY, space_after=4)
        g.add_table(
            doc,
            ["账号", "原因", "次数"],
            [[r.who or "（空）", r.fail_reason or "—", int(r.n)] for r in reasons.itertuples()],
            col_widths=[4.0, 8.0, 3.0],
        )
        g.para(doc, "", space_after=8)

    g.heading(doc, "七、地址和登录表", 1)
    g.para(
        doc,
        "下表是 12 月 5–19 日请求量靠前的地址，右侧是全窗口登录表里出现过的姓名。"
        "对得上只说明有人用这个地址重新输入过密码。"
        "10–11 月办公室出口 116.237.193.158 在 12 月登录表和 HTTP 里都不再出现；"
        "12 月办公室侧改成了 116.237.121.9，成功登录的是 chenpeifeng、cshen、sunjie。",
    )
    ip_note = {
        "47.102.251.152": "量化台桥，Python-urllib，无页面",
        "117.186.1.171": "cshen；同时跑 mom-live-desk",
        "116.237.121.9": "12 月办公室多人：chenpeifeng、cshen、sunjie",
        "124.79.105.65": "登录表里只有 benc 从这里成功过",
        "218.82.7.79": "jiang",
        "61.170.144.214": "chenpeifeng 的常用地址",
        "180.165.14.18": "登录表未直接对上",
        "117.143.18.172": "登录表未直接对上",
    }
    ip_rows = []
    for _, row in ips.head(12).iterrows():
        ip = str(row["ip"])
        success_owners = sorted(set(login.loc[login["ip"].astype(str).eq(ip) & login["success"], "who"]))
        who = ip_note.get(ip)
        if not who:
            if success_owners:
                who = join_names(success_owners)
            else:
                who = "登录表没有这个地址"
        ip_rows.append([
            ip, g.fmt_int(row["hits"]), g.fmt_int(row["page"]), g.fmt_int(row["api"]), who,
        ])
    g.add_table(
        doc,
        ["IP", "请求", "页面", "API", "说明"],
        ip_rows,
        col_widths=[3.4, 2.0, 1.8, 2.0, 7.8],
    )
    g.para(doc, "", space_after=6)
    g.add_picture(doc, charts["ips"], 6.3)
    g.caption(doc, "图 6. 12 月请求量靠前的地址。前两名几乎全是量化台轮询。")
    g.para(
        doc,
        "47.102.251.152 的 541,145 次请求页面为 0，路径只有 bridge/poll 和 bridge/result，"
        "User-Agent 是 Python-urllib/3.12，这是桥接进程，不是上班用户。"
        "117.186.1.171 有 221,854 次，其中大部分是 health 和 runs，登录表对应 cshen。"
        "116.237.121.9 页面 38,519 次，是 12 月真正在翻页面的最大出口。"
        f"扫描类请求该段 {g.fmt_int(summary['kind']['probe'])} 次。"
        "方法里出现 PRI、CONNECT 和一批随机动词，是探测。",
        space_after=12,
    )

    g.heading(doc, "八、可用性", 1)
    g.para(
        doc,
        f"12 月 5–19 日 2xx 共 {g.fmt_int(n_2xx)}，占 {g.fmt_pct(n_2xx, dec_all)}。"
        f"304 缓存 {g.fmt_int(n_304)} 次。"
        f"404 共 {g.fmt_int(n_404)}，其中 /_vercel/insights/script.js {g.fmt_int(vercel_404)} 次，"
        f"其余还有扫描打到 .env、phpinfo 一类路径。"
        f"499（客户端断开）{g.fmt_int(n_499)}，500 {g.fmt_int(n_500)}，502 {g.fmt_int(n_502)}。",
    )
    g.para(
        doc,
        f"502 不是均匀的。最多的三天是 {err502_txt}，合计 {g.fmt_int(s502_top3)} 次，"
        f"占该段 502 的 {g.fmt_pct(s502_top3, n_502)}。"
        f"路径上，实时行情 K 线 {g.fmt_int(int(err502_paths.loc[err502_paths.path.eq('/ma/api/realtime-quotes/kline'), 'hits'].sum()))} 次、"
        f"中金所 {g.fmt_int(int(err502_paths.loc[err502_paths.path.eq('/ma/api/realtime-quotes/cffex'), 'hits'].sum()))} 次、"
        f"隐波合约 {g.fmt_int(int(err502_paths.loc[err502_paths.path.eq('/ma/api/realtime-quotes/iv-contracts'), 'hits'].sum()))} 次。"
        f"地址上 124.79.105.65 和办公室 116.237.121.9 拿到的 502 最多，符合这两处在刷行情页。"
        f"12 月 11 日之后 502 回到个位数到一百多次，行情上游在 8–10 日不稳，其后恢复。",
    )
    g.add_picture(doc, charts["status"], 6.3)
    g.caption(doc, "图 7. 12 月 5–19 日 HTTP 状态码。绿色为 2xx，金色为 4xx，红色为 5xx。")
    g.add_table(
        doc,
        ["日期", "502"],
        [[g.date_label(str(r.date)), g.fmt_int(r.hits)] for r in err502_day.sort_values("date").itertuples()],
        col_widths=[6.0, 4.0],
    )
    g.para(doc, "", space_after=12)

    g.heading(doc, "九、结论", 1)
    g.para(
        doc,
        f"1）近两个月能完整回答的是登录：{len(people)} 个账号成功进来过，"
        f"cshen 占成功次数的 {g.fmt_pct(cshen_ok, login_ok)}，sunjie、jiang、chenpeifeng 是其余稳定出现的人。"
        f"11 月人数最多，12 月见到 {len(dec_people)} 人。",
        space_after=3,
    )
    g.para(
        doc,
        "2）HTTP 只能看见 10 月下旬和 12 月 5 日之后。中间 34 天登录没有停，请求量不能补。"
        "nginx 仍只留约 14 天，下一次若要做整月报告，需要把 access.log 留到至少 40 天，或在轮转前拷走。",
        space_after=3,
    )
    g.para(
        doc,
        f"3）12 月 14 日起量化台把全部请求抬到每天十几万。去掉 desk 轮询后，工作日其余请求日均约 "
        f"{g.fmt_int(dec_work['rest'].mean())} 次，和 10 月下旬工作日日均 {g.fmt_int(oct_work['all'].mean())} 次相比，"
        f"看板本身没有按全部请求那个倍数增长。看忙闲应看页面，12 月工作日页面仍在每天六千到一万二。",
        space_after=3,
    )
    g.para(
        doc,
        "4）工作面有变化：账户页超过私募首页，单账户风控和 MOM 风控页都有稳定打开。"
        "预取、心跳、跟踪基金池仍会放大次数。基金数据 MCP 已从 10 月的高峰回落。",
        space_after=3,
    )
    g.para(
        doc,
        f"5）可用性上，12 月 8–10 日实时行情接口 502 集中爆发，9 日一天 {g.fmt_int(int(err502_day.loc[err502_day.date.astype(str).eq('2026-12-09'), 'hits'].iloc[0]))} 次。"
        f"11 日之后恢复。2xx 仍占 {g.fmt_pct(n_2xx, dec_all)}。登录失败 {login_fail} 次，大半是 11 月 6 日新账号首次输错密码。",
        space_after=3,
    )
    g.para(
        doc,
        "6）12 月办公室出口从 116.237.193.158 换成 116.237.121.9。独立 IP 仍然不能当用户数。",
        space_after=10,
    )
    g.para(
        doc,
        "密级：内部。日志含客户端 IP 与浏览器信息，请勿转发到团队以外。",
        size=8, color=g.MUTED,
    )

    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "网站流量分析报告_20261020-20261219.docx"
    doc.save(str(path))
    return path


def main() -> None:
    d = load()
    charts = make_charts(d)
    path = build_doc(d, charts)
    print(f"Wrote {path}")


if __name__ == "__main__":
    main()
