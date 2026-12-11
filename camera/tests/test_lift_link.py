"""`lift_link.py` v2 と `lift_resolve.py` の試験。**本物の WS 経路**を通す。"""

from __future__ import annotations

import pytest
import asyncio
import gc
import threading
import time
from typing import Any

from hve_camera.lift_link import LiftLink
from hve_camera.lift_resolve import resolve_lift_host
from tests.cam_support import FakeEsp32, ManualClock, wait_until


async def test_hello_is_sent_on_connect() -> None:
    """繋いだら `hello` を 1 度送る。`ceiling_sensor` は常に `true`（§3.1）。"""
    clock = ManualClock()
    esp32 = FakeEsp32(clock)
    url = await esp32.start()
    lift = LiftLink(url, clock)
    try:
        await lift.start()
        await wait_until(lambda: len(esp32.hello_history) >= 1)
        hello = esp32.hello_history[0]
        assert hello["t"] == "hello"
        assert hello["ceiling_sensor"] is True
        assert hello["name"] == "hve-cam"
        assert hello["role"] == "control"
        assert hello["operator"] == "human"
    finally:
        await lift.close()
        await esp32.stop()


async def test_hello_ignores_the_ceiling_state() -> None:
    """変異 3 の芯。天井の読み値の調子から `ceiling_sensor` を計算したら赤になる。

    ここでは「天井が読めない状態でも `true` を送る」ことを、経路を通して縛る。
    （`LiftLink` は天井をそもそも見ないので、調子が悪くても `true` になる。）
    """
    clock = ManualClock()
    esp32 = FakeEsp32(clock)
    url = await esp32.start()
    # 調子が悪くても true のまま（LiftLink は天井を見ない）
    lift = LiftLink(url, clock, ceiling_sensor=True)
    try:
        await lift.start()
        await wait_until(lambda: len(esp32.hello_history) >= 1)
        assert esp32.hello_history[0]["ceiling_sensor"] is True
    finally:
        await lift.close()
        await esp32.stop()


async def test_hold_and_release_shapes() -> None:
    """`hold`・`release` の形（protocol §2.1）。速さは `speed` [mm/s] で送り、`duty` は送らない。"""
    clock = ManualClock()
    esp32 = FakeEsp32(clock)
    url = await esp32.start()
    lift = LiftLink(url, clock)
    try:
        await lift.start()
        await wait_until(lambda: esp32.connected)
        await lift.send_hold("up", 30, 7, "MEASURED", 2000, 80)
        await lift.send_release(7)
        await wait_until(lambda: len(esp32.hold_history) >= 1)
        await wait_until(lambda: len(esp32.release_history) >= 1)
        hold = esp32.hold_history[-1]
        assert hold["t"] == "hold"
        assert (hold["press"], hold["dir"], hold["speed"]) == (7, "up", 30)
        assert "duty" not in hold, "duty を送ると昇降部が捨てる（変異 a の芯）"
        assert hold["ceiling"] == {"status": "MEASURED", "mm": 2000, "age_ms": 80}
        assert esp32.release_history[-1] == {"t": "release", "press": 7}
    finally:
        await lift.close()
        await esp32.stop()


async def test_ceiling_is_sent_while_idle_and_keeps_the_age() -> None:
    """止まっている間も `ceiling` を送る。中身は `hold` に載せるものと同じ（§2.3）。

    **変異 1（止まっている間に送らない）・変異 2（古さを送らない）の芯。**
    """
    clock = ManualClock()
    esp32 = FakeEsp32(clock)
    url = await esp32.start()
    lift = LiftLink(url, clock)
    try:
        await lift.start()
        await wait_until(lambda: esp32.connected)
        await lift.send_ceiling("MEASURED", 1450, 80)
        await wait_until(lambda: len(esp32.ceiling_history) >= 1)
        assert esp32.ceiling_history[-1] == {
            "t": "ceiling",
            "status": "MEASURED",
            "mm": 1450,
            "age_ms": 80,
        }
    finally:
        await lift.close()
        await esp32.stop()


async def test_state_is_accepted_and_link_ok() -> None:
    clock = ManualClock()
    esp32 = FakeEsp32(clock)
    url = await esp32.start()
    lift = LiftLink(url, clock)
    try:
        await lift.start()
        await wait_until(lambda: lift.latest_state() is not None)
        assert lift.link_ok(clock(), 600) is True
        clock.advance(601)
        assert lift.link_ok(clock(), 600) is False
    finally:
        await lift.close()
        await esp32.stop()


async def test_commands_are_dropped_while_disconnected() -> None:
    """繋がっていなければ捨てる（例外を投げない）。"""
    clock = ManualClock()
    lift = LiftLink("ws://127.0.0.1:1/ws/module", clock)
    await lift.send_hold("up", 30, 1, "MEASURED", 2000, 0)
    await lift.send_release(1)
    await lift.close()


async def test_resolver_is_used_for_reconnect() -> None:
    """URL を関数で渡すと、繋ぐたびに呼び出す。引けない間も例外を投げない。"""
    clock = ManualClock()
    esp32 = FakeEsp32(clock)
    url = await esp32.start()
    calls: list[str] = []
    missing = True

    def resolve():
        calls.append("called")
        return None if missing else url

    lift = LiftLink(resolve, clock)
    try:
        await lift.start()
        await wait_until(lambda: len(calls) >= 1)
        missing = False
        await wait_until(lambda: esp32.connected)
        # hello は接続の少し後に届く。届くのを待ってから確かめる（待たないと競合する）
        await wait_until(lambda: bool(esp32.hello_history))
        assert esp32.hello_history, "引けるようになったら繋いで hello を送る"
    finally:
        await lift.close()
        await esp32.stop()


async def test_slow_resolver_does_not_block_the_loop() -> None:
    """名前解決が遅い間もイベントループが回る。本番の `_connect_once` の経路で確かめる。

    実機 2026-10-15: `avahi-resolve-host-name` を同期で待って UART の読み出し・WS・
    制御ループまで止まった。**`run_in_executor` を外して同期で呼ぶと赤になる。**
    """
    import asyncio
    import contextlib
    import time

    clock = ManualClock()

    def slow_resolve():
        time.sleep(0.5)
        # すぐ失敗する先。名前解決の後の待ちを混ぜず、解決中の回りだけを測る。
        return "ws://127.0.0.1:1/ws/module"

    lift = LiftLink(slow_resolve, clock)
    ticks = 0

    async def ticker() -> None:
        nonlocal ticks
        for _ in range(20):
            await asyncio.sleep(0.05)
            ticks += 1

    try:
        connect = asyncio.create_task(lift._connect_once())
        counting = asyncio.create_task(ticker())
        with contextlib.suppress(Exception):
            await connect
        during = ticks
        await counting
        assert during >= 5, f"名前解決の 0.5 s の間にループが {during} 回しか回らなかった"
    finally:
        await lift.close()


async def test_silent_peer_is_dropped_and_reconnected_with_hello() -> None:
    """相手が TCP を閉じずに `state` だけ止めたら、自分で閉じて繋ぎ直し、`hello` を送り直す。

    実機 2026-10-07: 昇降部の再起動で古い TCP が知らせ無しに死に、永久に `LINK_LOST` だった。
    **受信タイムアウトを外す（永久に待つ）と赤になる。**
    """
    clock = ManualClock()
    esp32 = FakeEsp32(clock)
    url = await esp32.start()
    lift = LiftLink(url, clock, reconnect_timeout_ms=300)
    try:
        await lift.start()
        await wait_until(lambda: len(esp32.hello_history) >= 1)
        await wait_until(lambda: lift.latest_state() is not None)
        esp32.silent = True  # 閉じずに黙る
        await wait_until(lambda: len(esp32.hello_history) >= 2, timeout=5.0)
        # 黙っている間の hold は死んだ口へ出さない（繋ぎ直しの前後どちらでも例外は出ない）
        esp32.silent = False
        before = len(esp32.state_history)
        await wait_until(lambda: len(esp32.state_history) > before + 2)
        n = len(esp32.hold_history)
        await lift.send_hold("up", 30, 1, "MEASURED", 2000, 0)
        await wait_until(lambda: len(esp32.hold_history) > n)
        assert len(esp32.hello_history) == 2
    finally:
        await lift.close()
        await esp32.stop()


def _start_esp32_in_thread(clock: Any) -> tuple[FakeEsp32, str, Any]:
    """偽の昇降部を**別のスレッドのイベントループ**で立てる。

    `LiftLink` のループを止めても、偽の昇降部は `state` を送り続ける（ソケットに溜まる）。
    戻り値の 3 つ目を呼ぶと止める。"""
    loop = asyncio.new_event_loop()
    thread = threading.Thread(target=loop.run_forever, daemon=True)
    thread.start()
    esp32 = FakeEsp32(clock)
    url = asyncio.run_coroutine_threadsafe(esp32.start(), loop).result(5)

    def stop() -> None:
        asyncio.run_coroutine_threadsafe(esp32.stop(), loop).result(5)
        loop.call_soon_threadsafe(loop.stop)
        thread.join(5)

    return esp32, url, stop


async def test_states_queued_while_the_loop_was_busy_are_read_before_reconnecting() -> None:
    """処理が遅れて回ってきても、溜まっている `state` を先に読み、繋ぎ直さない。

    実機 2026-12-11: カメラモジュールのループが詰まると、`state` が届いて溜まっていても
    「届かない」と判断して繋ぎ直していた（起動から約 40 分で 507 回、1 回 1〜3 秒途切れる）。
    **期限を過ぎたら読まずに時間切れにする（直す前の形）と赤になる。**
    """
    clock = ManualClock()
    esp32, url, stop_esp32 = _start_esp32_in_thread(clock)
    lift = LiftLink(url, clock, reconnect_timeout_ms=300)
    try:
        await lift.start()
        await wait_until(lambda: len(esp32.hello_history) >= 1)
        await wait_until(lambda: lift.latest_state() is not None)
        # 受けたばかりの時点から、期限（300 ms）を越えてループを止める。
        # その間も偽の昇降部は 50 ms ごとに送り続ける（ソケットに溜まる）
        before = len(esp32.state_history)
        time.sleep(0.6)
        assert len(esp32.state_history) > before + 5, "止めている間も state は届いている"
        # 繋ぎ直すなら閉じる（最大 1 s）＋待ち（0.5 s）のあとに hello が来る。それより長く見る
        await asyncio.sleep(2.5)
        assert len(esp32.hello_history) == 1, "溜まっている state を読まずに繋ぎ直した"
        assert lift.link_epoch() == 1
    finally:
        await lift.close()
        stop_esp32()


async def test_each_state_extends_the_reconnect_deadline() -> None:
    """`state` が届くたびに繋ぎ直しの期限が延びる。期限（300 ms）より短い間隔（200 ms）で
    届き続ける限り、繋ぎ直さない。**受けても期限を延ばさないと赤になる。**"""
    clock = ManualClock()
    esp32 = FakeEsp32(clock, state_period_ms=200)
    url = await esp32.start()
    lift = LiftLink(url, clock, reconnect_timeout_ms=300)
    try:
        await lift.start()
        await wait_until(lambda: len(esp32.hello_history) >= 1)
        await asyncio.sleep(2.5)
        assert len(esp32.hello_history) == 1
        assert lift.link_epoch() == 1
    finally:
        await lift.close()
        await esp32.stop()


async def test_short_silence_does_not_reconnect() -> None:
    """`state` が「値を使わない」時間（600 ms）より長く途絶えても、繋ぎ直しの時間より
    短ければ繋ぎ直さない（無線が 0.4〜1 秒止まるたびに繋ぎ直さない。2026-12-11 実機）。"""
    clock = ManualClock()
    esp32 = FakeEsp32(clock)
    url = await esp32.start()
    lift = LiftLink(url, clock, reconnect_timeout_ms=2000)
    try:
        await lift.start()
        await wait_until(lambda: len(esp32.hello_history) >= 1)
        await wait_until(lambda: lift.latest_state() is not None)
        esp32.silent = True
        await asyncio.sleep(0.9)
        esp32.silent = False
        before = len(esp32.state_history)
        await wait_until(lambda: len(esp32.state_history) > before + 3)
        assert len(esp32.hello_history) == 1
        assert lift.link_epoch() == 1
    finally:
        await lift.close()
        await esp32.stop()


async def test_link_epoch_increases_on_reconnect() -> None:
    """繋ぎ直し回数（`link_epoch()`）は繋ぐたびに 1 増える（protocol §4.1）。

    `Control` はこの番号の変化で「繋ぎ直した」を検知し、同じ `press` の `goto` の再送を止める。
    番号を増やさなければ（前に戻す）赤になる。
    """
    clock = ManualClock()
    esp32 = FakeEsp32(clock)
    url = await esp32.start()
    lift = LiftLink(url, clock, reconnect_timeout_ms=300)
    try:
        await lift.start()
        await wait_until(lambda: len(esp32.hello_history) >= 1)
        first = lift.link_epoch()
        assert first >= 1
        assert lift.link_epoch() == first, "同じ接続の間は変わらない"
        esp32.silent = True  # 閉じずに黙る（繋ぎ直しする）
        await wait_until(lambda: len(esp32.hello_history) >= 2, timeout=5.0)
        await wait_until(lambda: lift.link_epoch() > first, timeout=5.0)
        assert lift.link_epoch() >= first + 1
    finally:
        await lift.close()
        await esp32.stop()


def _live_state_dicts(exclude: Any) -> int:
    """プロセス内のどこにあっても（インスタンス・モジュール変数・クロージャ）、生きている `state` の dict の数。

    `exclude` は偽の昇降部が持つ履歴（試験の道具）。その dict は数えない。"""
    skip = {id(x) for x in exclude}
    gc.collect()
    return sum(
        1
        for o in gc.get_objects()
        if type(o) is dict and o.get("t") == "state" and id(o) not in skip
    )


async def test_state_is_not_accumulated() -> None:
    """受けた `state` を件数に比例して溜めない（WP-CAM-08。実機で RSS が約 58 MB/時で増えた）。

    **`_accept` で受けた `state` を、どこ（インスタンス・モジュール変数）のリスト・deque に足しても赤になる。**
    """
    clock = ManualClock()
    esp32 = FakeEsp32(clock, state_period_ms=1)
    url = await esp32.start()
    lift = LiftLink(url, clock)
    try:
        await lift.start()
        await wait_until(lambda: len(esp32.state_history) >= 1500, timeout=10.0)
        await wait_until(lambda: lift.latest_state() is not None)
        assert _live_state_dicts(list(esp32.state_history)) <= 3
    finally:
        await lift.close()
        await esp32.stop()


# --- lift_resolve --------------------------------------------------------------


def test_resolve_prefers_the_configured_host() -> None:
    assert resolve_lift_host("192.168.5.23", "hve-lift") == "192.168.5.23"
    assert resolve_lift_host("  192.168.5.23  ", "hve-lift") == "192.168.5.23"


def test_resolve_returns_none_without_avahi(monkeypatch) -> None:
    """avahi が無い・引けないときは `None`（例外を投げない）。"""
    import subprocess

    def fail(*args: object, **kwargs: object):
        raise FileNotFoundError("avahi-resolve-host-name が無い")

    monkeypatch.setattr(subprocess, "run", fail)
    assert resolve_lift_host("", "hve-lift") is None


def test_resolve_parses_the_avahi_output(monkeypatch) -> None:
    import subprocess

    class Completed:
        returncode = 0
        stdout = "hve-lift.local\t192.168.5.23\n"

    monkeypatch.setattr(subprocess, "run", lambda *a, **k: Completed())
    assert resolve_lift_host("", "hve-lift") == "192.168.5.23"


def test_resolve_rejects_a_non_ipv4_answer(monkeypatch) -> None:
    import subprocess

    class Completed:
        returncode = 0
        stdout = "hve-lift.local\t Cui bono \n"

    monkeypatch.setattr(subprocess, "run", lambda *a, **k: Completed())
    assert resolve_lift_host("", "hve-lift") is None
