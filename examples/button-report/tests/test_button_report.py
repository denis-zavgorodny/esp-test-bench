"""button-report, end to end: the board, its button and LED, and the report server."""


def test_the_led_is_on_once_wifi_is_connected(device):
    with device.arrange() as given:
        given.boot()

    with device.act() as when:
        when.run_until(when.serial.line("Wi-Fi connected"), timeout="10s")
        when.run_for("10ms")

    with device.assert_() as then:
        then.led.is_on()


# --8<-- [start:press]
def test_a_press_is_reported_with_its_count(device):
    with device.arrange() as given:
        given.api.respond("POST", "/presses", status=200)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with device.act() as when:
        when.button.click("200ms")
        when.run_for("3s")

    with device.assert_() as then:
        then.api.received("POST", "/presses", json={"count": 1}, within="3s")
# --8<-- [end:press]


# --8<-- [start:bounce]
def test_contact_bounce_counts_as_one_press(device):
    with device.arrange() as given:
        given.api.respond("POST", "/presses", status=200)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with device.act() as when:
        for _ in range(4):  # a bouncing contact: 5 ms down, 5 ms up
            when.button.click("5ms")
            when.run_for("5ms")
        when.button.click("200ms")
        when.run_for("4s")

    with device.assert_() as then:
        then.serial.never("Pressed, count=2")
        then.api.received("POST", "/presses", json={"count": 1}, within="3s")
# --8<-- [end:bounce]


def test_a_failed_report_is_tried_again_a_second_later(device):
    with device.arrange() as given:
        given.api.respond("POST", "/presses", status=500, times=1)
        given.api.respond("POST", "/presses", status=200)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with device.act() as when:
        when.button.click("200ms")
        when.run_for("6s")

    with device.assert_() as then:
        # The retry waits 1 s, then the new connection's TLS handshake takes about 1 s.
        then.api.gaps("/presses").approx(["2s"], tolerance="0.5s")
        then.serial.contains("report count=1 -> 200")


def test_a_report_that_fails_twice_is_given_up(device):
    with device.arrange() as given:
        given.api.respond("POST", "/presses", status=500)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with device.act() as when:
        when.button.click("200ms")
        when.run_for("8s")

    with device.assert_() as then:
        then.api.gaps("/presses").approx(["2s"], tolerance="0.5s")  # two tries: 1 s wait + TLS
        then.serial.contains("report count=1 given up")


# --8<-- [start:tls]
def test_a_server_with_an_untrusted_certificate_gets_nothing(device_with_untrusted_server):
    with device_with_untrusted_server.arrange() as given:
        given.api.respond("POST", "/presses", status=200)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with device_with_untrusted_server.act() as when:
        when.button.click("200ms")
        when.run_for("3s")

    with device_with_untrusted_server.assert_() as then:
        then.api.tls_refused()
        then.api.never("POST", "/presses")
# --8<-- [end:tls]


def test_a_reset_starts_the_count_again(device):
    with device.arrange() as given:
        given.api.respond("POST", "/presses", status=200)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with device.act() as when:
        when.button.click("200ms")
        when.run_for("3s")
        when.board.reset()
        when.run_until(when.serial.line("Wi-Fi connected"), timeout="10s")
        when.button.click("200ms")
        when.run_for("3s")

    with device.assert_() as then:
        then.board.restarted(reason="power_on")
        then.api.never("POST", "/presses", json={"count": 2})
        then.serial.contains("Pressed, count=1")


def test_the_board_works_again_after_a_power_cut(device):
    with device.arrange() as given:
        given.api.respond("POST", "/presses", status=200)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with device.act() as when:
        when.board.power_cycle(off="5s")
        when.run_until(when.serial.line("Wi-Fi connected"), timeout="10s")
        when.button.click("200ms")
        when.run_for("3s")

    with device.assert_() as then:
        then.board.restarted(reason="power_on", within="6s")
        then.api.received("POST", "/presses", json={"count": 1})
        then.led.is_on()
