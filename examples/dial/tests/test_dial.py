"""dial, end to end: an encoder, a servo and an LED strip that are models, not hardware."""

GREEN, RED, OFF = "#004000", "#ff0000", "#000000"


def test_the_servo_starts_at_0_degrees_with_the_strip_dark(dial):
    with dial.arrange() as given:
        given.boot(until=given.serial.line("dial started"))

    with dial.act() as when:
        when.run_for("100ms")

    with dial.assert_() as then:
        then.servo.is_at(0)
        then.strip.shows([OFF] * 8)


# --8<-- [start:turn]
def test_each_detent_turns_the_servo_10_degrees(dial):
    with dial.arrange() as given:
        given.boot(until=given.serial.line("dial started"))

    with dial.act() as when:
        when.knob.turn(9)
        when.run_for("200ms")

    with dial.assert_() as then:
        then.servo.is_at(90, tolerance=0.5)
        then.strip.shows([GREEN] * 4 + [OFF] * 4)
        then.serial.contains("angle 90")
# --8<-- [end:turn]


def test_turning_back_turns_the_servo_back(dial):
    with dial.arrange() as given:
        given.boot(until=given.serial.line("dial started"))

    with dial.act() as when:
        when.knob.turn(3)
        when.run_for("100ms")
        when.knob.turn(-2)
        when.run_for("200ms")

    with dial.assert_() as then:
        then.servo.is_at(10, tolerance=0.5)


def test_the_servo_stops_at_180_degrees_and_the_strip_turns_red(dial):
    with dial.arrange() as given:
        given.boot(until=given.serial.line("dial started"))

    with dial.act() as when:
        when.knob.turn(25)
        when.run_for("300ms")

    with dial.assert_() as then:
        then.servo.is_at(180)
        then.strip.shows([RED] * 8)
        assert then.knob.position() == 25


# --8<-- [start:press]
def test_pushing_the_knob_sends_the_servo_back_to_0(dial):
    with dial.arrange() as given:
        given.boot(until=given.serial.line("dial started"))

    with dial.act() as when:
        when.knob.turn(6)
        when.run_for("100ms")
        when.knob.click()
        when.run_for("100ms")

    with dial.assert_() as then:
        then.servo.is_at(0)
        then.strip.shows([OFF] * 8)
        then.serial.contains("reset")
# --8<-- [end:press]
