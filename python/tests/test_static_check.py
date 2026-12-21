"""The source checks that reject a test before it runs."""

from esp_test_bench.static_check import check_function

pytest_plugins = ["pytester"]


def problems(function, multi_act=False):
    return [p.message for p in check_function(function, {"device"}, multi_act)]


def test_a_well_formed_test_passes():
    def test(device):
        with device.arrange() as given:
            given.boot()
        with device.act() as when:
            when.run_for("1s")
        with device.assert_() as then:
            then.led.is_on()

    assert problems(test) == []


def test_the_bench_passed_to_a_helper_is_rejected():
    def test(device):
        press(device)  # noqa: F821
        with device.act() as when:
            when.run_for("1s")
        with device.assert_() as then:
            then.led.is_on()

    assert any("used outside a phase" in p for p in problems(test))


def test_order_and_repeats_are_checked():
    def assert_first(device):
        with device.assert_() as then:
            then.led.is_on()

    def two_acts(device):
        with device.act():
            pass
        with device.assert_() as then:
            then.led.is_on()
        with device.act():
            pass
        with device.assert_() as then:
            then.led.is_on()

    assert "assert needs an act before it" in problems(assert_first)
    assert any("act appears twice" in p for p in problems(two_acts))
    assert problems(two_acts, multi_act=True) == []


def test_phase_members_are_checked_by_name():
    def test(device):
        with device.arrange() as given:
            given.boot()
        with device.act() as when:
            when.boot()
        with device.assert_() as then:
            then.run_for("1s")

    found = problems(test)
    assert "when.boot belongs to arrange, not act" in found
    assert "then.run_for belongs to act, not assert" in found


def test_a_phase_object_cannot_outlive_its_block():
    def test(device):
        with device.act() as when:
            pass
        when.run_for("1s")
        with device.assert_() as then:
            then.led.is_on()

    assert any("when is used after its act block ended" in p for p in problems(test))


def test_missing_assert_and_nesting():
    def test(device):
        with device.arrange() as given:
            with device.act() as when:
                pass

    found = problems(test)
    assert any("cannot open inside arrange" in p for p in found)
    assert "the test has no assert block" in found


def test_loops_around_phase_blocks_are_fine():
    def test(device):
        with device.arrange() as given:
            given.boot()
        for _ in range(2):
            with device.act() as when:
                when.run_for("1s")
            with device.assert_() as then:
                then.led.is_on()

    assert problems(test, multi_act=True) == []


def test_pytest_reports_a_rejected_test_as_an_error_before_it_runs(pytester):
    pytester.makepyfile("""
        from esp_test_bench import bench

        @bench
        def device(b):
            raise RuntimeError("the bench must not be built for a rejected test")

        def test_without_assert(device):
            with device.act() as when:
                when.run_for("1s")
    """)
    result = pytester.runpytest("-p", "no:cacheprovider")
    result.assert_outcomes(errors=1)
    result.stdout.fnmatch_lines(["*rejected before running*", "*the test has no assert block*"])


def test_pytest_reports_an_arrange_failure_as_an_error(pytester):
    pytester.makepyfile("""
        from esp_test_bench import ArrangeError

        def test_board_never_ready():
            raise ArrangeError("Arrange: a serial line containing 'Wi-Fi connected' did not happen")
    """)
    result = pytester.runpytest("-p", "no:cacheprovider")
    result.assert_outcomes(errors=1)
    result.stdout.fnmatch_lines(["*ERROR*test_board_never_ready*"])
