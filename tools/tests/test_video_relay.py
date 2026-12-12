"""`tools/video_relay.py`（WP-TOOL-01）の試験。偽の UnitV2 を相手にする。"""

from __future__ import annotations

import asyncio
import time
from typing import Awaitable, Callable, List

import aiohttp
import pytest
from aiohttp import web

import video_relay as vr

BOUNDARY = "fakeb"


# --- 偽の UnitV2 -----------------------------------------------------------


class FakeVideo:
    """`:8080` 相当。`/stream` の接続の本数を数え、`push` で全接続へ 1 枚流す。"""

    def __init__(self) -> None:
        self.active = 0
        self.total = 0
        self.queues: List[asyncio.Queue] = []

    def push(self, jpeg: bytes) -> None:
        for q in self.queues:
            q.put_nowait(jpeg)

    def drop_all(self) -> None:
        for q in self.queues:
            q.put_nowait(None)

    async def stream(self, request: web.Request) -> web.StreamResponse:
        self.active += 1
        self.total += 1
        q: asyncio.Queue = asyncio.Queue()
        self.queues.append(q)
        resp = web.StreamResponse(headers={
            "Content-Type": f"multipart/x-mixed-replace; boundary={BOUNDARY}"})
        try:
            await resp.prepare(request)
            while True:
                jpeg = await q.get()
                if jpeg is None:
                    break
                await resp.write(
                    b"--" + BOUNDARY.encode() + b"\r\nContent-Type: image/jpeg\r\n"
                    b"Content-Length: " + str(len(jpeg)).encode() + b"\r\n\r\n" + jpeg + b"\r\n")
        except (ConnectionResetError, asyncio.CancelledError):
            pass
        finally:
            self.active -= 1
            self.queues.remove(q)
        return resp

    async def snapshot(self, request: web.Request) -> web.Response:
        return web.Response(body=b"JPEGDATA", content_type="image/jpeg",
                            headers={"X-Frame-Age-Ms": "42"})

    async def zoom(self, request: web.Request) -> web.Response:
        return web.Response(text="zoom reached")

    def app(self) -> web.Application:
        app = web.Application()
        app.router.add_get("/stream", self.stream)
        app.router.add_get("/snapshot", self.snapshot)
        app.router.add_route("*", "/zoom", self.zoom)
        app.router.add_route("*", "/capture", self.zoom)
        return app


class FakeUi:
    """`:80` 相当。HTTP の GET/POST と WS のエコー。"""

    def __init__(self) -> None:
        self.posts: List[tuple] = []
        self.ws_closed = asyncio.Event()

    async def index(self, request: web.Request) -> web.Response:
        return web.Response(text=f"hello {request.query.get('q', '')}", content_type="text/html",
                            headers={"Cache-Control": "no-store"})

    async def post(self, request: web.Request) -> web.Response:
        body = await request.read()
        self.posts.append((request.method, request.path_qs, request.content_type, body))
        return web.Response(status=201, body=b'{"ok":true}', content_type="application/json")

    async def missing(self, request: web.Request) -> web.Response:
        return web.Response(status=418, text="teapot")

    async def ws(self, request: web.Request) -> web.WebSocketResponse:
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        try:
            async for msg in ws:
                if msg.type == aiohttp.WSMsgType.TEXT:
                    if msg.data == "bye":
                        await ws.close()
                        break
                    await ws.send_str("echo:" + msg.data)
                elif msg.type == aiohttp.WSMsgType.BINARY:
                    await ws.send_bytes(msg.data[::-1])
        finally:
            self.ws_closed.set()
        return ws

    def app(self) -> web.Application:
        app = web.Application()
        app.router.add_get("/", self.index)
        app.router.add_post("/api/x", self.post)
        app.router.add_get("/nothing", self.missing)
        app.router.add_get("/ws/module", self.ws)
        return app


async def until(cond: Callable[[], bool], timeout: float = 5.0) -> None:
    end = time.monotonic() + timeout
    while not cond():
        if time.monotonic() > end:
            raise AssertionError("条件が時間内に成り立たない")
        await asyncio.sleep(0.02)


async def read_part(resp: aiohttp.ClientResponse) -> bytes:
    """multipart の 1 枚（本体）を読む。"""
    content = resp.content
    while True:
        line = (await content.readline()).strip()
        if line.startswith(b"--"):
            break
    length = 0
    while True:
        header = (await content.readline()).strip()
        if not header:
            break
        name, _, value = header.partition(b":")
        if name.lower() == b"content-length":
            length = int(value)
    data = await content.readexactly(length)
    await content.readline()
    return data


class Pusher:
    """試験から枚を流し続ける（連番つき）。"""

    def __init__(self, fake: FakeVideo, size: int = 100, period: float = 0.02) -> None:
        self.fake, self.size, self.period = fake, size, period
        self.n = 0
        self.task = asyncio.ensure_future(self._run())

    async def _run(self) -> None:
        while True:
            self.n += 1
            self.fake.push(str(self.n).encode().ljust(self.size, b"."))
            await asyncio.sleep(self.period)

    def stop(self) -> None:
        self.task.cancel()


def seq(jpeg: bytes) -> int:
    return int(jpeg.rstrip(b"."))


@pytest.fixture
async def env(aiohttp_server, aiohttp_client):
    fake_video, fake_ui = FakeVideo(), FakeUi()
    vsrv = await aiohttp_server(fake_video.app())
    usrv = await aiohttp_server(fake_ui.app())

    async def make(**kw):
        defaults = dict(idle_linger_ms=400, reconnect_ms=100, send_timeout_ms=500,
                        first_frame_timeout_ms=500, upstream_read_timeout_ms=3000)
        defaults.update(kw)
        video = await aiohttp_client(vr.make_video_app(
            "127.0.0.1", camera_video_port=vsrv.port, **defaults))
        ui = await aiohttp_client(vr.make_ui_app("127.0.0.1", camera_ui_port=usrv.port))
        return video, ui

    class Env:
        pass

    e = Env()
    e.fake_video, e.fake_ui, e.make, e.vsrv = fake_video, fake_ui, make, vsrv
    return e


# --- 映像 -------------------------------------------------------------------


async def test_three_viewers_share_one_upstream_and_get_frames(env):
    video, _ = await env.make()
    pusher = Pusher(env.fake_video)
    try:
        resps = [await asyncio.wait_for(video.get("/stream"), 3) for _ in range(3)]
        assert all(r.status == 200 for r in resps)
        assert "multipart/x-mixed-replace" in resps[0].headers["Content-Type"]
        for r in resps:
            a = seq(await asyncio.wait_for(read_part(r), 3))
            b = seq(await asyncio.wait_for(read_part(r), 3))
            assert b > a
        assert env.fake_video.total == 1
        assert env.fake_video.active == 1
    finally:
        pusher.stop()


async def test_slow_viewer_does_not_block_others(env):
    video, _ = await env.make(send_timeout_ms=400)
    hub = video.app["hub"]
    pusher = Pusher(env.fake_video, size=300_000, period=0.03)
    try:
        # 読まない端末（受信バッファを小さくして詰まらせる）
        import socket
        sock = socket.socket()
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4096)
        sock.connect(("127.0.0.1", video.port))
        sock.sendall(b"GET /stream HTTP/1.1\r\nHost: x\r\n\r\n")
        fast = await asyncio.wait_for(video.get("/stream"), 3)
        await until(lambda: hub.subscriber_count == 2)
        seen = []
        end = time.monotonic() + 1.5
        while time.monotonic() < end:
            seen.append(seq(await asyncio.wait_for(read_part(fast), 3)))
        assert len(seen) >= 5 and seen == sorted(seen) and seen[-1] > seen[0]
        # 詰まった端末は send_timeout で捨てられ、速い端末だけが残る
        await until(lambda: hub.subscriber_count == 1)
        sock.close()
    finally:
        pusher.stop()


async def test_no_upstream_frame_gives_503_and_no_stale_frame(env):
    video, _ = await env.make(first_frame_timeout_ms=400)
    # 上流が枚を出さない
    t0 = time.monotonic()
    r = await video.get("/stream")
    assert r.status == 503
    assert time.monotonic() - t0 < 2.0
    r.close()

    # A が見ていて枚が流れた。そのあと止まる。あとから来た B は古い枚をもらえず 503
    pusher = Pusher(env.fake_video)
    a = await video.get("/stream")
    await read_part(a)
    pusher.stop()
    await asyncio.sleep(0.1)
    b = await video.get("/stream")
    assert b.status == 503
    b.close()
    a.close()


async def test_upstream_unreachable_gives_503(aiohttp_client, unused_tcp_port):
    app = vr.make_video_app("127.0.0.1", camera_video_port=unused_tcp_port,
                            reconnect_ms=100, first_frame_timeout_ms=400)
    video = await aiohttp_client(app)
    r = await video.get("/stream")
    assert r.status == 503


async def test_upstream_drop_does_not_resend_old_frame(env):
    video, _ = await env.make()
    pusher = Pusher(env.fake_video)
    a = await video.get("/stream")
    await read_part(a)
    pusher.stop()
    env.fake_video.drop_all()
    await asyncio.sleep(0.1)
    # 取りこぼし分を読み捨てたあと、新しい枚が来ない限り何も来ない
    with pytest.raises(asyncio.TimeoutError):
        for _ in range(20):
            await asyncio.wait_for(read_part(a), 0.6)
    a.close()


async def test_upstream_closes_after_linger_and_not_before_return(env):
    video, _ = await env.make(idle_linger_ms=500)
    pusher = Pusher(env.fake_video)
    try:
        a = await video.get("/stream")
        await read_part(a)
        a.close()
        await until(lambda: video.app["hub"].subscriber_count == 0)
        # linger の前に戻れば張り直さない
        b = await video.get("/stream")
        await read_part(b)
        assert env.fake_video.total == 1
        b.close()
        await until(lambda: video.app["hub"].subscriber_count == 0)
        # 過ぎたら閉じる
        await until(lambda: env.fake_video.active == 0, timeout=3.0)
        assert not video.app["hub"].upstream_running
        # もう一度見れば張り直す
        c = await video.get("/stream")
        await read_part(c)
        assert env.fake_video.total == 2
        c.close()
    finally:
        pusher.stop()


async def test_upstream_reconnects_while_viewed(env):
    video, _ = await env.make()
    pusher = Pusher(env.fake_video)
    try:
        a = await video.get("/stream")
        first = seq(await read_part(a))
        env.fake_video.drop_all()
        await until(lambda: env.fake_video.total == 2)
        last = first
        for _ in range(30):
            last = seq(await asyncio.wait_for(read_part(a), 3))
        assert last > first
        a.close()
    finally:
        pusher.stop()


async def test_snapshot_passthrough_and_other_paths_404(env):
    video, _ = await env.make()
    r = await video.get("/snapshot")
    assert r.status == 200
    assert r.headers["X-Frame-Age-Ms"] == "42"
    assert r.headers["Content-Type"] == "image/jpeg"
    assert await r.read() == b"JPEGDATA"
    for path in ("/zoom", "/capture", "/", "/nothing"):
        assert (await video.get(path)).status == 404
        assert (await video.post(path, json={"level": 2})).status == 404


# --- 画面 -------------------------------------------------------------------


async def test_ui_http_get_and_post_passthrough(env):
    _, ui = await env.make()
    r = await ui.get("/?q=abc")
    assert r.status == 200
    assert await r.text() == "hello abc"
    assert r.headers["Content-Type"].startswith("text/html")
    assert r.headers["Cache-Control"] == "no-store"

    r = await ui.post("/api/x?z=1", data=b'{"a":1}', headers={"Content-Type": "application/json"})
    assert r.status == 201
    assert r.headers["Content-Type"].startswith("application/json")
    assert await r.read() == b'{"ok":true}'
    assert env.fake_ui.posts == [("POST", "/api/x?z=1", "application/json", b'{"a":1}')]

    assert (await ui.get("/nothing")).status == 418


async def test_ui_ws_bidirectional_and_close_propagates(env):
    _, ui = await env.make()
    ws = await ui.ws_connect("/ws/module")
    await ws.send_str("hi")
    assert (await asyncio.wait_for(ws.receive(), 3)).data == "echo:hi"
    await ws.send_bytes(b"abc")
    msg = await asyncio.wait_for(ws.receive(), 3)
    assert msg.type == aiohttp.WSMsgType.BINARY and msg.data == b"cba"
    # クライアントが閉じたら上流も閉じる
    await ws.close()
    await asyncio.wait_for(env.fake_ui.ws_closed.wait(), 3)

    # 上流が閉じたらクライアントも閉じる
    env.fake_ui.ws_closed.clear()
    ws = await ui.ws_connect("/ws/module")
    await ws.send_str("bye")
    msg = await asyncio.wait_for(ws.receive(), 3)
    assert msg.type in (aiohttp.WSMsgType.CLOSE, aiohttp.WSMsgType.CLOSING,
                        aiohttp.WSMsgType.CLOSED)
    await ws.close()


def test_constants_and_parse_args():
    assert (vr.relay_ui_port, vr.relay_video_port) == (8000, 8080)
    assert vr.relay_idle_linger_ms == 3000 and vr.relay_reconnect_ms == 1000
    assert vr.relay_send_timeout_ms == 5000 and vr.relay_first_frame_timeout_ms == 3000
    a = vr.parse_args(["--camera", "10.0.0.1"])
    assert (a.camera, a.ui_port, a.video_port) == ("10.0.0.1", 8000, 8080)
