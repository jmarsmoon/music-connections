# Music Connections

An interactive map of connections between bands and artists. One band or artist sits in the center; around it are:

- **Members** (inner ring, for bands)
- **1st degree**: artists who collaborated directly with the focus (for a person: also their bands and bandmates)
- **2nd degree**: artists who collaborated with an individual member of the focus band
- **3rd degree**: covers, in either direction

Hover over a name to see how it is connected. Click a name to make it the new center. "Show more" reveals extra connections on crowded rings.

## Data

The dataset covers the 10,000 most-listened-to artists (by ListenBrainz listener counts) plus every member of those bands, about 42,000 artists in total.
Connections come from the MusicBrainz database: band memberships, artist-to-artist relationships, recording and release credits
(who played, sang on or produced what), joint credits, and recordings marked as covers. Hand-written explanations from
`tools/curated.js` take priority where they exist.

- `data/index.json`: every artist as `[key, name, "b"|"p", disambiguation]`, sorted by popularity
- `data/s/NNN.txt`: 128 shards of precomputed rings per artist (gzip-compressed JSON, base64-encoded)

## Rebuilding the data

1. Download `mbdump.tar.bz2` from https://data.metabrainz.org/pub/musicbrainz/data/fullexport/ and extract the tables listed in `tools/load.py`.
2. `python3 tools/load.py` loads them into DuckDB.
3. `python3 tools/pop.py` fetches listener counts from ListenBrainz.
4. `python3 tools/build.py data tools/curated.js` writes the site data. Set `TOP_N` to change the number of artists.

Data: MusicBrainz (CC0) and ListenBrainz.
