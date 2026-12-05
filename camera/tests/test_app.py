"""`CameraApp` の試験。**本物の経路**を通す。

- 画面は aiohttp の WS クライアント（ブラウザ役）
- 昇降部は [`FakeEsp32`](cam_support.py)（本物の WS サーバ＋設定 API）＋**本物の `LiftLink`**
- 制御ループは `control_step()` を自分で回す（時計は `ManualClock`）

これで「画面が押した操作が昇降部の `hold`・`release` になる」までを途切れさせずに確かめる。
"""

from __future__ import annotations

import copy
import json
import socket
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import pytest
from aiohttp.test_utils import TestClient, TestServer

from hve_camera.__main__ import WEB_DIR
from hve_camera.app import VideoZoom, create_app
from hve_camera.ceiling import CeilingStatus
from hve_camera.hw.fake_hw import FakeHardware
from hve_camera.hw.fake_lift import FakeLift
from hve_camera.hw.fake_power import FakePower
from hve_camera.lift_link import LiftLink
from tests.cam_support import (
    PARAMS,
    SETTINGS,
    FakeEsp32,
    ManualClock,
    RecordingVideoCapture,
    RecordingVideoZoom,
    wait_until,
)

#: 設定を保存する場所。作業ツリーを汚さないよう `.briefs/tmp` の下へ置く
SETTINGS_DIR = str(Path(__file__).resolve().parents[2] / ".briefs" / "tmp" / "cam04")


class Rig:
    """アプリ・昇降部・画面（ブラウザ役）をまとめたもの。

    `use_fake_lift=False`（既定）だと**本物の `LiftLink` ＋ 偽 ESP32 サーバ**。
    `use_fake_lift=True` にするとプロセス内の `FakeLift`（`POST /api/fake` の試験用）。
    """

    def __init__(self, *, fake: bool = True, autostart: bool = False,
                 deliver_zoom: bool = True, use_fake_lift: bool = False,
                 web_dir: str | None = None) -> None:
        self.clock = ManualClock()
        self.esp32: FakeEsp32 | None = None
        self.hw = FakeHardware(self.clock)
        self.hw.set_steady_ceiling(CeilingStatus.MEASURED, 2000)
        self.zoom = RecordingVideoZoom(deliver=deliver_zoom)
        #: 外し忘れの省電力（`WP-CAM-13`）の偽物。電源の口は必ず偽物
        self.power = FakePower()
        self.capture = RecordingVideoCapture()
        self.settings = copy.deepcopy(SETTINGS)
        self.fake = fake
        self.autostart = autostart
        self.use_fake_lift = use_fake_lift
        #: 画面を配る置き場（`WP-UI-02` で `camera/web` を入れ直す）
        self.web_dir = web_dir
        self.client: TestClient | None = None
        self.app: Any = None
        self.params: dict[str, Any] = dict(PARAMS)

    @property
    def camera(self) -> Any:
        assert self.app is not None, "先に start() する"
        return self.app["camera"]

    @property
    def lift(self) -> Any:
        return self.camera._lift  # noqa: SLF001 - 試験から接続状態を見る

    @property
    def holds(self) -> list[dict[str, Any]]:
        """昇降部が受け取った `hold` の履歴。どちらの昇降部でも同じ。"""
        if self.use_fake_lift:
            return self.lift.hold_history
        assert self.esp32 is not None
        return self.esp32.hold_history

    @property
    def releases(self) -> list[dict[str, Any]]:
        if self.use_fake_lift:
            return self.lift.release_history
        assert self.esp32 is not None
        return self.esp32.release_history

    async def start(self) -> TestClient:
        """偽 ESP32 を立ててから、**本物の `LiftLink`** をその URL に繋いでアプリを作る。"""
        if self.use_fake_lift:
            lift: Any = FakeLift(self.clock)
        else:
            self.esp32 = FakeEsp32(self.clock)
            url = await self.esp32.start()
            parts = urlsplit(self.esp32.http_base)
            self.params["lift_host"] = parts.hostname or "127.0.0.1"
            self.params["lift_port"] = parts.port or 80
            lift = LiftLink(url, self.clock)

        self.app = create_app(
            self.hw,
            lift,
            settings=self.settings,
            using_defaults=True,
            params=self.params,
            clock=self.clock,
            video_zoom=self.zoom,
            video_capture=self.capture,
            power_hw=self.power,
            fake=self.fake,
            autostart=self.autostart,
            settings_path=f"{SETTINGS_DIR}/settings-test.json",
            web_dir=self.web_dir,
        )
        self.client = TestClient(TestServer(self.app))
        await self.client.start_server()
        return self.client

    async def stop(self) -> None:
        if self.client is not None:
            await self.client.close()
            self.client = None
        if self.esp32 is not None:
            await self.esp32.stop()
            self.esp32 = None

    async def pump(self, ms: float = 100) -> Any:
        """1 周期ぶん進める。天井は「十分遠い」を保つ（`freeze` したら止まる）。"""
        self.clock.advance(ms)
        await self.camera.control_step()
        if self.use_fake_lift:
            self.lift._step(self.clock())  # noqa: SLF001 - プロセス内の偽物は手で進める
        return await self.camera.broadcast_state()

    async def wait_holds(self, count: int) -> None:
        """昇降部に `hold` が `count` 本届くまで待つ。"""
        await wait_until(lambda: len(self.holds) >= count)

    async def wait_releases(self, count: int) -> None:
        await wait_until(lambda: len(self.releases) >= count)

    async def wait_state(self) -> None:
        """昇降部から `state` が届くまで待つ。"""
        await wait_until(lambda: self.lift.latest_state() is not None)

    async def wait_zoom(self, level: float) -> None:
        """その倍率が `hve_video` へ送られるまで待つ。"""
        await wait_until(lambda: self.zoom.sent and self.zoom.sent[-1] == level)

    async def wait_axis(self, axis: str | None) -> None:
        """制御ループがその軸を操作中になるまで待つ。**画面からの操作が届くまで待つ。**"""
        await wait_until(lambda: self.camera.control.build_state(1)["active_axis"] == axis)

    async def browser(self) -> Any:
        """画面（ブラウザ役）の WS を返す。**繋がったときの `state` は読み終えておく。**"""
        assert self.client is not None
        ws = await self.client.ws_connect("/ws")
        await ws.receive_json(timeout=2)
        return ws

    def last_hold(self) -> dict[str, Any]:
        assert self.holds, "まだ `hold` を受けていない"
        return self.holds[-1]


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


# --- 画面 → 昇降部の本物の経路 ----------------------------------------------------------------------


async def test_hold_from_the_browser_reaches_the_esp32(rig: Rig) -> None:
    await rig.pump()  # 天井の読み値と `state` を手に入れる
    await rig.wait_state()
    ws = await rig.browser()
    await ws.send_json({"t": "hold", "axis": "lift_up", "speed": 30})
    await rig.wait_axis("lift_up")
    await rig.pump()
    await rig.wait_holds(1)

    hold = rig.last_hold()
    assert hold["t"] == "hold"
    assert hold["dir"] == "up"
    assert hold["speed"] == 30
    assert "duty" not in hold
    assert hold["press"] == 1
    assert hold["ceiling"]["status"] == "MEASURED"
    assert rig.esp32 is not None and rig.esp32.hello_history[0]["ceiling_sensor"] is True
    await ws.close()


async def test_no_hold_or_release_while_idle_but_ceiling_is_sent(rig: Rig) -> None:
    """止まっている間も `ceiling` を送る（ほかの上部モジュールの上昇の判定に使う。§2.3）。

    **変異 1 を本物の WS 経路で縛る。**`hold`・`release` は送らない。
    """
    for _ in range(3):
        await rig.pump()
    assert rig.holds == []
    assert rig.releases == []
    assert rig.esp32 is not None
    esp32 = rig.esp32
    await wait_until(lambda: bool(esp32.ceiling_history))  # WS 越しなので少し遅れて届く
    assert rig.esp32.ceiling_history[-1]["t"] == "ceiling"
    assert rig.esp32.ceiling_history[-1]["status"] == "MEASURED"


async def test_press_increases_over_the_wire(rig: Rig) -> None:
    """向きを入れ替えると `press` が増える（本物の WS 経路）。"""
    ws = await rig.browser()
    await ws.send_json({"t": "hold", "axis": "lift_up", "speed": 30})
    await rig.wait_axis("lift_up")
    await rig.pump()
    await ws.send_json({"t": "hold", "axis": "lift_down", "speed": 30})
    await rig.wait_axis("lift_down")
    await rig.pump()
    await rig.wait_holds(2)
    assert [h["press"] for h in rig.holds] == [1, 2]
    await ws.close()


async def test_release_from_the_browser_sends_release(rig: Rig) -> None:
    """**変異 4 を本物の経路で縛る。**離したら `release` を送る。"""
    ws = await rig.browser()
    await ws.send_json({"t": "hold", "axis": "lift_up", "speed": 30})
    await rig.wait_axis("lift_up")
    await rig.pump()
    await rig.wait_holds(1)

    await ws.send_json({"t": "release"})
    await rig.wait_axis(None)  # release が届くのを待つ
    await rig.pump()
    await rig.wait_releases(1)
    assert rig.releases[-1]["press"] == 1
    await rig.pump()
    assert len(rig.releases) == 1, "`release` は 1 度だけ"
    await ws.close()


async def test_closing_the_browser_releases_its_hold(rig: Rig) -> None:
    """切断は `release` 扱い。"""
    ws = await rig.browser()
    await ws.send_json({"t": "hold", "axis": "lift_up", "speed": 30})
    await rig.wait_axis("lift_up")
    await rig.pump()
    await rig.wait_holds(1)

    await ws.close()
    await rig.pump()
    await rig.wait_releases(1)


async def test_closing_one_screen_does_not_stop_another_screen_hold(rig: Rig) -> None:
    """spec §1.6「止めたいときに止められない場面を作らない」。"""
    first = await rig.browser()
    second = await rig.browser()

    await second.send_json({"t": "hold", "axis": "lift_up", "speed": 30})
    await rig.wait_axis("lift_up")
    await rig.pump()
    await rig.wait_holds(1)

    await first.close()
    await rig.pump()
    await rig.pump()
    await rig.wait_holds(2)
    assert len(rig.holds) >= 2, "別画面の操作は止めない"
    assert rig.releases == []

    await second.close()


async def test_unknown_and_broken_messages_are_ignored(rig: Rig) -> None:
    ws = await rig.browser()
    await ws.send_str("これは JSON ではない")
    await ws.send_json([1, 2, 3])
    await ws.send_json({"t": "explode"})
    await ws.send_json({"t": "hold", "axis": "diagonal", "speed": 10})
    await rig.pump()
    assert rig.holds == [], "読めないものは無視して押していないまま"
    await ws.close()


# --- 画面へ配る state --------------------------------------------------------------------------------


async def test_state_is_pushed_to_the_browser_with_the_client_count(rig: Rig) -> None:
    await rig.pump()
    first = await rig.browser()
    second = await rig.browser()  # 繋がった直後の配信は 2 人分
    state = await first.receive_json(timeout=2)
    assert state["t"] == "state"
    assert state["clients"] == 2
    assert state["fake"] is True
    assert "provisional" in state
    assert state["lift"]["lift_ip"] == "127.0.0.1"
    assert state["ceiling"]["status"] == "MEASURED"
    await first.close()
    await second.close()


async def test_link_lost_when_the_esp32_stops_sending(rig: Rig) -> None:
    """**LINK_LOST の経路。**`state` が `lift_state_timeout_ms` 越えで届かなくなったら出る。"""
    ws = await rig.browser()
    await rig.pump()
    await rig.wait_state()  # 昇降部の `state` を受け取るまで待つ
    state = await rig.camera.broadcast_state()
    assert state["lift"]["link"] == "ok"

    assert rig.esp32 is not None
    rig.esp32.silent = True  # state を出し止める
    state = await rig.pump(1000)
    assert state["lift"]["link"] == "lost"
    assert state["reason"] == "LINK_LOST"
    await ws.close()


async def test_hold_is_dropped_while_the_link_is_lost(rig: Rig) -> None:
    """繋がっていない間は指令を送らない（送っても捨てられる）。"""
    ws = await rig.browser()
    await rig.pump()
    before = len(rig.holds)
    await rig.lift.close()  # 昇降部を落とす
    await ws.send_json({"t": "hold", "axis": "lift_up", "speed": 30})
    await rig.wait_axis("lift_up")
    await rig.pump()
    assert len(rig.holds) == before
    await ws.close()


# --- 倍率 -------------------------------------------------------------------------------------------


async def test_zoom_from_the_browser_reaches_hve_video(rig: Rig) -> None:
    ws = await rig.browser()
    await ws.send_json({"t": "zoom", "level": 2})
    await rig.wait_zoom(2.0)
    assert rig.zoom.sent == [2.0]
    await ws.send_json({"t": "zoom", "level": 2.3})
    await rig.wait_zoom(2.5)
    assert rig.zoom.sent == [2.0, 2.5], "zoom_step=0.5 の倍数にそろえる"
    await ws.send_json({"t": "zoom", "level": 99})
    await rig.wait_zoom(4.0)
    assert rig.zoom.sent[-1] == 4.0, "zoom_max=4 で止める"
    await ws.close()


async def test_a_new_screen_resets_the_zoom_for_everyone(rig: Rig) -> None:
    """spec §1.5。画面が繋がったら倍率を 1 に戻し、全画面に配る。"""
    first = await rig.browser()
    await first.send_json({"t": "zoom", "level": 3})
    await rig.wait_zoom(3.0)

    second = await rig.browser()
    await rig.wait_zoom(1.0)
    state = await first.receive_json(timeout=2)
    assert state["zoom"] == 1.0, "全画面に配る"
    await first.close()
    await second.close()


async def test_zoom_survives_absent_hve_video() -> None:
    """`hve_video` が居なくても例外は投げず、送れなかった倍率を覚えておく。"""
    zoom = VideoZoom(1)  # 1 番ポートには誰も居ない
    try:
        assert await zoom.send_zoom(2.0) is False
        assert zoom.pending == 2.0
    finally:
        await zoom.close()


async def test_zoom_logs_only_when_it_starts_and_stops_failing(caplog) -> None:
    """**同じ失敗を 100 ms ごとに出さない。**送れなくなったときと復帰したときだけ出す。"""
    from aiohttp import web

    def unused_port() -> int:
        """誰も居ないポートを 1 個取る（`hve_video` を出し入れするため）。"""
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            return int(probe.getsockname()[1])

    def video_app() -> web.Application:
        """`hve_video` 役。`POST /zoom` を受け取るだけ。"""
        async def zoom_handler(request: web.Request) -> web.Response:
            await request.json()
            return web.json_response({"ok": True})

        app = web.Application()
        app.router.add_post("/zoom", zoom_handler)
        return app

    port = unused_port()
    zoom = VideoZoom(port)
    video = TestClient(TestServer(video_app(), port=port))
    await video.start_server()
    try:
        # 1. 最初から送れるとき: 記録しない
        with caplog.at_level("INFO", logger="hve_camera.app"):
            assert await zoom.send_zoom(1.5) is True
        assert caplog.records == [], [r.getMessage() for r in caplog.records]

        # 2. `hve_video` を止める: 送れなくなったときだけ 1 回、続けても 1 回
        await video.close()
        with caplog.at_level("INFO", logger="hve_camera.app"):
            for level in (2.0, 2.5, 3.0):
                assert await zoom.send_zoom(level) is False
        assert len([r for r in caplog.records if "送れなかった" in r.getMessage()]) == 1, (
            [r.getMessage() for r in caplog.records]
        )

        # 3. 復活したら: 復帰の記録を 1 回
        caplog.clear()
        again = TestClient(TestServer(video_app(), port=port))
        await again.start_server()
        with caplog.at_level("INFO", logger="hve_camera.app"):
            assert await zoom.send_zoom(2.0) is True
            assert await zoom.send_zoom(2.5) is True
        assert len([r for r in caplog.records if "送れるように" in r.getMessage()]) == 1, (
            [r.getMessage() for r in caplog.records]
        )
        await again.close()
    finally:
        await zoom.close()


async def test_app_retries_the_zoom_it_could_not_send(loop) -> None:
    """**送れなかった倍率を次の周期に送り直す。**（握り潰す経路を縛る）"""
    r = Rig(autostart=True, deliver_zoom=False)
    await r.start()
    try:
        ws = await r.browser()
        await ws.send_json({"t": "zoom", "level": 2})
        await wait_until(lambda: len(r.zoom.sent) >= 3, timeout=3.0)
        assert set(r.zoom.sent) == {2.0}
        assert r.zoom.pending == 2.0, "送れないので持ち続ける"
        await ws.close()
    finally:
        await r.stop()


# --- 設定 API（昇降は昇降部へ中継。protocol §4） -------------------------------------------------------


async def test_get_settings_merges_lift_settings(rig: Rig) -> None:
    assert rig.client is not None
    response = await rig.client.get("/api/settings")
    assert response.status == 200
    body = await response.json()
    assert body["using_defaults"] is True
    assert body["settings"]["pitch"] == SETTINGS["pitch"]
    assert body["settings"]["lift_up"] == {"min": 10, "max": 60, "init": 30}
    assert body["settings"]["motor_max_pct"] == 50


async def test_get_settings_carries_the_lift_ceiling_standalone(rig: Rig) -> None:
    """昇降部の `ceiling_standalone` を `GET` に載せる（落とさない）。"""
    assert rig.client is not None and rig.esp32 is not None
    for value in (True, False):
        rig.esp32.lift_settings["ceiling_standalone"] = value
        body = await (await rig.client.get("/api/settings")).json()
        assert body["settings"]["ceiling_standalone"] is value


async def test_get_settings_works_with_a_lift_that_lacks_ceiling_standalone(rig: Rig) -> None:
    """このパケットより前の昇降部（`ceiling_standalone` が無い）でも設定画面が開ける。"""
    assert rig.client is not None and rig.esp32 is not None
    rig.esp32.supports_ceiling_standalone = False
    del rig.esp32.lift_settings["ceiling_standalone"]
    response = await rig.client.get("/api/settings")
    assert response.status == 200
    body = await response.json()
    assert "ceiling_standalone" not in body["settings"]
    assert body["settings"]["motor_max_pct"] == 50


async def test_put_settings_relays_ceiling_standalone_to_the_lift_only(rig: Rig) -> None:
    """`ceiling_standalone` は昇降部へ中継し、自分のファイルには保存しない。"""
    assert rig.client is not None and rig.esp32 is not None
    good = {**copy.deepcopy(SETTINGS), "motor_max_pct": 50, "ceiling_standalone": False}
    response = await rig.client.put("/api/settings", json=good)
    assert response.status == 200
    assert rig.esp32.put_bodies[-1]["ceiling_standalone"] is False, "昇降部へ送る"
    assert rig.esp32.lift_settings["ceiling_standalone"] is False
    assert (await response.json())["settings"]["ceiling_standalone"] is False
    assert "ceiling_standalone" not in Path(f"{SETTINGS_DIR}/settings-test.json").read_text(encoding="utf-8"), "自分では保存しない"


async def test_put_settings_without_ceiling_standalone_does_not_send_it(rig: Rig) -> None:
    """本文に無ければ昇降部へも送らない（昇降部は今の値を保つ。`true` に戻さない）。"""
    assert rig.client is not None and rig.esp32 is not None
    rig.esp32.lift_settings["ceiling_standalone"] = False
    good = {**copy.deepcopy(SETTINGS), "motor_max_pct": 50}
    response = await rig.client.put("/api/settings", json=good)
    assert response.status == 200
    assert "ceiling_standalone" not in rig.esp32.put_bodies[-1]
    assert rig.esp32.lift_settings["ceiling_standalone"] is False


@pytest.mark.parametrize("value", ["yes", 1, None])
async def test_put_settings_rejects_a_non_boolean_ceiling_standalone(rig: Rig, value: Any) -> None:
    assert rig.client is not None and rig.esp32 is not None
    body = {**copy.deepcopy(SETTINGS), "motor_max_pct": 50, "ceiling_standalone": value}
    response = await rig.client.put("/api/settings", json=body)
    assert response.status == 400
    assert any("ceiling_standalone" in e for e in (await response.json())["errors"])
    assert not rig.esp32.put_bodies, "昇降部へ送らない"


async def test_get_settings_carries_the_lift_ceiling_margin_mm(rig: Rig) -> None:
    """昇降部の `ceiling_margin_mm` を `GET` に載せる（落とさない）。"""
    assert rig.client is not None and rig.esp32 is not None
    for value in (500, 1200):
        rig.esp32.lift_settings["ceiling_margin_mm"] = value
        body = await (await rig.client.get("/api/settings")).json()
        assert body["settings"]["ceiling_margin_mm"] == value


async def test_get_settings_works_with_a_lift_that_lacks_ceiling_margin_mm(rig: Rig) -> None:
    """`ceiling_margin_mm` が無い昇降部でも設定画面が開ける（欄は載せない）。"""
    assert rig.client is not None and rig.esp32 is not None
    rig.esp32.supports_ceiling_margin = False
    del rig.esp32.lift_settings["ceiling_margin_mm"]
    response = await rig.client.get("/api/settings")
    assert response.status == 200
    body = await response.json()
    assert "ceiling_margin_mm" not in body["settings"]
    assert body["settings"]["ceiling_standalone"] is True


async def test_put_settings_relays_ceiling_margin_mm_to_the_lift_only(rig: Rig) -> None:
    """`ceiling_margin_mm` は昇降部へ中継し、自分のファイルには保存しない。"""
    assert rig.client is not None and rig.esp32 is not None
    good = {**copy.deepcopy(SETTINGS), "motor_max_pct": 50, "ceiling_margin_mm": 800}
    response = await rig.client.put("/api/settings", json=good)
    assert response.status == 200
    assert rig.esp32.put_bodies[-1]["ceiling_margin_mm"] == 800, "昇降部へ送る"
    assert rig.esp32.lift_settings["ceiling_margin_mm"] == 800
    assert (await response.json())["settings"]["ceiling_margin_mm"] == 800
    assert "ceiling_margin_mm" not in Path(f"{SETTINGS_DIR}/settings-test.json").read_text(encoding="utf-8"), "自分では保存しない"


async def test_put_settings_without_ceiling_margin_mm_does_not_send_it(rig: Rig) -> None:
    """本文に無ければ昇降部へも送らない（昇降部は今の値を保つ。500 に戻さない）。"""
    assert rig.client is not None and rig.esp32 is not None
    rig.esp32.lift_settings["ceiling_margin_mm"] = 900
    good = {**copy.deepcopy(SETTINGS), "motor_max_pct": 50}
    response = await rig.client.put("/api/settings", json=good)
    assert response.status == 200
    assert "ceiling_margin_mm" not in rig.esp32.put_bodies[-1]
    assert rig.esp32.lift_settings["ceiling_margin_mm"] == 900


@pytest.mark.parametrize("value", [149, 3001, 500.5, "500", True, None])
async def test_put_settings_rejects_a_bad_ceiling_margin_mm(rig: Rig, value: Any) -> None:
    assert rig.client is not None and rig.esp32 is not None
    body = {**copy.deepcopy(SETTINGS), "motor_max_pct": 50, "ceiling_margin_mm": value}
    response = await rig.client.put("/api/settings", json=body)
    assert response.status == 400
    assert any("ceiling_margin_mm" in e for e in (await response.json())["errors"])
    assert not rig.esp32.put_bodies, "昇降部へ送らない"


async def test_get_settings_is_503_when_the_lift_is_gone(loop) -> None:
    """昇降部に繋がらないときは `503`（protocol §4）。"""
    r = Rig()
    await r.start()
    r.params["lift_host"] = "127.0.0.1"
    r.params["lift_port"] = 1  # 誰も居ない
    try:
        assert r.client is not None
        response = await r.client.get("/api/settings")
        assert response.status == 503
    finally:
        await r.stop()


async def test_put_settings_rejects_invalid_and_keeps_the_old_ones(rig: Rig) -> None:
    assert rig.client is not None
    bad = {"lift_up": {"min": 90, "max": 10, "init": 50}}  # min > max かつ項目が足りない
    response = await rig.client.put("/api/settings", json=bad)
    assert response.status == 400
    body = await response.json()
    assert body["errors"], "理由の一覧を返す"
    assert rig.settings["pitch"] == SETTINGS["pitch"], "保存せず、元のまま"


async def test_put_settings_relays_and_saves(rig: Rig) -> None:
    assert rig.client is not None
    assert rig.esp32 is not None
    good = {
        "lift_up": {"min": 10, "max": 20, "init": 15},
        "lift_down": {"min": 10, "max": 60, "init": 30},
        "pitch": {"min": 1, "max": 30, "init": 10},
        "yaw": {"min": 2, "max": 30, "init": 10},
        "motor_max_pct": 30,
    }
    response = await rig.client.put("/api/settings", json=good)
    assert response.status == 200
    body = await response.json()
    assert body["using_defaults"] is False
    # 昇降の 2 軸と上限は昇降部へ中継する
    assert rig.esp32.lift_settings["lift_up"] == {"min": 10, "max": 20, "init": 15}
    assert rig.esp32.lift_settings["motor_max_pct"] == 30
    # 自分の 2 軸だけを保存する（`motor_max_pct` は持ち主の昇降部が持つ）
    assert rig.settings["yaw"] == {"min": 2, "max": 30, "init": 10}
    assert rig.settings["lift_up"] == {"min": 10, "max": 20, "init": 15}
    assert rig.settings["motor_max_pct"] == 30
    assert body["settings"]["motor_max_pct"] == 30

    ws = await rig.browser()
    await ws.send_json({"t": "hold", "axis": "lift_up", "speed": 999})
    await rig.wait_axis("lift_up")
    await rig.pump()
    await rig.wait_holds(1)
    assert rig.last_hold()["speed"] == 20, "保存した設定の上限を使う"
    await ws.close()


async def test_put_settings_requires_the_motor_max_pct(rig: Rig) -> None:
    """`motor_max_pct` が欠けた `PUT` は 400（昇降部の新しいファームに合わせる）。"""
    assert rig.client is not None
    assert rig.esp32 is not None
    good = {
        "lift_up": {"min": 10, "max": 20, "init": 15},
        "lift_down": {"min": 10, "max": 60, "init": 30},
        "pitch": {"min": 1, "max": 30, "init": 10},
        "yaw": {"min": 2, "max": 30, "init": 10},
    }
    response = await rig.client.put("/api/settings", json=good)
    assert response.status == 400
    body = await response.json()
    assert any("motor_max_pct" in error for error in body["errors"])
    assert rig.settings["yaw"] == SETTINGS["yaw"], "保存せず、元のまま"


@pytest.mark.parametrize("value", [9, 101, 50.5, True])
async def test_put_settings_rejects_a_bad_motor_max_pct(rig: Rig, value: Any) -> None:
    """範囲外・小数・真偽値の上限は 400 で、自分も昇降部も保存しない。"""
    assert rig.client is not None
    assert rig.esp32 is not None
    good = {
        "lift_up": {"min": 10, "max": 20, "init": 15},
        "lift_down": {"min": 10, "max": 60, "init": 30},
        "pitch": {"min": 1, "max": 30, "init": 10},
        "yaw": {"min": 2, "max": 30, "init": 10},
        "motor_max_pct": value,
    }
    response = await rig.client.put("/api/settings", json=good)
    assert response.status == 400
    assert rig.settings["yaw"] == SETTINGS["yaw"], "保存せず、元のまま"
    assert rig.esp32.lift_settings["motor_max_pct"] == 50, "昇降部へ送らない"


async def test_put_settings_does_not_store_the_motor_in_the_own_file(rig: Rig) -> None:
    """`motor_max_pct` はカメラモジュールのファイルに保存しない（持ち主は昇降部）。"""
    assert rig.client is not None
    good = {
        "lift_up": {"min": 10, "max": 20, "init": 15},
        "lift_down": {"min": 10, "max": 60, "init": 30},
        "pitch": {"min": 1, "max": 30, "init": 10},
        "yaw": {"min": 2, "max": 30, "init": 10},
        "motor_max_pct": 30,
    }
    response = await rig.client.put("/api/settings", json=good)
    assert response.status == 200
    text = Path(f"{SETTINGS_DIR}/settings-test.json").read_text(encoding="utf-8")
    assert "motor_max_pct" not in text
    assert json.loads(text) == {
        "pitch": {"min": 1, "max": 30, "init": 10},
        "yaw": {"min": 2, "max": 30, "init": 10},
    }


async def test_put_settings_does_not_save_when_the_lift_refuses(rig: Rig) -> None:
    """**変異 5 の芯。**昇降部が `400` を返したのに自分の 2 軸を保存したら赤になる。"""
    assert rig.client is not None
    assert rig.esp32 is not None
    rig.esp32.fail_put = True
    good = {
        "lift_up": {"min": 10, "max": 20, "init": 15},
        "lift_down": {"min": 10, "max": 60, "init": 30},
        "pitch": {"min": 1, "max": 30, "init": 10},
        "yaw": {"min": 2, "max": 30, "init": 10},
        "motor_max_pct": 50,
    }
    response = await rig.client.put("/api/settings", json=good)
    assert response.status == 400
    body = await response.json()
    assert body["errors"], "昇降部の理由を返す"
    assert rig.settings["yaw"] == SETTINGS["yaw"], "自分も保存しない"


async def test_put_settings_is_503_when_the_lift_is_gone(loop) -> None:
    """昇降部に繋がらなければ `503` で何も保存しない。"""
    r = Rig()
    await r.start()
    r.params["lift_host"] = "127.0.0.1"
    r.params["lift_port"] = 1
    try:
        assert r.client is not None
        good = copy.deepcopy(SETTINGS)
        good["motor_max_pct"] = 50
        response = await r.client.put("/api/settings", json=good)
        assert response.status == 503
        assert r.settings == SETTINGS
    finally:
        await r.stop()


# --- 偽物の API -------------------------------------------------------------------------------------


@pytest.fixture
async def fake_rig(loop) -> Any:
    """`POST /api/fake` の試験用。昇降部はプロセス内の `FakeLift`。"""
    r = Rig(use_fake_lift=True)
    await r.start()
    try:
        yield r
    finally:
        await r.stop()


async def test_fake_api_changes_the_ceiling_and_the_lift(fake_rig: Rig) -> None:
    rig = fake_rig
    assert rig.client is not None
    response = await rig.client.post(
        "/api/fake",
        json={"ceiling": {"status": "MEASURED", "mm": 120}, "height_mm": 800, "bottom": True},
    )
    assert response.status == 200
    assert await response.json() == {"ok": True}

    await rig.pump()
    state = await rig.camera.broadcast_state()
    assert state["ceiling"]["mm"] == 120
    assert state["lift"]["height_mm"] == 800
    assert state["lift"]["bottom"] is True


async def test_fake_api_other_owner_and_arm_reach_the_screen_state(fake_rig: Rig) -> None:
    """別の上部モジュールが持ち主・腕が出ている、を偽物 API で作れて、画面の `state` に届く。

    自分の判定を出さず（変異 3）、`modules` の `busy_label`・`arm.out` を運ぶ。
    """
    rig = fake_rig
    assert rig.client is not None
    response = await rig.client.post(
        "/api/fake",
        json={"arm_out": True, "other_owner": {"name": "fk", "busy_label": "測定操作中"}},
    )
    assert response.status == 200
    await rig.pump()
    rig.lift._step(rig.clock())  # noqa: SLF001
    state = await rig.camera.broadcast_state()
    assert state["lift"]["owner_name"] == "fk"
    assert state["lift"]["owner_operator"] == "auto"
    assert state["ceiling"]["ok"] is None, "fk が持ち主のとき、自分の判定を出さない"
    assert {m["name"]: m["busy_label"] for m in state["modules"]}["fk"] == "測定操作中"
    assert state["arm"]["out"] is True
    bad = await rig.client.post("/api/fake", json={"arm_out": "yes"})
    assert bad.status == 400


async def test_fake_api_can_freeze_the_ceiling(fake_rig: Rig) -> None:
    """偽物 API で「読み値が止まった」状態を作れる。"""
    rig = fake_rig
    assert rig.client is not None
    await rig.pump()
    await rig.client.post("/api/fake", json={"ceiling": {"stale": True}})

    ws = await rig.browser()
    await ws.send_json({"t": "hold", "axis": "lift_up", "speed": 30})
    await rig.wait_axis("lift_up")
    state = await rig.pump()
    assert rig.holds[-1]["ceiling"]["status"] == "MEASURED", "まだ古くない"

    rig.clock.advance(1000)  # ceiling_read_stale_ms=600 を超える
    await ws.send_json({"t": "hold", "axis": "lift_up", "speed": 30})  # 押し直す
    await rig.wait_axis("lift_up")
    await rig.camera.control_step()
    rig.lift._step(rig.clock())  # noqa: SLF001 - 偽昇降部の `state` を進める
    state = await rig.camera.broadcast_state()
    assert rig.holds[-1]["ceiling"]["age_ms"] > 600, "前の値を載せ続ける（使い回しでないことの裏返し）"
    assert state["ceiling"]["reason"] == "CEILING_STALE"
    await ws.close()


async def test_fake_api_reports_io_lost(fake_rig: Rig) -> None:
    """`io_lost` で Arduino から行が来ない状態を作れる（protocol §4・names §4）。"""
    rig = fake_rig
    assert rig.client is not None
    await rig.pump()
    response = await rig.client.post("/api/fake", json={"io_lost": True})
    assert response.status == 200
    state = await rig.pump(700)
    assert state["reason"] == "IO_LOST"
    response = await rig.client.post("/api/fake", json={"io_lost": False})
    assert response.status == 200


async def test_fake_mode_settings_relay(fake_rig: Rig) -> None:
    """プロセス内の偽物でも設定の中継は動く（`GET`・`PUT` とも 200）。"""
    rig = fake_rig
    assert rig.client is not None
    response = await rig.client.get("/api/settings")
    assert response.status == 200
    assert (await response.json())["settings"]["lift_up"] == {"min": 10, "max": 60, "init": 30}
    assert (await response.json())["settings"]["motor_max_pct"] == 50
    good = copy.deepcopy(SETTINGS)
    good["lift_up"] = {"min": 10, "max": 20, "init": 15}
    good["motor_max_pct"] = 30
    response = await rig.client.put("/api/settings", json=good)
    assert response.status == 200
    assert (await response.json())["settings"]["lift_up"] == {"min": 10, "max": 20, "init": 15}
    assert (await response.json())["settings"]["motor_max_pct"] == 30
    # 偽物の昇降部の設定にも上限が残る
    assert rig.camera._fake_lift_settings is not None  # noqa: SLF001 - 中身を直接見る
    assert rig.camera._fake_lift_settings["motor_max_pct"] == 30  # noqa: SLF001


async def test_fake_mode_ceiling_standalone_relay(fake_rig: Rig) -> None:
    """偽物のモードでも `ceiling_standalone` を持つ。欠けた `PUT` は今の値を保つ。"""
    rig = fake_rig
    assert rig.client is not None
    assert (await (await rig.client.get("/api/settings")).json())["settings"]["ceiling_standalone"] is True
    good = {**copy.deepcopy(SETTINGS), "motor_max_pct": 50, "ceiling_standalone": False}
    assert (await rig.client.put("/api/settings", json=good)).status == 200
    assert (await (await rig.client.get("/api/settings")).json())["settings"]["ceiling_standalone"] is False
    del good["ceiling_standalone"]
    assert (await rig.client.put("/api/settings", json=good)).status == 200
    assert (await (await rig.client.get("/api/settings")).json())["settings"]["ceiling_standalone"] is False


async def test_fake_mode_ceiling_margin_mm_relay_and_verdict(fake_rig: Rig) -> None:
    """偽物のモードでも `ceiling_margin_mm` を持ち（既定 500）、欠けた `PUT` は今の値を保ち、判定に効く。"""
    rig = fake_rig
    assert rig.client is not None
    lift = rig.camera._fake_lift()  # noqa: SLF001
    assert (await (await rig.client.get("/api/settings")).json())["settings"]["ceiling_margin_mm"] == 500
    await lift.send_ceiling(ceiling_status="MEASURED", ceiling_mm=700, ceiling_age_ms=0)
    lift._step(lift._clock())  # noqa: SLF001
    assert lift.latest_state()["ceiling"]["reason"] == "NONE", "700 mm は 500 より遠い"
    good = {**copy.deepcopy(SETTINGS), "motor_max_pct": 50, "ceiling_margin_mm": 1000}
    assert (await rig.client.put("/api/settings", json=good)).status == 200
    lift._step(lift._clock())  # noqa: SLF001
    assert lift.latest_state()["ceiling"]["reason"] == "CEILING_NEAR", "設定の値で判定する"
    del good["ceiling_margin_mm"]
    assert (await rig.client.put("/api/settings", json=good)).status == 200
    assert (await (await rig.client.get("/api/settings")).json())["settings"]["ceiling_margin_mm"] == 1000
    bad = {**good, "ceiling_margin_mm": 149}
    assert (await rig.client.put("/api/settings", json=bad)).status == 400
    assert (await (await rig.client.get("/api/settings")).json())["settings"]["ceiling_margin_mm"] == 1000


async def test_fake_lift_settings_are_validated_like_the_real_ones(fake_rig: Rig) -> None:
    """偽物の昇降部の設定も同じ規則で検証する（101・欠けは 400）。"""
    rig = fake_rig
    good = {
        "lift_up": {"min": 10, "max": 60, "init": 30},
        "lift_down": {"min": 10, "max": 60, "init": 30},
        "motor_max_pct": 50,
    }
    assert await rig.camera._put_lift_settings(dict(good)) == (200, [])  # noqa: SLF001
    bad = dict(good, motor_max_pct=101)
    status, errors = await rig.camera._put_lift_settings(bad)  # noqa: SLF001
    assert status == 400
    assert errors
    missing = {key: good[key] for key in ("lift_up", "lift_down")}
    status, _ = await rig.camera._put_lift_settings(missing)  # noqa: SLF001
    assert status == 400


@pytest.mark.parametrize(
    ("payload", "needle"),
    [
        ({"ceiling": {"status": "MAYBE", "mm": 1}}, "知らない状態"),
        ({"ceiling": {"status": "MEASURED"}}, "mm"),
        ({"ceiling": {"status": "MEASURED", "mm": -1}}, "0 未満"),
        ({"ceiling": "far"}, "オブジェクトでない"),
        ({"height_mm": "高い"}, "数値でない"),
        ({"bottom": 1}, "真偽値でない"),
        ({"io_lost": "yes"}, "真偽値でない"),
    ],
)
async def test_fake_api_rejects_bad_values(fake_rig: Rig, payload: dict, needle: str) -> None:
    rig = fake_rig
    assert rig.client is not None
    response = await rig.client.post("/api/fake", json=payload)
    assert response.status == 400
    body = await response.json()
    assert any(needle in error for error in body["errors"]), body["errors"]


async def test_fake_api_does_not_exist_outside_fake_mode(loop) -> None:
    """偽物のモードのときだけ存在する（names §4）。"""
    r = Rig(fake=False)
    await r.start()
    try:
        assert r.client is not None
        response = await r.client.post("/api/fake", json={"bottom": True})
        assert response.status == 404
    finally:
        await r.stop()


# --- 画面そのもの -----------------------------------------------------------------------------------


async def test_index_is_served_after_wp_ui_01(loop) -> None:
    """`camera/web` を配る設定なら操作画面を返す（names §1）。"""
    r = Rig(web_dir=str(WEB_DIR))
    await r.start()
    try:
        assert r.client is not None
        response = await r.client.get("/")
        assert response.status == 200
        body = await response.text()
        assert "<title>hve カメラ</title>" in body, "画面の題が出る"
        assert 'src="settings.js"' in body and 'src="app.js"' in body, "読み込みの順番"
        # スタイルも配る
        assert (await r.client.get("/style.css")).status == 200
    finally:
        await r.stop()


async def test_state_is_json_serialisable(rig: Rig) -> None:
    state = await rig.pump()
    assert json.loads(json.dumps(state, ensure_ascii=False))["t"] == "state"


async def test_fake_mode_screen_owner_and_standalone_follow(fake_rig: Rig) -> None:
    """偽物のモード: `screen_owner` で持ち主と standalone を作れ、設定を切にすると `SETTING_OFF` に追従する。"""
    rig = fake_rig
    assert rig.client is not None
    lift = rig.camera._fake_lift()  # noqa: SLF001
    response = await rig.client.post(
        "/api/fake", json={"screen_owner": {"owner": "ui", "standalone": "NO_SOURCE"}}
    )
    assert response.status == 200
    bad = await rig.client.post("/api/fake", json={"screen_owner": {"owner": "x"}})
    assert bad.status == 400
    lift._step(lift._clock())  # noqa: SLF001
    state = lift.latest_state()
    assert state["owner"] == "ui" and state["ceiling"]["standalone"] == "NO_SOURCE"
    await rig.client.post("/api/fake", json={"screen_owner": None})
    good = {**copy.deepcopy(SETTINGS), "motor_max_pct": 50, "ceiling_standalone": False}
    assert (await rig.client.put("/api/settings", json=good)).status == 200
    lift._step(lift._clock())  # noqa: SLF001
    assert lift.latest_state()["ceiling"]["standalone"] == "SETTING_OFF"


async def test_fake_api_arm_link_reaches_the_screen_state_and_cannot_be_confirmed_there(fake_rig: Rig) -> None:
    """#4e（`ARM_LINK`）を偽物 API で作れて、`state.arm` と止めた理由がそのまま画面に届く（WP-CAM-15）。

    **確認はカメラモジュールの画面ではできない**: 画面（`/ws`）から `arm_confirm` を送っても、
    止めたままで、`confirm` も消えない（確認できるのは昇降部の画面だけ。spec Spec-ui §0.2）。
    """
    rig = fake_rig
    assert rig.client is not None
    arm = {"attached": True, "link": False, "confirm": 3, "out": None}
    response = await rig.client.post("/api/fake", json={"arm": arm, "height_ok": False})
    assert response.status == 200
    await rig.pump()
    rig.lift._step(rig.clock())  # noqa: SLF001
    state = await rig.camera.broadcast_state()
    assert state["arm"] == arm, "昇降部の arm をそのまま運ぶ"
    assert state["lift"]["reason"] == "ARM_LINK"
    assert state["lift"]["height_ok"] is False

    ws = await rig.browser()
    await ws.send_json({"t": "hold", "axis": "lift_down", "speed": 30})
    await ws.send_json({"t": "arm_confirm", "stop": 3})
    await rig.pump()
    rig.lift._step(rig.clock())  # noqa: SLF001
    state = await rig.camera.broadcast_state()
    assert state["lift"]["reason"] == "ARM_LINK", "下降も止める"
    assert state["lift"]["dir"] == "stop"
    assert state["arm"]["confirm"] == 3, "画面からの arm_confirm では解けない"

    # 通信が戻った（昇降部が解いた）らそのまま映る
    ok_arm = {"attached": True, "link": True, "confirm": None, "out": True}
    await rig.client.post("/api/fake", json={"arm": ok_arm})
    rig.lift._step(rig.clock())  # noqa: SLF001
    state = await rig.camera.broadcast_state()
    assert state["arm"] == ok_arm
    assert state["lift"]["reason"] != "ARM_LINK"

    bad_bodies = ({"arm": "yes"}, {"arm": {"link": "x"}}, {"arm": {"confirm": True}}, {"arm": {"foo": 1}}, {"height_ok": 1})
    for bad in bad_bodies:
        assert (await rig.client.post("/api/fake", json=bad)).status == 400, bad
    assert (await rig.client.post("/api/fake", json={"arm": None})).status == 200
