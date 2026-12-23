"""The LED's blink, and the button that switches its speed."""


def test_the_led_blinks_once_a_second(device):
    with device.arrange() as given:
        given.boot(until=given.serial.line("blink: slow"))

    with device.act() as when:
        when.run_for("5s")

    with device.assert_() as then:
        then.led.pattern(over="5s").is_blink(on="100ms", period="1s")


# --8<-- [start:pattern]
def test_a_press_switches_to_a_fast_blink(device):
    with device.arrange() as given:
        given.boot(until=given.serial.line("blink: slow"))

    with device.act() as when:
        when.button.click("100ms")
        when.run_for("3s")

    with device.assert_() as then:
        then.led.pattern(over="2s").is_blink(on="100ms", period="250ms")
        then.serial.contains("blink: fast")
# --8<-- [end:pattern]


def test_a_second_press_switches_back(device):
    with device.arrange() as given:
        given.boot(until=given.serial.line("blink: slow"))

    with device.act() as when:
        when.button.click("100ms")
        when.run_for("1s")
        when.button.click("100ms")
        when.run_for("4s")

    with device.assert_() as then:
        then.led.pattern(over="3s").is_blink(on="100ms", period="1s")
