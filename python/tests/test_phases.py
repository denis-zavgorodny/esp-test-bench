"""The Arrange / Act / Assert gate, without an engine."""

import pytest

from esp_test_bench.bench import Bench, PhaseError


class FakeHost:
    def __init__(self):
        self.calls = []

    def call(self, method, **params):
        self.calls.append((method, params))


def bench(multi_act=False):
    return Bench(FakeHost(), multi_act=multi_act)


def test_the_usual_order_passes():
    b = bench()
    with b.arrange():
        b.set_pin(27, True)
    with b.act():
        b.set_pin(27, False)
    with b.assert_():
        b.run(1)
    b.finish()


def test_arrange_is_optional():
    b = bench()
    with b.act():
        b.set_pin(1, True)
    b.finish()


def test_a_second_act_is_refused():
    b = bench()
    with b.act():
        pass
    with b.assert_():
        pass
    with pytest.raises(PhaseError, match="multi_act"):
        with b.act():
            pass


def test_multi_act_allows_act_assert_pairs():
    b = bench(multi_act=True)
    for _ in range(3):
        with b.act():
            b.set_pin(4, True)
        with b.assert_():
            b.run(0.1)
    b.finish()


def test_assert_only_observes():
    b = bench()
    with b.act():
        pass
    with b.assert_():
        with pytest.raises(PhaseError, match="assert only observes"):
            b.set_pin(27, True)
        with pytest.raises(PhaseError, match="assert only observes"):
            b.uart_write("x\n")


def test_assert_needs_an_act():
    b = bench()
    with b.arrange():
        pass
    with pytest.raises(PhaseError, match="needs an act"):
        with b.assert_():
            pass


def test_arrange_cannot_follow_act():
    b = bench()
    with b.act():
        pass
    with pytest.raises(PhaseError, match="cannot come after act"):
        with b.arrange():
            pass


def test_phases_do_not_nest():
    b = bench()
    with b.arrange():
        with pytest.raises(PhaseError, match="inside arrange"):
            with b.act():
                pass


def test_a_test_without_act_fails():
    b = bench()
    with b.arrange():
        pass
    with pytest.raises(PhaseError, match="no act"):
        b.finish()
