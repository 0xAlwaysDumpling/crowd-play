#!/usr/bin/env python3
"""SideTap bridge: the Python side of the SideTap_Adapter process boundary (task 2.1).

The TypeScript SideTap_Adapter starts this process and talks to it over stdio with
one JSON object per line. There is no network listener, so the bridge itself is not
reachable from the network. It reaches WDA only on loopback (127.0.0.1).

Request:  {"id": <any>, "op": "<operation>", "args": {...}}
Response: {"id": <same>, "ok": true, "value": ...}
          {"id": <same>, "ok": false, "error": {"code": "<closed set>", "detail": "..."}}

It wraps, without modifying:
- spikes/control_owner.py for cross-process ownership (shared with run_sidetap.py
  and run_sidetap_mcp.py through the same state directory);
- the upstream SideTap WDA client in .spike/sidetap/src/phone_harness/wda_client.py
  for screenshots, the UI tree, gestures, batched text, and the STOP file.

Ownership tokens are "<kind>:<id>" strings, e.g. "room:abc". A token written by the
spike MCP launcher (a bare hex id) is reported as an agent owner.

Requests run on worker threads so that Takeover and ownership queries are answered
while a command is in flight, instead of being queued behind it. Device access is
serialized by control_owner's file lock: observe and every command hold it.

Limits inherited from the spike: ownership protects only cooperative clients using
control_owner; direct WDA calls and physical touches bypass it. A timed-out command
may still land on the phone, so it is reported as "unconfirmed" and never retried.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import re
from pathlib import Path
import sys
import threading
from typing import Any, Callable
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parents[3]

ERROR_CODES = {
    "unsupported-operation",
    "not-owner",
    "stop-engaged",
    "observation-unavailable",
    "device-unreachable",
    "command-in-flight",
    "unknown",
}
LOOPBACK_HOSTS = {"127.0.0.1", "::1", "localhost"}
UI_SUMMARY_LIMIT = 4000
# The status bar clock and battery change on their own; excluding them keeps the
# fingerprint stable while the visible app screen is unchanged.
VOLATILE_TYPES = {"XCUIElementTypeStatusBar"}
# Control Center draws its own status readouts outside the status bar: a battery
# icon whose width follows the charge, and "99%" text (seen live on iOS 27.2.1).
# Text readouts: battery percent and clock.
VOLATILE_READOUT = re.compile(r"^\d{1,3}\s?%$|^\d{1,2}:\d{2}(\s?[AP]M)?$", re.IGNORECASE)
# Status icons. Only images, never rows or buttons: a Settings row named "Battery"
# is a real target and must stay in the fingerprint.
VOLATILE_ICON = re.compile(r"battery|charging|signal|wi-?fi|cellular|\bbars?\b", re.IGNORECASE)
ICON_TYPES = {"XCUIElementTypeImage", "XCUIElementTypeIcon"}


def _volatile_node(node: dict) -> bool:
    texts = [v.strip() for v in (node.get("name"), node.get("label"), node.get("value")) if isinstance(v, str)]
    if node.get("type") == "XCUIElementTypeStaticText" and texts and all(VOLATILE_READOUT.match(t) for t in texts if t):
        return True
    return node.get("type") in ICON_TYPES and any(VOLATILE_ICON.search(t) for t in texts)


class BridgeError(Exception):
    def __init__(self, code: str, detail: str):
        assert code in ERROR_CODES, code
        super().__init__(detail)
        self.code = code
        self.detail = detail


# ---- ownership --------------------------------------------------------------

def owner_from_token(token: str | None) -> dict | None:
    if token is None:
        return None
    kind, sep, ident = token.partition(":")
    if sep and kind in {"room", "agent", "host"} and ident:
        return {"kind": kind, "id": ident}
    return {"kind": "agent", "id": token}


def token_from_owner(owner: Any) -> str:
    if (
        not isinstance(owner, dict)
        or owner.get("kind") not in {"room", "agent", "host"}
        or not isinstance(owner.get("id"), str)
        or not owner["id"]
        or ":" in owner["id"]
    ):
        raise BridgeError("unknown", "invalid owner identity")
    return f"{owner['kind']}:{owner['id']}"


def classify_control_busy(exc: Exception) -> BridgeError:
    """Map control_owner.ControlBusy messages onto the closed error set."""
    msg = str(exc)
    if "in flight" in msg:
        return BridgeError("command-in-flight", "a command is in flight; wait for it to finish")
    if "state unavailable" in msg:
        # Corrupt or unreadable ownership state: fail closed.
        return BridgeError("unknown", "ownership state unavailable; input is blocked")
    return BridgeError("not-owner", "this owner does not hold control")


# ---- observation ------------------------------------------------------------

def _hidden(node: dict) -> bool:
    """WDA marks elements that are in the tree but not on screen with isVisible "0".

    iOS 27 keeps Control Center's elements in the tree while it is closed (seen live:
    332 elements on the home screen, 459 with Control Center open, but only 148 vs 62
    visible), so hidden elements must not count, or opening it looks like no change.
    """
    v = node.get("isVisible")
    return v in ("0", 0, False)


def _walk(node: Any, out: list[tuple]) -> None:
    if not isinstance(node, dict):
        return
    if node.get("type") in VOLATILE_TYPES:
        return
    # Hidden containers can hold visible children (iOS 27 marks its top-level
    # windows hidden), so skip only the hidden element itself.
    if _volatile_node(node) or _hidden(node):
        for child in node.get("children") or []:
            _walk(child, out)
        return
    rect = node.get("rect") or {}
    out.append((
        node.get("type"),
        node.get("label"),
        node.get("name"),
        node.get("value"),
        tuple(rect.get(k) for k in ("x", "y", "width", "height")) if isinstance(rect, dict) else None,
    ))
    for child in node.get("children") or []:
        _walk(child, out)


def fingerprint_tree(tree: Any) -> str:
    nodes: list[tuple] = []
    _walk(tree, nodes)
    return hashlib.sha256(json.dumps(nodes, default=str).encode()).hexdigest()


def keyboard_visible(tree: Any) -> bool:
    """True when the on-screen keyboard is showing, so typing has somewhere to go."""
    nodes: list[tuple] = []
    _walk(tree, nodes)
    return any(type_ == "XCUIElementTypeKeyboard" for type_, *_ in nodes)


def screen_size(tree: Any) -> dict | None:
    """Screen size in points from the tree root's rect, if present."""
    rect = tree.get("rect") if isinstance(tree, dict) else None
    if not isinstance(rect, dict):
        return None
    w, h = rect.get("width"), rect.get("height")
    if all(isinstance(v, (int, float)) and not isinstance(v, bool) and 0 < v <= 10_000 for v in (w, h)):
        return {"width": w, "height": h}
    return None


def summarize_tree(tree: Any) -> str:
    nodes: list[tuple] = []
    _walk(tree, nodes)
    parts: list[str] = []
    size = 0
    for type_, label, name, value, _rect in nodes:
        text = label or name or value
        if not text:
            continue
        item = f"{str(type_).removeprefix('XCUIElementType')}:{text}"
        size += len(item) + 1
        if size > UI_SUMMARY_LIMIT:
            parts.append("…")
            break
        parts.append(item)
    return "\n".join(parts)


# ---- bridge -----------------------------------------------------------------

class Bridge:
    """Implements each contract operation. Dependencies are injected for tests."""

    def __init__(
        self,
        client: Any,
        control: Any,
        control_busy: type[Exception],
        wda_error: type[Exception],
        wda_timeout: type[Exception],
        stop_file: Callable[[], Path],
        mjpeg_url: str,
        now_ms: Callable[[], int],
        settle_wait: float | None = None,
    ):
        self.client = client
        # WDA's waitForIdleTimeout (SideTap's WDA_IDLE_WAIT, 2 s). None leaves it alone.
        # Gestures run with it at 0 and reads with it restored; see _settle().
        self.settle_wait = settle_wait
        self._settle_state: tuple[Any, bool] | None = None
        self.control = control
        self.ControlBusy = control_busy
        self.WDAError = wda_error
        self.WDATimeout = wda_timeout
        self.stop_file = stop_file
        self.mjpeg_url = mjpeg_url
        self.now_ms = now_ms
        self.acquired: set[str] = set()
        self._acquired_lock = threading.Lock()
        self.ops: dict[str, Callable[[dict], Any]] = {
            "health": self.health,
            "observe": self.observe,
            "frames": self.frames,
            "tap": self.tap,
            "swipe": self.swipe,
            "text": self.text,
            "acquireOwnership": self.acquire,
            "releaseOwnership": self.release,
            "getOwnership": self.get_ownership,
            "revokeOwnership": self.revoke,
            "getStopState": self.get_stop,
            "setStopState": self.set_stop,
        }

    def handle(self, request: Any) -> dict:
        req_id = request.get("id") if isinstance(request, dict) else None
        try:
            if not isinstance(request, dict) or not isinstance(request.get("op"), str):
                raise BridgeError("unknown", "malformed request")
            op = self.ops.get(request["op"])
            if op is None:
                raise BridgeError("unsupported-operation", f"{request['op']} is not supported by the SideTap bridge")
            args = request.get("args") or {}
            if not isinstance(args, dict):
                raise BridgeError("unknown", "args must be an object")
            return {"id": req_id, "ok": True, "value": op(args)}
        except BridgeError as exc:
            return {"id": req_id, "ok": False, "error": {"code": exc.code, "detail": exc.detail}}
        except Exception:  # never leak raw backend output or tracebacks
            return {"id": req_id, "ok": False, "error": {"code": "unknown", "detail": "bridge operation failed"}}

    # -- helpers --

    def _stop_engaged(self) -> bool:
        return self.stop_file().exists()

    def _read_owner_token(self) -> str | None:
        try:
            return self.control._read().get("owner")
        except self.ControlBusy as exc:
            raise classify_control_busy(exc) from None

    def _in_flight(self) -> bool:
        try:
            with self.control._exclusive():
                return False
        except self.ControlBusy:
            return True

    def _ownership(self) -> dict:
        return {"owner": owner_from_token(self._read_owner_token()), "commandInFlight": self._in_flight()}

    def _perception_error(self, exc: Exception) -> BridgeError:
        if isinstance(exc, self.WDAError) and "Cannot reach" in str(exc):
            return BridgeError("device-unreachable", "WebDriverAgent is not reachable on loopback")
        return BridgeError("observation-unavailable", "the phone could not be observed")

    def _settle(self, wait: bool) -> None:
        """Whether WDA waits for the app to go idle around the next call.

        The wait buys a settled UI tree, and only a read uses one. Before a gesture it
        is pure delay: the room judges the result from the live video, and a later tree
        read (the AI's look) turns the wait back on first. SideTap's viewer does the
        same for human gestures (a swipe ~0.7 s with the wait, ~0.35 s without).
        The setting rides the WDA session, so it is changed only when it differs from
        what was last set on this session, and a failure never blocks the call.
        Call with the control lock held.
        """
        if self.settle_wait is None:
            return
        session = getattr(self.client, "session_id", None)
        if self._settle_state == (session, wait):
            return
        try:
            self.client.set_wait_for_idle(self.settle_wait if wait else 0)
        except Exception:
            self._settle_state = None
            return
        # Setting it may mint a session; key on the one it landed on.
        self._settle_state = (getattr(self.client, "session_id", None), wait)

    def _run_command(self, owner: Any, action: Callable[[], None]) -> dict:
        token = token_from_owner(owner)
        if self._stop_engaged():
            raise BridgeError("stop-engaged", "STOP is engaged")
        try:
            with self.control.command(token):
                if self._stop_engaged():
                    raise BridgeError("stop-engaged", "STOP is engaged")
                self._settle(False)
                try:
                    action()
                except self.WDATimeout:
                    # WDA did not answer; the gesture may still land. Never retry.
                    return {"accepted": True, "confirmation": "unconfirmed", "errorCode": "unknown"}
                except self.WDAError as exc:
                    msg = str(exc)
                    if "STOP is engaged" in msg:
                        # Raised by the client before anything was sent.
                        raise BridgeError("stop-engaged", "STOP is engaged") from None
                    if "Cannot reach" in msg:
                        # The connection failed; we cannot prove nothing was delivered.
                        return {"accepted": False, "confirmation": "unconfirmed", "errorCode": "device-unreachable"}
                    # WDA answered with an error: it reports the command did not run.
                    return {"accepted": False, "confirmation": "definitively-failed", "errorCode": "unknown"}
                return {"accepted": True, "confirmation": "confirmed"}
        except self.ControlBusy as exc:
            raise classify_control_busy(exc) from None

    # -- operations --

    def health(self, _args: dict) -> dict:
        try:
            up = bool(self.client.is_up())
        except Exception:
            up = False
        locked = None
        if up:
            try:
                # Read-only GET /wda/locked. Upstream marks it display-only: it can say
                # "unlocked" with the passcode pad showing. It is used only to PAUSE the
                # room, never to decide an action is safe.
                locked = bool(self.client.is_locked())
            except Exception:
                locked = None
        return {"wdaUp": up, "locked": locked}

    def observe(self, args: dict) -> dict:
        token = token_from_owner(args.get("as"))
        # screenshot: false reads only the UI tree; the caller takes the picture from
        # the live MJPEG stream, which saves a WDA screenshot (~0.3 s) per observation.
        want_screenshot = args.get("screenshot", True) is not False
        try:
            with self.control.command(token):
                self._settle(True)
                try:
                    png = self.client.screenshot() if want_screenshot else None
                    tree = self.client.source()
                except Exception as exc:
                    raise self._perception_error(exc) from None
        except self.ControlBusy as exc:
            raise classify_control_busy(exc) from None
        return {
            **({"screenshot": base64.b64encode(png).decode("ascii")} if png is not None else {}),
            "uiSummary": summarize_tree(tree),
            "fingerprint": fingerprint_tree(tree),
            "keyboardVisible": keyboard_visible(tree),
            "timestamp": self.now_ms(),
            **({"screenSize": size} if (size := screen_size(tree)) else {}),
        }

    def frames(self, _args: dict) -> dict:
        host = urlparse(self.mjpeg_url).hostname
        if host not in LOOPBACK_HOSTS:
            raise BridgeError("unknown", "MJPEG source is not on loopback")
        return {"mjpegUrl": self.mjpeg_url}

    def tap(self, args: dict) -> dict:
        x, y = _point(args.get("point"))
        return self._run_command(args.get("as"), lambda: self.client.tap(x, y))

    def swipe(self, args: dict) -> dict:
        x1, y1 = _point(args.get("from"))
        x2, y2 = _point(args.get("to"))
        duration = args.get("durationMs")
        if not isinstance(duration, (int, float)) or not 0 < duration <= 10_000:
            raise BridgeError("unknown", "durationMs must be between 0 and 10000")
        return self._run_command(args.get("as"), lambda: self.client.swipe(x1, y1, x2, y2, duration / 1000))

    def text(self, args: dict) -> dict:
        value = args.get("value")
        if not isinstance(value, str) or not 0 < len(value) <= 4096:
            raise BridgeError("unknown", "value must be 1 to 4096 characters")
        # One /wda/keys request: the batched path validated in the spike.
        return self._run_command(args.get("as"), lambda: self.client.type_text(value))

    def acquire(self, args: dict) -> dict:
        token = token_from_owner(args.get("owner"))
        try:
            self.control.acquire(token)
        except self.ControlBusy as exc:
            raise classify_control_busy(exc) from None
        with self._acquired_lock:
            self.acquired.add(token)
        return self._ownership()

    def release(self, args: dict) -> dict:
        token = token_from_owner(args.get("owner"))
        if self._read_owner_token() != token:
            raise BridgeError("not-owner", "this owner does not hold control")
        try:
            self.control.release(token)
        except self.ControlBusy as exc:
            raise classify_control_busy(exc) from None
        with self._acquired_lock:
            self.acquired.discard(token)
        return self._ownership()

    def get_ownership(self, _args: dict) -> dict:
        return self._ownership()

    def revoke(self, _args: dict) -> dict:
        try:
            self.control.takeover()
        except self.ControlBusy as exc:
            raise classify_control_busy(exc) from None
        return self._ownership()

    def get_stop(self, _args: dict) -> bool:
        return self._stop_engaged()

    def set_stop(self, args: dict) -> bool:
        engaged = args.get("engaged")
        if not isinstance(engaged, bool):
            raise BridgeError("unknown", "engaged must be a boolean")
        path = self.stop_file()
        if engaged:
            path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            path.touch()
        else:
            path.unlink(missing_ok=True)
        return self._stop_engaged()

    def release_all(self) -> None:
        """Clean shutdown: release ownership this bridge acquired (never other owners')."""
        with self._acquired_lock:
            tokens = list(self.acquired)
        for token in tokens:
            try:
                self.control.release(token)
            except Exception:
                pass  # in flight or corrupt: leave it set; the Host must take over


def _point(value: Any) -> tuple[float, float]:
    if not isinstance(value, dict):
        raise BridgeError("unknown", "point must be an object")
    x, y = value.get("x"), value.get("y")
    if not all(isinstance(v, (int, float)) and not isinstance(v, bool) and 0 <= v <= 10_000 for v in (x, y)):
        raise BridgeError("unknown", "point coordinates must be numbers between 0 and 10000")
    return float(x), float(y)


def serve(bridge: Bridge, stdin, stdout) -> None:
    write_lock = threading.Lock()
    workers: list[threading.Thread] = []

    def respond(line: str) -> None:
        try:
            request = json.loads(line)
        except ValueError:
            request = None
        response = bridge.handle(request)
        data = json.dumps(response, separators=(",", ":"))
        with write_lock:
            stdout.write(data + "\n")
            stdout.flush()

    try:
        for line in stdin:
            line = line.strip()
            if not line:
                continue
            worker = threading.Thread(target=respond, args=(line,), daemon=True)
            worker.start()
            workers.append(worker)
            workers = [w for w in workers if w.is_alive()]
    finally:
        for w in workers:
            w.join(timeout=60)
        bridge.release_all()


def build_default() -> Bridge:
    state_dir = Path(os.environ.get("SIDETAP_STATE_DIR") or ROOT / ".spike/sidetap-state").resolve()
    wda_port = os.environ.get("WDA_PORT", "8100")
    mjpeg_port = os.environ.get("MJPEG_PORT", "9100")
    os.environ.update(
        DO_NOT_TRACK="1",
        SIDETAP_STATE_DIR=str(state_dir),
        WDA_PORT=wda_port,
        MJPEG_PORT=mjpeg_port,
        NO_PROXY="127.0.0.1,localhost",
    )
    sidetap_src = Path(os.environ.get("SIDETAP_SRC") or ROOT / ".spike/sidetap/src")
    sys.path.insert(0, str(sidetap_src))
    sys.path.insert(0, str(ROOT / "spikes"))

    import time

    from control_owner import ControlBusy, ControlOwner
    from phone_harness import config, wda_client

    client = wda_client.WDAClient(config.WDA_URL)
    # Ignore environment proxies so WDA traffic never leaves loopback.
    client._http.trust_env = False
    state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    return Bridge(
        client=client,
        control=ControlOwner(config.STATE_DIR),
        control_busy=ControlBusy,
        wda_error=wda_client.WDAError,
        wda_timeout=wda_client.WDATimeout,
        stop_file=wda_client.stop_file,
        mjpeg_url=f"http://127.0.0.1:{mjpeg_port}/",
        now_ms=lambda: int(time.time() * 1000),
        settle_wait=config.WDA_IDLE_WAIT,
    )


if __name__ == "__main__":
    serve(build_default(), sys.stdin, sys.stdout)
