"""The Arrange / Act / Assert rules, on a fake host: no engine needed."""

from datetime import datetime, timedelta, timezone

import pytest

from esp_test_bench import ArrangeError, PhaseError, parts, services
from esp_test_bench.description import Description, image
from esp_test_bench.host import BenchTimeout
from esp_test_bench.runtime import Run, TestBench


class FakeHost:
    """Records happen when emulated time reaches them; phase marks go in after them,
    as on the real host."""

    def __init__(self, records=(), timeout=False):
        self.calls = []
        self.pending = sorted(records, key=lambda r: r["at"])
        self.log = []
        self.timeout = timeout
        self.now = 0

    def _happen(self):
        while self.pending and self.pending[0]["at"] <= self.now:
            self.log.append(self.pending.pop(0))

    def call(self, method, **params):
        self.calls.append((method, params))
        if method == "now":
            return self.now
        if method == "run":
            self.now += params["us"]
            self._happen()
        if method == "phase":
            self._happen()
            self.log.append({"at": self.now, "kind": "phase", "phase": params["name"]})
        if method == "run_until":
            if self.timeout:
                raise BenchTimeout("not seen", "BenchTimeout")
            return {}
        if method == "recording":
            self._happen()
            return self.log
        if method == "start":
            return {"chip": "esp32"}
        return None


def make(records=(), multi_act=None, timeout=False):
    d = Description()
    d.board("esp32", firmware=image("merged.bin"))
    d.part("button", parts.Button(pin=4))
    d.part("led", parts.Led(pin=2))
    d.service("api", services.Https("10.0.2.1"))
    host = FakeHost(records, timeout)
    run = Run(host, d, multi_act)
    return TestBench(run), run, host


def request(at, body='{"count":1}'):
    return {"at": at, "kind": "http_request", "service": "api", "method": "POST", "path": "/presses",
            "headers": {}, "body": body}


def test_the_usual_test_passes():
    bench, run, host = make([request(1_500_000)])
    with bench.arrange() as given:
        given.api.respond("POST", "/presses")
        given.boot()
    with bench.act() as when:
        when.button.click("200ms")
        when.run_for("3s")
    with bench.assert_() as then:
        then.api.received("POST", "/presses", json={"count": 1}, within="3s")
    run.finish()
    assert ("set_pin", {"pin": 4, "level": True}) in host.calls  # released at boot: active low


def test_nothing_is_offered_outside_the_phases():
    bench, _, _ = make()
    with pytest.raises(PhaseError, match="outside a phase"):
        bench.boot()


def test_assert_cannot_move_time_or_apply_stimuli():
    bench, _, _ = make()
    with bench.arrange() as given:
        given.boot()
    with bench.act():
        pass
    with pytest.raises(PhaseError):  # the block checks nothing after the refusals below
        with bench.assert_() as then:
            with pytest.raises(PhaseError, match="run_for belongs to act"):
                then.run_for("1s")
            with pytest.raises(PhaseError, match="button.press belongs to act"):
                then.button.press()


def test_act_cannot_configure_services():
    bench, _, _ = make()
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        with pytest.raises(PhaseError, match="api.respond belongs to arrange"):
            when.api.respond("POST", "/presses")


def test_act_needs_a_booted_board():
    bench, _, _ = make()
    with pytest.raises(PhaseError, match="given.boot"):
        with bench.act():
            pass


def test_a_second_act_needs_multi_act_with_a_reason():
    bench, _, _ = make([request(500_000)])
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        when.run_for("1s")
    with bench.assert_() as then:
        then.api.received("POST", "/presses")
    with pytest.raises(PhaseError, match="multi_act"):
        with bench.act():
            pass


def test_multi_act_allows_act_assert_pairs():
    bench, run, _ = make([request(1)], multi_act="outage, then recovery")
    with bench.arrange() as given:
        given.boot()
    for _ in range(2):
        with bench.act() as when:
            when.button.click()
        with bench.assert_() as then:
            then.button.presses()
    run.finish()


def test_an_assert_that_checks_nothing_fails():
    bench, _, _ = make()
    with bench.arrange() as given:
        given.boot()
    with bench.act():
        pass
    with pytest.raises(PhaseError, match="no assertions"):
        with bench.assert_():
            pass


def test_a_test_without_assert_fails():
    bench, run, _ = make()
    with bench.arrange() as given:
        given.boot()
    with bench.act():
        pass
    with pytest.raises(PhaseError, match="no assertions"):
        run.finish()


def test_arrange_that_never_gets_ready_is_an_arrange_error():
    bench, _, _ = make(timeout=True)
    with pytest.raises(ArrangeError, match="Wi-Fi connected"):
        with bench.arrange() as given:
            given.boot(until=given.serial.line("Wi-Fi connected"), timeout="10s")


def test_received_within_counts_from_the_first_stimulus():
    bench, _, host = make([request(5_000_000)])
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        when.run_for("1s")      # no stimulus yet
        when.button.click()     # first stimulus at 1 s
        when.run_for("5s")
    with pytest.raises(AssertionError, match="within 3s of the first stimulus"):
        with bench.assert_() as then:
            then.api.received("POST", "/presses", within="3s")  # the request came 4 s after it


def test_two_parts_cannot_drive_one_pin():
    d = Description()
    d.part("a", parts.Button(pin=4))
    with pytest.raises(ValueError, match="both drive GPIO4"):
        d.part("b", parts.DigitalSource(pin=4))


def test_run_until_in_act_does_not_judge_and_assert_mentions_it():
    bench, _, host = make([], timeout=True)
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        assert when.run_until(when.serial.line("Wi-Fi connected"), timeout="10s") is None
    assert ("note", {"text": "run_until(a serial line containing 'Wi-Fi connected') gave up after 10s"}) in host.calls
    with pytest.raises(AssertionError, match=r"(?s)did not receive.*gave up after 10s"):
        with bench.assert_() as then:
            then.api.received("POST", "/presses")


def test_a_firmware_fault_is_its_own_error():
    from esp_test_bench import FirmwareFault

    bench, _, host = make()
    original = host.call

    def call(method, **params):
        if method == "run":
            raise FirmwareFault("the firmware faulted at 1.000 s emulated", "abort() at main.cpp:42", 1_000_000)
        return original(method, **params)

    host.call = call
    with bench.arrange() as given:
        given.boot()
    with pytest.raises(FirmwareFault) as fault:
        with bench.act() as when:
            when.run_for("2s")
    assert "main.cpp:42" in fault.value.report


def test_what_ended_arrange_is_not_part_of_the_act():
    # The request boot(until=...) waited for has the act's start time, but came before it.
    bench, _, host = make([request(0, body='{"count":0}'), request(2_000_000)])
    with bench.arrange() as given:
        given.boot(until=given.api.received("POST", "/presses"))
    with bench.act() as when:
        when.run_for("3s")
    with bench.assert_() as then:
        assert len(then.api.requests("POST", "/presses")) == 1
        then.api.never("POST", "/presses", json={"count": 0})


def test_received_matches_headers_by_name_in_any_case():
    bench, _, _ = make([dict(request(500_000), headers={"api-key": "secret", "content-type": "application/json"})])
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        when.run_for("1s")
    with bench.assert_() as then:
        then.api.received("POST", "/presses", headers={"API-KEY": "secret"})
        then.api.never("POST", "/presses", headers={"api-key": "other"})
        with pytest.raises(AssertionError, match=r"(?s)with headers.*headers \{'API-KEY': 'secret'\}"):
            then.api.received("POST", "/presses", headers={"API-KEY": "wrong"})


def led(at, level):
    return {"at": at, "kind": "pin", "pin": 2, "level": level, "by": "firmware"}


def blinking(on_us, period_us, until_us, start_us=0):
    records = []
    for t in range(start_us, until_us, period_us):
        records += [led(t, True), led(t + on_us, False)]
    return records


def run_led(records, act_s="6s"):
    bench, _, _ = make(records)
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        when.run_for(act_s)
    return bench


def test_is_blink_accepts_a_steady_blink():
    bench = run_led(blinking(100_000, 2_000_000, 6_000_000))
    with bench.assert_() as then:
        then.led.pattern(over="4s").is_blink(on="100ms", period="2s", tolerance="5%")


def test_is_blink_reports_what_it_measured():
    bench = run_led(blinking(300_000, 1_000_000, 6_000_000))
    with pytest.raises(AssertionError, match=r"is on for 300 ms, expected 100 ms"):
        with bench.assert_() as then:
            then.led.pattern(over="4s").is_blink(on="100ms", period="2s")
    bench = run_led([led(0, True)])
    with pytest.raises(AssertionError, match=r"does not blink: it turns on 0 time\(s\) and ends on"):
        with bench.assert_() as then:
            then.led.pattern(over="4s").is_blink(on="100ms", period="2s")


def test_is_blink_needs_the_whole_window():
    # Blinks until 4.5 s, then stays off: the last 4 s are not all a blink.
    bench = run_led(blinking(100_000, 1_000_000, 4_500_000))
    with pytest.raises(AssertionError, match="blinks only part of the time"):
        with bench.assert_() as then:
            then.led.pattern(over="4s").is_blink(on="100ms", period="1s", tolerance="10%")


def test_pattern_cannot_be_longer_than_the_act():
    bench = run_led([], act_s="2s")
    with pytest.raises(ValueError, match="longer than the act"):
        with bench.assert_() as then:
            then.led.pattern(over="4s")


def test_a_service_with_the_foreign_ca_asks_the_host_for_it():
    d = Description()
    d.board("esp32", firmware=image("merged.bin"))
    d.service("good", services.Https("10.0.2.1", ca=d.test_ca))
    d.service("evil", services.Https("10.0.2.2", ca=d.foreign_ca))
    specs = {s["name"]: s["tls"] for s in d.start_params()["services"]}
    assert specs == {"good": "auto", "evil": "foreign"}
    with pytest.raises(ValueError, match="b.test_ca or b.foreign_ca"):
        services.Https("10.0.2.1", ca="my-ca.pem")


def test_a_service_by_host_name_is_found_through_the_bench_dns():
    d = Description()
    d.board("esp32", firmware=image("merged.bin"))
    d.service("api", services.Https("API.Example.com"))
    d.service("plain", services.Https("api.example.com", port=8080))
    d.service("byip", services.Https("10.0.2.1"))
    specs = {s["name"]: (s.get("host"), s.get("ip"), s["port"]) for s in d.start_params()["services"]}
    assert specs == {"api": ("api.example.com", None, 443), "plain": ("api.example.com", None, 8080),
                     "byip": (None, "10.0.2.1", 443)}


@pytest.mark.parametrize("host, error", [
    ("https://api.example.com/x", "not a URL"),
    ("api.example.com:8443", "port=..."),
    ("api_example.com", "not a host name"),
    ("-api.example.com", "not a host name"),
    ("", "not a host name"),
])
def test_a_host_name_must_be_one(host, error):
    with pytest.raises(ValueError, match=error):
        services.Https(host)


def test_two_services_cannot_share_a_host_and_port():
    d = Description()
    d.service("api", services.Https("api.example.com"))
    with pytest.raises(ValueError, match="both at api.example.com:443"):
        d.service("again", services.Https("API.example.com"))


def test_tls_refused_needs_a_broken_off_handshake():
    failed = {"at": 500_000, "kind": "tls_handshake_failed", "service": "api", "reason": "ERR_SSL_TLSV1_ALERT_UNKNOWN_CA"}
    bench, _, _ = make([failed])
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        when.run_for("1s")
    with bench.assert_() as then:
        assert then.api.tls_refused()["reason"].endswith("UNKNOWN_CA")
        then.api.never("POST", "/presses")

    bench, _, _ = make([request(500_000)])
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        when.run_for("1s")
    with pytest.raises(AssertionError, match="no TLS handshake with api was broken off"):
        with bench.assert_() as then:
            then.api.tls_refused()


def restart(at, reason):
    return {"at": at, "kind": "restart", "reason": reason}


def test_board_power_and_reset_reach_the_host_as_stimuli():
    bench, run, host = make([restart(1_500_000, "power_on")])
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        when.board.power_cycle(off="1s")
        when.run_for("1s")
        when.board.reset()
    calls = [(m, p) for m, p in host.calls if m in ("power", "reset", "run")]
    assert calls[:3] == [("power", {"on": False}), ("run", {"us": 1_000_000}), ("power", {"on": True})]
    assert ("reset", {}) in calls
    assert run.first_stimulus_us == 0
    with bench.assert_() as then:
        then.board.restarted(reason="power_on", within="2s")
        assert [r["reason"] for r in then.board.restarts()] == ["power_on"]
        with pytest.raises(AssertionError, match="did not restart with reason software"):
            then.board.restarted(reason="software")
        with pytest.raises(AssertionError, match=r"restarted \(power_on\) 1.500 s after"):
            then.board.never_restarted()
        with pytest.raises(ValueError, match="one of software, power_on"):
            then.board.restarted(reason="watchdog")


def test_board_is_a_reserved_name():
    d = Description()
    with pytest.raises(ValueError):
        d.part("board", parts.Led(pin=2))


@pytest.mark.parametrize("chip, pin, error", [
    ("esp32c3", 25, "the esp32c3 has no GPIO25"),
    ("esp32s3", 23, "the esp32s3 has no GPIO23"),
    ("esp32s3", 27, "GPIO27 of the esp32s3 wires its SPI flash"),
    ("esp32", 6, "GPIO6 of the esp32 wires its SPI flash"),
])
def test_a_part_on_a_pin_the_chip_does_not_offer_is_refused(chip, pin, error):
    d = Description()
    d.board(chip, firmware={"kind": "image", "chip": chip, "flash": "x"})
    with pytest.raises(ValueError, match=error):
        d.part("led", parts.Led(pin=pin))


def test_a_chip_the_bench_does_not_run_is_refused():
    with pytest.raises(ValueError, match="the bench runs esp32, esp32s3, esp32c3"):
        Description().board("esp32c6", firmware={})


def make_ntp(records=()):
    d = Description()
    d.board("esp32", firmware=image("merged.bin"))
    d.service("ntp", services.Ntp())
    host = FakeHost(records)
    run = Run(host, d, None)
    return TestBench(run), run, host, d


def ntp_query(at, time=1_780_315_200_000, service="ntp"):
    return {"at": at, "kind": "ntp", "service": service, "time": time}


def test_the_time_server_clock_is_set_before_boot_and_moved_in_act():
    bench, _, host, d = make_ntp([ntp_query(1_500_000)])
    with bench.arrange() as given:
        given.ntp.time("2026-03-29T00:59:30Z")
        given.boot()
    start = next(p for m, p in host.calls if m == "start")
    assert start["services"] == [{"type": "ntp", "name": "ntp", "port": 123, "host": "pool.ntp.org",
                                  "time_ms": 1_774_745_970_000}]
    with bench.act() as when:
        when.ntp.time(datetime(2026, 3, 29, 3, 0, tzinfo=timezone(timedelta(hours=3))))
        when.run_for("2s")
    assert ("service_set", {"name": "ntp", "time_ms": 1_774_742_400_000}) in host.calls
    with bench.assert_() as then:
        assert then.ntp.queried(within="2s")["time"] == 1_780_315_200_000
        assert len(then.ntp.queries()) == 1


def test_a_time_server_that_was_not_asked_fails_queried():
    bench, _, host, _ = make_ntp()
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        when.ntp.fail("timeout")
        when.run_for("1s")
    assert ("service_set", {"name": "ntp", "failure": "timeout"}) in host.calls
    with pytest.raises(AssertionError, match="did not ask ntp for the time"):
        with bench.assert_() as then:
            then.ntp.queried()


def test_a_time_server_recovers_after_failing():
    bench, _, host, _ = make_ntp()
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        when.ntp.fail("timeout")
        when.run_for("1s")
        when.ntp.recover()
        when.run_for("1s")
    sets = [p for m, p in host.calls if m == "service_set"]
    assert sets == [{"name": "ntp", "failure": "timeout"}, {"name": "ntp", "failure": None}]


def test_never_fails_when_the_firmware_asked_for_the_time():
    bench, _, _, _ = make_ntp([ntp_query(500_000, time=None)])
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        when.run_for("1s")
    with pytest.raises(AssertionError, match="asked ntp for the time 1 time"):
        with bench.assert_() as then:
            then.ntp.never()


@pytest.mark.parametrize("when, error", [
    ("2026-03-29T00:59:30", "no time zone"),
    ("29.03.2026", "not an ISO 8601 time"),
    (1774745970, "datetime or an ISO 8601 string"),
])
def test_a_time_needs_a_zone_and_a_format(when, error):
    bench, _, _, _ = make_ntp()
    with pytest.raises((ValueError, TypeError), match=error):
        with bench.arrange() as given:
            given.ntp.time(when)


def test_a_time_server_can_only_time_out():
    bench, _, _, _ = make_ntp()
    with pytest.raises(ValueError, match='only fail with "timeout"'):
        with bench.arrange() as given:
            given.boot()
        with bench.act() as when:
            when.ntp.fail(500)


def test_ntp_lines_in_the_timeline():
    from esp_test_bench.report import _line
    assert _line(ntp_query(0, time=1_780_315_203_500), {}) == "ntp       asked for the time: answered 2026-06-01T12:00:03Z"
    assert _line(ntp_query(0, time=None), {}) == "ntp       asked for the time: no answer"


def make_mqtt(records=(), **broker):
    d = Description()
    d.board("esp32", firmware=image("merged.bin"))
    d.service("broker", services.Mqtt("mqtt.example.com", **broker))
    host = FakeHost(records)
    return TestBench(Run(host, d, None)), host


def mqtt_publish(at, topic, payload, by="firmware", qos=0, retain=False, client_id="lamp"):
    return {"at": at, "kind": "mqtt_publish", "service": "broker", "by": by, "client_id": client_id,
            "topic": topic, "payload": payload, "qos": qos, "retain": retain}


def mqtt_connect(at, code=0, will=None):
    return {"at": at, "kind": "mqtt_connect", "service": "broker", "client_id": "lamp", "protocol": "MQTT 4",
            "clean": True, "keepalive_s": 15, "username": "lamp", "will": will, "return_code": code}


def test_the_broker_spec_holds_port_tls_login_and_retained_messages():
    bench, host = make_mqtt(ca=services.TEST_CA, username="lamp", password="secret")
    with bench.arrange() as given:
        given.broker.retained("home/lamp/set", "on")
        given.broker.retained("home/lamp/config", json={"level": 3}, qos=1)
        given.boot()
    start = next(p for m, p in host.calls if m == "start")
    assert start["services"] == [{
        "type": "mqtt", "name": "broker", "port": 8883, "host": "mqtt.example.com", "tls": "auto",
        "username": "lamp", "password": "secret",
        "retained": [{"topic": "home/lamp/set", "qos": 0, "retain": True, "payload": "on"},
                     {"topic": "home/lamp/config", "qos": 1, "retain": True, "payload": '{"level": 3}'}]}]
    assert make_mqtt()[0]._run.description.models["broker"].spec()["port"] == 1883


def test_act_publishes_drops_and_fails_the_broker():
    bench, host = make_mqtt()
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        when.broker.publish("home/lamp/set", b"\x01\x02", qos=1)
        when.broker.drop()
        when.broker.fail("down")
        when.broker.recover()
        when.run_for("1s")
    sets = [p for m, p in host.calls if m == "service_set"]
    assert sets == [
        {"name": "broker", "publish": {"topic": "home/lamp/set", "qos": 1, "retain": False, "payload_hex": "0102"}},
        {"name": "broker", "drop": True},
        {"name": "broker", "failure": "down"},
        {"name": "broker", "failure": None},
    ]


@pytest.mark.parametrize("call, error", [
    (lambda w: w.broker.publish("home/+/set", "on"), "without wildcards"),
    (lambda w: w.broker.publish("home/lamp/set"), "give the payload"),
    (lambda w: w.broker.publish("home/lamp/set", "on", qos=3), "0, 1 or 2"),
    (lambda w: w.broker.fail(500), "CONNACK return code"),
])
def test_broker_stimuli_are_checked(call, error):
    bench, _ = make_mqtt()
    with pytest.raises(ValueError, match=error):
        with bench.arrange() as given:
            given.boot()
        with bench.act() as when:
            call(when)


def test_published_matches_topic_payload_json_and_within():
    records = [mqtt_publish(200_000, "home/lamp/state", '{"on": true, "level": 3}', retain=True),
               mqtt_publish(900_000, "home/lamp/state", "off")]
    bench, _ = make_mqtt(records)
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        when.run_for("1s")
    with bench.assert_() as then:
        then.broker.published("home/lamp/state", json={"on": True}, retain=True, within="500ms")
        then.broker.published("home/lamp/state", "off")
        then.broker.never("home/lamp/status")
        assert [r["payload"] for r in then.broker.publishes("home/lamp/state")] == ['{"on": true, "level": 3}', "off"]
        then.broker.gaps("home/lamp/state").approx(["700ms"], tolerance="1ms")


def test_published_within_says_what_came_and_when():
    bench, _ = make_mqtt([mqtt_publish(900_000, "home/lamp/state", "off")])
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        when.run_for("1s")
    with pytest.raises(AssertionError, match=r"did not publish 'home/lamp/state' = 'off' on broker within 500ms"
                                             r"(.|\n)*\+900 ms  home/lamp/state 'off' \(QoS 0\)"):
        with bench.assert_() as then:
            then.broker.published("home/lamp/state", "off", within="500ms")


def test_a_will_is_not_a_message_of_the_firmware():
    will = {"topic": "home/lamp/status", "payload": "offline", "qos": 1, "retain": True}
    bench, _ = make_mqtt([mqtt_connect(100_000, will=will),
                          mqtt_publish(500_000, "home/lamp/status", "offline", by="will", qos=1, retain=True)])
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        when.run_for("1s")
    with bench.assert_() as then:
        then.broker.never()
        then.broker.will_published("home/lamp/status", "offline")
        then.broker.connected(client_id="lamp", keepalive="15s", will={"payload": "offline", "retain": True})


def test_a_will_that_differs_is_shown():
    bench, _ = make_mqtt([mqtt_publish(500_000, "home/lamp/status", "offline", by="will", qos=1, retain=True)])
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        when.run_for("1s")
    with pytest.raises(AssertionError, match="sent no will to 'home/lamp/status' = 'gone' during the act; "
                                             "it sent home/lamp/status 'offline' of 'lamp'"):
        with bench.assert_() as then:
            then.broker.will_published("home/lamp/status", "gone")


def test_a_refused_connect_does_not_count_as_connected():
    bench, _ = make_mqtt([mqtt_connect(100_000, code=4)])
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        when.run_for("1s")
    with pytest.raises(AssertionError, match="bad user name or password"):
        with bench.assert_() as then:
            then.broker.connected()


def test_mqtt_lines_in_the_timeline():
    from esp_test_bench.report import _line
    assert _line(mqtt_publish(0, "home/lamp/state", "on", retain=True), {}) == \
        "broker    <- home/lamp/state 'on' (QoS 0, retained)"
    assert _line(mqtt_publish(0, "home/lamp/status", "offline", by="will", qos=1), {}) == \
        "broker    sends the will of 'lamp': home/lamp/status 'offline' (QoS 1)"
    assert _line(mqtt_connect(0, code=3), {}) == \
        "broker    CONNECT 'lamp', keep-alive 15 s: refused: server unavailable"


def test_an_https_service_fails_and_recovers_in_act():
    bench, run, host = make()
    with bench.arrange() as given:
        given.api.respond("POST", "/presses", status=200)
        given.boot()
    with bench.act() as when:
        when.api.fail(500)
        when.run_for("14min")
        when.api.recover()
        when.run_for("3min")
    sets = [p for m, p in host.calls if m == "service_set"]
    assert sets == [{"name": "api", "failure": 500}, {"name": "api", "failure": None}]
    assert run.first_stimulus_us == 0
    assert ("run", {"us": 180_000_000}) in host.calls
