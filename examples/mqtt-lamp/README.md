# mqtt-lamp

A lamp on GPIO2 driven over MQTT. The board connects to `mqtt.example.com`
over TLS with a login, follows `on` and `off` on `home/lamp/set`, publishes
its state to `home/lamp/state` (retained), and announces itself with a
retained `online` on `home/lamp/status`, with a will of `offline` there for
when it disappears. The button on GPIO4 toggles the lamp. A lost connection
is tried again after 1, 2, 4 ... 30 s.

On the bench, `mqtt.example.com` leads to the bench's broker, with a
certificate from the project's test CA. The tests (`tests/test_lamp.py`):

- the CONNECT: client id, login, keep-alive and will; then `online`, the
  subscription and the first state;
- a command switches the lamp, and the new state follows within 100 ms;
- a retained command is followed as soon as the board subscribes;
- an unknown command is ignored;
- the button toggles the lamp and the state is published;
- `when.broker.drop()`: the broker sends the will, and the board comes back
  with `online`;
- `when.broker.fail("timeout")`: the broker stops answering, and the board's
  keep-alive notices;
- `when.broker.fail(3)`: every CONNECT is refused, and the board waits
  1, 2, 4, 8 s between tries.

For the real board, copy `include/secrets.example.h` to `include/secrets.h`.

```sh
pip install "esp-test-bench[parallel]"
pytest -n auto tests
```
