"""Readings, their retries with backoff, and when they are given up."""


# --8<-- [start:headers]
def test_a_reading_goes_out_as_json_once_wifi_is_up(station):
    with station.arrange() as given:
        given.api.respond("POST", "/readings", status=201)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with station.act() as when:
        when.run_for("5s")

    with station.assert_() as then:
        then.api.received("POST", "/readings", json={"seq": 1},
                          headers={"Content-Type": "application/json"}, within="3s")
# --8<-- [end:headers]


# --8<-- [start:schedule]
def test_readings_go_out_every_30_seconds(station):
    with station.arrange() as given:
        given.api.respond("POST", "/readings", status=201)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with station.act() as when:
        when.run_for("65s")

    with station.assert_() as then:
        then.api.gaps("/readings").approx(["30s", "30s"], tolerance="500ms")
        then.api.received("POST", "/readings", json={"seq": 3})
# --8<-- [end:schedule]


# --8<-- [start:retried]
def test_a_failed_reading_is_retried_after_2_4_and_8_seconds(station):
    with station.arrange() as given:
        given.api.respond("POST", "/readings", status=500, times=3)
        given.api.respond("POST", "/readings", status=201)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with station.act() as when:
        when.run_until(when.serial.line("seq=1 delivered"), timeout="25s")

    with station.assert_() as then:
        then.api.gaps("/readings", first=4).approx(["2s", "4s", "8s"], tolerance="500ms")
        assert len(then.api.requests("POST", "/readings", json={"seq": 1})) == 4
# --8<-- [end:retried]


def test_a_reading_is_dropped_after_three_retries(station):
    with station.arrange() as given:
        given.api.respond("POST", "/readings", status=503)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with station.act() as when:
        when.run_for("25s")

    with station.assert_() as then:
        assert len(then.api.requests("POST", "/readings", json={"seq": 1})) == 4
        then.serial.contains("seq=1 dropped")


def test_a_drop_does_not_move_the_schedule(station):
    with station.arrange() as given:
        given.api.respond("POST", "/readings", status=503, times=4)
        given.api.respond("POST", "/readings", status=201)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with station.act() as when:
        when.run_until(when.serial.line("seq=2 delivered"), timeout="40s")

    with station.assert_() as then:
        then.api.gaps("/readings").approx(["2s", "4s", "8s", "16s"], tolerance="500ms")
        then.api.received("POST", "/readings", json={"seq": 2}, within="31s")


# --8<-- [start:timeout]
def test_a_server_that_never_answers_is_given_up_on_after_3_seconds(station):
    # A try that times out lasts longer than the first 2 s backoff, which is
    # counted from the try's start: the first retry goes as soon as it ends.
    with station.arrange() as given:
        given.api.respond("POST", "/readings", status=201)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with station.act() as when:
        when.api.fail("timeout")
        when.run_until(when.serial.line("seq=1 dropped"), timeout="40s")

    with station.assert_() as then:
        then.serial.contains("seq=1 failed: read Timeout")
        then.api.gaps("/readings", first=4).approx(["4s", "4s", "8s"], tolerance="500ms")
# --8<-- [end:timeout]
