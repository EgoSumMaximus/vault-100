"""Roll Bitstamp 1-minute BTC/USD data up into the 15-minute candles tools/breed.mjs reads.

  git clone --depth 1 https://github.com/ff137/bitstamp-btcusd-minute-data bitstamp
  python3 tools/make-candles.py bitstamp/data/updates/btcusd_bitstamp_1min_latest.csv data/btc15.json
"""
import csv, json, sys

src, out = sys.argv[1], sys.argv[2]
g = 900
buckets = {}
with open(src) as f:
    r = csv.reader(f)
    next(r)
    for ts, o, h, l, c, v in r:
        t = int(float(ts)); b = t - t % g
        x = buckets.get(b)
        if x is None:
            buckets[b] = [t, float(c), float(v)]
        else:
            if t >= x[0]:
                x[0] = t; x[1] = float(c)
            x[2] += float(v)
ks = sorted(buckets)
close, vol, last = [], [], None
for b in range(ks[0], ks[-1], g):  # the last bucket may be incomplete, so it is left out
    if b in buckets:
        last = buckets[b][1]
        close.append(round(last, 2)); vol.append(round(buckets[b][2], 4))
    else:  # no trades that quarter hour: carry the price forward
        close.append(round(last, 2)); vol.append(0)
json.dump({"t0": ks[0], "g": g, "c": close, "v": vol}, open(out, "w"))
print(len(close), "candles")
