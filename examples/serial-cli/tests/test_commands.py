"""The serial command line: each command, and what it refuses."""


def test_led_on_turns_the_led_on(device):
    with device.arrange() as given:
        given.boot(until=given.serial.line("ready"))

    with device.act() as when:
        when.serial.write("led on\n")
        when.run_for("100ms")

    with device.assert_() as then:
        then.serial.contains("ok")
        then.led.is_on()


def test_led_off_turns_it_off_again(device):
    with device.arrange() as given:
        given.boot(until=given.serial.line("ready"))

    with device.act() as when:
        when.serial.write("led on\n")
        when.run_for("100ms")
        when.serial.write("led off\n")
        when.run_for("100ms")

    with device.assert_() as then:
        then.led.is_off()
        assert [on for _, on in then.led.edges()] == [True, False]


def test_led_blink_blinks_with_the_given_period(device):
    with device.arrange() as given:
        given.boot(until=given.serial.line("ready"))

    with device.act() as when:
        when.serial.write("led blink 500\n")
        when.run_for("3s")

    with device.assert_() as then:
        then.led.pattern(over="2s").is_blink(on="250ms", period="500ms")


# --8<-- [start:status]
def test_status_tells_what_the_led_does(device):
    with device.arrange() as given:
        given.boot(until=given.serial.line("ready"))

    with device.act() as when:
        when.serial.write("led blink 800\n")
        when.serial.write("status\n")
        when.run_for("100ms")

    with device.assert_() as then:
        then.serial.line_matching(r"^status led=blink 800 uptime=\d+$")
# --8<-- [end:status]


def test_a_period_out_of_range_is_refused(device):
    with device.arrange() as given:
        given.boot(until=given.serial.line("ready"))

    with device.act() as when:
        when.serial.write("led blink 20\n")
        when.run_for("1s")

    with device.assert_() as then:
        then.serial.contains("error: period must be 100..5000 ms")
        then.led.is_off()


def test_an_unknown_command_gets_an_error(device):
    with device.arrange() as given:
        given.boot(until=given.serial.line("ready"))

    with device.act() as when:
        when.serial.write("reboot now\n")
        when.run_for("100ms")

    with device.assert_() as then:
        then.serial.contains('error: unknown command "reboot now"')
        then.serial.never("ok")


def test_a_line_too_long_is_refused_whole(device):
    with device.arrange() as given:
        given.boot(until=given.serial.line("ready"))

    with device.act() as when:
        when.serial.write("led on" + " " * 70 + "\n")
        when.run_for("100ms")

    with device.assert_() as then:
        then.serial.contains("error: line too long")
        then.led.is_off()
