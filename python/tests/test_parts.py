"""Virtual parts in the Python layer, on a fake host: specs, inputs, checks and snapshots."""

import base64

import pytest

from esp_test_bench import parts
from esp_test_bench.description import Description, image
from esp_test_bench.pictures import Picture
from esp_test_bench.runtime import Run, TestBench


class PartsHost:
    """A host whose parts show what the test says: `states[name]` and `pictures[name]`."""

    def __init__(self):
        self.calls, self.states, self.pictures, self.now = [], {}, {}, 0

    def call(self, method, **params):
        self.calls.append((method, params))
        if method == "now":
            return self.now
        if method == "run":
            self.now += params["us"]
        if method == "start":
            return {"chip": "esp32"}
        if method == "recording":
            return [{"at": 0, "kind": "phase", "phase": "act"}, {"at": self.now, "kind": "phase", "phase": "assert"}]
        if method == "part_state":
            return self.states.get(params["name"])
        if method == "part_render":
            picture = self.pictures.get(params["name"])
            return base64.b64encode(picture).decode() if picture is not None else None
        return None


def make(tmp_path=None, **models):
    d = Description()
    d.board("esp32", firmware=image("merged.bin"))
    for name, model in models.items():
        d.part(name, model)
    host = PartsHost()
    run = Run(host, d, None)
    if tmp_path is not None:
        run.test_dir = tmp_path
    return TestBench(run), run, host


def test_parts_go_to_start_with_their_wiring_and_what_arrange_gave_them():
    bench, _, host = make(air=parts.Dht22(pin=4), screen=parts.Ssd1306(sda=21, scl=22),
                          knob=parts.Potentiometer(pin=34), mine=parts.Wasm("my_part.wasm", pins={"A": 5}, addr=0x44))
    with bench.arrange() as given:
        given.air.set(temperature=-7, humidity=80)
        given.knob.set(25)
        given.mine.input("warmer")
        given.boot()
    start = next(p for m, p in host.calls if m == "start")
    by_name = {p["name"]: p for p in start["parts"]}
    assert by_name["air"] == {"name": "air", "module": {"shipped": "dht22"}, "pins": {"DATA": 4},
                              "inputs": ["set:temperature=-7", "set:humidity=80"]}
    assert by_name["screen"]["pins"] == {"SDA": 21, "SCL": 22} and "addr" not in by_name["screen"]
    assert by_name["knob"]["inputs"] == ["set:position=25"]
    assert by_name["mine"]["module"]["path"].endswith("my_part.wasm") and by_name["mine"]["addr"] == 0x44


def test_parts_on_one_bus_share_its_pins():
    make(screen=parts.Ssd1306(sda=21, scl=22), air=parts.Wasm("sht31", pins={"SDA": 21, "SCL": 22}, addr=0x44))


@pytest.mark.parametrize("part, call, error", [
    (parts.Dht22(pin=4), lambda g: g.air.set(temperature=95), "outside what the part reports"),
    (parts.Dht22(pin=4), lambda g: g.air.set(), "temperature=..., humidity=..."),
    (parts.Potentiometer(pin=34), lambda g: g.air.set(120), "position 120"),
])
def test_values_a_part_cannot_take_are_refused(part, call, error):
    bench, _, _ = make(air=part)
    with pytest.raises(ValueError, match=error):
        with bench.arrange() as given:
            call(given)


def test_a_part_module_is_a_shipped_name_or_a_wasm_path():
    assert parts.Wasm("sht31", pins={"SDA": 1}).module == {"shipped": "sht31"}
    with pytest.raises(ValueError, match="the name of a part the engine ships"):
        parts.Wasm("sht-31", pins={"SDA": 1})
    with pytest.raises(ValueError, match="needs its pins"):
        parts.Wasm("sht31", pins={})


def test_act_inputs_reach_the_host_as_stimuli():
    bench, run, host = make(air=parts.Dht22(pin=4))
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        when.air.set(temperature=30.5)
        when.run_for("1s")
    assert ("part_input", {"name": "air", "input": "set:temperature=30.5"}) in host.calls
    assert run.first_stimulus_us == 0


def test_was_read_counts_the_readings_of_the_act_only():
    bench, _, host = make(air=parts.Dht22(pin=4))
    host.states["air"] = {"reads": "3"}
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        host.states["air"] = {"reads": "3"}
        when.run_for("4s")
    host.states["air"] = {"reads": "5"}
    with bench.assert_() as then:
        assert then.air.reads() == 2
        then.air.was_read(at_least=2)


def test_was_read_fails_when_the_firmware_did_not_read():
    bench, _, host = make(air=parts.Dht22(pin=4))
    host.states["air"] = {"reads": "3"}
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        when.run_for("4s")
    with pytest.raises(AssertionError, match="read air 0 time"):
        with bench.assert_() as then:
            then.air.was_read()


def screen_bench(tmp_path, on="true", inverted="false", bits=None):
    bench, _, host = make(tmp_path, screen=parts.Ssd1306(sda=21, scl=22))
    host.states["screen"] = {"on": on, "inverted": inverted, "width": "128", "height": "64"}
    picture = bytearray(16 * 64)
    picture[0] = 0b1100_0000  # the two top-left pixels
    host.pictures["screen"] = bytes(picture) if bits is None else bits
    with bench.arrange() as given:
        given.boot()
    with bench.act() as when:
        when.run_for("1s")
    return bench


def test_the_screen_shows_what_the_part_drew(tmp_path):
    bench = screen_bench(tmp_path)
    with bench.assert_() as then:
        then.screen.is_on()
        assert then.screen.lit() == 2
        picture = then.screen.picture()
        assert picture.lit(0, 0) and picture.lit(1, 0) and not picture.lit(2, 0)


def test_a_screen_that_is_off_shows_nothing(tmp_path):
    bench = screen_bench(tmp_path, on="false")
    with bench.assert_() as then:
        then.screen.is_off()
        assert then.screen.lit() == 0


def test_a_missing_snapshot_is_written_and_the_check_fails(tmp_path):
    bench = screen_bench(tmp_path)
    with pytest.raises(AssertionError, match="no snapshot at .*look at it, and run the test again"):
        with bench.assert_() as then:
            then.screen.matches("snapshots/two.png")
    assert Picture.load(tmp_path / "snapshots/two.png").count() == 2


def test_a_snapshot_that_differs_fails_and_keeps_what_the_screen_showed(tmp_path):
    Picture(128, 64, bytes(16 * 64)).save(tmp_path / "dark.png")
    bench = screen_bench(tmp_path)
    with pytest.raises(AssertionError, match=r"differs from .*dark.png in 2 pixel\(s\) \(tolerance 0\)"):
        with bench.assert_() as then:
            then.screen.matches("dark.png")
    assert Picture.load(tmp_path / "dark.actual.png").count() == 2


def test_a_snapshot_within_the_tolerance_passes(tmp_path):
    Picture(128, 64, bytes(16 * 64)).save(tmp_path / "dark.png")
    bench = screen_bench(tmp_path)
    with bench.assert_() as then:
        then.screen.matches("dark.png", tolerance=2)


def test_update_snapshots_writes_instead_of_comparing(tmp_path, monkeypatch):
    Picture(128, 64, bytes(16 * 64)).save(tmp_path / "dark.png")
    monkeypatch.setattr(parts, "UPDATE_SNAPSHOTS", True)
    bench = screen_bench(tmp_path)
    with bench.assert_() as then:
        then.screen.matches("dark.png")
    assert Picture.load(tmp_path / "dark.png").count() == 2


def test_a_picture_survives_a_png_round_trip(tmp_path):
    bits = bytes((i * 37) % 256 for i in range(16 * 64))
    picture = Picture(128, 64, bits)
    assert Picture.load(picture.save(tmp_path / "p.png")) == picture
    assert picture.text().count("\n") == 63


def test_part_lines_in_the_timeline():
    from esp_test_bench.report import _line
    assert _line({"at": 0, "kind": "part_add", "name": "air", "module": "sht31", "pins": {"SDA": 21, "SCL": 22},
                  "addr": 0x44}, {}) == "air       plugged in: sht31 on SDA=GPIO21, SCL=GPIO22 at 0x44"
    assert _line({"at": 0, "kind": "part_input", "name": "air", "input": "set:temperature=-7"}, {}) == \
        "air       set:temperature=-7"


def test_the_other_wrappers_go_to_start_with_their_pins():
    bench, _, host = make(air=parts.Sht31(sda=21, scl=22, addr=0x45), servo=parts.Servo(pin=13),
                          strip=parts.Ws2812(pin=14), knob=parts.Encoder(clk=25, dt=26, sw=27))
    with bench.arrange() as given:
        given.air.set(humidity=70)
        given.boot()
    by_name = {p["name"]: p for p in next(p for m, p in host.calls if m == "start")["parts"]}
    assert by_name["air"] == {"name": "air", "module": {"shipped": "sht31"}, "pins": {"SDA": 21, "SCL": 22},
                              "addr": 0x45, "inputs": ["set:humidity=70"]}
    assert by_name["servo"]["module"] == {"shipped": "sg90"} and by_name["servo"]["pins"] == {"SIG": 13}
    assert by_name["strip"]["module"] == {"shipped": "ws2812"} and by_name["strip"]["pins"] == {"DIN": 14}
    assert by_name["knob"]["pins"] == {"CLK": 25, "DT": 26, "SW": 27}
    assert parts.Encoder(clk=1, dt=2).pins == {"CLK": 1, "DT": 2}
    with pytest.raises(ValueError, match="0x44 or 0x45"):
        parts.Sht31(sda=21, scl=22, addr=0x40)


def acted(**models):
    bench, run, host = make(**models)
    with bench.arrange() as given:
        given.boot()
    return bench, run, host


def test_an_encoder_turns_one_detent_an_input_and_clicks():
    bench, _, host = acted(knob=parts.Encoder(clk=25, dt=26, sw=27))
    with bench.act() as when:
        when.knob.turn(2)
        when.knob.turn(-1)
        when.knob.click("50ms")
        with pytest.raises(ValueError, match="at least one detent"):
            when.knob.turn(0)
    inputs = [p["input"] for m, p in host.calls if m == "part_input"]
    assert inputs == ["cw", "cw", "ccw", "press", "release"]
    assert ("run", {"us": 50_000}) in host.calls
    host.states["knob"] = {"position": "1", "pressed": "false"}
    with bench.assert_() as then:
        assert then.knob.position() == 1


@pytest.mark.parametrize("state, check, error", [
    ({"driven": "true", "pulse_us": "1500", "angle": "90.0"}, lambda t: t.servo.is_at(90), None),
    ({"driven": "true", "pulse_us": "1484", "angle": "87.2"}, lambda t: t.servo.is_at(90),
     "servo is at 87.2° when the act ended, expected 90° ± 2°"),
    ({"driven": "false", "pulse_us": "0"}, lambda t: t.servo.is_at(90), "servo is not driven"),
    ({"driven": "false", "pulse_us": "0"}, lambda t: t.servo.is_driven(), "not driven when the act ended"),
])
def test_a_servo_is_checked_by_its_angle(state, check, error):
    bench, _, host = acted(servo=parts.Servo(pin=13))
    with bench.act() as when:
        when.run_for("1s")
    host.states["servo"] = state
    if error is None:
        with bench.assert_() as then:
            check(then)
            assert then.servo.angle() == 90.0
    else:
        with pytest.raises(AssertionError, match=error):
            with bench.assert_() as then:
                check(then)


def test_a_strip_shows_its_pixels_in_order():
    bench, _, host = acted(strip=parts.Ws2812(pin=14))
    with bench.act() as when:
        when.run_for("1s")
    host.states["strip"] = {"frames": "3", "pixels": "3", "0": "#ff0000", "1": "#00ff00", "2": "#000000"}
    with bench.assert_() as then:
        assert then.strip.pixels() == ["#ff0000", "#00ff00", "#000000"]
        assert then.strip.frames() == 3
        then.strip.shows(["#FF0000", "#00ff00", "#000000"])


def test_a_strip_that_shows_something_else_fails():
    bench, _, host = acted(strip=parts.Ws2812(pin=14))
    with bench.act() as when:
        when.run_for("1s")
    host.states["strip"] = {"frames": "1", "pixels": "2", "0": "#ff0000", "1": "#000000"}
    with pytest.raises(AssertionError, match=r"strip shows \['#ff0000', '#000000'\], expected \['#ff0000', '#ff0000'\]"):
        with bench.assert_() as then:
            then.strip.shows(["#ff0000", "#ff0000"])
