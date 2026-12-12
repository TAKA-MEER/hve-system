"""操作用の PC で映像を中継する道具（WP-TOOL-01）。

    .venv/bin/python tools/video_relay.py --camera HOST [--ui-port N] [--video-port N]

カメラモジュール（UnitV2）からは映像を 1 本だけ受け、見ている全員へ配る
（docs/plan/detailed/DetailedDesign.md §4.9・spec Spec-ui.md §1.5「複数の端末で見るとき」）。
画面は `http://PC:8000/` で開く。画面の口は UnitV2 の `:80` への取り次ぎ（HTTP・WS）、
映像の口（8080）は `/stream`（上流 1 本から配る）・`/snapshot`（取り次ぎ）だけで、ほかは 404。
操作と安全の判定は中継で解釈しない（通信の中身をそのまま渡す）。UnitV2 のコードは変えない。
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import logging
import socket
import struct
from typing import Any, Dict, List, Optional

import aiohttp
from aiohttp import web

# 値の置き場（DetailedDesign.md §4.9）。UnitV2 の params には入れない
relay_ui_port = 8000
relay_video_port = 8080
relay_idle_linger_ms = 3000
relay_reconnect_ms = 1000
relay_send_timeout_ms = 5000
relay_first_frame_timeout_ms = 3000

# 上流（UnitV2）の既定
camera_ui_port = 80
camera_video_port = 8080
# 上流が黙ったまま繋がっているだけのときに張り直す（中継の内部の保険）
relay_upstream_read_timeout_ms = 5000
# 端末が抜けたかを確かめる間隔
_disconnect_check_s = 0.2
STREAM_BOUNDARY = "hveframe"

log = logging.getLogger("video_relay")


def _part(jpeg: bytes) -> bytes:
    return (
        b"--" + STREAM_BOUNDARY.encode() + b"\r\nContent-Type: image/jpeg\r\n"
        b"Content-Length: " + str(len(jpeg)).encode() + b"\r\n\r\n" + jpeg + b"\r\n"
    )


def _abort_with_reset(transport) -> None:
    """接続を RST で捨てる（camera/hve_video/server.py と同じ）。"""
    if transport is None:
        return
    sock = transport.get_extra_info("socket")
    if sock is not None:
        try:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
        except OSError:
            pass
    transport.abort()


async def _write_within(coro, timeout: float) -> None:
    task = asyncio.ensure_future(coro)
    try:
        done, _ = await asyncio.wait({task}, timeout=timeout)
    except BaseException:
        task.cancel()
        raise
    if not done:
        task.cancel()
        raise asyncio.TimeoutError()
    task.result()


class Subscriber:
    """接続ごとに最新の 1 枚だけを持つ。作られたあとに上流で受けた枚だけが入る。"""

    def __init__(self) -> None:
        self.jpeg: Optional[bytes] = None
        self.event = asyncio.Event()

    def offer(self, jpeg: bytes) -> None:
        self.jpeg = jpeg
        self.event.set()

    def take(self) -> Optional[bytes]:
        self.event.clear()
        jpeg, self.jpeg = self.jpeg, None
        return jpeg


class VideoHub:
    """上流の `/stream` を 1 本だけ張って、見ている接続へ配る。"""

    def __init__(self, session: aiohttp.ClientSession, url: str, idle_linger_s: float,
                 reconnect_s: float, read_timeout_s: float) -> None:
        self._session = session
        self._url = url
        self._linger = idle_linger_s
        self._reconnect = reconnect_s
        self._read_timeout = read_timeout_s
        self._subscribers: List[Subscriber] = []
        self._task: Optional["asyncio.Task[None]"] = None
        self._idle_handle: Optional[asyncio.TimerHandle] = None

    @property
    def subscriber_count(self) -> int:
        return len(self._subscribers)

    @property
    def upstream_running(self) -> bool:
        return self._task is not None and not self._task.done()

    def subscribe(self) -> Subscriber:
        sub = Subscriber()
        self._subscribers.append(sub)
        if self._idle_handle is not None:
            self._idle_handle.cancel()
            self._idle_handle = None
        if not self.upstream_running:
            self._task = asyncio.ensure_future(self._run())
        return sub

    def unsubscribe(self, sub: Subscriber) -> None:
        if sub in self._subscribers:
            self._subscribers.remove(sub)
        if not self._subscribers and self._idle_handle is None:
            self._idle_handle = asyncio.get_running_loop().call_later(
                self._linger, self._stop_if_idle)

    def _stop_if_idle(self) -> None:
        self._idle_handle = None
        if not self._subscribers and self._task is not None:
            self._task.cancel()
            self._task = None

    async def close(self) -> None:
        if self._idle_handle is not None:
            self._idle_handle.cancel()
            self._idle_handle = None
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            with contextlib.suppress(BaseException):
                await task

    def _publish(self, jpeg: bytes) -> None:
        for sub in list(self._subscribers):
            sub.offer(jpeg)

    async def _run(self) -> None:
        # 見ている接続があるあいだ（最後が抜けたあとの linger の間も）張り続ける。
        # 切れたら見ている接続があれば reconnect 後に張り直す
        while True:
            try:
                await self._read_once()
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - 上流の不調は張り直しで受ける
                log.warning("上流の映像が切れた: %r", exc)
            if not self._subscribers:
                return
            await asyncio.sleep(self._reconnect)
            if not self._subscribers:
                return

    async def _read_once(self) -> None:
        timeout = aiohttp.ClientTimeout(total=None, sock_connect=self._read_timeout,
                                        sock_read=self._read_timeout)
        async with self._session.get(self._url, timeout=timeout) as resp:
            if resp.status != 200:
                raise RuntimeError(f"上流が {resp.status}")
            content = resp.content
            while True:
                line = await content.readline()
                if not line:
                    return
                line = line.strip()
                if not line:
                    continue
                if not line.startswith(b"--"):
                    raise RuntimeError("multipart の区切りが読めない")
                length: Optional[int] = None
                while True:
                    header = await content.readline()
                    if not header:
                        return
                    header = header.strip()
                    if not header:
                        break
                    name, _, value = header.partition(b":")
                    if name.strip().lower() == b"content-length":
                        length = int(value.strip())
                if length is None:
                    raise RuntimeError("Content-Length が無い")
                self._publish(await content.readexactly(length))


async def _stream(request: web.Request) -> web.StreamResponse:
    hub: VideoHub = request.app["hub"]
    send_timeout: float = request.app["send_timeout_s"]
    first_timeout: float = request.app["first_frame_timeout_s"]
    loop = asyncio.get_running_loop()

    def gone() -> bool:
        return request.transport is None or request.transport.is_closing()

    sub = hub.subscribe()
    try:
        # 応答の先頭は、接続ができてから上流で新しい 1 枚を受けたときに初めて返す
        deadline = loop.time() + first_timeout
        while not sub.event.is_set():
            remaining = deadline - loop.time()
            if remaining <= 0.0:
                return web.Response(status=503, text="no upstream frame",
                                    headers={"Cache-Control": "no-store"})
            if gone():
                return web.Response(status=499)
            try:
                await asyncio.wait_for(sub.event.wait(), min(remaining, _disconnect_check_s))
            except asyncio.TimeoutError:
                pass
        response = web.StreamResponse(status=200, headers={
            "Content-Type": f"multipart/x-mixed-replace; boundary={STREAM_BOUNDARY}",
            "Cache-Control": "no-store",
        })
        await response.prepare(request)
        while True:
            try:
                await asyncio.wait_for(sub.event.wait(), _disconnect_check_s)
            except asyncio.TimeoutError:
                if gone():
                    break
                continue
            jpeg = sub.take()
            if jpeg is None:
                continue
            try:
                await _write_within(response.write(_part(jpeg)), send_timeout)
            except asyncio.TimeoutError:
                log.warning("%s 秒以内に送れない接続を捨てる", send_timeout)
                _abort_with_reset(request.transport)
                break
        return response
    except ConnectionResetError:
        return web.Response(status=499)
    finally:
        hub.unsubscribe(sub)


async def _snapshot(request: web.Request) -> web.Response:
    session: aiohttp.ClientSession = request.app["session"]
    try:
        async with session.get(request.app["upstream"] + "/snapshot",
                               timeout=aiohttp.ClientTimeout(total=10)) as resp:
            body = await resp.read()
            headers = {}
            for name in ("Content-Type", "Cache-Control", "X-Frame-Age-Ms"):
                if name in resp.headers:
                    headers[name] = resp.headers[name]
            return web.Response(status=resp.status, body=body, headers=headers)
    except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
        return web.Response(status=502, text=f"upstream error: {exc!r}")


async def _not_found(request: web.Request) -> web.Response:
    return web.Response(status=404, text="not found")


async def _client_session_ctx(app: web.Application):
    app["session"] = aiohttp.ClientSession(auto_decompress=False)
    yield
    await app["session"].close()


def make_video_app(camera: str, *, camera_video_port: int = camera_video_port,
                   idle_linger_ms: float = relay_idle_linger_ms,
                   reconnect_ms: float = relay_reconnect_ms,
                   send_timeout_ms: float = relay_send_timeout_ms,
                   first_frame_timeout_ms: float = relay_first_frame_timeout_ms,
                   upstream_read_timeout_ms: float = relay_upstream_read_timeout_ms,
                   ) -> web.Application:
    """映像の口。`/stream`・`/snapshot` 以外は 404。"""
    app = web.Application()
    upstream = f"http://{camera}:{camera_video_port}"
    app["upstream"] = upstream
    app["send_timeout_s"] = send_timeout_ms / 1000.0
    app["first_frame_timeout_s"] = first_frame_timeout_ms / 1000.0

    async def ctx(app: web.Application):
        session = aiohttp.ClientSession(auto_decompress=False)
        app["session"] = session
        app["hub"] = VideoHub(session, upstream + "/stream", idle_linger_ms / 1000.0,
                              reconnect_ms / 1000.0, upstream_read_timeout_ms / 1000.0)
        yield
        await app["hub"].close()
        await session.close()

    app.cleanup_ctx.append(ctx)
    app.router.add_get("/stream", _stream)
    app.router.add_get("/snapshot", _snapshot)
    app.router.add_route("*", "/{tail:.*}", _not_found)
    return app


_HOP = {"host", "connection", "upgrade", "content-length", "transfer-encoding",
        "keep-alive", "te", "trailer", "proxy-authorization", "proxy-authenticate"}


async def _ui_proxy(request: web.Request) -> web.StreamResponse:
    if request.headers.get("Upgrade", "").lower() == "websocket":
        return await _ws_proxy(request)
    session: aiohttp.ClientSession = request.app["session"]
    url = request.app["upstream"] + request.path_qs
    headers: Dict[str, str] = {}
    if "Content-Type" in request.headers:
        headers["Content-Type"] = request.headers["Content-Type"]
    body = await request.read()
    try:
        async with session.request(request.method, url, data=body or None, headers=headers,
                                   allow_redirects=False,
                                   timeout=aiohttp.ClientTimeout(total=30)) as resp:
            data = await resp.read()
            out: Dict[str, str] = {}
            for name in ("Content-Type", "Cache-Control"):
                if name in resp.headers:
                    out[name] = resp.headers[name]
            return web.Response(status=resp.status, body=data, headers=out)
    except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
        return web.Response(status=502, text=f"upstream error: {exc!r}")


async def _ws_proxy(request: web.Request) -> web.StreamResponse:
    session: aiohttp.ClientSession = request.app["session"]
    url = request.app["upstream"] + request.path_qs
    try:
        upstream = await session.ws_connect(url, heartbeat=None)
    except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
        return web.Response(status=502, text=f"upstream error: {exc!r}")
    down = web.WebSocketResponse()
    await down.prepare(request)

    async def pump(src, dst) -> None:
        async for msg in src:
            if msg.type == aiohttp.WSMsgType.TEXT:
                await dst.send_str(msg.data)
            elif msg.type == aiohttp.WSMsgType.BINARY:
                await dst.send_bytes(msg.data)
            else:
                break

    tasks = [asyncio.ensure_future(pump(down, upstream)),
             asyncio.ensure_future(pump(upstream, down))]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for t in tasks:
            t.cancel()
        for t in tasks:
            with contextlib.suppress(BaseException):
                await t
        await upstream.close()
        await down.close()
    return down


def make_ui_app(camera: str, *, camera_ui_port: int = camera_ui_port) -> web.Application:
    """画面の口。UnitV2 の `:80` へそのまま取り次ぐ。"""
    app = web.Application()
    app["upstream"] = f"http://{camera}:{camera_ui_port}"
    app.cleanup_ctx.append(_client_session_ctx)
    app.router.add_route("*", "/{tail:.*}", _ui_proxy)
    return app


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="UnitV2 の映像を PC で中継する")
    p.add_argument("--camera", required=True, help="UnitV2 の IP か名前")
    p.add_argument("--ui-port", type=int, default=relay_ui_port)
    p.add_argument("--video-port", type=int, default=relay_video_port)
    return p.parse_args(argv)


async def _serve(args: Any) -> None:
    runners = []
    for app, port in ((make_ui_app(args.camera), args.ui_port),
                      (make_video_app(args.camera), args.video_port)):
        runner = web.AppRunner(app)
        await runner.setup()
        await web.TCPSite(runner, "0.0.0.0", port).start()
        runners.append(runner)
    log.info("中継を始めた: 画面 http://<この PC>:%s/ ・映像 :%s（上流 %s）",
             args.ui_port, args.video_port, args.camera)
    try:
        await asyncio.Event().wait()
    finally:
        for r in runners:
            await r.cleanup()


def main(argv: Optional[List[str]] = None) -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    try:
        asyncio.run(_serve(parse_args(argv)))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
