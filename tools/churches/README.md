# Real churches for the branch finder

Makes `cgmi-core/src/places/churches.json` from open public map data. Run it only to refresh the list. It needs no account.

Collected on 31/12/2026 from Overture Maps release 2026-12-16.0 (places data by Meta and others, CDLA Permissive 2.0) and OpenStreetMap (© contributors, ODbL). Entries whose `source` is OpenStreetMap, and the states and streets used in the checks, are under the ODbL. The app credits both.

In Git Bash, in an empty working folder (`$T` is this folder):

```bash
MSYS_NO_PATHCONV=1 docker run --rm -v "$(cygpath -m "$PWD"):/work" -v "$(cygpath -m "$T"):/t:ro" python:3.13-slim sh -c "pip install -q duckdb && python /t/1-overture.py"
curl -A "church-finder/1.0" --data-urlencode "data@$T/openstreetmap.txt" -o openstreetmap.json https://overpass-api.de/api/interpreter
node "$T/2-look-up.mjs"   # one address check a second, as the map service asks: about 3 minutes
node "$T/3-clean.mjs"     # prints every church: read the list, then copy churches.json into cgmi-core/src/places
```

What `3-clean.mjs` does: drops churches of other names (such as Christ Apostolic Church of God Mission), joins repeats, and grades each position.

- **good:** a church marked in OpenStreetMap, or the pin falls on the street in the address.
- **rough:** likely, but not proven.
- **none:** the pin contradicts the address or is only the middle of a town. The app shows the address and no distance.

Its lists of names were written by hand from reading the results, so look at them again after a refresh.
