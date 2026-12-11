import duckdb, json, time, urllib.request, sys
con=duckdb.connect('/home/user/mbdata/mb.duckdb')
gids=[r[0] for r in con.execute("select a.gid from artist_reccount c join artist a on a.id=c.artist where c.n>=20").fetchall()]
print(len(gids), flush=True)
out=[]; B=1000; i=0
while i < len(gids):
    batch=gids[i:i+B]
    req=urllib.request.Request('https://api.listenbrainz.org/1/popularity/artist',data=json.dumps({'artist_mbids':batch}).encode(),headers={'Content-Type':'application/json','User-Agent':'music-connections-importer/0.1'})
    try:
        resp=urllib.request.urlopen(req, timeout=60)
        rows=json.load(resp)
        for r in rows:
            if r.get('total_listen_count'): out.append((r['artist_mbid'], r['total_listen_count'], r.get('total_user_count') or 0))
        i+=B
        rem=int(resp.headers.get('X-RateLimit-Remaining','5'))
        if rem<=1: time.sleep(int(resp.headers.get('X-RateLimit-Reset-In','10'))+1)
    except urllib.error.HTTPError as e:
        if e.code==429: time.sleep(int(e.headers.get('X-RateLimit-Reset-In','10'))+1); continue
        print('err',e.code,i, flush=True); time.sleep(5)
    if (i//B)%50==0: print(i, len(out), flush=True)
open('/home/user/build/pop.tsv','w').write(''.join(f'{a}\t{b}\t{c}\n' for a,b,c in out))
con.execute("CREATE OR REPLACE TABLE popularity AS SELECT * FROM read_csv('/home/user/build/pop.tsv', delim='\t', header=false, columns={'gid':'VARCHAR','listens':'BIGINT','users':'BIGINT'})")
print('done', len(out))
