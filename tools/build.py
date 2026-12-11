"""Build the music-connections dataset from a MusicBrainz dump + ListenBrainz popularity.

Outputs (in OUT dir):
  index.json         {"start": key, "artists": [[key, name, type, comment], ...]}
  s/NN.json.gz       shards: {key: {"m": [...], "1": [...], "2": [...], "3": [...], "more": {...}}}
Each ring entry is [artistIndex, reason, reason?].
"""
import duckdb, json, gzip, base64, math, os, re, sys, collections

TOP_N = int(os.environ.get("TOP_N", "10000"))
OUT = sys.argv[1]
CURATED = sys.argv[2] if len(sys.argv) > 2 else None
SHARDS = 128
SHOW = {"m": 30, "1": 20, "2": 30, "3": 30}      # shown by default
MAXR = {"m": 30, "1": 60, "2": 80, "3": 80}      # including "show more"

con = duckdb.connect("/home/user/mbdata/mb.duckdb")
con.execute("SET threads=4; SET memory_limit='11GB'; SET preserve_insertion_order=false;")
q = lambda s: con.execute(s).fetchall()

SPECIAL = ("89ad4ac3-39f7-470e-963a-56509c546377", "f731ccc4-e22a-43af-a747-64213329e088",
           "125ec42a-7229-4250-afc5-e057484327fe", "33cf029c-63b0-41a0-9855-be2a3665fb3b",
           "9be7f096-97ec-4615-8957-8d40b5dcbc41")

# ---------- 1. Universe: top artists by listeners, plus members of top bands ----------
con.execute(f"""
CREATE OR REPLACE TEMP TABLE top AS
SELECT a.id, a.gid, a.name, a.type, a.comment, p.users
FROM popularity p JOIN artist a ON a.gid = p.gid
WHERE a.gid NOT IN {SPECIAL} AND a.name NOT LIKE '[%' AND coalesce(a.type, 1) IN (1, 2, 5, 6)
ORDER BY p.users DESC LIMIT {TOP_N}""")
con.execute("""
CREATE OR REPLACE TEMP TABLE members AS
SELECT DISTINCT laa.entity0 person, laa.entity1 band, l.byear, l.eyear
FROM l_artist_artist laa JOIN link l ON l.id = laa.link
WHERE l.link_type = 103""")
con.execute("""
CREATE OR REPLACE TEMP TABLE uni AS
SELECT id, gid, name, type, comment, users FROM top
UNION
SELECT a.id, a.gid, a.name, a.type, a.comment, coalesce(p.users, 0)
FROM members m JOIN top t ON t.id = m.band JOIN artist a ON a.id = m.person
LEFT JOIN popularity p ON p.gid = a.gid""")
con.execute("CREATE OR REPLACE TEMP TABLE uni1 AS SELECT DISTINCT ON (id) * FROM uni ORDER BY id, users DESC")
uni = {r[0]: {"gid": r[1], "name": r[2], "type": r[3], "comment": r[4] or "", "users": r[5] or 0}
       for r in q("SELECT * FROM uni1")}
print("universe", len(uni), flush=True)

# ---------- 2. Evidence ----------
edges = collections.defaultdict(lambda: {"n": 0, "texts": []})   # (kind, a, b) -> evidence

def add(kind, a, b, text, n=1, priority=False):
    if a == b or a not in uni or b not in uni:
        return
    if kind == "collab" and a > b:
        a, b = b, a
    e = edges[(kind, a, b)]
    e["n"] += n
    if text and text not in e["texts"]:
        if priority:
            e["texts"].insert(0, text)
        elif len(e["texts"]) < 3:
            e["texts"].append(text)

N = lambda i: uni[i]["name"]
_life = {r[0]: (r[1], r[2], r[3]) for r in q("SELECT a.id, a.byear, a.eyear, a.type FROM artist a JOIN uni1 u ON u.id = a.id")}
def eras_overlap(a, b):
    """False when one artist's career ended before the other's could have begun (catches mash-ups)."""
    def span(i):
        by, ey, t = _life.get(i, (None, None, None))
        start = by + (16 if (t == 1 and by) else 0) if by else None
        return start, ey
    sa, ea = span(a); sb, eb = span(b)
    if ea and sb and ea < sb: return False
    if eb and sa and eb < sa: return False
    return True
def years(by, ey):
    if by and ey: return f" ({by}-{ey})" if by != ey else f" ({by})"
    if by: return f" (from {by})"
    return ""

# Members
member_rows = q("SELECT m.person, m.band, m.byear, m.eyear FROM members m JOIN uni1 u1 ON u1.id = m.person JOIN uni1 u2 ON u2.id = m.band")
members_of = collections.defaultdict(dict)   # band -> {person: text}
bands_of = collections.defaultdict(dict)     # person -> {band: text}
for p, b, by, ey in member_rows:
    t = f"{N(p)} was a member of {N(b)}{years(by, ey)}."
    members_of[b].setdefault(p, t)
    bands_of[p].setdefault(b, t)
print("member links", len(member_rows), flush=True)

# Artist-artist collaboration / supporting musician
AA = {102: "{a} collaborated on {b}{y}.", 104: "{a} was a supporting musician for {b}{y}.",
      105: "{a} played as a supporting musician for {b}{y}.", 107: "{a} sang as a supporting vocalist for {b}{y}."}
for lt, a, b, by, ey in q("""SELECT l.link_type, laa.entity0, laa.entity1, l.byear, l.eyear FROM l_artist_artist laa
                           JOIN link l ON l.id = laa.link WHERE l.link_type IN (102,104,105,107)"""):
    if a in uni and b in uni:
        add("collab", a, b, AA[lt].format(a=N(a), b=N(b), y=years(by, ey)), 3)
print("aa done", flush=True)

con.execute("CREATE OR REPLACE TEMP TABLE uid AS SELECT id FROM uni1")
# credited artists per recording (only recordings with 1-4 credited artists, at least one in universe)
con.execute("""
CREATE OR REPLACE TEMP TABLE ac_mashup AS
SELECT DISTINCT artist_credit FROM read_csv('/home/user/mbdata/mbdump/artist_credit_name', delim='\t', header=false, quote='', escape='',
  nullstr='\\N', columns={'artist_credit':'BIGINT','position':'BIGINT','artist':'BIGINT','name':'VARCHAR','join_phrase':'VARCHAR'})
WHERE regexp_matches(lower(coalesce(join_phrase,'')), '(\\bvs\\.?\\b|\\bversus\\b|mash|\\bx\\b)')""")
con.execute("""
CREATE OR REPLACE TEMP TABLE ac_small AS
SELECT artist_credit FROM artist_credit_name WHERE artist_credit NOT IN (SELECT artist_credit FROM ac_mashup)
GROUP BY 1 HAVING count(*) <= 4""")
con.execute("""
CREATE OR REPLACE TEMP TABLE acu AS
SELECT acn.artist_credit, acn.artist FROM artist_credit_name acn
JOIN ac_small s USING (artist_credit) JOIN uid ON uid.id = acn.artist""")

# Joint credits
for a, b, n, title in q("""
SELECT x.artist a, y.artist b, count(*) n, min(r.name) title
FROM recording r JOIN acu x ON x.artist_credit = r.artist_credit JOIN acu y ON y.artist_credit = r.artist_credit
WHERE x.artist < y.artist AND NOT regexp_matches(lower(r.name), 'remix|rmx|\\bmix\\b|mashup|mash-up') GROUP BY 1, 2"""):
    if n < 2 or not eras_overlap(a, b):
        continue
    add("collab", a, b, f"{N(a)} and {N(b)} are credited together on {n} recordings, including \"{title}\".", max(1, n // 4))
print("joint done", flush=True)

# Instrument names per link
con.execute("""
CREATE OR REPLACE TEMP TABLE link_instr AS
SELECT la.link, min(lat.name) instr FROM link_attribute la JOIN link_attribute_type lat ON lat.id = la.attribute_type
WHERE lat.root = 14 GROUP BY 1""")

def credit_text(lt, a, b, title, instr, n, what="recording", year=None):
    y = f" ({year})" if year else ""
    if lt in (148, 44):
        verb = f"played {instr}" if instr else "played"
    elif lt in (149, 60):
        verb = "sang"
    elif lt in (141, 30):
        verb = "produced"
    else:
        verb = "performed"
    obj = f"{N(b)}'s \"{title}\"{y}" if verb == "produced" else f"on {N(b)}'s \"{title}\"{y}"
    more = f", and {n - 1} more" if n > 1 else ""
    return f"{N(a)} {verb} {obj}{more}."

# Recording-level credits
rows = q("""
SELECT l.link_type, lar.entity0 a, acu.artist b, count(*) n, min(r.name) title, min(li.instr) instr
FROM l_artist_recording lar
JOIN uid ON uid.id = lar.entity0
JOIN link l ON l.id = lar.link AND l.link_type IN (148,149,156,141)
JOIN recording r ON r.id = lar.entity1
JOIN acu ON acu.artist_credit = r.artist_credit
LEFT JOIN link_instr li ON li.link = lar.link
WHERE acu.artist <> lar.entity0 AND NOT regexp_matches(lower(r.name), 'remix|rmx|\\bmix\\b|\\bedit\\b')
GROUP BY 1,2,3""")
for lt, a, b, n, title, instr in rows:
    if a in members_of.get(b, {}) or b in members_of.get(a, {}):
        continue
    add("collab", a, b, credit_text(lt, a, b, title, instr, n), 2 * n + 4)
print("recording credits", len(rows), flush=True)

# Release-level credits (with year)
con.execute("""
CREATE OR REPLACE TEMP TABLE rel_year AS
SELECT release, min(y) y FROM (SELECT release, y FROM release_country UNION ALL SELECT release, y FROM release_unknown_country)
WHERE y IS NOT NULL GROUP BY 1""")
rows = q("""
SELECT l.link_type, lar.entity0 a, acu.artist b, count(*) n, arg_min(rl.name, coalesce(ry.y, 9999)) title,
       min(ry.y) y, min(li.instr) instr
FROM l_artist_release lar
JOIN uid ON uid.id = lar.entity0
JOIN link l ON l.id = lar.link AND l.link_type IN (44,60,51,30)
JOIN release rl ON rl.id = lar.entity1
JOIN acu ON acu.artist_credit = rl.artist_credit
LEFT JOIN rel_year ry ON ry.release = rl.id
LEFT JOIN link_instr li ON li.link = lar.link
WHERE acu.artist <> lar.entity0
GROUP BY 1,2,3""")
for lt, a, b, n, title, y, instr in rows:
    if a in members_of.get(b, {}) or b in members_of.get(a, {}):
        continue
    add("collab", a, b, credit_text(lt, a, b, title, instr, n, "release", y), 3 * n + 6)
print("release credits", len(rows), flush=True)

# Covers: recording -> work with "cover" attribute; original = artist with most non-cover recordings of the work
con.execute("""
CREATE OR REPLACE TEMP TABLE perf AS
SELECT lrw.entity0 rec, lrw.entity1 work,
       EXISTS (SELECT 1 FROM link_attribute la WHERE la.link = lrw.link AND la.attribute_type = 567) is_cover
FROM l_recording_work lrw JOIN link l ON l.id = lrw.link AND l.link_type = 278""")
con.execute("""
CREATE OR REPLACE TEMP TABLE writers AS
SELECT DISTINCT law.entity1 work, law.entity0 writer FROM l_artist_work law JOIN link l ON l.id = law.link
WHERE l.link_type IN (165, 167, 168)""")
con.execute("""
CREATE OR REPLACE TEMP TABLE writer_or_band AS
SELECT work, writer artist FROM writers
UNION SELECT w.work, m.band FROM writers w JOIN members m ON m.person = w.writer""")
# Original = a non-cover performer of the work who wrote it (or whose member wrote it); otherwise the writer.
con.execute("""
CREATE OR REPLACE TEMP TABLE work_orig AS
WITH perf_by AS (
  SELECT p.work, acn.artist, count(*) n FROM perf p JOIN recording r ON r.id = p.rec
  JOIN artist_credit_name acn ON acn.artist_credit = r.artist_credit
  JOIN writer_or_band wb ON wb.work = p.work AND wb.artist = acn.artist
  WHERE NOT p.is_cover GROUP BY 1, 2)
SELECT work, arg_max(artist, n) artist FROM perf_by GROUP BY 1
UNION ALL
SELECT w.work, min(w.writer) FROM writers w JOIN uid ON uid.id = w.writer
WHERE w.work NOT IN (SELECT work FROM perf_by) GROUP BY 1""")
rows = q("""
SELECT acu.artist coverer, wo.artist original, count(DISTINCT p.work) n,
       arg_max(w.name, wc.c) title
FROM perf p JOIN recording r ON r.id = p.rec
JOIN acu ON acu.artist_credit = r.artist_credit
JOIN work_orig wo ON wo.work = p.work JOIN uid ON uid.id = wo.artist
JOIN work w ON w.id = p.work
JOIN (SELECT work, count(*) c FROM perf WHERE is_cover GROUP BY 1) wc ON wc.work = p.work
WHERE p.is_cover AND acu.artist <> wo.artist
GROUP BY 1, 2""")
covered_count = collections.Counter(a for a, b, n, t in rows)
own = dict(q("""SELECT acu.artist, avg(CASE WHEN p.is_cover THEN 1.0 ELSE 0.0 END) FROM perf p JOIN recording r ON r.id = p.rec
                JOIN acu ON acu.artist_credit = r.artist_credit GROUP BY 1"""))
cover_act = {a for a, c in covered_count.items() if c > 20 and own.get(a, 0) > 0.9}
print("cover acts", len(cover_act), [N(a) for a in list(cover_act)[:15]], flush=True)
for a, b, n, title in rows:
    more = f" and {n - 1} more of their songs" if n > 1 else ""
    add("cover", a, b, f"{N(a)} covered {N(b)}'s \"{title}\"{more}.", n)
print("covers", len(rows), flush=True)

# Curated links from the hand-written starter data (preferred explanations)
if CURATED:
    src = open(CURATED).read()
    names = dict(re.findall(r'^\s{4}(\w+): \{ name: "((?:[^"\\]|\\.)*)"', src, re.M))
    by_name = {}
    for i, u in uni.items():
        k = u["name"].lower()
        if k not in by_name or u["users"] > uni[by_name[k]]["users"]:
            by_name[k] = i
    mapped = {k: by_name.get(v.lower()) for k, v in names.items()}
    cnt = 0
    for a, b, kind, text in re.findall(r'^\s+\["(\w+)", "(\w+)", "(collab|cover)", "((?:[^"\\]|\\.)*)"\]', src, re.M):
        ia, ib = mapped.get(a), mapped.get(b)
        if ia and ib:
            add(kind, ia, ib, json.loads('"' + text + '"'), 40, priority=True); cnt += 1
    print("curated links mapped", cnt, flush=True)

# ---------- 3. Adjacency ----------
collab = collections.defaultdict(dict)   # a -> {b: (n, texts)}
cover = collections.defaultdict(dict)
for (kind, a, b), e in edges.items():
    if kind == "collab":
        collab[a][b] = e; collab[b][a] = e
    else:
        # store both directions; text already says who covered whom
        # dir is from x's point of view: "o" = x covered y, "i" = y covered x, "b" = both
        for x, y, d in ((a, b, "o"), (b, a, "i")):
            prev = cover[x].get(y)
            if prev:
                cover[x][y] = {"n": prev["n"] + e["n"], "texts": prev["texts"] + e["texts"],
                               "dir": prev["dir"] if prev["dir"] == d else "b"}
            else:
                cover[x][y] = {"n": e["n"], "texts": list(e["texts"]), "dir": d}
print("edges", len(edges), flush=True)

def top_members(band, k=30):
    return sorted(members_of.get(band, {}), key=lambda p: -uni[p]["users"])[:k]

def rings(f):
    placed = {}
    def put(i, ring, texts, n, d=None):
        if i == f or i not in uni: return
        e = placed.get(i)
        if e is None:
            placed[i] = e = {"ring": ring, "texts": [], "score": 0, "dir": None}
        if d: e["dir"] = d if e["dir"] in (None, d) else "b"
        if ring < e["ring"]: e["ring"] = ring
        for t in texts:
            if t not in e["texts"]: e["texts"].append(t)
        e["score"] = max(e["score"], n)
    is_band = uni[f]["type"] in (2, 5, 6) or f in members_of
    if is_band:
        ms = top_members(f)
        for m in ms: put(m, 0.5, [members_of[f][m]], 99)
        for o, e in collab[f].items(): put(o, 1, e["texts"], e["n"])
        for m in ms:
            for o, e in collab[m].items():
                if o not in members_of.get(f, {}): put(o, 2, e["texts"], e["n"])
            for b2 in bands_of.get(m, {}):
                if b2 != f: put(b2, 2, [f"{N(m)} of {N(f)} was also a member of {N(b2)}."], 3)
        for o, e in cover[f].items(): put(o, 3, e["texts"], e["n"], e["dir"])
    else:
        bands = list(bands_of.get(f, {}))
        for o, e in collab[f].items(): put(o, 1, e["texts"], e["n"])
        for b in bands:
            put(b, 1, [bands_of[f][b]], 99)
            for m in top_members(b, 12):
                if m != f: put(m, 1, [f"{N(m)} was {N(f)}'s bandmate in {N(b)}."], 50)
        # No indirect ("via") connections for a person: only their own collaborations and covers.
        for o, e in cover[f].items(): put(o, 3, e["texts"], e["n"], e["dir"])
    out = {}
    for ring_key, ring in (("m", 0.5), ("1", 1), ("2", 2), ("3", 3)):
        items = [(i, e) for i, e in placed.items() if e["ring"] == ring]
        items.sort(key=lambda x: -(math.log2(1 + x[1]["score"]) + 1.5 * math.log10(uni[x[0]]["users"] + 10)
                                   - (4 if x[0] in cover_act else 0)))
        out[ring_key] = items[:MAXR[ring_key]]
    return out

# ---------- 4. Write ----------
ids = sorted(uni, key=lambda i: -uni[i]["users"])
keys = {}
for i in ids:
    g = uni[i]["gid"].replace("-", "")
    k = g[:8]
    n = 8
    while k in keys.values():
        n += 2; k = g[:n]
    keys[i] = k
pos = {i: p for p, i in enumerate(ids)}
os.makedirs(os.path.join(OUT, "s"), exist_ok=True)
shards = collections.defaultdict(dict)
total_entries = 0
for i in ids:
    r = rings(i)
    rec = {}
    for rk, items in r.items():
        if items:
            if rk == "3":   # cover entries carry their direction: [pos, "o"|"i"|"b", reasons...]
                rec[rk] = [[pos[o], e["dir"] or "b"] + e["texts"][:2] for o, e in items]
            else:
                rec[rk] = [[pos[o]] + e["texts"][:2] for o, e in items]
            total_entries += len(items)
    shards[pos[i] % SHARDS][keys[i]] = rec
TYPES = {1: "p", 2: "b", 5: "b", 6: "b"}
start = next((keys[i] for i in ids if uni[i]["gid"] == "b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d"), keys[ids[0]])
index = {"start": start, "shards": SHARDS, "show": SHOW,
         "artists": [[keys[i], uni[i]["name"], "b" if (uni[i]["type"] in (2, 5, 6) or i in members_of) else "p", uni[i]["comment"]] for i in ids]}
with open(os.path.join(OUT, "index.json"), "w") as fh:
    json.dump(index, fh, ensure_ascii=False, separators=(",", ":"))
size = 0
for s, data in shards.items():
    # gzip, then base64 so the shard is a plain-text file any static host will serve
    path = os.path.join(OUT, "s", f"{s:03d}.txt")
    raw = gzip.compress(json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8"), 9)
    with open(path, "w") as fh:
        fh.write(base64.b64encode(raw).decode("ascii"))
    size += os.path.getsize(path)
print("artists", len(ids), "entries", total_entries, "shard bytes", size, "index bytes", os.path.getsize(os.path.join(OUT, "index.json")))
