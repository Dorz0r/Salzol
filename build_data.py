# -*- coding: utf-8 -*-
"""
Builds the data files for the price-comparison PWA.

For every configured chain it downloads the stores list, keeps the branches in the
configured region, geocodes them (cached), and downloads the latest PriceFull +
PromoFull of each branch (Israeli Price Transparency Law feeds).

Output (default ./site/data):
  stores.json           all branches: chain, id, name, city, address, lat, lon, file
  catalog.json          product key -> [name, brand, size, weighted]
  s/<CHAIN>_<id>.json   {"p": {key: price}, "m": {key: [unit_price, min_qty, text, is_club]}}
  meta.json             update time + per-chain status

Usage: python build_data.py [--out site/data] [--prev https://.../data]  (prev = reuse last data for failed branches)
"""
import argparse
import asyncio
import datetime as dt
import glob
import json
import os
import re
import shutil
import sys
import time
import traceback
import urllib.parse
import urllib.request

from lxml import etree

HERE = os.path.dirname(os.path.abspath(__file__))
try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass


def log(msg):
    print(f"[{dt.datetime.now():%H:%M:%S}] {msg}", flush=True)


# ------------------------------------------------------------------ download
async def download(chain_key, folder, file_types, store_id=None, timeout=600):
    from il_supermarket_scarper.scrappers_factory import ScraperFactory
    from il_supermarket_scarper.utils.file_output import DiskFileOutput

    shutil.rmtree(folder, ignore_errors=True)
    os.makedirs(folder, exist_ok=True)
    cls = ScraperFactory.get(getattr(ScraperFactory, chain_key))
    scraper = cls(file_output=DiskFileOutput(storage_path=folder))
    kwargs = dict(files_types=file_types)
    if store_id:
        kwargs["store_id"] = int(store_id)

    async def go():
        async for _ in scraper.scrape(**kwargs):
            pass

    await asyncio.wait_for(go(), timeout)
    return [p for p in glob.glob(os.path.join(folder, "**", "*"), recursive=True)
            if os.path.isfile(p) and not p.endswith((".gz", ".json", ".lock", ".zip"))]


def latest(files, kind):
    c = [f for f in files if os.path.basename(f).lower().startswith(kind)]
    if not c and kind == "stores":
        c = [f for f in files if "store" in os.path.basename(f).lower()]
    return sorted(c, key=os.path.basename)[-1] if c else None


# ------------------------------------------------------------------ xml
def local(tag):
    return tag.rsplit("}", 1)[-1].lower() if isinstance(tag, str) else ""


def open_xml(path):
    with open(path, "rb") as f:
        raw = f.read()
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff"):
        raw = raw.decode("utf-16").encode("utf-8")
        raw = re.sub(rb'encoding="[^"]+"', b'encoding="utf-8"', raw, count=1)
    raw = raw.lstrip(b"\xef\xbb\xbf").lstrip()
    return etree.fromstring(raw, etree.XMLParser(recover=True, huge_tree=True))


def flat(el):
    d = {}
    for ch in el:
        t = local(ch.tag)
        if t and len(ch) == 0 and t not in d:
            d[t] = (ch.text or "").strip()
    return d


def records_with(root, child):
    return [el for el in root.iter() if any(local(c.tag) == child for c in el)]


def fnum(s):
    try:
        return float(str(s).replace(",", "."))
    except Exception:
        return None


def clean(s):
    return re.sub(r"\s+", " ", s or "").strip()


def parse_stores(path):
    out = []
    for el in records_with(open_xml(path), "storeid"):
        d = flat(el)
        out.append({"id": d.get("storeid", "").lstrip("0") or "0",
                    "name": clean(d.get("storename")), "city": clean(d.get("city")),
                    "address": clean(d.get("address")), "sub": clean(d.get("subchainname"))})
    return out


def item_key(code, name):
    return code if (code.isdigit() and len(code) >= 8) else "n:" + re.sub(r"[^\w֐-׿]+", " ", name).strip()


def parse_prices(path):
    items = {}
    for el in records_with(open_xml(path), "itemcode"):
        d = flat(el)
        code = d.get("itemcode", "").strip().lstrip("0")
        price = fnum(d.get("itemprice"))
        name = clean(d.get("itemname") or d.get("itemnm"))
        if not code or not name or not price or price <= 0:
            continue
        qty, unit = clean(d.get("quantity")), clean(d.get("unitqty") or d.get("unitofmeasure"))
        try:
            q = float(qty)
            qty = ("%g" % q) if q else ""
        except Exception:
            pass
        items[code] = {"key": item_key(code, name), "name": name,
                       "brand": clean(d.get("manufacturername") or d.get("manufacturename")),
                       "size": clean(f"{qty} {unit}") if qty else "",
                       "w": 1 if d.get("bisweighted", "0").strip() == "1" else 0,
                       "price": round(price, 2)}
    return items


def parse_date(s):
    s = (s or "").strip()[:10]
    for fmt in ("%Y-%m-%d", "%Y/%m/%d", "%d/%m/%Y"):
        try:
            return dt.datetime.strptime(s, fmt).date()
        except Exception:
            pass
    return None


def parse_promos(path, prices):
    """best active promo per item code: (unit_price, min_qty, text, is_club)"""
    today = dt.date.today()
    best = {}
    for el in open_xml(path).iter():
        if local(el.tag) != "promotion":
            continue
        d = flat(el)
        start = parse_date(d.get("promotionstartdate") or d.get("promotionstartdatetime"))
        end = parse_date(d.get("promotionenddate") or d.get("promotionenddatetime"))
        if (start and start > today) or (end and end < today):
            continue
        if (d.get("additionaliscoupon") or d.get("additioniscoupon") or "0").strip() == "1":
            continue
        clubs = {re.split(r"\s|-", (c.text or "").strip() or "0")[0] for c in el.iter() if local(c.tag) == "clubid"}
        is_club = 1 if clubs and "0" not in clubs else 0
        text = clean(d.get("promotiondescription"))
        # skip coupons, junk and promos that need a minimum basket ("מעל 200")
        if "קופון" in text or "|" in text or re.search(r"מעל\s*\d", text):
            continue
        mpa = max([fnum(c.text) or 0 for c in el.iter() if local(c.tag) == "minpurchaseamount"] or [0])
        if mpa > 0:
            continue
        # item-level fields (newer format: PromotionItem/{ItemCode,MinQty,DiscountedPrice,DiscountRate})
        for rec in el.iter():
            if not any(local(c.tag) == "itemcode" for c in rec):
                continue
            r = flat(rec)
            code = r.get("itemcode", "").strip().lstrip("0")
            it = prices.get(code)
            if not it:
                continue
            p = it["price"]
            disc = fnum(r.get("discountedprice") or d.get("discountedprice"))
            rate = fnum(r.get("discountrate") or d.get("discountrate"))
            mq = fnum(r.get("minqty") or d.get("minqty")) or 1
            mq = max(1, int(round(mq))) if mq >= 1 else 1
            unit = None
            if disc and disc > 0:
                unit = (disc / mq if disc >= p else disc) if mq > 1 else disc
            elif rate and 0 < rate < 100:
                unit = p * (1 - rate / 100)
            if unit is None or not (0.15 * p <= unit < p - 0.005):
                continue
            cur = best.get(code)
            if cur is None or (unit, is_club) < (cur[0], cur[3]):
                best[code] = (round(unit, 2), mq, text, is_club)
    return best


# ------------------------------------------------------------------ geocoding
def geocode(q, cache):
    if q in cache:
        return cache[q]
    url = "https://nominatim.openstreetmap.org/search?" + urllib.parse.urlencode(
        {"q": q, "format": "json", "limit": 1, "countrycodes": "il"})
    res = None
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "price-compare-pwa/1.0"})
        with urllib.request.urlopen(req, timeout=20) as r:
            js = json.load(r)
        if js:
            res = [round(float(js[0]["lat"]), 5), round(float(js[0]["lon"]), 5)]
    except Exception as e:
        log(f"geocode failed {q}: {e}")
        return None  # don't cache network errors
    time.sleep(1.1)  # nominatim usage policy
    cache[q] = res
    return res


def store_coords(s, city_name, cache):
    addr = s["address"] if s["address"].lower() not in ("unknown", "", "0") else ""
    addr = re.sub(r"\b(סניף|קניון|מרכז מסחרי)\b", " ", addr).strip()
    name = re.sub(r"(תל אביב|ת\"א|רמת גן|גבעתיים|חולון|בת ים|בני ברק)", " ", s["name"]).strip(" -")
    for q in (f"{addr}, {city_name}" if addr else "", f"{name}, {city_name}" if name else ""):
        if q and len(q) > len(city_name) + 3:
            c = geocode(q, cache)
            if c:
                return c
    return None


# ------------------------------------------------------------------ main
def in_region(store, region):
    """region: {city name or CBS code: display name}"""
    # match on the city field; fall back to address/name only when the chain leaves city empty
    city = store["city"].strip()
    if city.isdigit() and city not in region:
        city = ""
    txt = city if city else f"{store['address']} | {store['name']}"
    for key, disp in region.items():
        if city == key or (not key.isdigit() and re.search(r"(?<![\u05D0-\u05EA])" + re.escape(key) + r"(?![\u05D0-\u05EA])", txt)):
            return disp
    return None


def fetch_prev(prev, rel):
    try:
        with urllib.request.urlopen(prev.rstrip("/") + "/" + rel, timeout=30) as r:
            return json.load(r)
    except Exception:
        return None


async def do_chain(key, ch, cfg, work, out, cache, prev):
    name = ch["name"]
    status = {"chain": key, "name": name, "ok": 0, "failed": 0, "stores": 0}
    results = []
    try:
        sf = await download(key, os.path.join(work, key, "stores"), ["STORE_FILE"])
        spath = latest(sf, "stores")
        stores = parse_stores(spath) if spath else []
    except Exception as e:
        log(f"{name}: stores list FAILED {e}")
        status["error"] = f"stores: {e}"
        return status, results
    region = cfg["region"]
    mine = []
    for s in stores:
        city = in_region(s, region)
        if city:
            s["city_name"] = city
            mine.append(s)
    if ch.get("subchain_filter"):
        mine = [s for s in mine if re.search(ch["subchain_filter"], s["sub"] + " " + s["name"])]
    if ch.get("subchain_exclude"):
        mine = [s for s in mine if not re.search(ch["subchain_exclude"], s["sub"] + " " + s["name"])]
    mine = mine[: cfg.get("max_stores_per_chain", 40)]
    status["stores"] = len(mine)
    log(f"{name}: {len(stores)} branches total, {len(mine)} in region")
    for s in mine:
        fname = f"{key}_{s['id']}.json"
        rec = {"chain": key, "chainName": name, "id": s["id"], "name": s["name"],
               "city": s["city_name"], "address": s["address"], "file": fname}
        ov = cfg.get("store_overrides", {}).get(f"{key}_{s['id']}", {})
        if ov.get("address"):
            s["address"] = ov["address"]; rec["address"] = ov["address"]
        rec["ll"] = ov.get("ll") or store_coords(s, s["city_name"], cache)
        try:
            files = await download(key, os.path.join(work, key, "p", s["id"]),
                                   ["PRICE_FULL_FILE", "PROMO_FULL_FILE"], s["id"], timeout=420)
            pf, mf = latest(files, "pricefull"), latest(files, "promofull")
            if not pf:
                raise RuntimeError("no PriceFull file")
            prices = parse_prices(pf)
            if len(prices) < cfg.get("min_items_per_store", 2000):
                # pharmacies / kiosks inside the chain (e.g. Shufersal BE) are not supermarkets
                log(f"{name} #{s['id']} skipped: only {len(prices)} items")
                continue
            promos = parse_promos(mf, prices) if mf else {}
            payload = {"p": {}, "m": {}}
            for code, it in prices.items():
                k = it["key"]
                if k not in payload["p"] or it["price"] < payload["p"][k]:
                    payload["p"][k] = it["price"]
                    if code in promos:
                        payload["m"][k] = list(promos[code])
            with open(os.path.join(out, "s", fname), "w", encoding="utf-8") as f:
                json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
            rec.update(items=len(payload["p"]), promos=len(payload["m"]), src=os.path.basename(pf))
            results.append((rec, prices))
            status["ok"] += 1
            log(f"{name} #{s['id']} {s['name']}: {len(prices)} items, {len(promos)} promos")
        except Exception as e:
            status["failed"] += 1
            log(f"{name} #{s['id']} FAILED: {e}")
            old = fetch_prev(prev, "s/" + fname) if prev else None
            if old:
                with open(os.path.join(out, "s", fname), "w", encoding="utf-8") as f:
                    json.dump(old, f, ensure_ascii=False, separators=(",", ":"))
                rec.update(items=len(old["p"]), promos=len(old["m"]), stale=1)
                results.append((rec, None))
        finally:
            shutil.rmtree(os.path.join(work, key, "p", s["id"]), ignore_errors=True)
    return status, results


def merge_extra(extra, out, stores, catalog, statuses):
    """merge branches downloaded on the home PC (chains that block servers abroad)"""
    try:
        meta = json.load(open(os.path.join(extra, "meta.json"), encoding="utf-8"))
        age = dt.datetime.now(dt.timezone.utc) - dt.datetime.fromisoformat(meta["updated"])
        if age > dt.timedelta(hours=60):
            log(f"extra data is {age} old - ignored")
            return
        ex_st = json.load(open(os.path.join(extra, "stores.json"), encoding="utf-8"))
        ex_cat = json.load(open(os.path.join(extra, "catalog.json"), encoding="utf-8"))
    except Exception as e:
        log(f"no extra data: {e}")
        return
    have = {s["file"] for s in stores}
    n = 0
    for rec in ex_st:
        src = os.path.join(extra, "s", rec["file"])
        if rec["file"] in have or not os.path.exists(src):
            continue
        shutil.copy(src, os.path.join(out, "s", rec["file"]))
        stores.append(rec)
        n += 1
    for k, v in ex_cat.items():
        c = catalog.get(k)
        if c is None:
            catalog[k] = v
        else:
            c[4] += v[4]
    for st in meta.get("chains", []):
        st["via"] = "pc"
        statuses.append(st)
    log(f"merged {n} branches from home PC data ({meta['updated']})")


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(HERE, "site", "data"))
    ap.add_argument("--config", default=os.path.join(HERE, "config.json"))
    ap.add_argument("--prev", default=None)
    ap.add_argument("--only", default=None, help="comma separated chain keys")
    ap.add_argument("--force", action="store_true", help="run --only chains even if disabled in config (used on the home PC)")
    ap.add_argument("--extra", default=None, help="folder with data built elsewhere (home PC) to merge in")
    a = ap.parse_args()
    with open(a.config, encoding="utf-8") as f:
        cfg = json.load(f)
    out, work = a.out, os.path.join(HERE, "work")
    os.makedirs(os.path.join(out, "s"), exist_ok=True)
    cache_path = os.path.join(HERE, "geocache.json")
    cache = json.load(open(cache_path, encoding="utf-8")) if os.path.exists(cache_path) else {}

    chains = {k: v for k, v in cfg["chains"].items() if (v.get("enabled", True) or a.force)
              and (not a.only or k in a.only.split(","))}
    sem = asyncio.Semaphore(4)

    async def guarded(k, v):
        async with sem:
            try:
                return await do_chain(k, v, cfg, work, out, cache, a.prev)
            except Exception as e:
                log(f"{v['name']}: CRASHED {e}\n{traceback.format_exc()}")
                return {"chain": k, "name": v["name"], "error": str(e)}, []

    done = await asyncio.gather(*(guarded(k, v) for k, v in chains.items()))
    with open(cache_path, "w", encoding="utf-8") as f:
        json.dump(cache, f, ensure_ascii=False, indent=0)

    stores, catalog, statuses = [], {}, []
    prev_cat = None
    for status, results in done:
        statuses.append(status)
        for rec, prices in results:
            stores.append(rec)
            if prices is None:
                continue
            for it in prices.values():
                c = catalog.get(it["key"])
                if c is None:
                    catalog[it["key"]] = [it["name"], it["brand"], it["size"], it["w"], 1]
                else:
                    c[4] += 1
                    if not c[1] and it["brand"]:
                        c[1] = it["brand"]
    if any(r.get("stale") for r in stores) and a.prev:
        prev_cat = fetch_prev(a.prev, "catalog.json")
        if prev_cat:
            for k, v in prev_cat.items():
                catalog.setdefault(k, v)
    if a.extra:
        merge_extra(a.extra, out, stores, catalog, statuses)
    if not stores:
        log("nothing downloaded")
        sys.exit(1)
    with open(os.path.join(out, "catalog.json"), "w", encoding="utf-8") as f:
        json.dump(catalog, f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(out, "stores.json"), "w", encoding="utf-8") as f:
        json.dump(stores, f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(out, "meta.json"), "w", encoding="utf-8") as f:
        json.dump({"updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="minutes"),
                   "chains": statuses}, f, ensure_ascii=False, indent=1)
    log(f"done: {len(stores)} branches, {len(catalog)} products")


if __name__ == "__main__":
    asyncio.run(main())
