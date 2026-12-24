// Cloudflare Pages Function — 이 시각 세종 뉴스 (네이버 뉴스 검색 API)
// URL: /api/news · 환경변수: NAVER_ID, NAVER_SECRET
// 방식: 정확도순(sim) 상위 100건(20건 × 5쪽)을 받아 제목에 '세종'이 있는 기사만 남기고, 시간순으로 다시 세워 5건.
//   네이버가 검색 API의 최신순(sort=date)을 없애고 display를 20으로 줄이기로 해서(API HUB 2027-01-25 적용) 그 제한 안에서 돌게 만들었다.
//   최신순은 '세종시'가 본문에 한 번 나온 다른 지역 기사까지 섞였는데, 이 방식은 세종 소식만 남는다.
// 호출 절약: 결과를 10분 캐시한다. 네이버가 잠시 막히면 마지막 정상 결과(최대 24시간)를 보여준다.
const QUERY = "세종시";
const PAGES = [1, 21, 41, 61, 81];
const SHOW = 5;
const FRESH_SEC = 600;
const STALE_SEC = 86400;
const NOT_CITY = /세종대왕|세종대로|세종대학교|세종대(?![가-힣])|세종문화회관|세종학당|세종연구소|세종과학기지|법무법인\s*\(?유?\)?\s*세종|세종호텔/;

export function clean(s){
  return String(s || "")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, function(_, n){ return String.fromCharCode(+n); })
    .replace(/&amp;/g, "&").trim();
}
function isCity(t){ return t.indexOf("세종") >= 0 && (!NOT_CITY.test(t) || /세종시/.test(t)); }
// 같은 소식을 여러 매체가 낸 경우 하나만: 제목의 두 글자 조각이 40% 이상 겹치면 같은 기사로 본다
function grams(t){
  const s = t.replace(/세종특별자치시|세종시/g, "").replace(/[^0-9A-Za-z가-힣]/g, "");
  const g = new Set();
  for(let i = 0; i < s.length - 1; i++) g.add(s.slice(i, i + 2));
  return g;
}
function same(a, b){
  if(!a.size || !b.size) return false;
  let n = 0; a.forEach(function(x){ if(b.has(x)) n++; });
  return n / Math.min(a.size, b.size) >= 0.4;
}
export function pick(items){
  const list = items.map(function(it){
    const link = it.originallink || it.link || "";
    let host = "";
    try{ host = new URL(link).hostname.replace(/^www\./, "").replace(/^m\./, ""); }catch(e){}
    return { title: clean(it.title), link: link, source: host, pubDate: it.pubDate, _t: Date.parse(it.pubDate) };
  }).filter(function(n){ return n.link && !isNaN(n._t) && isCity(n.title); })
    .sort(function(a, b){ return b._t - a._t; });
  const out = [], seen = [];
  for(const n of list){
    const g = grams(n.title);
    if(seen.some(function(s){ return same(s, g); })) continue;
    seen.push(g);
    out.push({ title: n.title, link: n.link, source: n.source, pubDate: n.pubDate });
    if(out.length === SHOW) break;
  }
  return out;
}
async function page(env, start){
  try{
    const url = "https://openapi.naver.com/v1/search/news.json?display=20&sort=sim&start=" + start + "&query=" + encodeURIComponent(QUERY);
    const r = await fetch(url, { headers: { "X-Naver-Client-Id": env.NAVER_ID, "X-Naver-Client-Secret": env.NAVER_SECRET } });
    if(!r.ok) return [];
    return (await r.json()).items || [];
  }catch(e){ return []; }
}
function reply(body){
  return new Response(body, { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}
function keep(body, sec){
  return new Response(body, { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=" + sec } });
}
export async function onRequestGet(context){
  const env = context.env;
  if(!env.NAVER_ID || !env.NAVER_SECRET){
    return reply(JSON.stringify({ general: [], error: "NAVER_ID/NAVER_SECRET 환경변수가 설정되지 않았습니다." }));
  }
  const origin = new URL(context.request.url).origin;
  const cache = caches.default;
  const freshKey = new Request(origin + "/api/news?cache=fresh-v2"), staleKey = new Request(origin + "/api/news?cache=stale-v2");
  const hit = await cache.match(freshKey);
  if(hit) return reply(await hit.text());

  const items = (await Promise.all(PAGES.map(function(s){ return page(env, s); }))).flat();
  const general = pick(items);
  if(!general.length){
    const old = await cache.match(staleKey);
    if(old) return reply(await old.text());
    return reply(JSON.stringify({ general: [], _at: new Date().toISOString() }));
  }
  const body = JSON.stringify({ general: general, _at: new Date().toISOString() });
  context.waitUntil(Promise.all([cache.put(freshKey, keep(body, FRESH_SEC)), cache.put(staleKey, keep(body, STALE_SEC))]));
  return reply(body);
}
