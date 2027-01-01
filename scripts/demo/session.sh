#!/bin/bash
# The session recorded for docs/assets/demo.svg: it types each command, then
# runs it in the project given as $1 (a copy of examples/blink, see record.sh).
cd "$1"
export COLUMNS=100
prompt() { printf '\033[1;32m~/blink\033[0m $ '; }
type_out() { local s="$1"; for ((i = 0; i < ${#s}; i++)); do printf '%s' "${s:i:1}"; sleep 0.035; done; sleep 0.4; echo; }
run() { prompt; type_out "$1"; eval "$1"; sleep 1.2; }
say() { prompt; type_out "$1"; }

run "cat tests/test_blink.py"
run "pytest -q tests"
say "# a bug: the LED blinks every 900 ms instead of once a second"
run "perl -pi -e 's/SLOW_MS = 1000/SLOW_MS = 900/' src/main.cpp"
run "pytest -q -rN --tb=line tests"
sleep 4
