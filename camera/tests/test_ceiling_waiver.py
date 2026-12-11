"""台帳 `W-3`（2026-12-11）: 天井の距離計の故障中、昇降部へ距離上限を超える測定値を送る。

`W-3` を閉じたら、この試験ごと消す（`conftest.py` の `_ceiling_waiver_off` も）。
"""

from __future__ import annotations

from hve_camera import control
from tests.test_control import Loop


def test_waiver_is_on_in_the_shipped_code(monkeypatch) -> None:
    """`conftest` が試験中は切っているので、出荷するコードで真になっているかをここで縛る。"""
    monkeypatch.undo()  # conftest の差し替えを外して、コードに書いた値を見る
    assert control.CEILING_WAIVER_ACTIVE is True
    assert control.CEILING_WAIVER_MM > 3000, "昇降部の閾値の上限（CEILING_MARGIN_MM_MAX）を超える"


async def test_broken_sensor_still_sends_far_measurement(monkeypatch) -> None:
    """距離計が読めない（まだ 1 行も来ない・古い）ときも、昇降部へは MEASURED の遠い値を送る。"""
    monkeypatch.setattr(control, "CEILING_WAIVER_ACTIVE", True)
    rig = Loop()
    await rig.step()  # まだ天井を読んでいない（本来は READ_ERROR）
    sent = rig.lift.ceiling_history[-1]
    assert sent["status"] == "MEASURED"
    assert sent["mm"] == control.CEILING_WAIVER_MM

    rig.hw.freeze_ceiling()
    await rig.step(700)  # 読み値が古くなる（本来は READ_ERROR）
    assert rig.lift.ceiling_history[-1]["status"] == "MEASURED"


async def test_lift_up_runs_without_a_sensor(monkeypatch) -> None:
    """距離計なしで上昇の hold が天井で止められない（偽昇降部の判定を通す）。"""
    monkeypatch.setattr(control, "CEILING_WAIVER_ACTIVE", True)
    rig = Loop()
    rig.loop.hold("lift_up", 30)
    state = None
    for _ in range(3):
        state = await rig.step()
    assert rig.holds[-1]["ceiling"]["status"] == "MEASURED"
    assert state["ceiling"]["ok"] is True
