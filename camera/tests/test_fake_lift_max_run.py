"""偽の昇降部（`FakeLift`）の連続駆動の上限（spec #4b・`MAX_RUN`）。

上限は「全行程の 150 %」を**目標の速さ**で進んだとみなした距離で数える。固定の時間ではない。
全行程は上端 `LIFT_TOP_MM`（2026-12-11 にカメラの高さで床から 3300 mm にして 845 mm）。
数え方の試験は上端の値に依らないよう、全行程を 1800 mm にして確かめる（30 mm/s なら 90 秒）。
"""

from __future__ import annotations

import pytest

from hve_camera.hw import fake_lift
from hve_camera.hw.fake_lift import FakeLift
from tests.cam_support import ManualClock


async def _drive(lift: FakeLift, clock: ManualClock, until_ms: int, speed: int, direction: str = "up",
                 press: int = 1) -> str:
    """100 ms ごとに押し直して `until_ms` まで進める。最後の理由を返す。"""
    reason = "NONE"
    while clock.now_ms < until_ms:
        await lift.send_hold(direction=direction, speed=speed, press=press, ceiling_status="MEASURED",
                             ceiling_mm=3000, ceiling_age_ms=0)
        clock.advance(100)
        lift._step(clock.now_ms)
        reason = lift.latest_state()["reason"]
    return reason


@pytest.fixture
def top_1800(monkeypatch):
    monkeypatch.setattr(fake_lift, "LIFT_TOP_MM", 1800)


async def test_top_is_the_raised_bottom_value() -> None:
    """上端 845 mm で、30 mm/s なら 1 267 500 µm を超える 42 300 ms 付近で止まる。"""
    assert fake_lift.LIFT_TOP_MM == 845
    clock = ManualClock(1000.0)
    lift = FakeLift(clock)
    assert await _drive(lift, clock, 1000 + 42000, 30) == "NONE"
    assert await _drive(lift, clock, 1000 + 42600, 30) == "MAX_RUN"


@pytest.mark.usefixtures("top_1800")
async def test_max_run_at_30_mm_s_stops_just_after_90_s() -> None:
    clock = ManualClock(1000.0)
    lift = FakeLift(clock)
    assert await _drive(lift, clock, 1000 + 60000, 30) == "NONE"
    # 偽物の最初の step は hold の 100 ms 後で、その前の周期は回していない扱い。
    # 距離がちょうど 2 700 000 µm になる 90 100 ms までは動かせる（上限は「超えたら」）
    assert await _drive(lift, clock, 1000 + 90100, 30) == "NONE"
    assert await _drive(lift, clock, 1000 + 90200, 30) == "MAX_RUN"


@pytest.mark.usefixtures("top_1800")
async def test_max_run_sums_distance_when_target_speed_changes() -> None:
    """10 mm/s で 60 秒のあと 60 mm/s に上げても、その場では止まらない。"""
    clock = ManualClock(1000.0)
    lift = FakeLift(clock)
    assert await _drive(lift, clock, 1000 + 60000, 10) == "NONE"
    assert await _drive(lift, clock, 1000 + 60100, 60) == "NONE"
    # 600 000 + 6000 × (n - 601) が 2 700 000 を超える最初の周期は 95 200 ms
    assert await _drive(lift, clock, 1000 + 95100, 60) == "NONE"
    assert await _drive(lift, clock, 1000 + 95200, 60) == "MAX_RUN"


@pytest.mark.usefixtures("top_1800")
async def test_max_run_allows_the_opposite_direction() -> None:
    clock = ManualClock(1000.0)
    lift = FakeLift(clock)
    assert await _drive(lift, clock, 1000 + 90200, 30) == "MAX_RUN"
    assert await _drive(lift, clock, 1000 + 90300, 30, direction="down", press=2) == "NONE"
    assert lift.latest_state()["dir"] == "down"


async def test_provisional_names_max_run_pct() -> None:
    clock = ManualClock(1000.0)
    lift = FakeLift(clock)
    await _drive(lift, clock, 1200, 30)
    provisional = lift.latest_state()["provisional"]
    assert "LIFT_MAX_RUN_PCT" in provisional
    assert [n for n in provisional if "MAX_RUN" in n] == ["LIFT_MAX_RUN_PCT"]


async def test_ceiling_verdict_uses_the_margin_setting() -> None:
    """天井の判定は固定の 500 ではなく設定 `ceiling_margin_mm` を使う（以下・超えるの境）。"""
    clock = ManualClock(1000.0)
    lift = FakeLift(clock)
    for margin, mm, expected in ((500, 500, "CEILING_NEAR"), (500, 501, "NONE"),
                                 (1500, 1500, "CEILING_NEAR"), (1500, 1501, "NONE"),
                                 (150, 200, "NONE")):
        lift.set_ceiling_margin_mm(margin)
        await lift.send_hold(direction="up", speed=30, press=1, ceiling_status="MEASURED",
                             ceiling_mm=mm, ceiling_age_ms=0)
        clock.advance(100)
        lift._step(clock.now_ms)
        assert lift.latest_state()["ceiling"]["reason"] == expected, (margin, mm)
        assert (lift.latest_state()["reason"] == "CEILING_NEAR") == (expected == "CEILING_NEAR")
    assert "CEILING_MARGIN_MM" not in lift.latest_state()["provisional"]


async def _drive_down(lift, clock, until_ms, speed=100):
    """`hold` の下降を送り続けながら `state` を読む。"""
    state = None
    while clock.now_ms < until_ms:
        await lift.send_hold(direction="down", speed=speed, press=1, ceiling_status="MEASURED",
                             ceiling_mm=3000, ceiling_age_ms=0)
        clock.advance(100)
        lift._step(clock.now_ms)
        state = lift.latest_state()
    return state


async def test_down_to_zero_sets_bottom_and_stops_with_bottom() -> None:
    clock = ManualClock(1000.0)
    lift = FakeLift(clock)
    lift.set_height_mm(100)
    lift.set_height_ok(False)
    state = await _drive_down(lift, clock, 2000)
    assert state["height_mm"] == 0
    assert state["bottom"] is True
    assert state["height_ok"] is True
    # 次の周期: 下降は BOTTOM で止まる
    await lift.send_hold(direction="down", speed=100, press=1, ceiling_status="MEASURED",
                         ceiling_mm=3000, ceiling_age_ms=0)
    clock.advance(100)
    lift._step(clock.now_ms)
    stopped = lift.latest_state()
    assert stopped["dir"] == "stop"
    assert stopped["reason"] == "BOTTOM"
    assert stopped["height_mm"] == 0


async def test_up_leaving_zero_clears_bottom() -> None:
    clock = ManualClock(1000.0)
    lift = FakeLift(clock)
    lift.set_height_mm(0)
    lift.set_bottom(True)
    await lift.send_hold(direction="up", speed=100, press=1, ceiling_status="MEASURED",
                         ceiling_mm=3000, ceiling_age_ms=0)
    clock.advance(100)
    lift._step(clock.now_ms)
    state = lift.latest_state()
    assert state["height_mm"] == 10
    assert state["bottom"] is False


async def test_idle_backdoor_bottom_is_not_recomputed() -> None:
    clock = ManualClock(1000.0)
    lift = FakeLift(clock)
    lift.set_height_mm(500)
    lift.set_bottom(True)
    clock.advance(100)
    lift._step(clock.now_ms)
    assert lift.latest_state()["bottom"] is True
    lift.set_height_mm(0)
    lift.set_bottom(False)
    clock.advance(100)
    lift._step(clock.now_ms)
    assert lift.latest_state()["bottom"] is False


async def test_down_past_zero_in_one_step_is_clamped_to_zero() -> None:
    clock = ManualClock(1000.0)
    lift = FakeLift(clock)
    lift.set_height_mm(5)
    state = await _drive_down(lift, clock, 1100)
    assert state["height_mm"] == 0
    assert state["bottom"] is True
