"""ヨーの白線のしきい値の設定（WP-CAM-20）。**呼び出し側で縛る**（app の HTTP・uno_hw の送信スレッド・settings のファイル）。"""

from __future__ import annotations

import asyncio
import copy
import json
from pathlib import Path
from typing import Any

import pytest
from aiohttp.test_utils import TestClient, TestServer

from hve_camera.app import create_app
from hve_camera.ceiling import CeilingStatus
from hve_camera.hw.fake_hw import FakeHardware
from hve_camera.hw.fake_lift import FakeLift
from hve_camera.hw.fake_power import FakePower
from hve_camera.params import load_params
from hve_camera.settings import (
    load_settings,
    load_yaw_line,
    save_settings,
    save_yaw_line,
)
from hve_camera.uno_link import encode_yaw_line_cmd
from tests.cam_support import PARAMS, SETTINGS, ManualClock, RecordingVideoZoom
from tests.test_uno_hw import FakeSerial, PARAMS as UNO_PARAMS
from hve_camera.hw.uno_hw import UnoHardware

PARAMS_LOADED = load_params()


def _params_with_yaw_period(period_ms: int = 80) -> dict[str, Any]:
    params = dict(UNO_PARAMS)
    params["yaw_line_send_period_ms"] = period_ms
    return params


async def _wait_lines(serial: FakeSerial, prefix: str, count: int = 1, timeout: float = 2.0) -> list[str]:
    deadline = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < deadline:
        lines = [w.decode("ascii").strip() for w in serial.written if w.decode("ascii").startswith(prefix)]
        if len(lines) >= count:
            return lines
        await asyncio.sleep(0.01)
    raise AssertionError(f"{prefix} 行が {count} 本来なかった: {serial.written!r}")


# --- uno_link -----------------------------------------------------------------


def test_encode_yaw_line_cmd() -> None:
    assert encode_yaw_line_cmd(600, 400) == "L 600 400"
    assert encode_yaw_line_cmd(400, 600) == "L 400 600"
    for on_raw, off_raw in ((600, 600), (1024, 0), (-1, 0), (True, 0), (600.0, 400)):
        with pytest.raises(ValueError):
            encode_yaw_line_cmd(on_raw, off_raw)  # type: ignore[arg-type]


# --- settings のファイル（互いに消さない） -------------------------------------------


def test_yaw_line_round_trip_and_speed_preserved(tmp_path: Path) -> None:
    path = tmp_path / "settings.json"
    own = {axis: copy.deepcopy(SETTINGS[axis]) for axis in ("pitch", "yaw")}
    save_settings(own, path, PARAMS_LOADED, axes=("pitch", "yaw"))
    save_yaw_line({"on_raw": 700, "off_raw": 300}, path, PARAMS_LOADED)
    # 速度の保存でしきい値が消えない（逆も）
    data, is_default = load_settings(path, PARAMS_LOADED, axes=("pitch", "yaw"))
    assert is_default is False
    assert data == own
    yaw, yaw_default = load_yaw_line(path, PARAMS_LOADED)
    assert yaw_default is False
    assert yaw == {"on_raw": 700, "off_raw": 300}
    # 逆: しきい値の保存で速度が消えない
    save_settings({axis: copy.deepcopy(own[axis]) for axis in own}, path, PARAMS_LOADED, axes=("pitch", "yaw"))
    yaw, yaw_default = load_yaw_line(path, PARAMS_LOADED)
    assert yaw == {"on_raw": 700, "off_raw": 300}
    assert yaw_default is False
    assert json.loads(path.read_text(encoding="utf-8"))["yaw_line"] == {"on_raw": 700, "off_raw": 300}


def test_yaw_line_defaults_when_missing_or_broken(tmp_path: Path) -> None:
    path = tmp_path / "settings.json"
    yaw, using_defaults = load_yaw_line(path, PARAMS_LOADED)
    assert yaw == {"on_raw": 600, "off_raw": 400}
    assert using_defaults is True
    path.write_text("{broken", encoding="utf-8")
    yaw, using_defaults = load_yaw_line(path, PARAMS_LOADED)
    assert yaw == {"on_raw": 600, "off_raw": 400}
    assert using_defaults is True


@pytest.mark.parametrize("bad", [{"on_raw": 600, "off_raw": 600}, {"on_raw": 1024, "off_raw": 0}, {"on_raw": -1, "off_raw": 0}, {"on_raw": True, "off_raw": 0}, {"on_raw": 600}, {"on_raw": "600", "off_raw": 400}, None, [1]])
def test_yaw_line_validation_rejects_and_does_not_save(tmp_path: Path, bad: Any) -> None:
    path = tmp_path / "settings.json"
    save_yaw_line({"on_raw": 600, "off_raw": 400}, path, PARAMS_LOADED)
    before = path.read_text(encoding="utf-8")
    with pytest.raises(ValueError):
        save_yaw_line(bad, path, PARAMS_LOADED)
    assert path.read_text(encoding="utf-8") == before


# --- app の HTTP（昇降部につながらなくても動く・touch・起動時に hw へ） -----------------


async def _make_client(tmp_path: Path, hw: Any = None, clock: Any = None):
    clock = clock or ManualClock()
    hw = hw or FakeHardware(clock)
    path = tmp_path / "settings.json"
    app = create_app(
        hw,
        FakeLift(clock),
        settings=copy.deepcopy(SETTINGS),
        using_defaults=True,
        params=dict(PARAMS),
        clock=clock,
        video_zoom=RecordingVideoZoom(),
        power_hw=FakePower(),
        fake=True,
        autostart=False,
        settings_path=str(path),
    )
    client = TestClient(TestServer(app))
    await client.start_server()
    return client, app, hw, clock, path


async def test_yaw_line_http_without_lift_connection(tmp_path: Path) -> None:
    client, app, hw, clock, path = await _make_client(tmp_path)
    try:
        got = await client.get("/api/yaw_line")
        assert got.status == 200
        assert await got.json() == {"on_raw": 600, "off_raw": 400, "using_defaults": True}
        put = await client.put("/api/yaw_line", json={"on_raw": 700, "off_raw": 300})
        assert put.status == 200
        assert await put.json() == {"on_raw": 700, "off_raw": 300, "using_defaults": False}
        # PUT が hw へ渡る（FakeHardware が覚える）
        assert hw.yaw_line_history[-1] == (700, 300)
        got = await client.get("/api/yaw_line")
        assert await got.json() == {"on_raw": 700, "off_raw": 300, "using_defaults": False}
        # ファイルにも残る
        yaw, using_defaults = load_yaw_line(path, PARAMS_LOADED)
        assert (yaw, using_defaults) == ({"on_raw": 700, "off_raw": 300}, False)
    finally:
        await client.close()


async def test_yaw_line_put_rejects_same_and_out_of_range(tmp_path: Path) -> None:
    client, app, hw, clock, path = await _make_client(tmp_path)
    try:
        await client.put("/api/yaw_line", json={"on_raw": 650, "off_raw": 350})
        before = path.read_text(encoding="utf-8")
        history_len = len(hw.yaw_line_history)
        for bad in ({"on_raw": 600, "off_raw": 600}, {"on_raw": 1024, "off_raw": 0}, {"on_raw": True, "off_raw": 0}):
            resp = await client.put("/api/yaw_line", json=bad)
            assert resp.status == 400
            assert (await resp.json())["errors"]
        assert path.read_text(encoding="utf-8") == before
        assert len(hw.yaw_line_history) == history_len
    finally:
        await client.close()


async def test_startup_passes_saved_yaw_line_to_hw(tmp_path: Path) -> None:
    path = tmp_path / "settings.json"
    save_yaw_line({"on_raw": 711, "off_raw": 322}, path, PARAMS_LOADED)
    clock = ManualClock()
    hw = FakeHardware(clock)
    # create_app の組み立て（CameraApp の初期化）が保存値を hw へ渡す
    create_app(
        hw,
        FakeLift(clock),
        settings=copy.deepcopy(SETTINGS),
        using_defaults=True,
        params=dict(PARAMS),
        clock=clock,
        video_zoom=RecordingVideoZoom(),
        power_hw=FakePower(),
        fake=True,
        autostart=False,
        settings_path=str(path),
    )
    assert hw.yaw_line_history[0] == (711, 322)
    assert (hw.yaw_line_on_raw, hw.yaw_line_off_raw) == (711, 322)


async def test_yaw_line_put_touches_power(tmp_path: Path) -> None:
    client, app, hw, clock, path = await _make_client(tmp_path)
    camera = app["camera"]
    try:
        # 省電力に入れる: 最後の操作から時間が経った
        clock.advance(2000000.0)
        await camera.control_step()
        assert camera.power_mode() == "saving"
        resp = await client.put("/api/yaw_line", json={"on_raw": 640, "off_raw": 360})
        assert resp.status == 200
        assert camera.power_mode() == "active", "PUT /api/yaw_line で touch() する"
    finally:
        await client.close()


async def test_yaw_line_put_via_http_preserves_speed_settings(tmp_path: Path) -> None:
    client, app, hw, clock, path = await _make_client(tmp_path)
    try:
        own = {axis: copy.deepcopy(SETTINGS[axis]) for axis in ("pitch", "yaw")}
        save_settings(own, path, PARAMS_LOADED, axes=("pitch", "yaw"))
        resp = await client.put("/api/yaw_line", json={"on_raw": 680, "off_raw": 320})
        assert resp.status == 200
        data, is_default = load_settings(path, PARAMS_LOADED, axes=("pitch", "yaw"))
        assert data == own
        assert is_default is False
    finally:
        await client.close()


# --- uno_hw の送信スレッド（周期・置き換えた直後・B・R の間） ---------------------------


async def test_l_sent_periodically() -> None:
    clock = ManualClock()
    serial = FakeSerial()
    hw = UnoHardware(_params_with_yaw_period(80), clock, serial=serial)
    try:
        lines = await _wait_lines(serial, "L ", count=2)
        assert all(line.startswith("L ") for line in lines)
    finally:
        await hw.close()


async def test_l_sent_right_after_replacement() -> None:
    clock = ManualClock()
    serial = FakeSerial()
    # 周期は長く（置き換えた直後の送信でなければ来ない）
    hw = UnoHardware(_params_with_yaw_period(5000), clock, serial=serial)
    try:
        await _wait_lines(serial, "L ", count=1)
        serial.written.clear()
        hw.set_yaw_line_thresholds(711, 322)
        lines = await _wait_lines(serial, "L 711 322", count=1, timeout=1.0)
        assert lines[0] == "L 711 322"
    finally:
        await hw.close()


async def test_l_sent_right_after_b() -> None:
    clock = ManualClock(start_ms=10000.0)
    serial = FakeSerial()
    # 周期は長く（B の直後の送信でなければ来ない）
    hw = UnoHardware(_params_with_yaw_period(5000), clock, serial=serial)
    try:
        await _wait_lines(serial, "L ", count=1)
        serial.written.clear()
        serial.feed("B 100 hve_cam_io\n")
        assert await hw.read_ceiling() is not None
        lines = await _wait_lines(serial, "L ", count=1, timeout=1.0)
        assert lines[0].startswith("L ")
    finally:
        await hw.close()


async def test_l_sent_during_r() -> None:
    """設計 §8「省電力の `R` を送っている間も `L` を送る」。`saving` にしてから消したあとにも、周期で `L` が来ることで縛る（切り替え前の `M`/`L` で通さない）。"""
    clock = ManualClock()
    serial = FakeSerial()
    hw = UnoHardware(_params_with_yaw_period(80), clock, serial=serial)
    try:
        await hw.set_power_mode("saving", 0.0)
        await asyncio.sleep(0.2)  # 切り替え前に作りかけた行を流す
        serial.written.clear()
        lines = await _wait_lines(serial, "L ", count=2)
        assert all(line.startswith("L ") for line in lines), "R の間も周期で L を送る"
        all_lines = [w.decode("ascii").strip() for w in serial.written]
        assert any(line.startswith("R ") for line in all_lines), all_lines
    finally:
        await hw.close()


def test_fake_hw_remembers_thresholds() -> None:
    clock = ManualClock()
    hw = FakeHardware(clock)
    hw.set_yaw_line_thresholds(501, 499)
    assert (hw.yaw_line_on_raw, hw.yaw_line_off_raw) == (501, 499)
    assert hw.yaw_line_history == [(501, 499)]
