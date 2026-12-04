#!/usr/bin/env python3
"""Read-only loopback WDA health, screenshot and MJPEG timing probe."""

import argparse
import ipaddress
import json
import math
import time
import urllib.error
import urllib.parse
import urllib.request

MAX_BODY = 32 * 1024 * 1024


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def local_url(value):
    parsed = urllib.parse.urlsplit(value)
    try:
        valid = ipaddress.ip_address(parsed.hostname or "").is_loopback
    except ValueError:
        valid = False
    if (not valid or parsed.scheme != "http" or parsed.username
            or parsed.password or parsed.query or parsed.fragment):
        raise argparse.ArgumentTypeError("Use an HTTP URL with a literal loopback address")
    return value.rstrip("/")


def distribution(values):
    ordered = sorted(values)
    def percentile(p):
        return round(ordered[max(0, math.ceil(len(ordered) * p) - 1)], 2) if ordered else None
    return {"count": len(values), "p50_ms": percentile(.5), "p95_ms": percentile(.95)}


def jpeg_frames(buffer):
    """Remove complete JPEGs, retaining only an incomplete next image."""
    count = 0
    while True:
        start = buffer.find(b"\xff\xd8")
        if start < 0:
            return count, buffer[-1:]
        end = buffer.find(b"\xff\xd9", start + 2)
        if end < 0:
            if len(buffer) - start > MAX_BODY:
                raise ValueError("frame_too_large")
            return count, buffer[start:]
        count += 1
        buffer = buffer[end + 2:]


def request_json(opener, url):
    with opener.open(url, timeout=5) as response:
        data = response.read(MAX_BODY + 1)
    if len(data) > MAX_BODY:
        raise ValueError("response_too_large")
    return json.loads(data)


def error_code(exc):
    # Never serialize exception messages, URLs or response bodies.
    return "http_" + str(exc.code) if isinstance(exc, urllib.error.HTTPError) else type(exc).__name__


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--wda", type=local_url, default="http://127.0.0.1:8100")
    parser.add_argument("--mjpeg", type=local_url, default="http://127.0.0.1:9100")
    parser.add_argument("--session-id")
    parser.add_argument("--samples", type=int, default=10)
    parser.add_argument("--duration", type=float, default=10)
    args = parser.parse_args()
    if not 1 <= args.samples <= 100 or not 1 <= args.duration <= 60:
        parser.error("samples must be 1–100 and duration 1–60 seconds")
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    result = {"schema_version": 1, "read_only": True, "errors": []}
    try:
        start = time.monotonic()
        status = request_json(opener, args.wda + "/status")
        result["status"] = {"reachable": True, "duration_ms": round((time.monotonic()-start)*1000, 2),
                            "ready": status.get("value", {}).get("ready")}
    except Exception as exc:
        result["status"] = {"reachable": False}
        result["errors"].append({"stage": "status", "code": error_code(exc)})
    durations = []
    if args.session_id and result["status"]["reachable"]:
        sid = urllib.parse.quote(args.session_id, safe="")
        for _ in range(args.samples):
            try:
                start = time.monotonic()
                response = request_json(opener, args.wda + "/session/" + sid + "/screenshot")
                if not isinstance(response.get("value"), str):
                    raise ValueError("invalid_screenshot_response")
                durations.append((time.monotonic()-start)*1000)
            except Exception as exc:
                result["errors"].append({"stage": "screenshot", "code": error_code(exc)})
                break
    result["screenshots"] = distribution(durations)
    count, gaps, buffer, previous = 0, [], b"", None
    start = time.monotonic()
    first = None
    try:
        with opener.open(args.mjpeg, timeout=2) as stream:
            while time.monotonic() - start < args.duration:
                chunk = stream.read1(65536)
                if not chunk:
                    raise EOFError("stream_ended")
                frames, buffer = jpeg_frames(buffer + chunk)
                if frames:
                    now = time.monotonic()
                    if first is None:
                        first = now
                    if previous is not None:
                        gaps.append((now - previous) * 1000)
                    previous = now
                    count += frames
    except Exception as exc:
        result["errors"].append({"stage": "mjpeg", "code": error_code(exc)})
    elapsed = time.monotonic() - start
    result["mjpeg"] = {"frames": count, "elapsed_s": round(elapsed, 3),
                       "received_fps": round(count / elapsed, 2),
                       "first_frame_ms": round((first-start)*1000, 2) if first else None,
                       "frame_batch_gap": distribution(gaps)}
    print(json.dumps(result, indent=2))
    return 1 if result["errors"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
