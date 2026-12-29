#!/usr/bin/env python3
"""세부인 「(6개월) 단지별 ㎡당 시세추이」 탭의 새 표를 만든다 (반기 1회).

규칙(기존 표를 역산해 확인): 단지별 '거래금액 ÷ 전용면적'의 중위값(만원/㎡, 소수 1자리).
  직거래 포함, 해제 제외, 전용 50㎡ 이상, 동 지역, 도시형생활주택 제외(탭에 있는 단지만).
  동별 평균·보정·순위는 index.html loadTrend()가 화면에서 계산한다.
원천: data.json의 「(매일 자동) 실거래(매매)」는 최근 3개월만 담으므로, 각 계약월이 마지막으로 실린 날의
  data.json을 git 기록에서 꺼내 쓴다. 그 기록이 없는 달은 data/molit 매매 원자료(직거래 빠짐)로 채운다.

실행(저장소 루트, 전체 git 기록 필요):
  python3 dong_trend.py 2026-01 2026-06 2026-07 2026-12 새표.csv [잠정]
  → 앞 반기는 확정치로 다시 계산하고 뒤 반기를 새로 붙인다. 가장 오래된 반기는 뺀다.
"""
import collections, csv, glob, json, statistics, subprocess, sys

TAB, RAW = '(6개월) 단지별 ㎡당 시세추이', '(매일 자동) 실거래(매매)'
git = lambda *a: subprocess.run(['git', *a], check=True, capture_output=True, text=True).stdout
norm = lambda m: m[:5] + m[5:].zfill(2)


def months(a, b):
    y, m = map(int, a.split('-'))
    while f'{y}-{m:02d}' <= b:
        yield f'{y}-{m:02d}'
        y, m = (y, m + 1) if m < 12 else (y + 1, 1)


def load(sha):
    return [[norm(r[0])] + r[1:] for r in json.loads(git('show', f'{sha}:data.json'))[RAW]['rows']]


def month_rows(ym, days, cache):
    """ym 계약분이 '다' 실린 마지막 날의 거래. 기록이 없으면 None"""
    y, m = map(int, ym.split('-'))
    end = f'{y + (m + 2) // 12}-{(m + 2) % 12 + 1:02d}'   # 석 달 뒤 달
    for d, sha in days:                                    # 최신 → 과거
        if d[:7] >= end or d < ym: continue
        if sha not in cache: cache[sha] = load(sha)
        got = [r for r in cache[sha] if r[0] == ym]
        if got: return d, [(r[1], r[2], float(r[3]), int(r[6].replace(',', ''))) for r in got]
    return None


def median_table(a, b, days, cache, molit):
    g = collections.defaultdict(list)
    for ym in months(a, b):
        hit = month_rows(ym, days, cache)
        if hit:
            src, rows = hit
        else:
            src, rows = '원자료(직거래 빠짐)', [(r['법정동'], r['단지명'], float(r['전용면적(㎡)']), int(r['거래금액(만원)']))
                                        for r in molit if r['계약일'][:7] == ym]
        print(ym, src, len(rows), file=sys.stderr)
        for u, apt, area, won in rows:
            if area >= 50: g[u, apt].append(won / area)
    return {k: (round(statistics.median(v), 1), len(v)) for k, v in g.items()}


def main():
    a1, b1, a2, b2, path = sys.argv[1:6]
    mark = '(잠정)' if len(sys.argv) > 6 else ''
    days, seen = [], set()
    for line in git('log', '--format=%H %cd', '--date=format-local:%Y-%m-%d', '--', 'data.json').splitlines():
        sha, d = line.split()
        if d not in seen: seen.add(d); days.append((d, sha))
    tab = json.load(open('data.json'))[TAB]
    molit = list(csv.DictReader(open(glob.glob('data/molit/세종_아파트매매_*.csv')[0], encoding='utf-8-sig')))
    cache = {}
    old, new = (median_table(a, b, days, cache, molit) for a, b in ((a1, b1), (a2, b2)))
    lab = lambda a, b: f'{a[2:4]}.{a[5:]}~{b[2:4]}.{b[5:]}'
    cols = tab['labels'][2:]
    at = next((i for i, x in enumerate(cols) if x.startswith(lab(a1, b1))), None)
    keep = [at - 4, at - 2]                                # 앞 반기 바로 전 두 반기
    head = tab['labels'][:2] + [x for i in keep for x in cols[i:i + 2]]
    for a, b, k in ((a1, b1, ''), (a2, b2, mark)): head += [f'{lab(a, b)}{k} ㎡당', f'{lab(a, b)}{k} 건수']
    out = [head + ['2년 변동률']]
    for r in tab['rows']:
        k = (r[0], r[1]); v = r[2:]
        row = [x for i in keep for x in (v[i], v[i + 1])]
        for t in (old, new): row += list(t.get(k, ('', 0)))
        s, e = row[0], row[6]
        out.append(list(k) + row + [round(float(e) / float(s) - 1, 3) if s not in ('', None) and e != '' else ''])
    with open(path, 'w', newline='', encoding='utf-8-sig') as f: csv.writer(f).writerows(out)
    print('저장', path, len(out) - 1, '단지', file=sys.stderr)


if __name__ == '__main__': main()
