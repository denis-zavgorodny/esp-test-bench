"""Measures what one bridge message costs (not collected by pytest)."""
import time

from esp_test_bench import Host

with Host() as host:
    host.call("ping")
    n = 5000
    t = time.perf_counter()
    for _ in range(n):
        host.call("ping")
    per = (time.perf_counter() - t) / n * 1e6
    print(f"bridge round trip: {per:.0f} µs per message ({n} pings)")
    print(f"a step per message would add {per * 60000 / 1e6:.1f} s per emulated minute at 1 ms steps")
