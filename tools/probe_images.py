"""One-off probe: which product-image sources cover our catalog? Writes probe_result.txt."""
import json, random, re, urllib.request, concurrent.futures as cf, collections
UA = {"User-Agent": "Mozilla/5.0 (salzol price app; personal use)"}
def get(url, n=200000):
    try:
        r = urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=15)
        return r.status, r.headers.get("Content-Type", ""), r.read(n)
    except urllib.error.HTTPError as e: return e.code, "", b""
    except Exception as e: return 0, type(e).__name__, b""
cat = json.load(urllib.request.urlopen("https://dorz0r.github.io/Salzol/data/catalog.json", timeout=60))
bcs = [k for k in cat if re.fullmatch(r"\d{8,}", k)]
random.seed(1)
sample = random.sample(bcs, 120)
def rami(b): s, t, d = get(f"https://img.rami-levy.co.il/product/{b}/small.jpg", 64); return s == 200 and "image" in t
def off(b):
    s, t, d = get(f"https://world.openfoodfacts.org/api/v2/product/{b}.json?fields=image_front_small_url")
    try: return bool(json.loads(d).get("product", {}).get("image_front_small_url"))
    except Exception: return False
def shuf(b):
    s, t, d = get(f"https://www.shufersal.co.il/online/he/p/P_{b}")
    m = re.search(rb"https://res\.cloudinary\.com/shufersal/[^\"' ]+?\.(?:png|jpg)", d)
    return (m.group(0).decode() if m else False) if s == 200 else f"http{s}"
def shufj(b):
    s, t, d = get(f"https://www.shufersal.co.il/online/he/search/results?q={b}&limit=1")
    m = re.search(rb"https://res\.cloudinary\.com/shufersal/[^\"' ]+?\.(?:png|jpg)", d)
    return m.group(0).decode() if m else f"http{s} {t[:20]} {d[:80]!r}"
def offraw(b):
    s, t, d = get(f"https://world.openfoodfacts.org/api/v2/product/{b}.json?fields=image_front_small_url")
    return f"http{s} {d[:120]!r}"
def pricez(b): s, t, d = get(f"https://m.pricez.co.il/ProductPictures/200x/{b}.jpg", 64); return s == 200 and "image" in t
def pricez2(b): s, t, d = get(f"https://m.pricez.co.il/ProductPictures/{b}.jpg", 64); return s == 200 and "image" in t
def yoch(b): s, t, d = get(f"https://yochananof.co.il/catalogsearch/result/?q={b}"); m = re.search(rb"https://[^\"' ]+/media/catalog/product/[^\"' ]+?\.(?:png|jpg|webp)", d); return (m.group(0).decode() if m else f"http{s}")
SRC = dict(pricez=pricez, shufj=shufj, offraw=offraw)
res = collections.defaultdict(dict); ex = {}
with cf.ThreadPoolExecutor(24) as pool:
    futs = {pool.submit(f, b): (n, b) for b in sample for n, f in SRC.items()}
    for fu in cf.as_completed(futs):
        n, b = futs[fu]; v = fu.result(); res[b][n] = v
        if isinstance(v, str) and v.startswith("http") and not v.startswith("http4") and not v.startswith("http0"): ex.setdefault(n, v)
out = [f"catalog {len(cat)} barcodes {len(bcs)} sample {len(sample)}"]
for n in SRC:
    ok = sum(1 for b in sample if res[b][n] is True or (isinstance(res[b][n], str) and res[b][n].startswith("https")))
    vals = collections.Counter(str(res[b][n])[:12] for b in sample)
    out.append(f"{n}: {ok}/{len(sample)}  {vals.most_common(4)}  ex={ex.get(n)}")
anyok = sum(1 for b in sample if any(v is True or (isinstance(v, str) and v.startswith("https")) for v in res[b].values()))
out.append(f"any: {anyok}/{len(sample)}")
out += [f"{b} {cat[b][0]} {res[b]}" for b in sample[:40]]
open("probe_result.txt", "w").write("\n".join(out)); print("\n".join(out[:10]))
