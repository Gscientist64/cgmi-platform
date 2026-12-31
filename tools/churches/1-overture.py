import duckdb, json, urllib.request, re, time
x=urllib.request.urlopen("https://overturemaps-us-west-2.s3.amazonaws.com/?list-type=2&prefix=release/&delimiter=/").read().decode()
rel=sorted(set(re.findall(r"release/(\d[^/<]*)/",x)))[-1]; t=time.time()
c=duckdb.connect(); c.execute("INSTALL httpfs; LOAD httpfs; SET s3_region='us-west-2'; SET memory_limit='900MB'; SET threads=4;")
r=c.execute(f"""SELECT id, names.primary AS name, confidence, addresses[1].freeform AS street, addresses[1].locality AS city, addresses[1].region AS state, bbox.xmin AS lon, bbox.ymin AS lat, list_transform(sources, lambda s: s.dataset) AS src
 FROM read_parquet('s3://overturemaps-us-west-2/release/{rel}/theme=places/type=place/*', hive_partitioning=1)
 WHERE bbox.xmin BETWEEN 2.6 AND 14.7 AND bbox.ymin BETWEEN 4.2 AND 13.9 AND (names.primary ILIKE '%church of god mission%' OR names.primary ILIKE '%cgmi%' OR names.primary ILIKE '%c.g.m%' OR names.primary ILIKE '%god mission int%')""")
cols=[d[0] for d in r.description]; rows=[dict(zip(cols,v)) for v in r.fetchall()]
json.dump({"release":rel,"rows":rows},open("/work/overture.json","w"),default=str); print(rel,len(rows),"rows",round(time.time()-t),"s")
