// Cloudflare Pages Function — 기업마당 지원사업정보 API 프록시
// URL: GET /api/bizinfo?hashtags=부산,소상공인&lclas=01&q=음식점&days=14&limit=50
// 환경변수: BIZINFO_KEY (기업마당 '지원사업정보 API' 인증키 crtfcKey)
// 목적: Claude 대화 세션·예약 작업이 키를 직접 다루지 않고 기업마당 공고를 받게 하는 것.
//      키는 Cloudflare 안에만 있고, 이 엔드포인트는 공개 공고 정보만 돌려준다.
//      (닭캠프 정책 레이더가 매일 아침 이걸로 부산·소상공인 공고를 확인한다)
// 남용 방지: 파라미터 화이트리스트·길이 제한, 결과 3시간 캐시.
//
// 파라미터 (모두 선택)
//   hashtags : 기업마당 해시태그(쉼표 구분, 최대 5개) 예) 부산 / 소상공인 / 금융,부산
//   lclas    : 분야 코드 01~09 (searchLclasId) 예) 01=금융
//   q        : 결과 안에서 공고명·요약·대상·기관에 들어간 낱말로 다시 거름(공백=AND, 최대 30자)
//   days     : 최근 N일 안에 등록된 공고만(1~90)
//   limit    : 돌려줄 최대 건수(1~200, 기본 50)
//   pages    : 기업마당에서 받아올 쪽 수(1~5, 한 쪽 100건, 기본 2) — 최신 등록순
const CACHE_SEC = 3 * 3600;
const API = "https://www.bizinfo.go.kr/uss/rss/bizinfoApi.do";
const PAGE_UNIT = 100;

function json(obj, status, extra){
  return new Response(JSON.stringify(obj), { status: status || 200,
    headers: Object.assign({ "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*" }, extra || {}) });
}
function clean(s){
  return String(s == null ? "" : s)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&apos;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, function(_, n){ return String.fromCharCode(+n); })
    .replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}
function absUrl(u){
  u = clean(u);
  if(!u) return "";
  if(/^https?:\/\//i.test(u)) return u;
  return "https://www.bizinfo.go.kr" + (u.charAt(0) === "/" ? "" : "/") + u;
}
// 기업마당은 dataType=json을 줘도 XML(RSS)로 답할 때가 있어 둘 다 읽는다.
function parseXmlItems(xml){
  const out = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while((m = re.exec(xml))){
    const o = {};
    const fr = /<([A-Za-z_][\w:]*)[^>]*>([\s\S]*?)<\/\1>/g;
    let f;
    while((f = fr.exec(m[1]))) o[f[1]] = f[2];
    out.push(o);
  }
  return out;
}
function pick(o, keys){
  for(const k of keys){ if(o[k] != null && String(o[k]).trim() !== "") return o[k]; }
  return "";
}
function shape(it){
  const created = clean(pick(it, ["creatPnttm", "pubDate"]));
  return {
    id: clean(pick(it, ["pblancId", "seq"])),
    title: clean(pick(it, ["pblancNm", "title"])),
    summary: clean(pick(it, ["bsnsSumryCn", "description"])).slice(0, 600),
    period: clean(pick(it, ["reqstBeginEndDe", "reqstDt"])),
    org: clean(pick(it, ["jrsdInsttNm", "author"])),
    exec: clean(pick(it, ["excInsttNm"])),
    target: clean(pick(it, ["trgetNm"])),
    field: clean(pick(it, ["pldirSportRealmLclasCodeNm", "lcategory"])),
    subfield: clean(pick(it, ["pldirSportRealmMlsfcCodeNm"])),
    hashtags: clean(pick(it, ["hashtags", "hashTags"])),
    inquiry: clean(pick(it, ["refrncNm"])),
    applyUrl: absUrl(pick(it, ["rceptEngnHmpgUrl"])),
    url: absUrl(pick(it, ["pblancUrl", "link"])),
    created: created
  };
}
function parseDate(s){
  const m = String(s || "").match(/(\d{4})[-.\/]?(\d{2})[-.\/]?(\d{2})/);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN;
}
// 접수기간 "20261201 ~ 20261231" / "2026-12-01 ~ 2026-12-31" / "예산 소진시까지" 등에서 마감일만 뽑는다
function deadline(period){
  const ds = String(period || "").match(/\d{4}[-.\/]?\d{2}[-.\/]?\d{2}/g);
  if(!ds || ds.length < 2) return "";
  const t = parseDate(ds[ds.length - 1]);
  return isNaN(t) ? "" : new Date(t).toISOString().slice(0, 10);
}

async function fetchPage(env, params, pageIndex){
  const qs = new URLSearchParams({ crtfcKey: env.BIZINFO_KEY, dataType: "json",
    pageUnit: String(PAGE_UNIT), pageIndex: String(pageIndex) });
  if(params.hashtags) qs.set("hashtags", params.hashtags);
  if(params.lclas) qs.set("searchLclasId", params.lclas);
  const r = await fetch(API + "?" + qs.toString(), { headers: {
    "User-Agent": "Mozilla/5.0 (compatible; sebuin-proxy/1.0; +https://sebuin.com)",
    "Accept": "application/json, application/xml;q=0.9, */*;q=0.8" } });
  const text = await r.text();
  if(!r.ok) return { error: "기업마당 API 오류 " + r.status };
  const head = text.trim().slice(0, 200);
  if(head.charAt(0) === "{" || head.charAt(0) === "["){
    let j;
    try { j = JSON.parse(text); } catch(e){ return { error: "기업마당 응답을 읽지 못했습니다(JSON)." }; }
    if(j && j.reqErr) return { error: "기업마당 API 오류: " + clean(j.reqErr), auth: true };
    const arr = Array.isArray(j) ? j : (j.jsonArray || (j.data && j.data.jsonArray) || j.items || []);
    const tot = arr.length && arr[0].totCnt != null ? +arr[0].totCnt : null;
    return { items: arr, total: tot, format: "json" };
  }
  if(head.indexOf("<") !== -1){
    if(/reqErr|인증키|crtfcKey/i.test(text) && text.indexOf("<item>") === -1)
      return { error: "기업마당 API 오류: " + clean(text).slice(0, 120), auth: true };
    return { items: parseXmlItems(text), total: null, format: "xml" };
  }
  return { error: "기업마당 응답 형식을 알 수 없습니다." };
}

export async function onRequestGet(context){
  const env = context.env;
  if(!env.BIZINFO_KEY) return json({ error: "BIZINFO_KEY 환경변수가 없습니다." }, 500);

  const u = new URL(context.request.url);
  const tags = (u.searchParams.get("hashtags") || "").split(",").map(function(s){ return s.trim(); })
    .filter(Boolean);
  if(tags.length > 5 || tags.some(function(t){ return t.length > 20; }))
    return json({ error: "hashtags는 쉼표로 최대 5개, 각 20자 이내입니다." }, 400);
  const lclas = (u.searchParams.get("lclas") || "").trim();
  if(lclas && !/^0[1-9]$/.test(lclas)) return json({ error: "lclas는 01~09입니다." }, 400);
  const q = (u.searchParams.get("q") || "").trim();
  if(q.length > 30) return json({ error: "q는 30자 이내입니다." }, 400);
  const days = Math.max(0, Math.min(90, parseInt(u.searchParams.get("days") || "0", 10) || 0));
  const limit = Math.max(1, Math.min(200, parseInt(u.searchParams.get("limit") || "50", 10) || 50));
  const pages = Math.max(1, Math.min(5, parseInt(u.searchParams.get("pages") || "2", 10) || 2));
  const params = { hashtags: tags.join(","), lclas: lclas };

  const cacheKey = new Request(u.origin + "/api/bizinfo?hashtags=" + encodeURIComponent(params.hashtags)
    + "&lclas=" + lclas + "&q=" + encodeURIComponent(q) + "&days=" + days + "&limit=" + limit + "&pages=" + pages);
  const cache = caches.default;
  const hit = await cache.match(cacheKey);
  if(hit) return hit;

  let raw = [], total = null, format = "";
  for(let p = 1; p <= pages; p++){
    const res = await fetchPage(env, params, p);
    if(res.error) return json({ error: res.error }, res.auth ? 502 : 502);
    format = res.format;
    if(total == null) total = res.total;
    raw = raw.concat(res.items);
    if(res.items.length < PAGE_UNIT) break;
  }

  const seen = {};
  let items = raw.map(shape).filter(function(it){
    const k = it.id || it.url || it.title;
    if(!k || seen[k]) return false;
    seen[k] = 1; return true;
  });
  items.forEach(function(it){ it.deadline = deadline(it.period); });
  if(days){
    const cut = Date.now() - days * 86400000;
    items = items.filter(function(it){ const t = parseDate(it.created); return isNaN(t) || t >= cut; });
  }
  if(q){
    const words = q.split(/\s+/).filter(Boolean);
    items = items.filter(function(it){
      const hay = [it.title, it.summary, it.target, it.org, it.exec, it.hashtags].join(" ");
      return words.every(function(w){ return hay.indexOf(w) !== -1; });
    });
  }
  items.sort(function(a, b){ return (parseDate(b.created) || 0) - (parseDate(a.created) || 0); });

  const res = json({ source: "기업마당 지원사업정보 API", hashtags: params.hashtags, lclas: lclas, q: q,
    days: days, fetched: raw.length, upstreamTotal: total, format: format, count: Math.min(items.length, limit),
    items: items.slice(0, limit) }, 200, { "Cache-Control": "public, max-age=" + CACHE_SEC });
  context.waitUntil(cache.put(cacheKey, res.clone()));
  return res;
}
