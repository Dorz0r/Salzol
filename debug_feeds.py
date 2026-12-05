"""Prints raw samples from feeds to debug parsing (run in Actions)."""
import asyncio, os, glob
from lxml import etree
import build_data as b

def show(path, tag, n=2, maxlen=1500):
    root = b.open_xml(path)
    c = 0
    for el in root.iter():
        if b.local(el.tag) == tag:
            print(etree.tostring(el, encoding="unicode")[:maxlen]); c += 1
            if c >= n: break
    print("count", tag, sum(1 for el in root.iter() if b.local(el.tag) == tag))

async def main():
    f = await b.download("YOHANANOF", "dbg/y", ["STORE_FILE"])
    p = b.latest(f, "stores"); print("YOH stores file", p)
    for s in b.parse_stores(p)[:60]: print(s)
    f = await b.download("SHUFERSAL", "dbg/s", ["PROMO_FULL_FILE"], 287)
    p = b.latest(f, "promofull"); print("SHU promo", p); show(p, "promotion", 3)
    f = await b.download("RAMI_LEVY", "dbg/r", ["PROMO_FULL_FILE"], 16)
    p = b.latest(f, "promofull"); print("RL promo", p); show(p, "promotion", 3)
    f2 = await b.download("RAMI_LEVY", "dbg/r2", ["PRICE_FULL_FILE"], 16)
    pr = b.parse_prices(b.latest(f2, "pricefull"))
    print("RL promos parsed", len(b.parse_promos(p, pr)))

asyncio.run(main())
