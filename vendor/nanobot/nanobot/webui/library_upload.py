"""Single-use upload tickets for library and figure assets."""
import asyncio
import secrets
import tempfile
import time
from collections.abc import Callable, Coroutine
from pathlib import Path
from typing import Any, Generic, TypeVar

from aiohttp import web
from research_ext.figures.models import FigureError

from nanobot.webui.paper_library import MAX_PDF_BYTES, LibraryError, import_file

UploadContext = TypeVar("UploadContext")


class FileUploads(Generic[UploadContext]):
    def __init__(self, max_bytes: int, extensions: tuple[str, ...], label: str):
        self.max_bytes = max_bytes
        self.extensions = extensions
        self.label = label
        self.pending: dict[str, tuple[float, str, int, UploadContext]] = {}

    def issue(self, name: Any, size: Any, context: UploadContext) -> dict[str, str]:
        if not isinstance(name, str) or not name.lower().endswith(self.extensions) or len(name) > 220 or any(
            c in name for c in '/\\:\0<>|"*?'
        ) or Path(name).is_reserved():
            raise LibraryError(400, f"请选择有效的{self.label}文件。")
        if type(size) is not int or not 0 < size <= self.max_bytes:
            raise LibraryError(413, f"{self.label}须大于零且不超过 {self.max_bytes // (1024 * 1024)} MiB。")
        now = time.monotonic()
        self.pending = {k:v for k,v in self.pending.items() if v[0] > now}
        if len(self.pending) >= 64:
            raise LibraryError(429, "上传请求过多，请稍后重试。")
        ticket = secrets.token_urlsafe(32)
        self.pending[ticket] = (now + 120, name, size, context)
        return {"ticket": ticket}

    async def receive(
        self, request: web.BaseRequest, save: Callable[[Path, str, UploadContext], Coroutine[Any, Any, dict[str, Any]]],
    ) -> web.Response:
        if request.method != "POST":
            return web.json_response({"error":"请使用文件上传"}, status=405)
        auth = request.headers.get("Authorization", "")
        entry = self.pending.pop(auth[7:], None) if auth.startswith("Bearer ") else None
        if not entry or entry[0] <= time.monotonic():
            return web.json_response({"error":"上传凭证无效或已过期"}, status=401)
        _, name, size, context = entry
        if request.content_length != size or request.headers.get("Content-Encoding"):
            return web.json_response({"error":"文件大小与声明不一致"}, status=400)
        try:
            with tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / ("upload" + Path(name).suffix.lower())
                written = 0
                async with asyncio.timeout(300):
                    with path.open("xb") as handle:
                        async for chunk in request.content.iter_chunked(128 * 1024):
                            written += len(chunk)
                            if written > size:
                                raise LibraryError(413, "上传超过声明大小")
                            handle.write(chunk)
                if written != size:
                    raise LibraryError(400, "上传未完成")
                # The writer may still need the temporary file after a disconnected client.
                writer = asyncio.create_task(save(path, name, context))
                try:
                    result = await asyncio.shield(writer)
                except asyncio.CancelledError:
                    await asyncio.gather(writer, return_exceptions=True)
                    raise
                return web.json_response(result)
        except FigureError as exc:
            return web.json_response(exc.payload(), status=exc.status)
        except LibraryError as exc:
            return web.json_response({"error":exc.message}, status=exc.status)
        except (OSError, TimeoutError, ValueError):
            return web.json_response({"error":"上传中断或文件无法读取"}, status=400)


class PdfUploads(FileUploads[UploadContext]):
    def __init__(self, max_bytes: int):
        super().__init__(max_bytes, (".pdf",), "PDF")


class LibraryUploads:
    def __init__(self):
        self.uploads = PdfUploads[None](MAX_PDF_BYTES)

    def issue(self, name: Any, size: Any) -> dict[str, str]:
        return self.uploads.issue(name, size, None)

    async def receive(self, root: Path, request: web.BaseRequest) -> web.Response:
        def save(path: Path, name: str, _context: None) -> dict[str, Any]:
            original = path.with_name(name)
            path.replace(original)
            return import_file(root, str(original), "upload")

        return await self.uploads.receive(request, lambda *args: asyncio.to_thread(save, *args))

