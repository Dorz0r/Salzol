"use strict";
const DEFAULT_HOME_CHAIN = "YOHANANOF";
const KEY = "salzol.v1";
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const money = n => `<span dir="ltr">₪${n.toFixed(2)}</span>`;
const moneyT = n => "₪" + n.toFixed(2);
const S = Object.assign({ list: [], home: null, radius: 3, homeStore: null, off: [], club: false, recent: [] },
  JSON.parse(localStorage.getItem(KEY) || "{}"));
const save = () => localStorage.setItem(KEY, JSON.stringify(S));
const toast = t => { const el = $("toast"); el.textContent = t; el.classList.add("on"); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove("on"), 1600); };

let META = null, STORES = [], CAT = null, CATARR = [], PRICES = {}; // PRICES[file] = {p, m}
let selected = [];   // branches in comparison: [{store, dist}]
let homeBranch = null;

// ---------------------------------------------------------------- data
// meta.json is always fetched fresh; every other data file carries the data version (?u=),
// so the service worker can serve it straight from the phone's cache until the next price update
let DV = "";
async function getJSON(url, fresh) { const r = await fetch(url, fresh ? { cache: "no-cache" } : undefined); if (!r.ok) throw new Error(url + " " + r.status); return r.json(); }
const dURL = f => `data/${f}?u=${encodeURIComponent(DV)}`;
async function loadBase() {
  try { META = await getJSON("data/meta.json", true); localStorage.setItem("salzol.meta", JSON.stringify(META)); }
  catch (e) { META = JSON.parse(localStorage.getItem("salzol.meta") || "null"); if (!META) throw e; }   // offline: last known version
  DV = META.updated || "";
  STORES = await getJSON(dURL("stores.json"));
}
async function loadCatalog() {
  if (CAT) return;
  CAT = await getJSON(dURL("catalog.json"));
  CATARR = Object.entries(CAT).map(([k, v]) => ({ k, n: v[0], b: cleanBrand(v[1]), sz: v[2], w: v[3], c: v[4], s: (v[0] + " " + v[1]).toLowerCase() }));
  CATARR.sort((a, b) => b.c - a.c);
}
async function loadPrices(files) {
  await Promise.all(files.filter(f => !PRICES[f]).map(async f => { try { PRICES[f] = await getJSON(dURL("s/" + f)); } catch (e) { PRICES[f] = { p: {}, m: {}, err: 1 }; } }));
}

// ---------------------------------------------------------------- geo
function dist(a, b) {
  const R = 6371, r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function pickBranches() {
  selected = []; homeBranch = null;
  if (!S.home) return;
  const me = [S.home.lat, S.home.lon];
  const withD = STORES.filter(s => s.ll).map(s => ({ store: s, dist: dist(me, s.ll) })).sort((a, b) => a.dist - b.dist);
  // home store: saved choice, else nearest branch of the default chain
  homeBranch = withD.find(x => x.store.file === S.homeStore) || withD.find(x => x.store.chain === DEFAULT_HOME_CHAIN) || null;
  if (homeBranch && !S.homeStore) { S.homeStore = homeBranch.store.file; save(); }
  // up to 3 nearest branches per chain inside the radius; the cheapest of them is picked per list
  const per = {};
  if (homeBranch) selected.push(homeBranch);
  for (const x of withD) {
    if (x.dist > S.radius || S.off.includes(x.store.chain) || x === homeBranch) continue;
    per[x.store.chain] = (per[x.store.chain] || 0) + 1;
    if (per[x.store.chain] <= 3) selected.push(x);
  }
  return withD;
}

// ---------------------------------------------------------------- pricing
function linePrice(file, k, q) {
  const d = PRICES[file]; if (!d) return null;
  const p = d.p[k]; if (p == null) return null;
  const m = d.m[k];
  if (m && (!m[3] || S.club) && q >= m[1]) {
    const units = Math.floor(q / m[1]) * m[1];
    return { total: units * m[0] + (q - units) * p, base: q * p, promo: m };
  }
  return { total: q * p, base: q * p, promo: null, hint: m && (!m[3] || S.club) ? m : null };
}
// ---- similar-product substitutes for items a branch doesn't carry
const toks = s => String(s || "").toLowerCase().replace(/[^\u05D0-\u05EAa-z0-9%]+/g, " ").trim().split(" ").filter(w => w.length > 1);
const IDX = {}, SUBS = {};
function branchIndex(file) {
  if (IDX[file]) return IDX[file];
  if (!CAT || !PRICES[file]) return {};
  const ix = {};
  for (const k of Object.keys((PRICES[file] || { p: {} }).p)) {
    const c = CAT && CAT[k]; if (!c) continue;
    const t = toks(c[0]); if (!t.length) continue;
    (ix[t[0]] = ix[t[0]] || []).push(k);
  }
  return (IDX[file] = ix);
}
function findSub(file, k) {
  if (!CAT || !PRICES[file]) return null;
  const id = file + "|" + k; if (id in SUBS) return SUBS[id];
  let best = null;
  const c = CAT && CAT[k];
  if (c) {
    const t = toks(c[0]), set = new Set(t);
    for (const k2 of branchIndex(file)[t[0]] || []) {
      const c2 = CAT[k2];
      if (c2[3] !== c[3] || (c[2] && c2[2] && c2[2] !== c[2])) continue;   // same sold-by-weight flag and size
      const t2 = toks(c2[0]), inter = t2.filter(w => set.has(w)).length;
      const sim = inter / new Set([...t, ...t2]).size;
      if (sim < 0.34) continue;
      const pr = PRICES[file].p[k2];
      if (!best || sim > best.sim + 0.05 || (Math.abs(sim - best.sim) <= 0.05 && pr < best.pr)) best = { k: k2, sim, pr };
    }
  }
  return (SUBS[id] = best && best.k);
}
function linePriceSub(file, k, q) {
  const lp = linePrice(file, k, q); if (lp) return lp;
  const sk = findSub(file, k); if (!sk) return null;
  const l2 = linePrice(file, sk, q); if (l2) l2.sub = sk;
  return l2;
}
function evalBranch(b) {
  let t = 0, miss = [], promos = 0, subs = 0;
  for (const it of S.list) {
    const lp = linePriceSub(b.store.file, it.k, it.q);
    if (lp) { t += lp.total; if (lp.promo) promos++; if (lp.sub) subs++; } else miss.push(it.k);
  }
  return { b, t, miss, promos, subs };
}
function compute() {
  // one row per chain: its best branch nearby (+ the home branch always as its own row)
  const best = {};
  let homeRow = null;
  for (const b of selected) {
    const r = evalBranch(b);
    if (b === homeBranch) { homeRow = r; continue; }
    const c = b.store.chain, cur = best[c];
    if (!cur || r.miss.length < cur.miss.length || (r.miss.length === cur.miss.length && r.t < cur.t)) best[c] = r;
  }
  const rows = Object.values(best);
  if (homeRow) {
    const same = best[homeBranch.store.chain];
    if (same && (same.miss.length > homeRow.miss.length || (same.miss.length === homeRow.miss.length && same.t >= homeRow.t))) rows.splice(rows.indexOf(same), 1);
    rows.push(homeRow);
  }
  rows.sort((a, b) => a.miss.length - b.miss.length || a.t - b.t);
  return rows;
}

// ---------------------------------------------------------------- render: list
const cleanBrand = b => /^(לא ידוע|כללי|---|-+|unknown|0)?$/i.test(String(b || "").trim()) ? "" : b;
function itemInfo(k) { const v = CAT && CAT[k]; return v ? { n: v[0], b: cleanBrand(v[1]), sz: v[2], w: v[3] } : { n: k.replace(/^n:/, ""), b: "", sz: "", w: 0 }; }
// small product photo by barcode: pricez.co.il catalog, then Rami Levy CDN, then a category emoji
const EMO = [
  [/שמפו|סבון|תחליב|רחצה|מרכך שיער|דאודורנט|דאו(?=\s|$)|רולאון|קרם ידיים|קרם גוף|קרם פנים/, "🧴"], [/משחת שיניים|מברשת שיניים|שטיפת פה/, "🪥"],
  [/נייר טואלט|מגבונים|טישו|מגבות נייר/, "🧻"], [/אקונומיקה|ניקוי|כביסה|כלים|מרכך כביסה|ספוג/, "🧽"], [/חיתול/, "👶"],
  [/שפתון|איפור|מסקרה|לק(?=\s|$)|צבע לשיער|פודרה/, "💄"], [/לחתול|לכלב|חתולים|כלבים/, "🐾"], [/סיר|מחבת|סכין|צלחת|כוסות/, "🍳"],
  [/רסק|שימורים|חתוכות|מרוסקות|קופסת|גרגרי|תירס מתוק/, "🥫"], [/מיץ|נקטר|משקה|קולה|ספרייט|פאנטה|תפוזינה|פריגת/, "🧃"],
  [/בירה/, "🍺"], [/יין|וודקה|ויסקי|ערק/, "🍷"], [/מים(?=\s|$)|סודה|מינרלים/, "💧"], [/קפה|נס(?=\s|$)|אספרסו|קפסול/, "☕"], [/תה(?=\s|$)|חליטה/, "🍵"],
  [/גלידה|ארטיק|שלגון/, "🍦"], [/שוקולד|ממתק|סוכרי|מסטיק|גומי|וופל|ופל|עוגיות|עוגי/, "🍫"],
  [/במבה|ביסלי|חטיף|צ'יפס|ציפס|דוריטוס|פופקורן|קרקר|בייגלה/, "🍿"], [/בוטנ|אגוז|שקדים|קשיו|פיסטוק|גרעינים/, "🥜"],
  [/דבש|ריבה|ממרח/, "🍯"], [/טחינה|חומוס|סלט/, "🥣"], [/קורנפלקס|דגני|גרנולה|שיבולת/, "🥣"],
  [/פיצה/, "🍕"], [/קרואסון|בורקס|מאפה/, "🥐"], [/עוגה|עוגת|עוגות/, "🍰"], [/לחם|לחמני|פית|בגט|חלה|טורטיה|לחמניות/, "🍞"],
  [/אורז/, "🍚"], [/פסטה|ספגטי|פתיתים|מקרוני|פנה|אטריות|נודלס/, "🍝"], [/שמן|זית/, "🫒"], [/סוכר|קמח|מלח|תבלין|פפריקה|כמון|פלפל שחור/, "🧂"],
  [/נקניק|סלמי|פסטרמה/, "🌭"], [/דג(?=\s|$)|דגים|סלמון|טונה|מרלוזה|אמנון|הרינג|בורי|דניס|לברק/, "🐟"],
  [/עוף|חזה|שניצל|כנפיים|פרגית|הודו|שוקיים|כרעיים/, "🍗"], [/בקר(?=\s|$)|טחון|סטייק|אנטריקוט|המבורגר|קבב|צלעות|כבש/, "🥩"],
  [/ביצ/, "🥚"], [/חמאה/, "🧈"], [/גבינ|קוטג|לבנה|צפתית|בולגרית|מוצרלה|פרמזן|צדר/, "🧀"], [/חלב|שוקו(?=\s|$)|יוגורט|מעדן|שמנת|אשל|מילקי/, "🥛"],
  [/עגבני/, "🍅"], [/מלפפון/, "🥒"], [/גזר/, "🥕"], [/בצל/, "🧅"], [/שום(?=\s|$)/, "🧄"], [/תפוח אדמה|תפו"א|תפוא|בטטה/, "🥔"],
  [/פלפל/, "🫑"], [/חציל/, "🍆"], [/ברוקולי|כרובית/, "🥦"], [/תירס/, "🌽"], [/חסה|כרוב|תרד|פטרוזיליה|כוסברה|שמיר|נענע|עלי|בזיליקום|קישוא|דלעת|סלק|צנון|סלרי|פטריות|פטריה/, "🥬"],
  [/בננ/, "🍌"], [/אבטיח|מלון/, "🍉"], [/ענב/, "🍇"], [/תות/, "🍓"], [/לימון|ליים/, "🍋"], [/תפוז|קלמנטינ|מנדרינ|אשכולית|פומלה/, "🍊"],
  [/אגס/, "🍐"], [/אפרסק|נקטרינ|משמש|שזיף/, "🍑"], [/אבוקדו/, "🥑"], [/מנגו/, "🥭"], [/אננס/, "🍍"], [/קיווי/, "🥝"], [/דובדבן/, "🍒"], [/תפוח/, "🍎"],
];
// match at the start of a word only, so "בקר" does not hit "בקרטון"
EMO.forEach(x => { x[0] = new RegExp(`(?:^|[\\s\\-(/,."'])(?:${x[0].source})`); });
const emojiFor = n => { for (const [re, e] of EMO) if (re.test(n)) return e; return "🛒"; };
const IMG_SRC = [b => `https://m.pricez.co.il/ProductPictures/200x/${b}.jpg`, b => `https://img.rami-levy.co.il/product/${b}/small.jpg`];
const thumb = k => `<span class="thw" data-e="${emojiFor(itemInfo(k).n)}">${/^\d{8,}$/.test(k) ? `<img class="th" loading="lazy" alt="" referrerpolicy="no-referrer" data-b="${k}" data-s="0" src="${IMG_SRC[0](k)}">` : ""}</span>`;
document.addEventListener("error", e => {
  const im = e.target; if (!im.classList || !im.classList.contains("th")) return;
  const n = +im.dataset.s + 1; if (n < IMG_SRC.length) { im.dataset.s = n; im.src = IMG_SRC[n](im.dataset.b); } else im.remove();
}, true);
let LAST_ROWS = null;
const selK = k => `.item[data-k="${CSS.escape(k)}"]`;
function rangeHTML(k) {
  const ps = selected.map(b => linePrice(b.store.file, k, 1)).filter(Boolean).map(x => x.base);
  return ps.length ? (ps.length > 1 && Math.max(...ps) > Math.min(...ps) ? `${money(Math.min(...ps))} עד ${money(Math.max(...ps))}` : money(ps[0])) : "לא נמצא בסניפים הקרובים";
}
// a promotion on this item in the branch you'd shop at (cheapest for the list, else your usual one)
function dealFor(it) {
  const cands = [LAST_ROWS && LAST_ROWS[0] && LAST_ROWS[0].b, homeBranch].filter(Boolean);
  for (const b of [...new Set(cands)]) {
    const d = PRICES[b.store.file]; if (!d) continue;
    const p = d.p[it.k], m = d.m[it.k];
    if (p == null || !m || (m[3] && !S.club) || !(m[0] < p)) continue;
    return { b, p, m };
  }
  return null;
}
function dealChip(it) {
  if (itemInfo(it.k).w) return "";
  const x = dealFor(it); if (!x) return "";
  const { b, p, m } = x, n = m[1] || 1, where = esc(b.store.chainName), txt = esc(m[2] || "מבצע");
  const target = Math.ceil(it.q / n) * n;
  if (n > 1 && target !== it.q) {
    const save$ = target * p - (Math.floor(target / n) * n * m[0]);
    return `<button class="dealbtn" data-a="deal" data-q="${target}">🏷️ ${txt} ב${where}${m[3] ? " (מועדון)" : ""} · <b>קח ${target}</b>${save$ > 0.05 ? ` וחסוך ${moneyT(save$)}` : ""}</button>`;
  }
  return `<div class="dealon">🏷️ במבצע ב${where}: ${txt}${m[3] ? " (מועדון)" : ""}</div>`;
}
function itemHTML(it) {
  const f = itemInfo(it.k);
  return `<div class="item" data-k="${esc(it.k)}">${thumb(it.k)}<div class="t"><div class="n">${esc(f.n)}</div><div class="s">${esc([f.b, f.sz].filter(Boolean).join(" · "))}${f.w ? " · לק\"ג" : ""} · ${rangeHTML(it.k)}</div></div>
    <div class="qty"><button data-a="-">−</button><span>${it.q}</span><button data-a="+">+</button></div><button class="del" data-a="x" aria-label="מחק מהרשימה">🗑</button><div class="dc">${dealChip(it)}</div></div>`;
}
function renderList() {
  $("listCount").textContent = S.list.length ? `(${S.list.length})` : "";
  if (!S.list.length) {
    $("list").innerHTML = `<div class="empty">הרשימה ריקה.<br>חפש מוצר למעלה ולחץ + כדי להוסיף.${S.recent.length ? "<br><br>נקנו לאחרונה:" : ""}</div>` +
      S.recent.slice(0, 12).map(k => `<div class="res" data-add="${esc(k)}">${thumb(k)}<div class="t"><div class="n">${esc(itemInfo(k).n)}</div></div><button class="plus">+</button></div>`).join("");
  } else $("list").innerHTML = S.list.map(itemHTML).join("");
  scheduleSummary();
}
// the whole-list totals are the heavy part: run them right after the tap has been painted
let sumT = 0;
function scheduleSummary() {
  cancelAnimationFrame(sumT);
  sumT = requestAnimationFrame(() => setTimeout(() => {
    LAST_ROWS = S.list.length ? compute() : [];
    renderMini();
    for (const it of S.list) { const el = document.querySelector(selK(it.k) + " .dc"); if (el) { const h = dealChip(it); if (el.innerHTML !== h) el.innerHTML = h; } }
  }, 0));
}
function renderMini() {
  const rows = LAST_ROWS || [];
  if (S.list.length && rows.length) {
    const best = rows[0], home = rows.find(r => r.b === homeBranch);
    const save$ = home && home !== best && home.miss.length === best.miss.length ? home.t - best.t : 0;
    $("miniSummary").innerHTML = `<div class="mini" data-go="compare">הכי זול: <b>${esc(best.b.store.chainName)}</b> · ${money(best.t)}${save$ > 0.01 ? ` · חוסך <b style="color:var(--green)">${money(save$)}</b> לעומת ${esc(home.b.store.chainName)}` : home === best ? " · הסופר הקבוע שלך הכי זול 🎉" : ""} <span class="muted">‹ להשוואה המלאה</span></div>`;
  } else $("miniSummary").innerHTML = "";
}
// quantity change: touch only that row, then refresh totals and the other tabs lazily
function updateItem(k) {
  const it = S.list.find(i => i.k === k), el = document.querySelector(selK(k));
  if (!it) { if (el) el.remove(); $("listCount").textContent = S.list.length ? `(${S.list.length})` : ""; if (!S.list.length) renderList(); }
  else if (el) { el.querySelector(".qty span").textContent = it.q; el.querySelector(".dc").innerHTML = dealChip(it); }
  markDirty(); scheduleSummary();
}

// ---------------------------------------------------------------- render: compare
function renderCompare() {
  if (!S.home) { $("compareHead").innerHTML = `<div class="empty">קודם צריך להגדיר מיקום בהגדרות ⚙️</div>`; $("compare").innerHTML = ""; $("splitNote").textContent = ""; return; }
  if (!S.list.length) { $("compareHead").innerHTML = `<div class="empty">הוסף מוצרים לרשימה כדי לראות איפה הכי זול.</div>`; $("compare").innerHTML = ""; $("splitNote").textContent = ""; return; }
  const rows = compute(); if (!rows.length) { $("compareHead").innerHTML = `<div class="empty">אין סניפים בטווח ${S.radius} ק"מ. הגדל את המרחק בהגדרות.</div>`; $("compare").innerHTML = ""; return; }
  const best = rows[0], home = rows.find(r => r.b === homeBranch) || best;
  const comparable = r => r.miss.length === best.miss.length;
  $("compareHead").innerHTML = `<div class="hero"><div>איפה הכי משתלם לקנות את הרשימה?</div><div class="big">${esc(best.b.store.chainName)} · ${money(best.t)}</div>
    <div>${home !== best && comparable(home) ? `חיסכון של <b>${money(home.t - best.t)}</b> לעומת ${esc(home.b.store.chainName)} (הקבוע שלך)` : home === best ? "הסופר הקבוע שלך הכי זול לרשימה הזו 🎉" : ""}</div>
    ${best.miss.length ? `<div class="miss" style="color:#ffb4a3">${best.miss.length} מוצרים לא נמצאו בסניף הזה ולא נספרו</div>` : ""}</div>`;
  $("compare").innerHTML = rows.map((r, i) => {
    const diff = r.t - home.t, cmp = comparable(r) && comparable(home);
    return `<div class="sc ${r === best ? "best" : ""} ${r === home ? "home" : ""}" data-f="${esc(r.b.store.file)}">
      <div class="t"><div class="n">${esc(r.b.store.chainName)}${r === best ? '<span class="badge">הכי זול</span>' : ""}${r === home ? '<span class="badge">הקבוע שלך</span>' : ""}</div>
      <div class="s">${esc(r.b.store.name)} · ${r.b.dist.toFixed(1)} ק"מ${r.promos ? ` · ${r.promos} מבצעים` : ""}</div>
      ${r.miss.length ? `<div class="miss">${r.miss.length} מוצרים חסרים</div>` : ""}${r.subs ? `<div class="s">${r.subs} מוצרים הוחלפו בדומים</div>` : ""}</div>
      <div class="p"><div class="tot">${money(r.t)}</div>${r !== home && cmp ? `<div class="d ${diff < 0 ? "neg" : "pos"}"><span dir="ltr">${diff < 0 ? "−" : "+"}₪${Math.abs(diff).toFixed(2)}</span></div>` : r === home ? `<div class="d">הרשת שלך</div>` : ""}</div></div>`;
  }).join("");
  // split basket
  let split = 0, ok = true;
  for (const it of S.list) { const ps = selected.map(b => linePriceSub(b.store.file, it.k, it.q)).filter(Boolean).map(x => x.total); if (ps.length) split += Math.min(...ps); else ok = false; }
  $("splitNote").innerHTML = ok && S.list.length > 1 && best.t - split > 0.5 ? `💡 אם קונים כל מוצר בסניף הכי זול שלו: ${money(split)}, עוד ${money(best.t - split)} חיסכון, אבל צריך לעבור בכמה סופרים.` : "";
}
function openBranch(file) {
  const b = selected.find(x => x.store.file === file); if (!b) return;
  const h = homeBranch && homeBranch !== b ? homeBranch : null;
  let html = `<h3>${esc(b.store.chainName)} · ${esc(b.store.name)}</h3><div class="note">${esc(b.store.address)}, ${esc(b.store.city)} · ${b.dist.toFixed(1)} ק"מ
    · <a href="https://waze.com/ul?ll=${b.store.ll[0]},${b.store.ll[1]}&navigate=yes">ניווט ב-Waze</a></div>
    <table><tr><th>מוצר</th><th>כמות</th><th>כאן</th>${h ? `<th>${esc(h.store.chainName)}</th>` : ""}</tr>`;
  let t = 0, th = 0;
  for (const it of S.list) {
    const f = itemInfo(it.k), lp = linePriceSub(file, it.k, it.q), lh = h && linePriceSub(h.store.file, it.k, it.q);
    if (lp) t += lp.total; if (lh) th += lh.total;
    html += `<tr><td>${esc(f.n)}${lp && lp.sub ? `<div class="promo" style="color:var(--mut)">↔ במקום: ${esc(itemInfo(lp.sub).n)}</div>` : ""}${lp && lp.promo ? `<div class="promo">🏷️ ${esc(lp.promo[2])}${lp.promo[3] ? " (מועדון)" : ""}</div>` : lp && lp.hint ? `<div class="promo">💡 ${esc(lp.hint[2])} (מ-${lp.hint[1]} יח')</div>` : ""}</td><td>${it.q}</td>
      <td class="num">${lp ? money(lp.total) : "—"}</td>${h ? `<td class="num">${lh ? money(lh.total) : "—"}</td>` : ""}</tr>`;
  }
  html += `<tr><td><b>סה"כ</b></td><td></td><td class="num"><b>${money(t)}</b></td>${h ? `<td class="num"><b>${money(th)}</b></td>` : ""}</tr></table>`;
  showSheet(html);
}

// ---------------------------------------------------------------- render: deals
function renderDeals() {
  const mine = [];
  for (const it of S.list) for (const b of selected) {
    const d = PRICES[b.store.file]; const m = d && d.m[it.k];
    if (m && (!m[3] || S.club)) mine.push({ k: it.k, b, p: d.p[it.k], m });
  }
  const seenD = new Set();
  mine.sort((a, b) => (a.m[0] / a.p) - (b.m[0] / b.p));
  const mineU = mine.filter(x => { const id = x.k + "|" + x.b.store.chain; if (seenD.has(id)) return false; seenD.add(id); return true; });
  mine.length = 0; mine.push(...mineU);
  $("dealsMine").innerHTML = mine.length ? mine.map(dealHTML).join("") : `<div class="empty">אין כרגע מבצעים על מוצרים מהרשימה שלך בסניפים הקרובים.</div>`;
}
function dealHTML(x) {
  const f = itemInfo(x.k), pct = Math.round((1 - x.m[0] / x.p) * 100), inList = S.list.some(i => i.k === x.k);
  return `<div class="deal">${thumb(x.k)}<div class="t"><div><b>${esc(f.n)}</b></div><div class="promo">${esc(x.m[2])}${x.m[3] ? " · מועדון" : ""}${x.m[1] > 1 ? ` · מ-${x.m[1]} יח'` : ""}</div>
    <div class="note">${esc(x.b.store.chainName)} ${esc(x.b.store.name)}</div></div>
    <div style="text-align:left"><div class="was">${money(x.p)}</div><div class="now">${money(x.m[0])}</div><div class="note" dir="ltr">−${pct}%</div></div>
    ${inList ? "" : `<button class="plus" data-add="${esc(x.k)}" style="width:36px;height:36px;border-radius:50%;padding:0">+</button>`}</div>`;
}

// ---------------------------------------------------------------- render: settings
function renderSettings(withD) {
  $("radius").value = S.radius; $("radiusVal").textContent = S.radius + ' ק"מ';
  $("clubToggle").checked = S.club;
  const chains = [...new Map(STORES.map(s => [s.chain, s.chainName])).entries()];
  $("chainToggles").innerHTML = chains.map(([k, n]) => `<label><input type="checkbox" data-c="${k}" ${S.off.includes(k) ? "" : "checked"}> ${esc(n)}</label>`).join("");
  const near = (withD || []).filter(x => x.dist <= Math.max(S.radius, 3));
  $("homeStore").innerHTML = (withD || []).slice(0, 40).map(x => `<option value="${esc(x.store.file)}" ${x.store.file === S.homeStore ? "selected" : ""}>${esc(x.store.chainName)} · ${esc(x.store.name)} (${x.dist.toFixed(1)} ק"מ)</option>`).join("") || "<option>הגדר מיקום קודם</option>";
  $("nearList").innerHTML = near.length ? near.map(x => `${esc(x.store.chainName)} ${esc(x.store.name)} – ${x.dist.toFixed(1)} ק"מ${x.store.stale ? " (מחירים מאתמול)" : ""}`).join("<br>") : "אין";
  $("locLabel").textContent = S.home ? "📍 " + S.home.label : "📍 לא הוגדר מיקום";
  if (META) {
    const u = new Date(META.updated);
    const bad = (META.chains || []).filter(c => c.error || (c.failed && !c.ok)).map(c => c.name);
    $("dataInfo").innerHTML = `מחירים עודכנו: ${u.toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" })}${bad.length ? `<br>לא התעדכנו הפעם: ${esc(bad.join(", "))}` : ""}<br>מקור: קבצי שקיפות המחירים שהרשתות מפרסמות לפי חוק.`;
  }
}

// ---------------------------------------------------------------- search
let st;
$("q").addEventListener("input", () => { clearTimeout(st); st = setTimeout(search, 150); });
async function search() {
  const q = $("q").value.trim().toLowerCase();
  if (q.length < 2) { $("results").innerHTML = ""; return; }
  await loadCatalog();
  const toks = q.split(/\s+/), hits = [];
  for (const x of CATARR) { if (toks.every(t => x.s.includes(t))) { hits.push(x); if (hits.length > 1500) break; } }
  const avail = x => selected.reduce((n, b) => n + (PRICES[b.store.file] && PRICES[b.store.file].p[x.k] != null ? 1 : 0), 0);
  const score = x => {
    const a = avail(x), w = x.s.split(/[\s\d*.,/"'-]+/);
    let sc = Math.min(a, 4) * 2;                                   // sold nearby
    if (x.s.startsWith(toks[0])) sc += 4;                          // name starts with the query
    if (toks.every(t => w.some(z => z.startsWith(t)))) sc += 2;   // whole-word match
    if (x.w) sc += toks.length === 1 ? 5 : 2;                     // fresh produce sold by weight first
    if (/חמוץ|במלח|בחומץ|כבוש|משומר|מחית|רסק|רוטב/.test(x.n) && !toks.some(t => /חמוץ|מלח|חומץ|כבוש|משומר|מחית|רסק|רוטב/.test(t))) sc -= 3;
    return sc + Math.min(x.c, 20) / 10 - x.n.length / 60;
  };
  const scored = hits.map(x => ({ x, a: avail(x), sc: score(x) })).sort((a, b) => b.sc - a.sc).slice(0, 40);
  $("results").innerHTML = scored.length ? scored.map(({ x, a }) => {
    const ps = selected.map(b => PRICES[b.store.file] && PRICES[b.store.file].p[x.k]).filter(v => v != null);
    return `<div class="res" data-add="${esc(x.k)}">${thumb(x.k)}<div class="t"><div class="n">${esc(x.n)}</div><div class="s">${esc([x.b, x.sz].filter(Boolean).join(" · "))}${ps.length ? ` · מ-${money(Math.min(...ps))} · ב-${a} סניפים קרובים` : " · לא בסניפים הקרובים"}</div></div><button class="plus">+</button></div>`;
  }).join("") : `<div class="res"><div class="t muted">לא נמצא. נסה מילה אחרת.</div></div>`;
}
function addItem(k) {
  const f = itemInfo(k), ex = S.list.find(i => i.k === k);
  if (ex) ex.q = +(ex.q + (f.w ? 0.5 : 1)).toFixed(2); else S.list.push({ k, q: 1 });
  S.recent = [k, ...S.recent.filter(x => x !== k)].slice(0, 40);
  save(); toast(ex ? `${f.n} ×${ex.q}` : "נוסף: " + f.n);
  if (ex && document.querySelector(selK(k))) updateItem(k); else renderAll();
}

// ---------------------------------------------------------------- events
document.addEventListener("click", e => {
  const add = e.target.closest("[data-add]"); if (add) { addItem(add.dataset.add); return; }
  const go = e.target.closest("[data-go]"); if (go) { tab(go.dataset.go); return; }
  const sc = e.target.closest(".sc"); if (sc) { openBranch(sc.dataset.f); return; }
  const qb = e.target.closest(".item [data-a]");
  if (qb) {
    const k = qb.closest(".item").dataset.k, i = S.list.findIndex(x => x.k === k); if (i < 0) return;
    const it = S.list[i], step = itemInfo(k).w ? 0.5 : 1, a = qb.dataset.a;
    if (a === "x") S.list.splice(i, 1);
    else if (a === "deal") { it.q = +qb.dataset.q; toast(`עודכן ל-${it.q} בשביל המבצע`); }
    else if (a === "+") it.q = +(it.q + step).toFixed(2);
    else if (it.q <= step) S.list.splice(i, 1); else it.q = +(it.q - step).toFixed(2);
    save(); updateItem(k);
  }
});
$("nav").addEventListener("click", e => { const b = e.target.closest("button"); if (b) tab(b.dataset.tab); });
function tab(name) {
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t.id === "tab-" + name));
  document.querySelectorAll("nav button").forEach(b => b.classList.toggle("active", b.dataset.tab === name));
  CUR_TAB = name; renderVisible();
  window.scrollTo(0, 0);
}
$("clearBtn").onclick = () => { if (S.list.length && confirm("למחוק את כל הרשימה?")) { S.list = []; save(); renderAll(); } };
$("shareBtn").onclick = async () => {
  const txt = "רשימת קניות:\n" + S.list.map(i => `• ${itemInfo(i.k).n}${i.q !== 1 ? " ×" + i.q : ""}`).join("\n");
  try { if (navigator.share) await navigator.share({ text: txt }); else { await navigator.clipboard.writeText(txt); toast("הועתק"); } } catch (e) { }
};
$("radius").oninput = e => { S.radius = +e.target.value; $("radiusVal").textContent = S.radius + ' ק"מ'; };
$("radius").onchange = () => { save(); refresh(); };
$("clubToggle").onchange = e => { S.club = e.target.checked; save(); renderAll(); };
$("chainToggles").onchange = e => { const c = e.target.dataset.c; S.off = e.target.checked ? S.off.filter(x => x !== c) : [...S.off, c]; save(); refresh(); };
$("homeStore").onchange = e => { S.homeStore = e.target.value; save(); refresh(); };
$("addrBtn").onclick = async () => {
  const q = $("addr").value.trim(); if (!q) return;
  $("addrMsg").textContent = "מחפש...";
  try {
    const r = await fetch("https://nominatim.openstreetmap.org/search?" + new URLSearchParams({ q, format: "json", limit: 1, countrycodes: "il", "accept-language": "he" }));
    const js = await r.json();
    if (!js.length) { $("addrMsg").textContent = "לא מצאתי את הכתובת. נסה לכתוב גם את העיר."; return; }
    setHome(+js[0].lat, +js[0].lon, q);
  } catch (e) { $("addrMsg").textContent = "שגיאה בחיפוש הכתובת. בדוק חיבור לאינטרנט."; }
};
$("gpsBtn").onclick = () => {
  if (!navigator.geolocation) return toast("המכשיר לא תומך במיקום");
  $("addrMsg").textContent = "מאתר מיקום...";
  navigator.geolocation.getCurrentPosition(p => setHome(p.coords.latitude, p.coords.longitude, "המיקום הנוכחי"),
    () => { $("addrMsg").textContent = "לא התקבלה הרשאת מיקום."; }, { enableHighAccuracy: true, timeout: 15000 });
};
function setHome(lat, lon, label) {
  const changed = S.home && dist([S.home.lat, S.home.lon], [lat, lon]) > 0.3;
  S.home = { lat, lon, label }; if (changed || !S.homeStore) S.homeStore = null;
  save(); $("addrMsg").textContent = "המיקום עודכן ✓"; refresh();
}
function showSheet(html) { $("sheetContent").innerHTML = html; $("sheet").hidden = false; }
$("sheetClose").onclick = () => $("sheet").hidden = true;
$("sheet").onclick = e => { if (e.target.id === "sheet") $("sheet").hidden = true; };

// ---------------------------------------------------------------- boot
// compare/deals are rebuilt only when you open them (or if they're on screen)
const DIRTY = { compare: true, deals: true };
let CUR_TAB = "list";
function markDirty() { DIRTY.compare = DIRTY.deals = true; renderVisible(); }
function renderVisible() {
  if (CUR_TAB === "compare" && DIRTY.compare) { DIRTY.compare = false; renderCompare(); }
  if (CUR_TAB === "deals" && DIRTY.deals) { DIRTY.deals = false; renderDeals(); }
}
function renderAll() { renderList(); markDirty(); }
async function refresh() {
  const withD = pickBranches() || [];
  await loadPrices(selected.map(b => b.store.file));
  renderSettings(withD); renderAll(); if ($("q").value) search();
}
(async () => {
  try { await loadBase(); }
  catch (e) { $("list").innerHTML = `<div class="empty">לא הצלחתי לטעון נתוני מחירים. בדוק חיבור לאינטרנט ונסה שוב.</div>`; return; }
  const age = (Date.now() - new Date(META.updated)) / 36e5;
  if (age > 36) $("tab-list").insertAdjacentHTML("afterbegin", `<div class="stale">⚠️ המחירים עודכנו לפני ${Math.round(age / 24)} ימים. ייתכן שחלק מהמבצעים השתנו.</div>`);
  loadCatalog().then(renderAll);
  if (!S.home) { tab("settings"); $("addrMsg").textContent = "ברוך הבא! הגדר כתובת כדי שנמצא את הסניפים הקרובים אליך."; }
  await refresh();
})();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => { });
