"""The heartbeat, the restart when it stops getting through, and why the board started."""


def test_a_heartbeat_goes_out_every_10_seconds(device):
    with device.arrange() as given:
        given.api.respond("POST", "/heartbeat", status=204)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with device.act() as when:
        when.run_for("35s")

    with device.assert_() as then:
        then.api.gaps("/heartbeat").approx(["10s", "10s", "10s"], tolerance="500ms")
        then.api.received("POST", "/heartbeat", json={"boot": "power_on"})


# --8<-- [start:watchdog]
def test_the_board_restarts_after_60_seconds_without_a_delivered_heartbeat(device):
    with device.arrange() as given:
        given.api.respond("POST", "/heartbeat", status=204)
        given.boot(until=given.api.received("POST", "/heartbeat"))

    with device.act() as when:
        when.api.fail(500)
        when.run_until(when.serial.line("started, boot=software"), timeout="75s")
        when.run_until(when.api.received("POST", "/heartbeat", json={"boot": "software"}), timeout="10s")

    with device.assert_() as then:
        then.board.restarted(reason="software", within="61s")
        then.serial.contains("no heartbeat delivered for 60 s")
        then.api.received("POST", "/heartbeat", json={"boot": "software"})
# --8<-- [end:watchdog]


def test_a_server_that_answers_keeps_the_board_running(device):
    with device.arrange() as given:
        given.api.respond("POST", "/heartbeat", status=204)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with device.act() as when:
        when.run_for("90s")

    with device.assert_() as then:
        then.board.never_restarted()


# --8<-- [start:power]
def test_after_a_power_cut_the_heartbeat_says_power_on(device):
    with device.arrange() as given:
        given.api.respond("POST", "/heartbeat", status=204)
        given.boot(until=given.api.received("POST", "/heartbeat"))

    with device.act() as when:
        when.board.power_cycle(off="3s")
        when.run_until(when.api.received("POST", "/heartbeat"), timeout="10s")

    with device.assert_() as then:
        then.board.restarted(reason="power_on")
        then.api.received("POST", "/heartbeat", json={"boot": "power_on", "uptime": 0})
# --8<-- [end:power]
