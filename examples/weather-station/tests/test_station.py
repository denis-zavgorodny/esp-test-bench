"""weather-station, end to end: a sensor, a screen and a knob that are models, not hardware."""


# --8<-- [start:screen]
def test_the_screen_shows_the_temperature_humidity_and_alarm(station):
    with station.arrange() as given:
        given.air.set(temperature=21.5, humidity=45)
        given.knob.set(75)  # 30 °C
        given.boot(until=given.serial.line("weather station started"))

    with station.act() as when:
        when.run_for("1s")

    with station.assert_() as then:
        then.screen.is_on()
        then.screen.matches("snapshots/warm.png")
        then.serial.contains("21.5 C 45 %, alarm above 30 C")
# --8<-- [end:screen]


# --8<-- [start:change]
def test_a_change_in_the_air_shows_at_the_next_reading(station):
    with station.arrange() as given:
        given.air.set(temperature=21.5, humidity=45)
        given.boot(until=given.serial.line("21.5 C"))

    with station.act() as when:
        when.air.set(temperature=-7, humidity=80)
        when.run_for("2.5s")

    with station.assert_() as then:
        then.air.was_read(at_least=1)
        then.serial.contains("-7.0 C 80 %")
        then.screen.matches("snapshots/frost.png")
# --8<-- [end:change]


def test_the_sensor_is_read_every_2_seconds(station):
    with station.arrange() as given:
        given.boot(until=given.serial.line("weather station started"))

    with station.act() as when:
        when.run_for("9s")

    with station.assert_() as then:
        assert then.air.reads() in (4, 5)


# --8<-- [start:alarm]
def test_the_alarm_lights_when_it_is_warmer_than_the_knob_says(station):
    with station.arrange() as given:
        given.air.set(temperature=26)
        given.knob.set(75)  # 30 °C: no alarm yet
        given.boot(until=given.serial.line("alarm above 30 C"))

    with station.act() as when:
        when.knob.set(50)   # 20 °C
        when.run_for("2.5s")

    with station.assert_() as then:
        then.alarm.is_on()
        then.serial.contains("26.0 C 45 %, alarm above 20 C, ALARM")
# --8<-- [end:alarm]


def test_turning_the_knob_up_switches_the_alarm_off(station):
    with station.arrange() as given:
        given.air.set(temperature=26)
        given.knob.set(25)  # 10 °C: alarm
        given.boot(until=given.serial.line("ALARM"))

    with station.act() as when:
        when.knob.set(100)  # 3.3 V, but the ESP32's ADC reads at most about 3.1 V: 38 °C
        when.run_for("2.5s")

    with station.assert_() as then:
        then.alarm.is_off()
        then.serial.contains("alarm above 38 C")
