"""プロセス内の偽の昇降部（偽物のモード `--fake` 用）。

[DetailedDesign.md](../../../docs/plan/detailed/DetailedDesign.md) §3・§4.3 の「偽物のモード」。
v2 の取り決め（`hello` はプロセス内なので不要・`hold`・`release`・`state`）を話し、
昇降部側の規則（持ち主・天井・途絶え）を同じように真似る。
**本物の判定は ESP32 側**（`firmware/lift`）で、ここは画面と判定の経路を
機器なしで確かめるためのもの。

使う側（`hve_camera.control`）は `FakeLift` と `LiftLink` の違いを知らない。
`LiftPort` の口だけを実装している。
"""

from __future__ import annotations

import asyncio
import contextlib
from typing import Any, Callable, Dict, List, Optional

from hve_camera.lift_link import LiftPort

#: 昇降部の定数（`lift_core` と同じ値。**偽物でしか使わない。**本物はファームウェア側にある）
LIFT_CMD_TIMEOUT_MS = 600
LIFT_TOP_MM = 845  # 2026-12-11 に 1145 から。 偽物は上端の判定を持たないので、連続駆動の上限の全行程はこれで数える
LIFT_MAX_RUN_PCT = 150  # 連続駆動の上限 = 全行程の何 % か（lift_core の LIFT_MAX_RUN_PCT と同じ）
LIFT_SPEED_ABS_MAX_MM_S = 255
LIFT_STATE_PERIOD_MS = 100
CEILING_MARGIN_MM = 500  # 設定 `ceiling_margin_mm` の既定値（`CEILING_MARGIN_MM_DEFAULT` と同じ）
CEILING_STALE_MS = 600
LIFT_GOTO_TOL_MM = 10  # 目標に着いたとみなす幅（lift_core の LIFT_GOTO_TOL_MM と同じ）
# 床からの高さの設定の既定（`settings.py` の `CAMERA_BASE_MM_DEFAULT`・`CAMERA_TOP_MM_DEFAULT` と同じ）
CAMERA_BASE_MM_DEFAULT = 2455
CAMERA_TOP_MM_DEFAULT = 3300

Clock = Callable[[], float]


def fake_ceiling_verdict(
    status: str, mm: Optional[int], age_ms: int, margin_mm: int = CEILING_MARGIN_MM
) -> tuple:
    """天井の値 → `(ok, 理由)`。昇降部の `ceiling_check` の真似（§3.2）。

    `NO_ECHO`（反射なし）は許し、理由は `OUT_OF_RANGE`。
    """
    if status == "NO_ECHO":
        return True, "OUT_OF_RANGE"
    if status == "MEASURED" and mm is not None and mm > margin_mm and age_ms <= CEILING_STALE_MS:
        return True, "NONE"
    if status == "MEASURED" and mm is not None and mm <= margin_mm:
        return False, "CEILING_NEAR"
    if status == "TOO_NEAR":
        return False, "CEILING_NEAR"
    return False, "CEILING_STALE"


class FakeLift(LiftPort):
    """プロセス内で動く偽の昇降部。`hold` を受けて高さを動かし、`state` を作る。"""

    def __init__(self, clock: Clock) -> None:
        self._clock = clock
        #: 持ち主の `press` と、前に見た最大の `press`
        self._owner_press: Optional[int] = None
        self._seen_press = 0
        self._cmd: Dict[str, Any] = {"dir": "stop", "speed": 0}
        self._cmd_at_ms = clock()
        #: `goto`（WP-CAM-17）。最後の goto の記録（`state.goto`）。`by` は自分の名前。
        self._goto: Optional[Dict[str, Any]] = None
        self._goto_live = False
        self._idle_reason = "CMD_STOP"
        self._ceiling: Dict[str, Any] = {"status": "MISSING", "mm": None, "age_ms": 0}
        self._run_dir: Optional[str] = None
        # 連続駆動の上限（#4b）。回していた間に目標の速さで進んだとみなした距離 [µm]
        self._run_travel_um = 0.0
        self._turning = False
        self._run_speed_mm_s = 0
        self._last_step_ms = clock()
        self._seq = 0
        self._task: Optional[asyncio.Task] = None

        self._height_mm = 0.0
        self._height_at_ms = clock()
        self._bottom = False
        self._state: Optional[Dict[str, Any]] = None
        self._state_at_ms: Optional[float] = None
        #: 受けた `hold`・`release` の履歴（試験用）
        self.hold_history: List[Dict[str, Any]] = []
        self.release_history: List[Dict[str, Any]] = []
        self.goto_history: List[Dict[str, Any]] = []
        #: 受けた `ceiling` の履歴（試験用）
        self.ceiling_history: List[Dict[str, Any]] = []
        #: ほかの上部モジュールが持ち主のふり（`(name, busy_label)`）。`None` なら演じない
        self._other_owner: Optional[tuple] = None
        #: 昇降部の画面・物理ボタンが持ち主のふり（`"ui"`／`"button"`。`None` なら演じない）
        self._screen_owner: Optional[str] = None
        #: `state.ceiling.standalone` を決め打ちにする値（`None` なら設定 `ceiling_standalone` に追従）
        self._standalone_override: Optional[str] = None
        #: 設定 `ceiling_standalone`（偽物の設定を変えたとき `app.py` が入れる）
        self._ceiling_standalone_setting = True
        #: 設定 `ceiling_margin_mm`（同上。判定の閾値）
        self._ceiling_margin_mm = CEILING_MARGIN_MM
        #: 設定 `camera_base_mm`・`camera_top_mm`（同上。差が上端の閾値と連続駆動の上限になる）
        self._camera_base_mm = CAMERA_BASE_MM_DEFAULT
        self._camera_top_mm = CAMERA_TOP_MM_DEFAULT
        #: `arm.out` に出す値（`True`＝腕が出ている・`None`＝分からない）
        self._arm_out: Optional[bool] = None
        #: `state.arm` の `attached`・`link`・`confirm`（`out` は `_arm_out`）。`confirm` が番号で
        #: `link` が `False` なら #4e として止める（`ARM_LINK`。protocol-arm §7・§8）
        self._arm_rest: Dict[str, Any] = {"attached": None, "link": None, "confirm": None}
        #: `False` なら高さが読めない（原点の前）のふりをする
        self._height_ok = True
        #: 繋ぎ直し回数（`link_epoch()`）。プロセス内の偽物なので、試験が `simulate_reconnect()` で増やす
        self._epoch = 0

    # --- 外から偽の値を変える ---------------------------------------------------------------------

    def set_height_mm(self, height_mm: float) -> None:
        self._height_mm = float(height_mm)

    def set_bottom(self, pressed: bool) -> None:
        self._bottom = bool(pressed)

    def set_other_owner(self, name: Optional[str], busy_label: Optional[str] = None) -> None:
        """`fk`・`ss` のような別の上部モジュールが持ち主のふりをする（`None` でやめる）。"""
        self._other_owner = None if name is None else (str(name), busy_label)

    def set_screen_owner(self, owner: Optional[str], standalone: Optional[str] = None) -> None:
        """昇降部の画面（`ui`）・物理ボタン（`button`）が持ち主のふり。`standalone` は
        `state.ceiling.standalone` の決め打ち（`USE`／`SETTING_OFF`／`NO_SOURCE`。`None` で設定に追従）。"""
        self._screen_owner = owner
        self._standalone_override = standalone

    def set_ceiling_standalone(self, enabled: bool) -> None:
        """設定 `ceiling_standalone`。決め打ちが無ければ、切なら `SETTING_OFF`・入なら `USE` を出す。"""
        self._ceiling_standalone_setting = bool(enabled)

    def set_ceiling_margin_mm(self, margin_mm: int) -> None:
        """設定 `ceiling_margin_mm`。次の周期から判定の閾値にする。"""
        self._ceiling_margin_mm = int(margin_mm)

    def set_camera_heights(self, base_mm: int, top_mm: int) -> None:
        """設定 `camera_base_mm`・`camera_top_mm`。次の周期から差を全行程にする。"""
        self._camera_base_mm = int(base_mm)
        self._camera_top_mm = int(top_mm)

    def top_mm(self) -> int:
        """全行程 [mm]（`camera_top_mm − camera_base_mm`。差が閾値計算に効く）。"""
        return self._camera_top_mm - self._camera_base_mm

    def set_arm_out(self, out: Optional[bool]) -> None:
        self._arm_out = out

    def set_arm(self, arm: Optional[Dict[str, Any]]) -> None:
        """`state.arm` を丸ごと決める（`attached`・`link`・`confirm`・`out`。足りない欄は `None`）。
        `None` で何も知らない状態（全部 `None`）に戻す。"""
        arm = arm or {}
        self._arm_rest = {k: arm.get(k) for k in ("attached", "link", "confirm")}
        self._arm_out = arm.get("out")

    def set_height_ok(self, ok: bool) -> None:
        self._height_ok = bool(ok)

    def simulate_reconnect(self) -> None:
        """繋ぎ直したことにする（`link_epoch()` を 1 増やす。state は途切れさせない）。"""
        self._epoch += 1

    @property
    def height_mm(self) -> float:
        return self._height_mm

    @property
    def bottom(self) -> bool:
        return self._bottom

    @property
    def current_host(self) -> None:
        """プロセス内に線は無いので `None`（`state.lift.lift_ip` 用）。"""
        return None

    # --- LiftPort ---------------------------------------------------------------------------------

    async def start(self) -> None:
        """シミュレーションを始める。`LIFT_STATE_PERIOD_MS` ごとに `state` を作る。"""
        self._last_step_ms = self._clock()
        self._task = asyncio.create_task(self._run())

    async def close(self) -> None:
        if self._task is None:
            return
        self._task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await self._task
        self._task = None

    async def send_hold(
        self,
        direction: str,
        speed: int,
        press: int,
        ceiling_status: str,
        ceiling_mm: Optional[int],
        ceiling_age_ms: int,
    ) -> None:
        """`hold` を受ける。古い `press`（取って代わられた側の押し続け）は無視する（§3.3）。

        目標の速さは `speed` [mm/s] で受ける。**`speed` が無い命令（`duty` だけの旧式の `hold`）は
        この口では表せず、送ろうとすれば `TypeError` になる**（protocol §2.1。昇降部も捨てる）。
        """
        now = self._clock()
        press = int(press)
        self.hold_history.append(
            {
                "dir": direction,
                "speed": int(speed),
                "press": press,
                "ceiling": {
                    "status": ceiling_status,
                    "mm": ceiling_mm,
                    "age_ms": int(ceiling_age_ms),
                },
            }
        )
        if self._owner_press is None:
            if press <= self._seen_press:
                return  # 止まったあとの古い `press` では持ち主になれない
        elif press < self._owner_press:
            return  # 取って代わられた側の押し続けは無視する
        self._owner_press = press
        if press > self._seen_press:
            self._seen_press = press
        if self._goto_live and self._goto is not None and press != self._goto["press"]:
            # 持ち主が goto から hold に替わった（同じ持ち主の cmd 切替は CMD_STOP）
            self._end_goto("CMD_STOP")
        if direction in ("up", "down") and direction == self._run_dir:
            pass  # 同じ方向のまま動き続けているので続けて数える
        else:
            self._run_dir = direction if direction in ("up", "down") else None
            self._run_travel_um = 0.0
        self._cmd = {"mode": "hold", "dir": direction, "speed": int(speed)}
        self._cmd_at_ms = now
        self._ceiling = {
            "status": ceiling_status,
            "mm": ceiling_mm,
            "age_ms": int(ceiling_age_ms),
        }

    async def send_release(self, press: int) -> None:
        """`release` を受ける。持ち主からでなければ無視する（§3.3）。"""
        self.release_history.append({"press": int(press)})
        if self._owner_press is not None and int(press) == self._owner_press:
            self._owner_press = None
            self._cmd = {"mode": "hold", "dir": "stop", "speed": 0}
            self._idle_reason = "CMD_STOP"
            self._cmd_at_ms = self._clock()
            self._end_goto("CMD_STOP")

    def _end_goto(self, reason: str) -> None:
        """実行中の goto が着く前に終わった（NOT_ARRIVED と止めた理由）。"""
        if self._goto_live and self._goto is not None:
            self._goto["status"] = "NOT_ARRIVED"
            self._goto["reason"] = reason
        self._goto_live = False

    async def send_goto(
        self,
        press: int,
        target_mm: int,
        speed: int,
        ceiling_status: str,
        ceiling_mm: Optional[int],
        ceiling_age_ms: int,
    ) -> None:
        """`goto` を受ける（[-protocol-modules.md](../../../docs/plan/detailed/DetailedDesign-protocol-modules.md) §2.2）。
        持ち主の規則は `hold` と同じ。同じ `press` の再送は時刻を更新するだけ（着いたあとの同じ press は無視）。"""
        now = self._clock()
        press = int(press)
        target_mm = int(target_mm)
        speed = int(speed)
        self.goto_history.append(
            {
                "press": press,
                "target_mm": target_mm,
                "speed": speed,
                "ceiling": {"status": ceiling_status, "mm": ceiling_mm, "age_ms": int(ceiling_age_ms)},
            }
        )
        ceiling = {"status": ceiling_status, "mm": ceiling_mm, "age_ms": int(ceiling_age_ms)}
        if self._goto_live and self._goto is not None and self._goto["press"] == press:
            self._cmd = {"mode": "goto", "press": press, "target_mm": target_mm, "speed": speed, "block": self._cmd.get("block")}
            self._cmd_at_ms = now
            self._ceiling = dict(ceiling)
            return
        if self._owner_press is None:
            if press <= self._seen_press:
                return  # 止まったあとの古い `press` では持ち主になれない
        elif press < self._owner_press:
            return  # 取って代わられた側の押し続けは無視する
        self._owner_press = press
        if press > self._seen_press:
            self._seen_press = press
        if self._goto_live:
            self._end_goto("PREEMPTED")
        self._run_dir = None
        self._run_travel_um = 0.0
        block = None
        if not self._height_ok:
            block = "HEIGHT_UNKNOWN"
        elif target_mm < 0 or target_mm > self.top_mm():
            block = "TARGET_RANGE"
        self._cmd = {"mode": "goto", "press": press, "target_mm": target_mm, "speed": speed, "block": block}
        self._cmd_at_ms = now
        self._ceiling = dict(ceiling)
        self._goto = {"by": "hve-cam", "press": press, "target_mm": target_mm,
                      "status": "NOT_ARRIVED" if block else "MOVING", "reason": block or "NONE"}
        self._goto_live = block is None

    async def send_ceiling(
        self,
        ceiling_status: str,
        ceiling_mm: Optional[int],
        ceiling_age_ms: int,
    ) -> None:
        """`ceiling` を受ける。**止まっている間も届く**（protocol-modules §2.3）。"""
        body = {
            "status": ceiling_status,
            "mm": ceiling_mm,
            "age_ms": int(ceiling_age_ms),
        }
        self.ceiling_history.append(body)
        self._ceiling = dict(body)

    def link_epoch(self) -> int:
        return self._epoch

    def link_ok(self, now_ms: float, timeout_ms: float) -> bool:
        """プロセス内に線は無い。`state` を作り始めていれば繋がっている扱い。"""
        return self._state is not None

    def latest_state(self) -> Optional[Dict[str, Any]]:
        return dict(self._state) if self._state is not None else None

    def state_received_at_ms(self) -> Optional[float]:
        return self._state_at_ms

    # --- シミュレーション -------------------------------------------------------------------------

    async def _run(self) -> None:
        period = LIFT_STATE_PERIOD_MS / 1000.0
        while True:
            await asyncio.sleep(period)
            self._step(self._clock())

    def _decide(self, now: float) -> tuple:
        """持ち主の命令・天井・下端・経過時間から `(dir, speed, 理由)` を返す（§3.2・§4.1）。"""
        # 測定機構の #4e は判定の先頭（持ち主・向きに関わらず止める。protocol-arm §8）
        if self._arm_rest["link"] is False and self._arm_rest["confirm"] is not None:
            return "stop", 0, "ARM_LINK"
        direction = self._cmd.get("dir")
        speed_raw = None
        if self._cmd.get("mode") == "goto":
            block = self._cmd.get("block")
            if block:
                return "stop", 0, block
            diff = float(self._cmd.get("target_mm", 0)) - float(self._height_mm)
            if abs(diff) <= LIFT_GOTO_TOL_MM:
                # 着いたら止めて持ち主を離す。同じ `press` の goto は動き出さない
                if self._goto is not None:
                    self._goto["status"], self._goto["reason"] = "ARRIVED", "NONE"
                self._goto_live = False
                self._owner_press = None
                self._idle_reason = "ARRIVED"
                return "stop", 0, "ARRIVED"
            direction = "up" if diff > 0 else "down"
        try:
            speed_raw = int(self._cmd.get("speed"))
        except (TypeError, ValueError):
            return "stop", 0, "CMD_STOP"
        if direction not in ("up", "down", "stop"):
            return "stop", 0, "CMD_STOP"
        speed = min(max(speed_raw, 0), LIFT_SPEED_ABS_MAX_MM_S)

        if self._owner_press is None:
            return "stop", 0, self._idle_reason
        if now - self._cmd_at_ms > LIFT_CMD_TIMEOUT_MS:
            self._owner_press = None
            self._end_goto("CMD_TIMEOUT")
            self._idle_reason = "CMD_TIMEOUT"
            return "stop", 0, "CMD_TIMEOUT"
        if direction == "stop" or speed == 0:
            return "stop", 0, "CMD_STOP"
        if direction == "up":
            ok, reason = fake_ceiling_verdict(
                self._ceiling.get("status", "MISSING"),
                self._ceiling.get("mm"),
                int(self._ceiling.get("age_ms", 0)),
                self._ceiling_margin_mm,
            )
            if not ok:
                return "stop", 0, reason
        if direction == "down" and self._bottom:
            return "stop", 0, "BOTTOM"
        if self._run_travel_um > self.top_mm() * 10 * LIFT_MAX_RUN_PCT:
            return "stop", 0, "MAX_RUN"
        return direction, speed, "NONE"

    def _step(self, now: float) -> None:
        """1 周期ぶん進める。判定 → 動かす → `state` を作る。"""
        dt_ms = max(0.0, now - self._last_step_ms)
        dt_s = dt_ms / 1000.0
        self._last_step_ms = now

        # 回していた間だけ、直前に決めた目標の速さ [mm/s] × 経過 [ms] = µm を足してから判定する
        if self._turning:
            self._run_travel_um += self._run_speed_mm_s * dt_ms
        direction, speed, reason = self._decide(now)
        if self._goto_live and self._goto is not None:
            if reason == "NONE":
                self._goto["status"] = "MOVING"
            elif reason not in ("ARRIVED",):
                self._goto["status"] = "NOT_ARRIVED"
                self._goto["reason"] = reason
        self._turning = reason == "NONE" and direction in ("up", "down")
        self._run_speed_mm_s = speed
        if direction == "up":
            self._height_mm += speed * dt_s
            if self._height_mm > 0.0:
                self._bottom = False
        elif direction == "down":
            self._height_mm -= speed * dt_s
            if self._height_mm <= 0.0:
                # 下端スイッチの真似: 0 に丸め、原点を取ったことにする
                self._height_mm = 0.0
                self._bottom = True
                self._height_ok = True
        self._height_at_ms = now

        ok, ceiling_reason = fake_ceiling_verdict(
            self._ceiling.get("status", "MISSING"),
            self._ceiling.get("mm"),
            int(self._ceiling.get("age_ms", 0)),
            self._ceiling_margin_mm,
        )
        self._seq += 1
        other = self._other_owner
        owner = self._owner_press is not None
        modules = [
            {
                "name": "hve-cam",
                "role": "control",
                "operator": "human",
                "ceiling_sensor": True,
                "busy_label": None,
                "ip": None,
                "fw": "fake-0.2.0",
            }
        ]
        if other is not None:
            modules.append(
                {
                    "name": other[0],
                    "role": "control",
                    "operator": "auto",
                    "ceiling_sensor": False,
                    "busy_label": other[1],
                    "ip": None,
                    "fw": "fake-0.2.0",
                }
            )
        self._state = {
            "t": "state",
            "seq": self._seq,
            "dir": direction,
            # 偽物はフィードバック制御を真似ないので、モータへの出力は目標と同じ数値にする。
            "duty": speed,
            "speed": speed,
            "speed_meas": speed,
            "reason": reason,
            "bottom": self._bottom,
            "height_mm": int(self._height_mm),
            "height_ok": self._height_ok,
            "top_detect": False,
            "ceiling": {
                "used": owner and other is None,
                "from": "hve-cam",
                "status": self._ceiling.get("status", "MISSING"),
                "mm": self._ceiling.get("mm"),
                "age_ms": int(self._ceiling.get("age_ms", 0)),
                "ok": ok,
                "reason": ceiling_reason,
                "standalone": self._standalone_override
                or ("USE" if self._ceiling_standalone_setting else "SETTING_OFF"),
            },
            "owner": self._screen_owner
            or ("module" if (owner or other is not None) else None),
            "owner_name": None
            if self._screen_owner
            else (other[0] if other is not None else ("hve-cam" if owner else None)),
            "owner_operator": (
                "human" if self._screen_owner
                else "auto" if other is not None else ("human" if owner else None)
            ),
            "homed": True,
            "modules": modules,
            "goto": dict(self._goto) if self._goto is not None else None,
            "arm": dict(self._arm_rest, out=self._arm_out),
            "ui_clients": 0,
            "provisional": ["CEILING_STALE_MS", "LIFT_MAX_RUN_PCT"],
            "fw": "fake-0.2.0",
        }
        self._state_at_ms = now
