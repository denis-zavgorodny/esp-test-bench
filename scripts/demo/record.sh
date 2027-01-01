#!/bin/bash
# Records docs/assets/demo.svg again. Needs PlatformIO, esp-test-bench
# installed from PyPI (so paths read site-packages), and in the same
# environment: pip install asciinema termtosvg
set -euo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# examples/blink with its first test only, so the file fits on the screen.
cp -R "$repo/examples/blink" "$work/blink"
rm -rf "$work/blink/.pytest_cache" "$work/blink/.esp-test-bench/reports"
python3 - "$work/blink/tests/test_blink.py" <<'PY'
import sys
path = sys.argv[1]
text = open(path).read()
open(path, "w").write(text.split("\n\n\n# --8<--")[0].rstrip() + "\n")
PY
(cd "$work/blink" && pytest -q tests >/dev/null) # build the firmware before recording

asciinema rec --overwrite -q -i 1.2 --cols 100 --rows 36 \
  -c "bash '$repo/scripts/demo/session.sh' '$work/blink'" "$work/raw.cast" </dev/null >/dev/null

# Machine-specific paths out, as a reader would see them at home.
python3 - "$work/raw.cast" "$work/demo.cast" "$work/blink" "$(python3 -c 'import sys; print(sys.prefix)')" <<'PY'
import json, sys
src, dst, project, prefix = sys.argv[1:]
lines = open(src).read().splitlines()
header = json.loads(lines[0])
for key in ("env", "timestamp"):
    header.pop(key, None)
out = [json.dumps(header)]
for line in lines[1:]:
    t, kind, data = json.loads(line)
    out.append(json.dumps([t, kind, data.replace(project, "~/blink").replace(prefix, "~/.venv")]))
open(dst, "w").write("\n".join(out) + "\n")
PY

termtosvg render "$work/demo.cast" "$repo/docs/assets/demo.svg" -t base16_default_dark -D 6000 -M 6000
