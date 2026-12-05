"""視点リセット（`ViewReset`。[-ui-th.md](../../docs/plan/detailed/DetailedDesign-ui-th.md) §3）。

画面の WS の `view_reset` で始めるヨーの状態機械。**時刻・入力は引数で受ける純粋な形。**
回す指令を出すのは `control.py` の `_step_axes`（ヨーの優先は画面の `look` → 画面の `hold` →
ss の `aim` → **視点リセット** → 原点探し → 止める）。

| 段 | ヨー | 次へ |
| --- | --- | --- |
| `PREPARE` | 白線の範囲 `±(w/2 + view_reset_margin_deg)` の中から始めたら、先に反対側の端へ | 着いたら `PASS` |
| `PASS` | 0° へ近い向き（`d`）に回し続ける | 置き直し（`YawHome` が原点を置き直した）のあと 0° を `d` 側へ `view_reset_margin_deg` 越えたら `RETURN`。`view_reset_pass_max_deg` 越えても組ができなければ `SEARCH` |
| `SEARCH` | `YawHome` の原点探しに任せる（回す指令は出さない） | `YawHome` が `DONE` なら `RETURN`（`rehomed` 真）、`FAILED` なら終わり（`FAILED`） |
| `RETURN` | 0° へ近い向きに回す | `aim_yaw_tol_deg` 以内で止めて `DONE` |

`w` は最後に原点を取ったときの白線の幅（無ければ `yaw_home_width_max_deg`）。白線を通り抜けたときの
置き直し自体は `YawHome` の規則そのままで、ここは**置き直しが起きたことを数で見る**だけ
（`rehomed_count` が変わった）。
"""

from __future__ import annotations

from typing import Any, Mapping, Optional

#: 視点リセットの段（`state.view_reset` の `status` は `MOVING`／`DONE`／`CANCELLED`／`FAILED`）。
PREPARE = "PREPARE"
PASS = "PASS"
SEARCH = "SEARCH"
RETURN = "RETURN"


class ViewReset:
    """視点リセットの状態機械。**回す・止める・`mark_motion` は呼び出し側の仕事。**"""

    def __init__(self, params: Mapping[str, Any]) -> None:
        self._params = params
        self._dps = float(params["view_reset_yaw_dps"])
        self._margin = float(params["view_reset_margin_deg"])
        self._pass_max = float(params["view_reset_pass_max_deg"])
        self._tol = float(params["aim_yaw_tol_deg"])
        self._period_s = float(params["lift_cmd_period_ms"]) / 1000.0
        self._width_max = float(params["yaw_home_width_max_deg"])
        #: `state.view_reset` の `status`。まだ押していなければ `None`
        self.status: Optional[str] = None
        #: 今の段（`PREPARE`／`PASS`／`SEARCH`／`RETURN`）。終わっていても最後の段を残す
        self.stage: Optional[str] = None
        #: 原点を置き直した（白線を通り抜けた）か
        self.rehomed = False
        #: 0° へ近い向き（正が左。`yaw` が正なら右（負）へ、負なら左（正）へ。0 ちょうどなら左）
        self._d_sign = 1
        #: 始めたときに見た置き直しの数（変わったら置き直しがあった）
        self._start_count = 0
        #: `SEARCH` に入った（呼び出し側が原点探しを始める）
        self._wants_search = False

    @property
    def active(self) -> bool:
        """動いているか（`MOVING`）。"""
        return self.status == "MOVING"

    def state_dict(self) -> Optional[dict]:
        """`state.view_reset`（`{"status", "rehomed"}` か `null`）。"""
        if self.status is None:
            return None
        return {"status": self.status, "rehomed": self.rehomed}

    def start(self, now_ms: float, yaw_deg: Optional[float], rehomed_count: int) -> None:
        """視点リセットを始める。**前の視点リセットが動いていれば始め直す**（状態を置き換える）。

        向きが分かっていれば `PREPARE` から、向きが分からなければ（原点の前・`FAILED`）`SEARCH` から。
        """
        self.status = "MOVING"
        self.rehomed = False
        self._start_count = int(rehomed_count)
        self._wants_search = False
        if yaw_deg is None:
            self._enter_search()
            return
        self.stage = PREPARE
        self._d_sign = 1 if float(yaw_deg) <= 0 else -1

    def cancel(self) -> None:
        """やめる（`CANCELLED`）。昇降・倍率・静止画では呼ばない（呼び出し側が決める）。"""
        if self.active:
            self.status = "CANCELLED"

    def take_wants_search(self) -> bool:
        """`SEARCH` に入ったかを取り出す（呼び出し側は `YawHome` の探しを始める）。"""
        wants, self._wants_search = self._wants_search, False
        return wants

    def _enter_search(self) -> None:
        self.stage = SEARCH
        self._wants_search = True

    def step(
        self,
        now_ms: float,
        *,
        yaw_deg: Optional[float],
        yaw_home_state: str,
        io_ok: bool,
        rehomed_count: int,
        width_deg: Optional[float],
    ) -> Optional[float]:
        """1 周期ぶんの判定。**回す速さ（符号つき [deg/s]。正が左）か `None`**を返す。

        `None` は「この段では回さない」（`SEARCH` は `YawHome` の探しに任せる）。`0.0` は止める
        （`io_lost` で待っている間・`DONE` に着いた周期）。
        """
        if not self.active:
            return None
        if self.stage == SEARCH:
            if yaw_home_state == "FAILED":
                self.status = "FAILED"
                return 0.0
            if yaw_home_state == "DONE" and yaw_deg is not None:
                self.rehomed = True
                self.stage = RETURN
                self._d_sign = 1 if float(yaw_deg) <= 0 else -1
            else:
                return None
        if yaw_deg is None:
            # 原点が無くなった（UNO の再起動など）。探し直す
            self._enter_search()
            return None
        if not io_ok:
            return 0.0  # Arduino から行が来ない間は止めて待つ（解けたら続ける）
        yaw = float(yaw_deg)
        if self.stage == PREPARE:
            half = (float(width_deg) if width_deg is not None else self._width_max) / 2.0 + self._margin
            if abs(yaw) > half:
                self.stage = PASS
            else:
                # 白線の範囲の中。先に反対側（`-d`）の端 `−d × (w/2 + margin)` へ回す
                move_sign = -self._d_sign
                reached = yaw * move_sign
                step_deg = self._dps * self._period_s
                if half - reached <= step_deg:
                    self.stage = PASS
                else:
                    return move_sign * min(self._dps, (half - reached) / self._period_s)
        if self.stage == PASS:
            if int(rehomed_count) != self._start_count:
                self.rehomed = True
            progress = yaw * self._d_sign
            if self.rehomed and progress >= self._margin:
                self.stage = RETURN
            elif not self.rehomed and progress >= self._pass_max:
                # 0° を越えても白線が無い。原点を捨てて探し直す
                self._enter_search()
                return None
            else:
                return self._d_sign * self._dps
        if self.stage == RETURN:
            if abs(yaw) <= self._tol:
                self.status = "DONE"
                return 0.0
            direction = 1 if yaw < 0 else -1
            return direction * min(self._dps, abs(yaw) / self._period_s)
        return None
