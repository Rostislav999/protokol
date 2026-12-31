"""Guard the loopback API before reading a request body or taking a data lock."""
from __future__ import annotations

from secrets import compare_digest

from starlette.datastructures import Headers, MutableHeaders
from starlette.responses import PlainTextResponse


class LocalHTTP:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = Headers(scope=scope)
        host = headers.get("host", "").lower()
        address, port = scope["server"]
        suffix = f":{port}" if port and port != 80 else ""
        # Match the actual listener, never a forwarded hostname. ASGI in-process
        # transports also supply their own synthetic server name.
        allowed = {f"{address}{suffix}"}
        if address in ("127.0.0.1", "localhost"):
            allowed.update({"127.0.0.1" + suffix, "localhost" + suffix})
        if (len(headers.getlist("host")) != 1 or host not in allowed
                or headers.getlist("origin") not in ([], ["http://" + host])
                or headers.get("sec-fetch-site", "none") not in ("none", "same-origin")):
            return await PlainTextResponse("Local requests only", 403)(scope, receive, send)

        api = scope["path"].startswith("/api/")
        token = getattr(scope["app"].state, "desktop_token", None)
        if token is not None and api:
            supplied = headers.getlist("x-protokol-session")
            if len(supplied) != 1 or not compare_digest(supplied[0].encode("latin1"), token):
                return await PlainTextResponse("Desktop session required", 403)(scope, receive, send)

        if api:
            # Native clients use a fixed-size request. Enforce an outer limit
            # before multipart decoding. Per-document limits remain stricter.
            size = headers.get("content-length", "0")
            if ("transfer-encoding" in headers or len(headers.getlist("content-length")) > 1
                    or not size.isascii() or not size.isdecimal() or len(size) > 12):
                return await PlainTextResponse("Fixed request length required", 411)(scope, receive, send)
            limit = 8 * 1024 + 2 if scope["path"] == "/api/backups/restore" else 160
            if int(size) > limit * 1024**2:
                return await PlainTextResponse("Request too large", 413)(scope, receive, send)

        async def respond(message):
            if message["type"] == "http.response.start":
                out = MutableHeaders(scope=message)
                out["X-Content-Type-Options"] = "nosniff"
                out["Referrer-Policy"] = "no-referrer"
                out["Content-Security-Policy"] = "frame-ancestors 'self'; base-uri 'none'; connect-src 'self' blob: data:"
                if api:
                    out["Cache-Control"] = "no-store"
            await send(message)

        return await self.app(scope, receive, respond)
