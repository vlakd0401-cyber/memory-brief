// 실시간 시세 프록시: /api/quotes 요청만 처리하고 나머지는 정적 파일로 넘깁니다.
// 한국 종목·지수는 네이버 증권(실시간에 가까움), 미국 종목·지수·환율·금리는 Yahoo Finance(비공식) 데이터를 씁니다.
// 15초 동안 캐시합니다. 미국 종목은 정규장 밖이면 시간외(프리·애프터마켓) 가격도 함께 보냅니다.
const NAVER = { "005930.KS": "stock/005930", "000660.KS": "stock/000660", "010120.KS": "stock/010120", "298040.KS": "stock/298040", "^KS11": "index/KOSPI", "^KQ11": "index/KOSDAQ" };
const YAHOO = ["MU", "GOOGL", "SOXL", "^SOX", "^IXIC", "^GSPC", "^DJI", "KRW=X", "JPYKRW=X", "^TNX"];
const EXT = new Set(["MU", "GOOGL", "SOXL"]);
const TTL = 15;
const num = s => { const v = parseFloat(String(s || "").replace(/,/g, "")); return isFinite(v) ? v : null; };

async function naver(sym, path) {
  const r = await fetch("https://m.stock.naver.com/api/" + path + "/basic", { headers: { "User-Agent": "Mozilla/5.0", "Accept": "application/json" } });
  if (!r.ok) throw new Error("HTTP " + r.status);
  const d = await r.json();
  const price = num(d.closePrice);
  if (price == null) throw new Error("no data");
  let diff = num(d.compareToPreviousClosePrice) || 0;
  const code = d.compareToPreviousPrice && d.compareToPreviousPrice.code;
  if (code === "4" || code === "5") diff = -Math.abs(diff); // 4 하한, 5 하락
  const t = Date.parse(d.localTradedAt || "");
  return { price, prev: price - diff, time: isFinite(t) ? Math.floor(t / 1000) : null, status: d.marketStatus || "", src: "naver" };
}

async function yahoo(sym) {
  const url = "https://query1.finance.yahoo.com/v8/finance/chart/" + encodeURIComponent(sym) + "?range=1d&interval=1m" + (EXT.has(sym) ? "&includePrePost=true" : "");
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; brief-quotes/1.1)", "Accept": "application/json" } });
  if (!r.ok) throw new Error("HTTP " + r.status);
  const j = await r.json();
  const res = j && j.chart && j.chart.result && j.chart.result[0];
  const m = res && res.meta;
  if (!m || typeof m.regularMarketPrice !== "number") throw new Error("no data");
  const prev = typeof m.chartPreviousClose === "number" ? m.chartPreviousClose : m.previousClose;
  const out = { price: m.regularMarketPrice, prev: typeof prev === "number" ? prev : null, time: m.regularMarketTime || null, src: "yahoo" };
  if (EXT.has(sym) && res.timestamp && res.indicators && res.indicators.quote) {
    const ts = res.timestamp, cl = res.indicators.quote[0].close || [];
    for (let i = ts.length - 1; i >= 0; i--) {
      if (typeof cl[i] === "number") {
        if (ts[i] > (m.regularMarketTime || 0) + 90) out.ext = { price: cl[i], time: ts[i] };
        break;
      }
    }
  }
  return out;
}

async function quotes(ctx) {
  const cache = caches.default;
  const key = new Request("https://quotes.cache/v3");
  const hit = await cache.match(key);
  if (hit) return hit;
  const out = {};
  const jobs = Object.entries(NAVER).map(([s, p]) => naver(s, p).then(v => { out[s] = v; }))
    .concat(YAHOO.map(s => yahoo(s).then(v => { out[s] = v; })));
  await Promise.all(jobs.map(p => p.catch(() => {})));
  const res = new Response(JSON.stringify({ fetchedAt: Date.now(), quotes: out }), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=" + TTL }
  });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api/quotes") {
      try { return await quotes(ctx); }
      catch (e) { return new Response(JSON.stringify({ error: "unavailable" }), { status: 502, headers: { "content-type": "application/json" } }); }
    }
    return env.ASSETS.fetch(request);
  }
};
