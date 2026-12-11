import duckdb, sys
D="/home/user/mbdata/mbdump/"
con=duckdb.connect("/home/user/mbdata/mb.duckdb")
con.execute("SET threads=4; SET memory_limit='11GB'; SET preserve_insertion_order=false;")
def load(name, cols, keep=None):
    colspec=", ".join(f"'{c}': '{t}'" for c,t in cols)
    sel=", ".join(keep or [c for c,_ in cols])
    con.execute(f"DROP TABLE IF EXISTS {name}")
    con.execute(f"""CREATE TABLE {name} AS SELECT {sel} FROM read_csv('{D}{name}', delim='\t', header=false, quote='', escape='', nullstr='\\N', columns={{{colspec}}}, ignore_errors=true, parallel=true)""")
    print(name, con.execute(f"select count(*) from {name}").fetchone()[0], flush=True)
V='VARCHAR'; I='BIGINT'
load("artist",[("id",I),("gid",V),("name",V),("sort_name",V),("byear",I),("bm",I),("bd",I),("eyear",I),("em",I),("ed",I),("type",I),("area",I),("gender",I),("comment",V),("ep",I),("lu",V),("ended",V),("ba",I),("ea",I)],["id","gid","name","type","comment","byear","eyear"])
load("link",[("id",I),("link_type",I),("byear",I),("bm",I),("bd",I),("eyear",I),("em",I),("ed",I),("ac",I),("created",V),("ended",V)],["id","link_type","byear","eyear"])
load("link_attribute",[("link",I),("attribute_type",I),("created",V)],["link","attribute_type"])
load("link_attribute_type",[("id",I),("parent",I),("root",I),("co",I),("gid",V),("name",V),("descr",V),("lu",V)],["id","root","name"])
for t in ["l_artist_artist","l_artist_recording","l_recording_work","l_artist_release","l_artist_work"]:
    load(t,[("id",I),("link",I),("entity0",I),("entity1",I),("ep",I),("lu",V),("lo",I),("c0",V),("c1",V)],["link","entity0","entity1"])
load("artist_credit_name",[("artist_credit",I),("position",I),("artist",I),("name",V),("join_phrase",V)],["artist_credit","artist"])
load("recording",[("id",I),("gid",V),("name",V),("artist_credit",I),("length",I),("comment",V),("ep",I),("lu",V),("video",V)],["id","name","artist_credit"])
load("release",[("id",I),("gid",V),("name",V),("artist_credit",I),("release_group",I),("status",I),("packaging",I),("language",I),("script",I),("barcode",V),("comment",V),("ep",I),("quality",I),("lu",V)],["id","name","artist_credit","release_group"])
load("release_country",[("release",I),("country",I),("y",I),("m",I),("d",I)],["release","y"])
load("release_unknown_country",[("release",I),("y",I),("m",I),("d",I)],["release","y"])
load("work",[("id",I),("gid",V),("name",V),("type",I),("comment",V),("ep",I),("lu",V)],["id","name"])
