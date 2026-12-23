"""night-light, end to end: the schedule in Kyiv time, from a time server the test controls."""


# --8<-- [start:evening]
def test_the_lamp_comes_on_at_eight_in_the_evening(device):
    with device.arrange() as given:
        given.ntp.time("2026-01-15T19:59:30+02:00")
        given.boot(until=given.serial.line("time set"))

    with device.act() as when:
        when.run_for("40s")

    with device.assert_() as then:
        then.lamp.is_on()
        then.serial.contains("2026-01-15 20:00:00 lamp on")
# --8<-- [end:evening]


def test_the_lamp_goes_off_at_six_in_the_morning(device):
    with device.arrange() as given:
        given.ntp.time("2026-01-16T05:59:30+02:00")
        given.boot(until=given.serial.line("lamp on"))

    with device.act() as when:
        when.run_for("40s")

    with device.assert_() as then:
        then.lamp.is_off()
        then.serial.contains("2026-01-16 06:00:00 lamp off")


# --8<-- [start:summer]
def test_summer_time_moves_the_schedule_an_hour(device):
    with device.arrange() as given:
        # 16:59:30 UTC is 19:59:30 in Kyiv in July (UTC+3), but 18:59:30 in January.
        given.ntp.time("2026-07-01T16:59:30Z")
        given.boot(until=given.serial.line("time set"))

    with device.act() as when:
        when.run_for("40s")

    with device.assert_() as then:
        then.lamp.is_on()
        then.serial.contains("2026-07-01 20:00:00 lamp on")
# --8<-- [end:summer]


# --8<-- [start:no-time]
def test_without_the_time_the_lamp_stays_off_even_at_night(device):
    with device.arrange() as given:
        given.ntp.time("2026-01-15T23:00:00+02:00")
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with device.act() as when:
        when.ntp.fail("timeout")
        when.run_for("30s")

    with device.assert_() as then:
        then.ntp.queried()
        then.lamp.is_off()
        then.serial.never("lamp on")
# --8<-- [end:no-time]
