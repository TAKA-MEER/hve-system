"""`look`・視点リセット・`camera_base_mm` の中継（画面の WS と `/ws/module` を通る通しの試験）。

[-ui-th.md](../../docs/plan/detailed/DetailedDesign-ui-th.md) §2・§3・§4。`WP-CAM-21` の受け入れ:
偽の UNO（`fake_hw`）でヨー 90° から `view_reset` を送り、白線を通り抜けて `rehomed: true`・
ヨーが 0°（`aim_yaw_tol_deg` 以内）・倍率 1・ピッチの目標角 0 になるまでを通す。
"""

from __future__ import annotations

import copy
from pathlib import Path
from typing import Any

import pytest

from tests.cam_support import SETTINGS, wait_until
from tests.test_app import SETTINGS_DIR, Rig


@pytest.fixture
async def rig(loop) -> Any:
    r = Rig()
    await r.start()
    await wait_until(lambda: r.lift.connected)  # WS が開いている = 繋がっている
    assert r.esp32 is not None
    await wait_until(lambda: bool(r.esp32.hello_history))  # hello は接続の少し後に届く
    try:
        yield r
    finally:
        await r.stop()


async def pump_until(rig: Rig, predicate, steps: int = 800) -> Any:
    """`predicate(state)` が真になるまで `pump` する。"""
    state = None
    for _ in range(steps):
        state = await rig.pump()
        if predicate(state):
            return state
    raise AssertionError("条件が %d 周期のあいだ成り立たなかった" % steps)


async def prime_done(rig: Rig) -> Any:
    """起動から自分で回って `DONE`（原点が分かる）に進める。"""
    state = await rig.pump()
    return await pump_until(rig, lambda s: s["yaw_home"] == "DONE")


async def drive_yaw_to(rig: Rig, ws: Any, target_deg: float) -> Any:
    """画面の `hold` でヨーを `target_deg` まで回す（途切れる前に送り直す）。"""
    state = await rig.pump()
    for _ in range(400):
        if abs(state["yaw_deg"] - target_deg) <= 5:
            break
        axis = "yaw_left" if state["yaw_deg"] < target_deg else "yaw_right"
        await ws.send_json({"t": "hold", "axis": axis, "speed": 10})
        await rig.wait_axis(axis)
        state = await rig.pump()
        state = await rig.pump()
    await ws.send_json({"t": "release"})
    return state


# --- 視点リセット（通し） ----------------------------------------------------------------------


async def test_view_reset_from_90_deg_passes_the_line_and_faces_forward() -> None:
    """受け入れ (a)。ヨー 90° から `view_reset` → 白線を通り抜けて `rehomed: true`・0°・倍率 1・ピッチ目標 0・`DONE`。"""
    rig = Rig()
    await rig.start()
    try:
        await prime_done(rig)
        ws = await rig.browser()
        state = await drive_yaw_to(rig, ws, 90.0)
        assert abs(state["yaw_deg"] - 90.0) <= 5, state["yaw_deg"]
        assert state["view_reset"] is None, "まだ押していない"
        # 倍率とピッチをずらしておく（リセットで戻ること）
        await ws.send_json({"t": "zoom", "level": 2})
        await rig.wait_zoom(2.0)
        rig.camera.control.hold("pitch_up", 10)  # 短く押してピッチを動かす
        await rig.pump()
        rig.camera.control.release()
        await ws.send_json({"t": "view_reset"})
        await wait_until(lambda: rig.camera.control.view_reset_state() is not None)
        state = await pump_until(
            rig, lambda s: s["view_reset"] and s["view_reset"]["status"] == "DONE"
        )
        assert state["view_reset"] == {"status": "DONE", "rehomed": True}
        assert abs(state["yaw_deg"]) <= rig.params["aim_yaw_tol_deg"], state["yaw_deg"]
        assert state["zoom"] == 1.0
        assert rig.zoom.sent[-1] == 1.0
        assert state["pitch_deg"] == 0.0
    finally:
        await rig.stop()


async def test_view_reset_before_homing_searches_and_faces_forward() -> None:
    """受け入れ (b)。原点の前（向きが分からない）から `view_reset` → 探して前へ向ける。"""
    rig = Rig()
    await rig.start()
    try:
        await rig.pump()  # 1 回目は行が来る前
        ws = await rig.browser()
        await ws.send_json({"t": "view_reset"})
        await wait_until(lambda: rig.camera.control.view_reset_state() is not None)
        state = await pump_until(
            rig, lambda s: s["view_reset"] and s["view_reset"]["status"] == "DONE",
            steps=1200,
        )
        assert state["view_reset"] == {"status": "DONE", "rehomed": True}
        assert state["yaw_zeroed"] is True
        assert abs(state["yaw_deg"]) <= rig.params["aim_yaw_tol_deg"]
    finally:
        await rig.stop()


async def test_view_reset_from_inside_the_line_goes_out_first_then_passes() -> None:
    """受け入れ (c)。白線の範囲の中から始めても先に外へ出て組ができる。"""
    rig = Rig()
    await rig.start()
    try:
        state = await prime_done(rig)  # 白線の出た端（中間から出た側）で止まる
        ws = await rig.browser()
        await ws.send_json({"t": "view_reset"})
        await wait_until(lambda: rig.camera.control.view_reset_state() is not None)
        state = await pump_until(
            rig, lambda s: s["view_reset"] and s["view_reset"]["status"] == "DONE"
        )
        assert state["view_reset"] == {"status": "DONE", "rehomed": True}
        assert abs(state["yaw_deg"]) <= rig.params["aim_yaw_tol_deg"]
    finally:
        await rig.stop()


async def test_view_reset_is_not_accepted_from_ws_module() -> None:
    """変異 11 の芯。`/ws/module` からは受けない。"""
    rig = Rig()
    await rig.start()
    try:
        assert rig.client is not None
        module = await rig.client.ws_connect("/ws/module")
        await module.send_json({"t": "hello", "name": "ss", "role": "control", "operator": "auto"})
        await module.send_json({"t": "view_reset"})
        import asyncio as _aio
        await _aio.sleep(0.3)  # 受け付けてしまうならこのあいだに動く
        state = await rig.pump()
        assert state["view_reset"] is None
        assert rig.camera.control.view_reset_state() is None
        await module.close()
    finally:
        await rig.stop()


async def test_look_from_the_screen_drives_the_yaw_and_shows_in_state() -> None:
    rig = Rig()
    await rig.start()
    try:
        await prime_done(rig)  # 原点探しが回っていない（離したら止まる）
        ws = await rig.browser()
        await ws.send_json({"t": "look", "yaw_dps": 10, "pitch_dps": 0})
        await wait_until(lambda: rig.camera.control.build_state(0)["look"]["yaw_dps"] == 10.0)
        state = await rig.pump()
        assert rig.hw.yaw_running
        assert state["look"] == {"yaw_dps": 10.0, "pitch_dps": 0.0}
        await ws.send_json({"t": "release_look"})
        await wait_until(lambda: rig.camera.control.build_state(0)["look"]["yaw_dps"] == 0.0)
        state = await rig.pump()
        assert not rig.hw.yaw_running
        assert state["look"] == {"yaw_dps": 0.0, "pitch_dps": 0.0}
    finally:
        await rig.stop()


async def test_look_preempts_the_ss_aim() -> None:
    """変異 4 の芯。`look`（0 でない軸）で ss の `aim` は `PREEMPTED`。"""
    rig = Rig()
    await rig.start()
    try:
        assert rig.client is not None
        module = await rig.client.ws_connect("/ws/module")
        await module.send_json({"t": "hello", "name": "ss", "role": "control", "operator": "auto"})
        await module.send_json({"t": "aim", "press": 1, "pitch_deg": 10})
        await wait_until(
            lambda: rig.camera.port.record and rig.camera.port.record["status"] == "MOVING"
        )
        ws = await rig.browser()
        await ws.send_json({"t": "look", "yaw_dps": 5, "pitch_dps": 0})
        await wait_until(
            lambda: rig.camera.port.record and rig.camera.port.record["reason"] == "PREEMPTED"
        )
        assert rig.camera.port.record["status"] == "NOT_ARRIVED"
        await module.close()
    finally:
        await rig.stop()


async def test_view_reset_calls_touch_to_wake_from_saving() -> None:
    """変異 11 の芯。`view_reset` は操作に数える（省電力中なら戻る）。"""
    rig = Rig(use_fake_lift=True)
    await rig.start()
    try:
        await rig.pump(1_800_000)
        await rig.pump(1_500)
        assert rig.hw.power_mode == "saving"
        ws = await rig.browser()
        await ws.send_json({"t": "view_reset"})
        await wait_until(lambda: rig.hw.power_mode == "active")
        assert rig.camera.control.view_reset_state() is not None
    finally:
        await rig.stop()


async def test_aim_cancels_the_view_reset() -> None:
    """ss の `aim`（ピッチを置く）で視点リセットはやめる。"""
    rig = Rig()
    await rig.start()
    try:
        await prime_done(rig)
        ws = await rig.browser()
        await ws.send_json({"t": "view_reset"})
        await wait_until(lambda: rig.camera.control.view_reset_state() is not None)
        assert rig.client is not None
        module = await rig.client.ws_connect("/ws/module")
        await module.send_json({"t": "hello", "name": "ss", "role": "control", "operator": "auto"})
        await module.send_json({"t": "aim", "press": 1, "pitch_deg": 5})
        await wait_until(
            lambda: rig.camera.control.view_reset_state()
            and rig.camera.control.view_reset_state()["status"] == "CANCELLED"
        )
        await module.close()
    finally:
        await rig.stop()


# --- camera_base_mm の中継 ----------------------------------------------------------------------


async def test_get_settings_carries_the_lift_camera_base_mm(rig: Rig) -> None:
    assert rig.client is not None and rig.esp32 is not None
    for value in (0, 1800, 5000):
        rig.esp32.lift_settings["camera_base_mm"] = value
        rig.esp32.lift_settings["camera_top_mm"] = value + 845  # 差 100 以上に保つ（中継の検証）
        body = await (await rig.client.get("/api/settings")).json()
        assert body["settings"]["camera_base_mm"] == value


async def test_get_settings_works_with_a_lift_that_lacks_camera_base_mm(rig: Rig) -> None:
    assert rig.client is not None and rig.esp32 is not None
    del rig.esp32.lift_settings["camera_base_mm"]
    response = await rig.client.get("/api/settings")
    assert response.status == 200
    body = await response.json()
    assert "camera_base_mm" not in body["settings"]


async def test_put_settings_relays_camera_base_mm_to_the_lift_only(rig: Rig) -> None:
    assert rig.client is not None and rig.esp32 is not None
    good = {**copy.deepcopy(SETTINGS), "motor_max_pct": 50, "camera_base_mm": 2000}
    response = await rig.client.put("/api/settings", json=good)
    assert response.status == 200
    assert rig.esp32.put_bodies[-1]["camera_base_mm"] == 2000, "昇降部へ送る"
    assert rig.esp32.lift_settings["camera_base_mm"] == 2000
    assert (await response.json())["settings"]["camera_base_mm"] == 2000
    assert "camera_base_mm" not in Path(f"{SETTINGS_DIR}/settings-test.json").read_text(encoding="utf-8"), "自分では保存しない"


async def test_put_settings_without_camera_base_mm_does_not_send_it(rig: Rig) -> None:
    assert rig.client is not None and rig.esp32 is not None
    rig.esp32.lift_settings["camera_base_mm"] = 2100
    good = {**copy.deepcopy(SETTINGS), "motor_max_pct": 50}
    response = await rig.client.put("/api/settings", json=good)
    assert response.status == 200
    assert "camera_base_mm" not in rig.esp32.put_bodies[-1]
    assert rig.esp32.lift_settings["camera_base_mm"] == 2100


@pytest.mark.parametrize("value", [-1, 5001, 1800.5, "1800", True, None])
async def test_put_settings_rejects_a_bad_camera_base_mm(rig: Rig, value: Any) -> None:
    assert rig.client is not None and rig.esp32 is not None
    body = {**copy.deepcopy(SETTINGS), "motor_max_pct": 50, "camera_base_mm": value}
    response = await rig.client.put("/api/settings", json=body)
    assert response.status == 400
    assert any("camera_base_mm" in e for e in (await response.json())["errors"])
    assert not rig.esp32.put_bodies, "昇降部へ送らない"


# --- camera_top_mm の中継（下端と同じ扱い。差は両方あるときだけカメラモジュールで見る） -------------


async def test_get_settings_carries_the_lift_camera_top_mm(rig: Rig) -> None:
    assert rig.client is not None and rig.esp32 is not None
    for value in (845, 2645, 5800):
        rig.esp32.lift_settings["camera_top_mm"] = value
        rig.esp32.lift_settings["camera_base_mm"] = value - 845  # 差 100 以上に保つ（中継の検証）
        body = await (await rig.client.get("/api/settings")).json()
        assert body["settings"]["camera_top_mm"] == value


async def test_get_settings_works_with_a_lift_that_lacks_camera_top_mm(rig: Rig) -> None:
    assert rig.client is not None and rig.esp32 is not None
    del rig.esp32.lift_settings["camera_top_mm"]
    response = await rig.client.get("/api/settings")
    assert response.status == 200
    body = await response.json()
    assert "camera_top_mm" not in body["settings"]


async def test_put_settings_relays_camera_top_mm_to_the_lift_only(rig: Rig) -> None:
    assert rig.client is not None and rig.esp32 is not None
    good = {**copy.deepcopy(SETTINGS), "motor_max_pct": 50, "camera_top_mm": 3500}
    response = await rig.client.put("/api/settings", json=good)
    assert response.status == 200
    assert rig.esp32.put_bodies[-1]["camera_top_mm"] == 3500, "昇降部へ送る"
    assert rig.esp32.lift_settings["camera_top_mm"] == 3500
    assert (await response.json())["settings"]["camera_top_mm"] == 3500
    assert "camera_top_mm" not in Path(f"{SETTINGS_DIR}/settings-test.json").read_text(encoding="utf-8"), "自分では保存しない"


async def test_put_settings_without_camera_top_mm_does_not_send_it(rig: Rig) -> None:
    assert rig.client is not None and rig.esp32 is not None
    rig.esp32.lift_settings["camera_top_mm"] = 3000
    good = {**copy.deepcopy(SETTINGS), "motor_max_pct": 50}
    response = await rig.client.put("/api/settings", json=good)
    assert response.status == 200
    assert "camera_top_mm" not in rig.esp32.put_bodies[-1]
    assert rig.esp32.lift_settings["camera_top_mm"] == 3000


@pytest.mark.parametrize("value", [-1, 6001, 3300.5, "3300", True, None])
async def test_put_settings_rejects_a_bad_camera_top_mm(rig: Rig, value: Any) -> None:
    assert rig.client is not None and rig.esp32 is not None
    body = {**copy.deepcopy(SETTINGS), "motor_max_pct": 50, "camera_top_mm": value}
    response = await rig.client.put("/api/settings", json=body)
    assert response.status == 400
    assert any("camera_top_mm" in e for e in (await response.json())["errors"])
    assert not rig.esp32.put_bodies, "昇降部へ送らない"


async def test_put_settings_rejects_a_top_below_the_lift_when_both_present(rig: Rig) -> None:
    """本文に両方の高さがあり差が 99 なら、昇降部へ送る前に拒否する（差 100 は可）。"""
    assert rig.client is not None and rig.esp32 is not None
    bad = {**copy.deepcopy(SETTINGS), "motor_max_pct": 50,
           "camera_base_mm": 2000, "camera_top_mm": 2099}
    response = await rig.client.put("/api/settings", json=bad)
    assert response.status == 400
    assert any("camera_top_mm" in e for e in (await response.json())["errors"])
    assert not rig.esp32.put_bodies, "昇降部へ送らない"
    good = {**copy.deepcopy(SETTINGS), "motor_max_pct": 50,
            "camera_base_mm": 2000, "camera_top_mm": 2100}
    response = await rig.client.put("/api/settings", json=good)
    assert response.status == 200, await response.text()
    assert rig.esp32.lift_settings["camera_top_mm"] == 2100


async def test_put_settings_one_sided_top_diff_is_left_to_the_lift(rig: Rig) -> None:
    """上端だけ送り差が 99 なら、カメラモジュールは通し、昇降部の返事（400）をそのまま返す。"""
    assert rig.client is not None and rig.esp32 is not None
    rig.esp32.lift_settings["camera_base_mm"] = 1800
    body = {**copy.deepcopy(SETTINGS), "motor_max_pct": 50, "camera_top_mm": 1899}
    response = await rig.client.put("/api/settings", json=body)
    assert response.status == 400
    assert any("camera_top_mm" in e for e in (await response.json())["errors"])
    assert rig.esp32.put_bodies, "昇降部へは送っている（判断は昇降部）"
    assert rig.esp32.lift_settings["camera_top_mm"] == 2645, "昇降部は保存していない"
