"""カメラ部のアプリ。画面（静的ファイル）・設定 API・ブラウザとの WS・制御ループ。

[DetailedDesign-protocol.md](../../docs/plan/detailed/DetailedDesign-protocol.md) §1・§2・§4。
起動（`__main__.py`）と試験が同じ物を使うように、aiohttp のアプリを組み立てるのは
**`create_app()` だけ**。試験は `create_app()` で作ったアプリを使う。

## ここで守る 4 つ

1. **その画面の WS が閉じたら、その画面が押していた操作は `release` 扱い**（protocol §1）。
   ただし**押していない他の画面の操作は止めない**（spec
   [Spec-ui.md](../../docs/plan/spec/Spec-ui.md) §1.6「止めたいときに止められない場面を作らない」）。
   そのため「今押しているのはどの画面のものか」を `:attr:`CameraApp.control`` ではなく
   ここで持つ。
2. **画面が新しく繋がったら倍率を 1 に戻し、全画面に配る**（spec §1.5）。
3. **`hve_video` が居なくてもアプリは止まらない。**倍率は `VideoZoom` が送れるまで覚えておく。
4. **`POST /api/fake` は偽物のモードのときだけ存在させる。**（偽物でなければ 404）
5. **ss-system の口（`/ws/module`・`GET /api/snapshot`。[DetailedDesign-protocol-ss.md](../../docs/plan/detailed/DetailedDesign-protocol-ss.md)）。**
   持ち主は画面の `hold` と `/ws/module` の `aim` で 1 つ（`ModulePort`）。`aim`・静止画の要求は `touch()` を呼ぶ。
   ヨーの原点はカメラモジュールが白線のセンサで自分で取る（`YawHome`）。画面の WS は `yaw_rehome`（取り直し）だけ受け、
   画面の WS の `yaw_zero` は受けない。`POST /api/fake` の `yaw_zero` は残る（`/ws/module` からは受けない）。
6. **外し忘れの省電力（[DetailedDesign-power.md](../../docs/plan/detailed/DetailedDesign-power.md)）。**
   `touch()` を呼ぶのは画面の WS の `hold`・`release`・`zoom`・`touch` と `PUT /api/settings` **だけ**
   （画面を開く・映像の接続・状態を読むだけでは呼ばない）。`control_step()` のたびに `IdlePower.step()` を回し、
   段階が変わったら `HardwareBase.set_power_mode()` と `hve_video` の `/capture` へ伝える。
   **偽物のモード（`fake=True`）では必ず `FakePower`。実物の `poweroff` を呼べない。**
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import uuid
from pathlib import Path
from typing import Any, Callable, Mapping, Optional

import aiohttp
from aiohttp import web

from hve_camera.aim import YawTracker
from hve_camera.control import ControlLoop
from hve_camera.hw.base import (
    POWER_ACTIVE,
    POWER_SAVING,
    POWER_SETTLING,
    HardwareBase,
    PowerBase,
)
from hve_camera.hw.fake_power import FakePower
from hve_camera.lift_link import LiftPort
from hve_camera.lift_resolve import resolve_lift_host
from hve_camera.module_port import ModulePort
from hve_camera.power import IdlePower, PowerState
from hve_camera.settings import (
    LIFT_AXES,
    MOTOR_MAX_PCT_DEFAULT,
    CAMERA_BASE_MM_DEFAULT,
    CAMERA_BASE_MM_KEY,
    CAMERA_TOP_MM_DEFAULT,
    CAMERA_TOP_MM_KEY,
    CAMERA_TOP_DIFF_MIN_MM,
    CEILING_MARGIN_MM_DEFAULT,
    CEILING_MARGIN_MM_KEY,
    CEILING_STANDALONE_KEY,
    MOTOR_MAX_PCT_KEY,
    OWN_AXES,
    load_yaw_line,
    save_settings,
    save_yaw_line,
    validate_settings,
    validate_yaw_line,
)

log = logging.getLogger(__name__)

#: 時計の型。ms を返す。
Clock = Callable[[], float]


class VideoZoom:
    """倍率を `hve_video` へ送る。**`hve_video` が居っても居なくてもアプリは止まらない。**"""

    def __init__(self, port: int) -> None:
        self._url = f"http://127.0.0.1:{int(port)}/zoom"
        self._session: aiohttp.ClientSession | None = None
        #: 送れなかった倍率。次に `send_zoom()` が呼ばれるとき送り直す
        self.pending: float | None = None
        #: 直前の送信が失敗したか。**同じ失敗を 100 ms ごとに出さない**（送れなくなったときと復帰だけ出す）
        self._failing = False

    async def send_zoom(self, level: float) -> bool:
        """倍率を送る。**送れたら `True`、送れなかったら `False`（例外は投げない）。**"""
        value = float(level)
        self.pending = value
        session = self._ensure_session()
        try:
            async with session.post(self._url, json={"level": value}) as response:
                if response.status == 200:
                    self.pending = None
                    self._note_recovered(value)
                    return True
                self._note_failure("hve_video が倍率を %s で受け付けなかった", response.status)
        except Exception as exc:  # noqa: BLE001 - hve_video が居ないのは想定内
            self._note_failure("hve_video (%s) に倍率を送れなかった: %s", self._url, exc)
        return False

    def _note_failure(self, message: str, *args: Any) -> None:
        """**送れなくなったときだけ**記録する。送れ続けるあいだは繰り返し出さない。"""
        if self._failing:
            return
        self._failing = True
        log.info(message, *args)

    def _note_recovered(self, level: float) -> None:
        """**また送れるようになったときだけ**記録する。"""
        if not self._failing:
            return
        self._failing = False
        log.info("hve_video に倍率を送れるようになった（%s 倍）", level)

    async def close(self) -> None:
        """セッションを閉じる。"""
        if self._session is None:
            return
        with contextlib.suppress(Exception):
            await self._session.close()
        self._session = None

    def _ensure_session(self) -> aiohttp.ClientSession:
        if self._session is None or self._session.closed:
            self._session = aiohttp.ClientSession()
        return self._session


class VideoCapture:
    """取り込みの入り切りを `hve_video` へ送る（`POST /capture`）。**居なくても・古くて 404 でもアプリは止まらない。**"""

    #: 1 回の送信を待つ上限 [秒]。`hve_video` が固まっていても制御ループを止めない
    TIMEOUT_S = 1.0

    def __init__(self, port: int) -> None:
        self._url = f"http://127.0.0.1:{int(port)}/capture"
        self._session: aiohttp.ClientSession | None = None
        self._failing = False

    async def send_capture(self, on: bool) -> bool:
        """取り込みの入り切りを送る。**送れたら `True`、送れなかったら `False`（例外は投げない）。**"""
        if self._session is None or self._session.closed:
            self._session = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=self.TIMEOUT_S))
        try:
            async with self._session.post(self._url, json={"on": bool(on)}) as response:
                if response.status == 200:
                    self._note(False, "hve_video に取り込みの入り切りを送れるようになった")
                    return True
                self._note(True, "hve_video が /capture を %s で受け付けなかった", response.status)
        except Exception as exc:  # noqa: BLE001 - hve_video が居ない・古いのは想定内
            self._note(True, "hve_video (%s) に /capture を送れなかった: %s", self._url, exc)
        return False

    def _note(self, failing: bool, message: str, *args: Any) -> None:
        """送れなくなったときと復帰したときだけ記録する（毎秒の送り直しで繰り返し出さない）。"""
        if failing == self._failing:
            return
        self._failing = failing
        log.info(message, *args)

    async def close(self) -> None:
        if self._session is None:
            return
        with contextlib.suppress(Exception):
            await self._session.close()
        self._session = None


class CameraApp:
    """画面・設定 API・ブラウザとの WS を持つアプリ。制御ループもここに立ち上げる。"""

    def __init__(
        self,
        hw: HardwareBase,
        lift: LiftPort,
        *,
        settings: dict[str, dict[str, float]],
        using_defaults: bool,
        params: Mapping[str, Any],
        clock: Clock,
        video_zoom: VideoZoom,
        fake: bool = False,
        settings_path: str | Path | None = None,
        web_dir: str | Path | None = None,
        autostart: bool = True,
        power_hw: PowerBase | None = None,
        video_capture: Any = None,
    ) -> None:
        self._hw = hw
        self._lift = lift
        self._params = params
        self._clock = clock
        self._video_zoom = video_zoom
        self._fake = fake
        self._settings_path = settings_path
        self._web_dir = Path(web_dir) if web_dir is not None else None
        self._autostart = autostart

        # 外し忘れの省電力。**渡されなければ偽物**（実物の `poweroff` を勝手に選ばない）。
        # 偽物のモードで実物を渡されたら作らない（開発機を落としうる）
        if power_hw is None:
            power_hw = FakePower()
        if fake and not isinstance(power_hw, FakePower):
            raise ValueError("偽物のモードでは FakePower しか使えない（実物の poweroff を呼ばない）")
        self._power_hw: PowerBase = power_hw
        #: `hve_video` へ取り込みの入り切りを送る口（`None` なら送らない）
        self._video_capture = video_capture
        #: 時間はアプリの起動から数える（power.md §1）
        self._idle = IdlePower(
            params["idle_save_ms"],
            params["ap_absent_ms"],
            params["power_save_settle_ms"],
            clock(),
        )
        #: 最後に見た機体の無線（`power_check_period_ms` ごとに読む）と、読んだ時刻
        self._wlan_up = True
        self._wlan_checked_ms: float | None = None
        #: `HardwareBase` に伝えた段階
        self._applied_power: PowerState | None = None
        #: `hve_video` に望む取り込みの値と、最後に送った時刻
        self._capture_want = True
        self._capture_sent_ms: float | None = None
        #: `poweroff()` は 1 回だけ
        self._poweroff_done = False

        #: 設定。`PUT /api/settings` で**中身を入れ替える**（制御ループと同じ物を見るため）
        self._settings = settings
        self._using_defaults = using_defaults
        #: ヨーの白線のしきい値。起動時に保存値を読んで `hw` へ渡す（昇降部につながらなくても動く）
        try:
            self._yaw_line, _yaw_defaults = load_yaw_line(settings_path, params)
        except Exception:  # noqa: BLE001 - 保存先が無い試験では既定で動く
            self._yaw_line = {"on_raw": 600, "off_raw": 400}
        self._hw.set_yaw_line_thresholds(int(self._yaw_line["on_raw"]), int(self._yaw_line["off_raw"]))
        #: プロセス内の偽物の昇降設定（`FakeLift` は設定 API を持たないのでここで持つ）
        if self._fake_lift() is not None:
            self._fake_lift_settings: dict | None = {
                axis: dict(settings[axis]) for axis in LIFT_AXES
            }
            self._fake_lift_settings[MOTOR_MAX_PCT_KEY] = MOTOR_MAX_PCT_DEFAULT
            self._fake_lift_settings[CEILING_STANDALONE_KEY] = True
            self._fake_lift_settings[CEILING_MARGIN_MM_KEY] = CEILING_MARGIN_MM_DEFAULT
            self._fake_lift_settings[CAMERA_BASE_MM_KEY] = CAMERA_BASE_MM_DEFAULT
            self._fake_lift_settings[CAMERA_TOP_MM_KEY] = CAMERA_TOP_MM_DEFAULT
        else:
            self._fake_lift_settings = None

        #: 繋がっている画面
        self._clients: dict[web.WebSocketResponse, None] = {}
        #: 今押している操作の、画面（`None` は「押していない」）
        self._owner: web.WebSocketResponse | None = None

        #: 起動ごとに変わる文字列（ss は変わったら再起動したと知る）と、起動した時刻
        self._boot_id = uuid.uuid4().hex[:16]
        self._start_ms = clock()
        self._state_seq = 0
        #: ヨーの向き（原点はカメラモジュールが白線で自分で取る）と、ss-system の口
        self.yaw = YawTracker(hw, params)
        self.control = ControlLoop(
            hw,
            lift,
            settings=settings,
            params=params,
            clock=clock,
            video_zoom=video_zoom,
            fake=fake,
            yaw_tracker=self.yaw,
        )
        self._task: asyncio.Task[None] | None = None
        self.port = ModulePort(
            control=self.control,
            yaw=self.yaw,
            params=params,
            settings=settings,
            clock=clock,
            touch=self._touch,
            release_ui=self._release_ui,
        )
        #: 静止画の取り次ぎ（`hve_video` の `/snapshot`）。`?by=ss` の最後に受け付けた時刻で間隔を見る
        self._snapshot_session: aiohttp.ClientSession | None = None
        self._snapshot_ss_at_ms: float | None = None

    # --- 制御ループと配信 --------------------------------------------------------------------------

    async def start(self) -> None:
        """昇降部と繋がり始める。**繋がれなくても止まらない。**"""
        await self._lift.start()
        if self._autostart:
            self._task = asyncio.create_task(self._run_loop())

    async def stop(self) -> None:
        """裏のタスクと、昇降部・ハードウェア・`hve_video` への接続を片付ける。"""
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None
        await self._lift.close()
        await self._hw.close()
        await self._video_zoom.close()
        if self._video_capture is not None:
            await self._video_capture.close()
        if self._snapshot_session is not None:
            with contextlib.suppress(Exception):
                await self._snapshot_session.close()
            self._snapshot_session = None

    async def control_step(self) -> None:
        """制御ループ 1 回。**立ち上げたタスクも試験もこの関数を使う。**"""
        await self.control.step()
        # `aim`（ss）の途切れ・Arduino の行・ヨーの進み具合。行を読んだあとに見る
        await self.port.step()
        await self._power_step()

    # --- 外し忘れの省電力（power.md） --------------------------------------------------------------

    async def _touch(self) -> None:
        """操作があった。**省電力中なら戻し、すぐ `M` 行と取り込みを戻す。**"""
        self._idle.touch(self._clock())
        await self._apply_power()

    def _lift_moving(self) -> bool:
        """昇降部が動いているか（誰が動かしていても。`state.lift.dir` が `stop` 以外）。"""
        # **古い state は数えない**（昇降部の電源ごと落ちると最後の `dir: up` が残り、永久に省電力に入れなくなる）。
        # 鮮度は `control.py` が `LINK_LOST` を決めるのと同じ基準（`lift_state_timeout_ms`）
        if not self._lift.link_ok(self._clock(), float(self._params["lift_state_timeout_ms"])):
            return False
        raw = self._lift.latest_state() or {}
        return raw.get("dir", "stop") != "stop"

    async def _power_step(self) -> None:
        """`IdlePower.step()` を回し、段階が変わったら伝える。`OFF` なら電源を切る（1 回だけ）。"""
        now = self._clock()
        period = float(self._params["power_check_period_ms"])
        if self._wlan_checked_ms is None or now - self._wlan_checked_ms >= period:
            self._wlan_checked_ms = now
            self._wlan_up = bool(self._power_hw.wlan_up())
        self._idle.step(now, self._lift_moving(), self._wlan_up)
        await self._apply_power()
        if self._idle.state is PowerState.OFF and not self._poweroff_done:
            self._poweroff_done = True
            log.warning("外し忘れとみなして電源を切る")
            self._power_hw.poweroff()

    async def _apply_power(self) -> None:
        """今の段階を `HardwareBase` へ、望む取り込みを `hve_video` へ伝える（後者は周期でも送り直す）。"""
        state = self._idle.state
        if state is not self._applied_power:
            self._applied_power = state
            await self._hw.set_power_mode(
                _POWER_MODE_OF[state], float(self._params["power_save_pitch_deg"])
            )
        if self._video_capture is None:
            return
        now = self._clock()
        want = state is PowerState.ACTIVE
        period = float(self._params["power_check_period_ms"])
        if (
            want != self._capture_want
            or self._capture_sent_ms is None
            or now - self._capture_sent_ms >= period
        ):
            self._capture_want = want
            self._capture_sent_ms = now
            await self._video_capture.send_capture(want)

    def power_mode(self) -> str:
        """画面へ出す `state.power.mode`（`active` / `saving`。`SETTLING`・`SAVING` はどちらも `saving`）。"""
        return "active" if self._idle.state is PowerState.ACTIVE else "saving"

    async def broadcast_state(self) -> dict[str, Any]:
        """`state` を組み立てて全画面へ配る。**繋がっている画面の数つきで**。"""
        state = self.control.build_state(len(self._clients))
        state["power"] = {"mode": self.power_mode()}
        # 画面が使う（`WP-UI-06`）: ヨーの向き（原点の前は `null`）・持ち主の `busy_label`（ss が動かしている間）
        state["yaw_deg"] = self._yaw_deg_rounded()
        state["yaw_zeroed"] = self.yaw.zeroed()
        state["busy_label"] = self.port.busy_label()
        # ヨーの原点取り（`yaw_home` から。`yaw_line`・`yaw_line_raw` は `build_state()` が入れる）
        state["yaw_home"] = self.control.yaw_home_state
        state["yaw_home_shift_deg"] = self.control.yaw_home_shift_deg
        payload = json.dumps(state, ensure_ascii=False)
        for ws in list(self._clients):
            try:
                await ws.send_str(payload)
            except Exception:  # noqa: BLE001 - 切れている画面は一覧から外す
                self._drop_client(ws)
        # ss-system の口の `state` も同じ周期で全接続へ
        await self.port.broadcast(self.build_module_state())
        return state

    def _yaw_deg_rounded(self) -> float | None:
        """ヨーの向き（小数 3 桁。丸めても 180 以上にならない）。原点の前は `None`。"""
        deg = self.yaw.deg()
        if deg is None:
            return None
        deg = round(deg, 3)
        return -180.0 if deg >= 180.0 else deg

    def build_module_state(self) -> dict[str, Any]:
        """`/ws/module` の `state`（[DetailedDesign-protocol-ss.md](../../docs/plan/detailed/DetailedDesign-protocol-ss.md) §3）。"""
        now = self._clock()
        self._state_seq += 1
        if self.port.owner is not None:
            owner, owner_name, owner_operator = (
                "module", self.port.owner.display_name, self.port.owner.operator,
            )
        elif self._owner is not None and self.control.active_axis(now) is not None:
            owner, owner_name, owner_operator = "ui", None, "human"  # 人（画面）
        else:
            owner, owner_name, owner_operator = None, None, None
        return {
            "t": "state",
            "seq": self._state_seq,
            "boot_id": self._boot_id,
            "uptime_ms": int(now - self._start_ms),
            "pitch_deg": round(self.control.pitch_deg, 3),
            "pitch_min_deg": self._params["pitch_min_deg"],
            "pitch_max_deg": self._params["pitch_max_deg"],
            "yaw_deg": self._yaw_deg_rounded(),
            "yaw_dps": self._settings["yaw"]["init"],
            "yaw_zeroed": self.yaw.zeroed(),
            "yaw_home": self.control.yaw_home_state,
            "yaw_home_shift_deg": self.control.yaw_home_shift_deg,
            "owner": owner,
            "owner_name": owner_name,
            "owner_operator": owner_operator,
            "power": "ACTIVE" if self._idle.state is PowerState.ACTIVE else "SAVE",
            "io": "ok" if self.control.io_ok(now) else "lost",
            "aim": self.port.record,
        }

    async def _run_loop(self) -> None:
        """`lift_cmd_period_ms` ごとに制御ループ、`state_period_ms` ごとに配信。"""
        period = float(self._params["lift_cmd_period_ms"]) / 1000.0
        state_period = float(self._params["state_period_ms"]) / 1000.0
        next_state_at_ms = self._clock()
        while True:
            await self.control_step()
            now_ms = self._clock()
            if now_ms >= next_state_at_ms:
                await self.broadcast_state()
                next_state_at_ms = now_ms + state_period
            # 送れなかった倍率は、変わるのを待たずに送り直す
            if self._video_zoom.pending is not None:
                await self._video_zoom.send_zoom(self._video_zoom.pending)
            await asyncio.sleep(period)

    # --- 画面 -------------------------------------------------------------------------------------

    async def index(self, request: web.Request) -> web.StreamResponse:
        """`GET /` の静的ファイル。**`camera/web` は後のパケット（`WP-UI-01`）なので、無ければ 404。**"""
        if self._web_dir is None or not (self._web_dir / "index.html").is_file():
            return web.Response(status=404, text="画面は WP-UI-01 で入る")
        return web.FileResponse(self._web_dir / "index.html")

    async def ws(self, request: web.Request) -> web.StreamResponse:
        """`WS /ws`。操作を受け、`state` を配る。"""
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        self._clients[ws] = None

        # 画面が新しく繋がったら倍率を 1 に戻し、全画面に配る（spec §1.5）
        await self.control.set_zoom(1.0)
        await self.broadcast_state()

        try:
            async for message in ws:
                if message.type is not aiohttp.WSMsgType.TEXT:
                    continue
                await self._on_message(ws, message.data)
        finally:
            self._drop_client(ws)
        return ws

    async def _on_message(self, ws: web.WebSocketResponse, raw: str) -> None:
        """`hold` / `release` / `zoom` / `touch` を受ける。**読めないものは無視する。**"""
        try:
            data = json.loads(raw)
        except ValueError:
            log.warning("読めない JSON なので無視した: %r", raw)
            return
        if not isinstance(data, dict):
            log.warning("オブジェクトでないので無視した: %r", raw)
            return

        kind = data.get("t")
        # **操作の入口だけが `touch()` を呼ぶ**（画面を開く・映像の接続・状態を読むだけでは呼ばない）
        if kind in ("hold", "release", "zoom", "touch", "yaw_rehome", "lift_goto", "look", "release_look", "view_reset"):
            await self._touch()
        if kind == "touch":
            return  # 静止画のボタンなど。`hve_camera` に操作を知らせるだけ
        if kind == "look":
            if self.control.look(data.get("yaw_dps"), data.get("pitch_dps"), owner=ws):
                state_look = self.control.build_state(0)["look"]
                if state_look["yaw_dps"] != 0.0 or state_look["pitch_dps"] != 0.0:
                    # 画面が動かしたら取って代わる（ss の `aim` は `PREEMPTED`）
                    await self.port.preempt_by_ui()
            return
        if kind == "release_look":
            self.control.release_look(ws)
            return
        if kind == "view_reset":
            await self._do_view_reset()
            return
        if kind == "lift_goto":
            if self.control.lift_goto(data.get("id"), data.get("mode"), data.get("target_mm"), data.get("speed"), owner=ws):
                # 画面が押したら取って代わる（ss の `aim` は `PREEMPTED`）
                await self.port.preempt_by_ui()
                self._owner = ws
            return
        if kind == "hold":
            if self.control.hold(data.get("axis"), data.get("speed"), owner=ws):
                # 画面が押したら取って代わる（ss の `aim` は `PREEMPTED`）
                await self.port.preempt_by_ui()
                self._owner = ws
            return
        if kind == "release":
            # **押していた画面の release だけ**で止める（他の画面の操作は残る）
            if self._owner is ws:
                self._owner = None
                self.control.release()
            return
        if kind == "yaw_rehome":
            await self._do_yaw_rehome()
            return
        if kind == "zoom":
            await self.control.set_zoom(data.get("level"))
            return
        log.warning("知らない種類のメッセージなので無視した: %r", kind)

    def _release_ui(self) -> None:
        """ss が新しく持ち主になる。画面の操作を離す（最後に押したものが勝つ）。"""
        if self._owner is not None:
            self._owner = None
            self.control.release()

    async def _do_yaw_zero(self) -> bool:
        """ヨーの原点合わせ（`POST /api/fake` の `yaw_zero`。画面の WS の `yaw_zero` は受けない）。

        原点合わせ・`mark_motion`・ss が持ち主なら `PREEMPTED` を 1 か所にまとめる
        （どちらかが欠けたらシミュレーションで見え方がずれる）。
        累計がまだ来ていなければ何もせず `False`（`POST /api/fake` は 400 にする）。
        合わせたら原点取りも `DONE` にする（[-yaw-home.md](../../docs/plan/detailed/DetailedDesign-yaw-home.md) §4 の偽物の裏口）。
        """
        # ヨーの原点合わせは人だけ（`/ws/module` からは受けない）。ss が持ち主の間なら `PREEMPTED`
        if self.yaw.zero():
            if self.control.yaw_home is not None:
                self.control.yaw_home.note_zeroed()
            self.control.mark_motion()
            await self.port.preempt_by_ui()
            return True
        log.warning("ヨーの累計がまだ来ていないので原点を合わせられない")
        return False

    async def _do_yaw_rehome(self) -> None:
        """ヨーの原点を取り直す（画面の WS の `yaw_rehome`。[-yaw-home.md](../../docs/plan/detailed/DetailedDesign-yaw-home.md) §4）。

        原点を捨て（`yaw_zeroed: false`・`yaw_deg: null`）、`FAILED` も解いて `SEARCHING` から始める。
        `touch()`（呼び出し側が呼ぶ）・`mark_motion`・ss が持ち主なら `PREEMPTED`（今の `yaw_zero` と同じ扱い）。
        `/ws/module` からは受けない（`ModulePort` は知らない種類として捨てる）。
        視点リセットが動いていればやめる（`CANCELLED`）。
        """
        self.control.cancel_view_reset()
        if self.control.yaw_home is not None:
            self.control.yaw_home.rehome()
        else:
            self.yaw.drop_origin()
        self.control.mark_motion()
        await self.port.preempt_by_ui()

    async def _do_view_reset(self) -> None:
        """視点リセット（画面の WS の `view_reset`。[-ui-th.md](../../docs/plan/detailed/DetailedDesign-ui-th.md) §3）。

        倍率を 1・ピッチの目標角を 0（`aim` と同じ片寄せ）にし、ヨーの状態機械を始める。
        `touch()`（呼び出し側が呼ぶ）・`mark_motion`・ss が持ち主なら `PREEMPTED`。
        **`/ws/module` からは受けない**（`ModulePort` は知らない種類として捨てる）。
        """
        await self.control.set_zoom(1)
        await self.control.set_pitch_target(0)
        self.control.start_view_reset()
        self.control.mark_motion()
        await self.port.preempt_by_ui()

    # --- ss-system の口 ---------------------------------------------------------------------------

    async def ws_module(self, request: web.Request) -> web.StreamResponse:
        """`WS /ws/module`。`hello`・`aim`・`release` を受け、`state` を配る。上限を超えたら閉じる。"""
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        conn = self.port.add_conn(ws)
        if conn is None:
            log.warning("/ws/module の接続が上限を超えたので閉じた")
            await ws.close(code=1013, message=b"too many connections")
            return ws
        try:
            async for message in ws:
                if message.type is not aiohttp.WSMsgType.TEXT:
                    continue
                await self.port.on_message(conn, message.data)
        finally:
            await self.port.remove_conn(conn)
        return ws

    async def get_snapshot(self, request: web.Request) -> web.StreamResponse:
        """`GET /api/snapshot`。`hve_video` の `/snapshot` を取り次ぎ、向きのヘッダを足す（protocol-ss §4）。"""
        by = request.query.get("by")
        now = self._clock()
        if by == "ss":
            last = self._snapshot_ss_at_ms
            if last is not None and now - last < float(self._params["snapshot_min_interval_ms"]):
                return web.json_response({"error": "要求が早すぎる"}, status=429)
            self._snapshot_ss_at_ms = now
        await self._touch()  # 静止画の要求も操作に数える（省電力の間なら取り込みを戻す）

        url = "http://127.0.0.1:%d/snapshot" % int(self._params["video_port"])
        timeout = aiohttp.ClientTimeout(total=float(self._params["snapshot_wake_wait_ms"]) / 1000.0 + 2.0)
        if self._snapshot_session is None or self._snapshot_session.closed:
            self._snapshot_session = aiohttp.ClientSession(timeout=timeout)
        try:
            async with self._snapshot_session.get(url) as upstream:
                if upstream.status != 200:
                    return web.json_response({"error": "静止画を取れない"}, status=503)
                body = await upstream.read()
                age = upstream.headers.get("X-Frame-Age-Ms")
        except Exception as exc:  # noqa: BLE001 - hve_video が居ない・遅いのは 503 にするだけ
            log.info("静止画を取れない: %s", exc)
            return web.json_response({"error": "静止画を取れない"}, status=503)

        now = self._clock()
        headers = {
            "Cache-Control": "no-store",
            "X-Boot-Id": self._boot_id,
            "X-Pitch-Deg": str(round(self.control.pitch_deg, 3)),
            "X-Still-Ms": str(max(0, int(now - self.control.motion_at_ms))),
        }
        if age is not None:
            headers["X-Frame-Age-Ms"] = age
        yaw = self._yaw_deg_rounded()
        if yaw is not None:
            headers["X-Yaw-Deg"] = str(yaw)
        return web.Response(body=body, content_type="image/jpeg", headers=headers)

    def _drop_client(self, ws: web.WebSocketResponse) -> None:
        """画面を一覧から外す。**その画面が押していた操作は `release` 扱いにする。**"""
        self._clients.pop(ws, None)
        self.control.release_look(ws)  # その画面の `look` も 0 にする（他人の操作は消さない）
        if self._owner is ws:
            self._owner = None
            self.control.release()

    # --- 設定 API（昇降は昇降部へ中継。protocol §4） ----------------------------------------------------

    async def get_settings(self, request: web.Request) -> web.Response:
        """`GET /api/settings`。自分のピッチ・ヨーと、昇降部から取った昇降・上限をまとめて返す。

        昇降部に繋がらないときは `503`（形は旧版と同じ 4 軸）。
        """
        lift = await self._fetch_lift_settings()
        if lift is None:
            return web.json_response({"errors": ["昇降部に繋がらない"]}, status=503)
        merged = {axis: self._settings[axis] for axis in OWN_AXES}
        merged.update(lift)
        self._settings.update(lift)
        return web.json_response({"settings": merged, "using_defaults": self._using_defaults})

    async def put_settings(self, request: web.Request) -> web.Response:
        """`PUT /api/settings`。4 軸と `motor_max_pct`・`ceiling_standalone`・`ceiling_margin_mm`（後ろの 2 つは任意）をまとめて受ける。

        先に全部自分で検証 → 昇降部へ `PUT`（昇降の 2 軸と `motor_max_pct`・`ceiling_standalone`・`ceiling_margin_mm`）→
        成功したら自分の 2 軸を保存（`motor_max_pct`・`ceiling_standalone`・`ceiling_margin_mm` は自分では保存しない。持ち主は昇降部）。
        昇降部が `400` ならその `errors` を返し、自分も保存しない。
        昇降部に繋がらなければ `503` で何も保存しない。
        """
        await self._touch()  # 設定の変更も操作
        try:
            data = await request.json()
        except ValueError:
            return web.json_response({"errors": ["JSON が読めない"]}, status=400)

        errors = validate_settings(data, self._params)
        if errors:
            return web.json_response({"errors": errors}, status=400)

        lift_body = {axis: data[axis] for axis in LIFT_AXES}
        lift_body[MOTOR_MAX_PCT_KEY] = data[MOTOR_MAX_PCT_KEY]
        # 昇降部が対応していない（画面が欄を出さず送ってこない）ときは送らない（昇降部は今の値を保つ）
        if CEILING_STANDALONE_KEY in data:
            lift_body[CEILING_STANDALONE_KEY] = data[CEILING_STANDALONE_KEY]
        if CEILING_MARGIN_MM_KEY in data:
            lift_body[CEILING_MARGIN_MM_KEY] = data[CEILING_MARGIN_MM_KEY]
        if CAMERA_BASE_MM_KEY in data:
            lift_body[CAMERA_BASE_MM_KEY] = data[CAMERA_BASE_MM_KEY]
        if CAMERA_TOP_MM_KEY in data:
            lift_body[CAMERA_TOP_MM_KEY] = data[CAMERA_TOP_MM_KEY]
        status, lift_errors = await self._put_lift_settings(lift_body)
        if status is None:
            return web.json_response({"errors": ["昇降部に繋がらない"]}, status=503)
        if status == 400:
            return web.json_response({"errors": lift_errors}, status=400)

        own = {axis: data[axis] for axis in OWN_AXES}
        try:
            save_settings(own, self._settings_path, self._params, axes=OWN_AXES)
        except OSError as exc:
            log.error("設定を保存できなかった: %s", exc)
            return web.json_response({"errors": [f"保存できない: {exc}"]}, status=500)

        # 制御ループと同じ辞書の中身を入れ替える（参照を渡すので中身の入れ替えだけにする）
        self._settings.clear()
        self._settings.update(own)
        self._settings.update(lift_body)
        self._using_defaults = False
        return web.json_response({"settings": dict(self._settings), "using_defaults": False})

    async def get_yaw_line(self, request: web.Request) -> web.Response:
        """`GET /api/yaw_line`。**昇降部につながらなくても動く**（`/api/settings` と別）。"""
        yaw_line, using_defaults = load_yaw_line(self._settings_path, self._params)
        self._yaw_line = yaw_line
        return web.json_response({**yaw_line, "using_defaults": using_defaults})

    async def put_yaw_line(self, request: web.Request) -> web.Response:
        """`PUT /api/yaw_line`。検証に通れば保存して `200`、通らなければ `400` と `errors`（保存しない）。`PUT` は `touch()` を呼ぶ。"""
        await self._touch()
        try:
            data = await request.json()
        except ValueError:
            return web.json_response({"errors": ["JSON が読めない"]}, status=400)
        errors = validate_yaw_line(data)
        if errors:
            return web.json_response({"errors": errors}, status=400)
        try:
            save_yaw_line(data, self._settings_path, self._params)
        except OSError as exc:
            log.error("しきい値を保存できなかった: %s", exc)
            return web.json_response({"errors": [f"保存できない: {exc}"]}, status=500)
        except (ValueError, KeyError) as exc:
            return web.json_response({"errors": [str(exc)]}, status=400)
        self._yaw_line = {"on_raw": int(data["on_raw"]), "off_raw": int(data["off_raw"])}
        self._hw.set_yaw_line_thresholds(self._yaw_line["on_raw"], self._yaw_line["off_raw"])
        return web.json_response({**self._yaw_line, "using_defaults": False})

    async def _lift_http_base(self) -> str | None:
        """昇降部の設定 API の起点（`http://ホスト:ポート`）。引けなければ `None`。"""
        loop = asyncio.get_running_loop()
        host = await loop.run_in_executor(
            None, resolve_lift_host, self._params.get("lift_host", ""), self._params.get("lift_mdns_name", "")
        )
        if not host:
            return None
        return "http://%s:%d" % (host, int(self._params.get("lift_port", 80)))

    async def _fetch_lift_settings(self) -> dict | None:
        """昇降部から昇降の 2 軸と `motor_max_pct`（と対応していれば `ceiling_*`）を取る。取れなければ `None`。"""
        if self._fake_lift_settings is not None:
            return dict(self._fake_lift_settings)
        base = await self._lift_http_base()
        if base is None:
            return None
        try:
            async with aiohttp.ClientSession() as session:
                async with session.get(base + "/api/settings") as response:
                    if response.status != 200:
                        return None
                    payload = await asyncio.wait_for(response.json(), timeout=5)
        except Exception as exc:  # noqa: BLE001 - 繋がらないのは 503 にするだけ
            log.info("昇降部の設定を取れない: %s", exc)
            return None
        if not isinstance(payload, dict):
            return None
        settings = payload.get("settings")
        if not isinstance(settings, dict):
            return None
        body = {axis: settings[axis] for axis in LIFT_AXES if axis in settings}
        if MOTOR_MAX_PCT_KEY in settings:
            body[MOTOR_MAX_PCT_KEY] = settings[MOTOR_MAX_PCT_KEY]
        # 無い（このファームより前の昇降部）なら載せない。画面は欄を「対応していない」にする
        if isinstance(settings.get(CEILING_STANDALONE_KEY), bool):
            body[CEILING_STANDALONE_KEY] = settings[CEILING_STANDALONE_KEY]
        # 同じく、整数でなければ（このファームより前の昇降部）載せない
        margin = settings.get(CEILING_MARGIN_MM_KEY)
        if isinstance(margin, int) and not isinstance(margin, bool):
            body[CEILING_MARGIN_MM_KEY] = margin
        # 同じく、`camera_base_mm` は整数のときだけ載せる（[-ui-th.md](../../docs/plan/detailed/DetailedDesign-ui-th.md) §4）
        base_mm = settings.get(CAMERA_BASE_MM_KEY)
        if isinstance(base_mm, int) and not isinstance(base_mm, bool):
            body[CAMERA_BASE_MM_KEY] = base_mm
        # 同じく、`camera_top_mm` は整数のときだけ載せる
        top_mm = settings.get(CAMERA_TOP_MM_KEY)
        if isinstance(top_mm, int) and not isinstance(top_mm, bool):
            body[CAMERA_TOP_MM_KEY] = top_mm
        if validate_settings(body, self._params, axes=LIFT_AXES):
            return None
        return body

    async def _put_lift_settings(self, body: dict) -> tuple:
        """昇降部へ昇降の 2 軸と `motor_max_pct` を `PUT`。`(状態, 理由の一覧)`。繋がらなければ `(None, None)`。"""
        if self._fake_lift_settings is not None:
            errors = validate_settings(body, self._params, axes=LIFT_AXES)
            if errors:
                return 400, errors
            # 作り直すので、欠けた `ceiling_standalone` は今の値を引き継ぐ（`true` に戻さない）
            kept = self._fake_lift_settings.get(CEILING_STANDALONE_KEY, True)
            kept_margin = self._fake_lift_settings.get(CEILING_MARGIN_MM_KEY, CEILING_MARGIN_MM_DEFAULT)
            kept_base = self._fake_lift_settings.get(CAMERA_BASE_MM_KEY, CAMERA_BASE_MM_DEFAULT)
            kept_top = self._fake_lift_settings.get(CAMERA_TOP_MM_KEY, CAMERA_TOP_MM_DEFAULT)
            # 片方だけ変えたときの差は、引き継いだ値と合わせて実物の昇降部と同じように見る
            eff_base = body.get(CAMERA_BASE_MM_KEY, kept_base)
            eff_top = body.get(CAMERA_TOP_MM_KEY, kept_top)
            if (isinstance(eff_base, int) and not isinstance(eff_base, bool)
                    and isinstance(eff_top, int) and not isinstance(eff_top, bool)
                    and eff_top - eff_base < CAMERA_TOP_DIFF_MIN_MM):
                return 400, [f"{CAMERA_TOP_MM_KEY}: 下端から {CAMERA_TOP_DIFF_MIN_MM} mm 以上にしてください"]
            self._fake_lift_settings = {axis: dict(body[axis]) for axis in LIFT_AXES}
            self._fake_lift_settings[CEILING_STANDALONE_KEY] = kept
            self._fake_lift_settings[CEILING_MARGIN_MM_KEY] = kept_margin
            self._fake_lift_settings[CAMERA_BASE_MM_KEY] = kept_base
            self._fake_lift_settings[CAMERA_TOP_MM_KEY] = kept_top
            self._fake_lift_settings[MOTOR_MAX_PCT_KEY] = body[MOTOR_MAX_PCT_KEY]
            if CEILING_STANDALONE_KEY in body:
                self._fake_lift_settings[CEILING_STANDALONE_KEY] = body[CEILING_STANDALONE_KEY]
            fake = self._fake_lift()
            if fake is not None and hasattr(fake, "set_ceiling_standalone"):
                fake.set_ceiling_standalone(self._fake_lift_settings[CEILING_STANDALONE_KEY])
            if CEILING_MARGIN_MM_KEY in body:
                self._fake_lift_settings[CEILING_MARGIN_MM_KEY] = body[CEILING_MARGIN_MM_KEY]
            if CAMERA_BASE_MM_KEY in body:
                self._fake_lift_settings[CAMERA_BASE_MM_KEY] = body[CAMERA_BASE_MM_KEY]
            if CAMERA_TOP_MM_KEY in body:
                self._fake_lift_settings[CAMERA_TOP_MM_KEY] = body[CAMERA_TOP_MM_KEY]
            if fake is not None and hasattr(fake, "set_ceiling_margin_mm"):
                fake.set_ceiling_margin_mm(self._fake_lift_settings[CEILING_MARGIN_MM_KEY])
            if fake is not None and hasattr(fake, "set_camera_heights"):
                fake.set_camera_heights(
                    self._fake_lift_settings[CAMERA_BASE_MM_KEY],
                    self._fake_lift_settings[CAMERA_TOP_MM_KEY],
                )
            return 200, []
        base = await self._lift_http_base()
        if base is None:
            return None, None
        try:
            async with aiohttp.ClientSession() as session:
                async with session.put(base + "/api/settings", json=body) as response:
                    payload = await asyncio.wait_for(response.json(), timeout=5)
                    if response.status == 400:
                        errors = payload.get("errors") if isinstance(payload, dict) else None
                        return 400, errors if isinstance(errors, list) else ["昇降部が設定を拒否した"]
                    if response.status != 200:
                        return None, None
                    return 200, []
        except Exception as exc:  # noqa: BLE001 - 繋がらないのは 503 にするだけ
            log.info("昇降部の設定を変えられない: %s", exc)
            return None, None

    # --- 偽物のモード専用 -------------------------------------------------------------------------

    async def post_fake(self, request: web.Request) -> web.Response:
        """`POST /api/fake`。**偽物のモードのときだけ登録する。**"""
        try:
            data = await request.json()
        except ValueError:
            return web.json_response({"errors": ["JSON が読めない"]}, status=400)
        if not isinstance(data, dict):
            return web.json_response({"errors": ["オブジェクトでない"]}, status=400)

        errors = await self._apply_fake(data)
        if errors:
            return web.json_response({"errors": errors}, status=400)
        return web.json_response({"ok": True})

    async def _apply_fake(self, data: Mapping[str, Any]) -> list[str]:
        """偽の値を `HardwareBase` と昇降部に入れる。**理由の一覧**を返す（空なら全部入った）。"""
        errors: list[str] = []

        if "yaw_zero" in data:
            value = data["yaw_zero"]
            if value is not True:
                errors.append("yaw_zero: true のときだけ")
            elif not await self._do_yaw_zero():
                errors.append("yaw_zero: ヨーの累計がまだ無い")
        if "ceiling" in data:
            errors += self._apply_fake_ceiling(data["ceiling"])
        if "io_lost" in data:
            value = data["io_lost"]
            if not isinstance(value, bool):
                errors.append("io_lost: 真偽値でない")
            elif hasattr(self._hw, "set_io_lost"):
                self._hw.set_io_lost(value)
            else:
                errors.append("io_lost: 偽物の機構でない")
        if "wlan_up" in data:
            value = data["wlan_up"]
            if not isinstance(value, bool):
                errors.append("wlan_up: 真偽値でない")
            elif isinstance(self._power_hw, FakePower):
                self._power_hw.set_wlan_up(value)
            else:
                errors.append("wlan_up: 偽物の電源の口でない")
        if "height_mm" in data or "bottom" in data:
            # 昇降部の偽物（`hw/fake_lift.py`）だけがこれらを受け取る。実物には無いので、
            # うっかり付けた時に 500 にしないよう理由として返す。
            lift = self._fake_lift()
            if lift is None:
                if "height_mm" in data:
                    errors.append("height_mm: 昇降部が偽物でない")
                if "bottom" in data:
                    errors.append("bottom: 昇降部が偽物でない")
            else:
                if "height_mm" in data:
                    value = data["height_mm"]
                    if isinstance(value, bool) or not isinstance(value, (int, float)):
                        errors.append("height_mm: 数値でない")
                    else:
                        lift.set_height_mm(float(value))
                if "bottom" in data:
                    value = data["bottom"]
                    if not isinstance(value, bool):
                        errors.append("bottom: 真偽値でない")
                    else:
                        lift.set_bottom(value)

        errors += self._apply_fake_modules(data)
        return errors

    def _apply_fake_modules(self, data: Mapping[str, Any]) -> list[str]:
        """`arm_out`（腕が出ている）・`other_owner`（`{name, busy_label}`。別の上部モジュールが持ち主）。"""
        keys = ("arm_out", "arm", "height_ok", "other_owner", "screen_owner")
        if not any(key in data for key in keys):
            return []
        lift = self._fake_lift()
        if lift is None or not hasattr(lift, "set_arm_out"):
            return ["arm_out・arm・height_ok・other_owner・screen_owner: 昇降部が偽物でない"]
        errors: list[str] = []
        if "arm" in data:
            error = self._apply_fake_arm(lift, data["arm"])
            if error:
                errors.append(error)
        if "height_ok" in data:
            if isinstance(data["height_ok"], bool):
                lift.set_height_ok(data["height_ok"])
            else:
                errors.append("height_ok: 真偽値でない")
        if "screen_owner" in data:
            value = data["screen_owner"]
            if value is None:
                lift.set_screen_owner(None)
            elif (
                isinstance(value, dict)
                and value.get("owner") in ("ui", "button")
                and value.get("standalone") in (None, "USE", "SETTING_OFF", "NO_SOURCE")
            ):
                lift.set_screen_owner(value["owner"], value.get("standalone"))
            else:
                errors.append(
                    "screen_owner: null か {owner: ui|button, standalone: USE|SETTING_OFF|NO_SOURCE} でない"
                )
        if "arm_out" in data:
            value = data["arm_out"]
            if value is not None and not isinstance(value, bool):
                errors.append("arm_out: 真偽値か null でない")
            else:
                lift.set_arm_out(value)
        if "other_owner" in data:
            value = data["other_owner"]
            if value is None:
                lift.set_other_owner(None)
            elif isinstance(value, dict) and isinstance(value.get("name"), str):
                label = value.get("busy_label")
                lift.set_other_owner(value["name"], label if isinstance(label, str) else None)
            else:
                errors.append("other_owner: null か {name, busy_label} でない")
        return errors

    @staticmethod
    def _apply_fake_arm(lift: Any, value: Any) -> Optional[str]:
        """`arm`: `null`（何も知らない）か `{attached, link, confirm, out}`（`state.arm` を決める。
        `attached`・`link`・`out` は真偽値か null、`confirm` は整数か null）。"""
        if value is None:
            lift.set_arm(None)
            return None
        message = "arm: null か {attached, link, confirm, out} でない"
        if not isinstance(value, dict) or set(value) - {"attached", "link", "confirm", "out"}:
            return message
        for key in ("attached", "link", "out"):
            if value.get(key) is not None and not isinstance(value[key], bool):
                return f"arm.{key}: 真偽値か null でない"
        confirm = value.get("confirm")
        if confirm is not None and (isinstance(confirm, bool) or not isinstance(confirm, int)):
            return "arm.confirm: 整数か null でない"
        lift.set_arm(value)
        return None

    def _fake_lift(self) -> Any:
        """偽の昇降部ならそれを返す。**偽物でなければ `None`。**"""
        lift = self._lift
        if hasattr(lift, "set_height_mm") and hasattr(lift, "set_bottom"):
            return lift
        return None

    def _apply_fake_ceiling(self, value: Any) -> list[str]:
        """天井の偽の値。**指定しなかったものは動かさない。**

        `steady: true` なら 1 回分でなく、`ceiling_read_stale_ms` の間測り続け（POST のたびに期限を延ばす）。
        `steady` が無ければ今までどおり 1 回分。`stale: true` は今までどおり止める。
        """
        if not isinstance(value, dict):
            return ["ceiling: オブジェクトでない"]

        if value.get("stale") is True:
            self._hw.freeze_ceiling()
            return []

        if "steady" in value and not isinstance(value["steady"], bool):
            return ["ceiling.steady: 真偽値でない"]

        status = value.get("status")
        if status is None:
            return ["ceiling: status が無い"]
        if not isinstance(status, str) or status not in ("MEASURED", "NO_ECHO", "READ_ERROR"):
            return [f"ceiling.status: 知らない状態 {status!r}"]

        distance = value.get("mm")
        if status == "MEASURED":
            if isinstance(distance, bool) or not isinstance(distance, (int, float)):
                return ["ceiling.mm: MEASURED には mm が要る"]
            if distance < 0:
                return ["ceiling.mm: 0 未満はだめ"]
            distance_mm: Any = int(distance)
        else:
            distance_mm = None

        if value.get("steady") is True:
            until_ms = self._clock() + float(self._params["ceiling_read_stale_ms"])
            self._hw.set_steady_ceiling(status, distance_mm, until_ms=until_ms)
            return []

        self._hw.set_ceiling(status, distance_mm)
        return []


_POWER_MODE_OF = {
    PowerState.ACTIVE: POWER_ACTIVE,
    PowerState.SETTLING: POWER_SETTLING,
    PowerState.SAVING: POWER_SAVING,
    PowerState.OFF: POWER_SAVING,
}


def create_app(
    hw: HardwareBase,
    lift: LiftPort,
    *,
    settings: dict[str, dict[str, float]],
    using_defaults: bool,
    params: Mapping[str, Any],
    clock: Clock,
    video_zoom: VideoZoom,
    fake: bool = False,
    settings_path: str | Path | None = None,
    web_dir: str | Path | None = None,
    autostart: bool = True,
    power_hw: PowerBase | None = None,
    video_capture: Any = None,
) -> web.Application:
    """`CameraApp` を作って aiohttp のアプリを返す。**起動と試験が同じ物を使う。**"""
    camera = CameraApp(
        hw,
        lift,
        settings=settings,
        using_defaults=using_defaults,
        params=params,
        clock=clock,
        video_zoom=video_zoom,
        fake=fake,
        settings_path=settings_path,
        web_dir=web_dir,
        autostart=autostart,
        power_hw=power_hw,
        video_capture=video_capture,
    )

    app = web.Application()
    # 試験と起動コードが `CameraApp` を取り出せるようにする
    app["camera"] = camera
    app.add_routes(
        [
            web.get("/", camera.index),
            web.get("/api/settings", camera.get_settings),
            web.put("/api/settings", camera.put_settings),
            web.get("/api/yaw_line", camera.get_yaw_line),
            web.put("/api/yaw_line", camera.put_yaw_line),
            web.get("/ws", camera.ws),
            web.get("/ws/module", camera.ws_module),
            web.get("/api/snapshot", camera.get_snapshot),
        ]
    )
    if fake:
        # 偽物のモードのときだけ存在する（names §4）
        app.add_routes([web.post("/api/fake", camera.post_fake)])
    if web_dir is not None and Path(web_dir).is_dir():
        # 他のパスを取り終えてから足す（競合したパスは上のルートが勝つ）
        app.router.add_static("/", Path(web_dir), name="web")

    app.on_startup.append(_startup)
    app.on_cleanup.append(_cleanup)
    return app


async def _startup(app: web.Application) -> None:
    await app["camera"].start()


async def _cleanup(app: web.Application) -> None:
    await app["camera"].stop()
