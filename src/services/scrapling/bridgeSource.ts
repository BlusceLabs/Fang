/**
 * Long-lived Python bridge to Scrapling (https://github.com/D4Vinci/Scrapling).
 *
 * Why a persistent process: importing scrapling.fetchers costs ~2.5s, so a
 * one-shot `python -c` per request would dominate fetch latency. The bridge
 * imports once and then answers one JSON object per line on stdin/stdout.
 * Requests are served one at a time; the fetchers are synchronous anyway.
 *
 * Requests:
 *   { "id": number, "action": "ping" }
 *   { "id": number, "action": "fetch", "url": string,
 *     "mode"?: "http" | "stealth",
 *     "headers"?: Record<string, string>, "timeout"?: number,
 *     "retries"?: number, "max_bytes"?: number,
 *     "impersonate"?: string, "stealthy_headers"?: boolean }
 *
 * Responses:
 *   { "id": number, "ok": true, "status": number, "url": string,
 *     "reason": string, "headers": Record<string, string>,
 *     "html": string, "truncated": boolean }
 *   { "id": number, "ok": false, "error": string }
 *
 * Redirects are never followed by the HTTP fetcher: WebFetch's permission
 * model validates each hop in TypeScript (see isPermittedRedirect in
 * WebFetchTool/utils.ts). The stealth (browser) fetcher does follow redirects;
 * callers re-check the returned final URL.
 */
export const SCRAPLING_BRIDGE_SOURCE = String.raw`
import base64
import contextlib
import io
import json
import os
import sys

DEFAULT_MAX_BYTES = 10 * 1024 * 1024

_fetcher = None
_fetcher_error = None


def _respond(payload):
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def _load_fetcher():
    global _fetcher, _fetcher_error
    if _fetcher is not None or _fetcher_error is not None:
        return
    try:
        from scrapling.fetchers import Fetcher
        _fetcher = Fetcher
    except Exception as exc:  # noqa: BLE001 - reported back to the caller
        _fetcher_error = "%s: %s" % (type(exc).__name__, exc)


def _truncate(text, request):
    """Cap the body by encoded bytes (max_bytes is a byte budget)."""
    limit = request.get("max_bytes")
    if limit is None:
        limit = DEFAULT_MAX_BYTES
    if not limit:
        return text, False
    encoded = text.encode("utf-8", "ignore")
    if len(encoded) <= limit:
        return text, False
    return encoded[:limit].decode("utf-8", "ignore"), True


_TEXTUAL_MIME_TYPES = {
    "application/json",
    "application/xml",
    "application/xhtml+xml",
    "application/javascript",
    "application/x-javascript",
    "application/yaml",
    "application/x-yaml",
    "application/toml",
    "application/x-ndjson",
    "application/sql",
}


def _is_textual(content_type):
    mime = (content_type or "").split(";")[0].strip().lower()
    if not mime:
        return True
    if mime.startswith("text/"):
        return True
    if mime.endswith("+json") or mime.endswith("+xml"):
        return True
    return mime in _TEXTUAL_MIME_TYPES


def _body_bytes(page):
    body = getattr(page, "body", None)
    if isinstance(body, bytes):
        return body
    if isinstance(body, bytearray):
        return bytes(body)
    try:
        content = page.html_content or ""
    except Exception:  # noqa: BLE001 - fall back to the raw body
        content = str(body or "")
    if isinstance(content, bytes):
        return content
    return str(content).encode("utf-8", "ignore")


def _page_result(page, url, request):
    headers = {}
    for key, value in (page.headers or {}).items():
        headers[str(key).lower()] = str(value)

    limit = request.get("max_bytes")
    if limit is None:
        limit = DEFAULT_MAX_BYTES

    base = {
        "ok": True,
        "status": int(page.status or 0),
        "url": str(page.url or url),
        "reason": str(getattr(page, "reason", "") or ""),
        "headers": headers,
    }

    # Binary payloads (PDF, Office, images) must survive the JSON round trip
    # byte-for-byte; text goes through as-is for HTML parsing.
    if _is_textual(headers.get("content-type", "")):
        try:
            html = page.html_content or ""
        except Exception:  # noqa: BLE001 - fall back to the raw body
            html = str(getattr(page, "body", "") or "")
        html, truncated = _truncate(html, request)
        base.update({"html": html, "truncated": truncated})
        return base

    body = _body_bytes(page)
    truncated = bool(limit) and len(body) > limit
    if limit:
        body = body[:limit]
    base.update({
        "html": "",
        "body_base64": base64.b64encode(body).decode("ascii"),
        "truncated": truncated,
    })
    return base


def _http_fetch(url, request):
    _load_fetcher()
    if _fetcher is None:
        return {"ok": False, "error": "scrapling fetchers unavailable: %s" % _fetcher_error}

    kwargs = {"follow_redirects": bool(request.get("follow_redirects"))}
    if request.get("timeout") is not None:
        kwargs["timeout"] = request["timeout"]
    if request.get("headers"):
        kwargs["headers"] = request["headers"]
    if request.get("impersonate"):
        kwargs["impersonate"] = request["impersonate"]
    if request.get("stealthy_headers"):
        kwargs["stealthy_headers"] = True
    if request.get("retries") is not None:
        kwargs["retries"] = request["retries"]

    page = _fetcher.get(url, **kwargs)
    return _page_result(page, url, request)


def _stealth_fetch(url, request):
    from scrapling.fetchers import StealthyFetcher

    kwargs = {"headless": True}
    if request.get("timeout") is not None:
        # Browser fetchers take milliseconds (Playwright), unlike the HTTP
        # fetcher which takes seconds.
        kwargs["timeout"] = int(request["timeout"]) * 1000
    if request.get("retries") is not None:
        kwargs["retries"] = request["retries"]

    page = StealthyFetcher.fetch(url, **kwargs)
    return _page_result(page, url, request)


def _handle_fetch(request):
    url = request.get("url")
    if not url:
        return {"ok": False, "error": "url is required"}
    if not (url.startswith("http://") or url.startswith("https://")):
        return {"ok": False, "error": "only http(s) URLs are supported"}

    mode = request.get("mode") or "http"
    try:
        if mode == "stealth":
            return _stealth_fetch(url, request)
        if mode == "http":
            return _http_fetch(url, request)
        return {"ok": False, "error": "unknown fetch mode: %s" % mode}
    except Exception as exc:  # noqa: BLE001 - reported back to the caller
        return {"ok": False, "error": "%s: %s" % (type(exc).__name__, exc)}


def _convert_document(request):
    try:
        from markitdown import MarkItDown
    except Exception as exc:  # noqa: BLE001 - reported back to the caller
        return {"ok": False, "error": "markitdown unavailable: %s: %s" % (type(exc).__name__, exc)}

    encoded = request.get("data_base64")
    if not encoded:
        return {"ok": False, "error": "data_base64 is required"}
    try:
        raw = base64.b64decode(encoded)
    except Exception as exc:  # noqa: BLE001 - invalid payload
        return {"ok": False, "error": "invalid data_base64: %s" % exc}

    filename = request.get("filename") or ""
    extension = os.path.splitext(filename)[1].lower() if filename else ""
    kwargs = {"file_extension": extension} if extension else {}

    try:
        result = MarkItDown().convert_stream(io.BytesIO(raw), **kwargs)
    except Exception as exc:  # noqa: BLE001 - reported back to the caller
        return {"ok": False, "error": "%s: %s" % (type(exc).__name__, exc)}

    return {
        "ok": True,
        "markdown": getattr(result, "text_content", "") or "",
        "title": getattr(result, "title", None),
    }


def _search(request):
    try:
        from ddgs import DDGS
    except Exception as exc:  # noqa: BLE001 - reported back to the caller
        return {"ok": False, "error": "ddgs unavailable: %s: %s" % (type(exc).__name__, exc)}

    query = request.get("query")
    if not query:
        return {"ok": False, "error": "query is required"}

    kwargs = {}
    if request.get("max_results") is not None:
        kwargs["max_results"] = int(request["max_results"])
    if request.get("region"):
        kwargs["region"] = request["region"]
    if request.get("safesearch"):
        kwargs["safesearch"] = request["safesearch"]
    if request.get("timelimit"):
        kwargs["timelimit"] = request["timelimit"]

    try:
        rows = DDGS().text(query, **kwargs)
    except Exception as exc:  # noqa: BLE001 - reported back to the caller
        return {"ok": False, "error": "%s: %s" % (type(exc).__name__, exc)}

    results = []
    for row in rows or []:
        url = row.get("href") or row.get("url")
        if not url:
            continue
        results.append({
            "title": row.get("title") or "",
            "url": url,
            "snippet": row.get("body") or "",
        })
    return {"ok": True, "results": results}


def _handle(request):
    action = request.get("action", "fetch")
    if action == "ping":
        _load_fetcher()
        if _fetcher is None:
            return {"ok": False, "error": "scrapling fetchers unavailable: %s" % _fetcher_error}
        return {"ok": True}
    if action == "fetch":
        return _handle_fetch(request)
    if action == "convert":
        return _convert_document(request)
    if action == "search":
        return _search(request)
    return {"ok": False, "error": "unknown action: %s" % action}


def _process(request):
    request_id = request.get("id")
    try:
        # Anything the libraries print must not corrupt the JSON protocol.
        with contextlib.redirect_stdout(sys.stderr):
            payload = _handle(request)
    except BaseException as exc:  # noqa: BLE001 - a library calling sys.exit() must not kill the bridge
        payload = {"ok": False, "error": "%s: %s" % (type(exc).__name__, exc)}
    payload["id"] = request_id
    _respond(payload)


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except Exception as exc:  # noqa: BLE001 - malformed input
            _respond({"id": None, "ok": False, "error": "invalid request: %s" % exc})
            continue
        _process(request)


main()
`
