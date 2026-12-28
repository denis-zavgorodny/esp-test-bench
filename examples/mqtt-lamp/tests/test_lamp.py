"""mqtt-lamp, end to end: commands, state, will and reconnects, against a broker the test controls."""


# --8<-- [start:connect]
def test_the_board_connects_with_its_login_and_will_and_reports_itself(device):
    with device.arrange() as given:
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with device.act() as when:
        when.run_until(when.broker.published("home/lamp/state"), timeout="10s")

    with device.assert_() as then:
        then.broker.connected(client_id="mqtt-lamp", username="lamp", keepalive="15s",
                              will={"topic": "home/lamp/status", "payload": "offline", "retain": True})
        then.broker.published("home/lamp/status", "online", retain=True)
        then.broker.subscribed("home/lamp/set", qos=1)
        then.broker.published("home/lamp/state", "off", retain=True)
# --8<-- [end:connect]


# --8<-- [start:command]
def test_a_command_switches_the_lamp_and_the_new_state_is_published(device):
    with device.arrange() as given:
        given.boot(until=given.broker.subscribed("home/lamp/set"))

    with device.act() as when:
        when.broker.publish("home/lamp/set", "on", qos=1)
        when.run_for("1s")

    with device.assert_() as then:
        then.lamp.is_on()
        then.broker.published("home/lamp/state", "on", retain=True, within="100ms")
# --8<-- [end:command]


def test_a_retained_command_is_followed_as_soon_as_the_board_subscribes(device):
    with device.arrange() as given:
        given.broker.retained("home/lamp/set", "on")
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with device.act() as when:
        when.run_until(when.broker.published("home/lamp/state", "on"), timeout="10s")

    with device.assert_() as then:
        then.lamp.is_on()
        then.serial.contains("lamp on (command)")


def test_an_unknown_command_is_ignored(device):
    with device.arrange() as given:
        given.boot(until=given.broker.subscribed("home/lamp/set"))

    with device.act() as when:
        when.broker.publish("home/lamp/set", "blink")
        when.run_for("1s")

    with device.assert_() as then:
        then.lamp.is_off()
        then.broker.never("home/lamp/state", "on")
        then.serial.contains('ignored command "blink"')


def test_the_button_toggles_the_lamp_and_the_state_is_published(device):
    with device.arrange() as given:
        given.boot(until=given.broker.published("home/lamp/state", "off"))

    with device.act() as when:
        when.button.click()
        when.run_for("1s")

    with device.assert_() as then:
        then.lamp.is_on()
        then.broker.published("home/lamp/state", "on", within="200ms")


# --8<-- [start:drop]
def test_when_the_connection_drops_the_broker_sends_the_will_and_the_board_comes_back(device):
    with device.arrange() as given:
        given.boot(until=given.broker.published("home/lamp/state"))

    with device.act() as when:
        when.broker.drop()
        when.run_for("5s")

    with device.assert_() as then:
        then.broker.will_published("home/lamp/status", "offline")
        then.broker.connected(client_id="mqtt-lamp")
        then.broker.published("home/lamp/status", "online", within="3s")
# --8<-- [end:drop]


# --8<-- [start:silent]
def test_a_broker_that_stops_answering_is_noticed_by_keep_alive(device):
    with device.arrange() as given:
        given.boot(until=given.broker.published("home/lamp/state"))

    with device.act() as when:
        when.broker.fail("timeout")
        when.run_for("40s")

    with device.assert_() as then:
        # No answer to its ping: the board gives the connection up itself.
        then.broker.disconnected(reason="closed")
        then.broker.will_published("home/lamp/status", "offline")
        then.serial.contains("MQTT lost")
# --8<-- [end:silent]


def test_while_the_broker_refuses_the_board_retries_ever_more_slowly(device):
    with device.arrange() as given:
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with device.act() as when:
        when.broker.fail(3)  # server unavailable
        when.run_for("20s")

    with device.assert_() as then:
        refused = [c for c in then.broker.connections() if c["return_code"] == 3]
        # Each refusal (about 1 s of TLS) is followed by a wait of 1, 2, 4, 8 s.
        gaps = [round(then.t(b) - then.t(a)) for a, b in zip(refused, refused[1:])]
        assert gaps == [2, 3, 5, 9], gaps
        then.broker.never()
