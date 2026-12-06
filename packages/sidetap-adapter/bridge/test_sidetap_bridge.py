"""Bridge tests with the real spike control_owner and a fake WDA client.

Run: .spike/sidetap-venv/bin/python -m unittest discover -s packages/sidetap-adapter/bridge
No phone, WDA, or network is used.
"""
import io
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(ROOT / "spikes"))

from control_owner import ControlBusy, ControlOwner  # noqa: E402
import sidetap_bridge as sb  # noqa: E402


class WDAError(RuntimeError):
    pass


class WDATimeout(WDAError):
    pass


TREE = {
    "type": "XCUIElementTypeApplication", "label": "Settings", "rect": {"x": 0, "y": 0, "width": 440, "height": 956},
    "children": [
        {"type": "XCUIElementTypeStatusBar", "label": "9:41", "children": []},
        {"type": "XCUIElementTypeCell", "label": "Battery", "rect": {"x": 0, "y": 300, "width": 440, "height": 50}},
    ],
}


class FakeClient:
    def __init__(self):
        self.calls = []
        self.fail_with = None
        self.gate = None  # threading.Event to hold a command in flight
        self.started = threading.Event()
        self.tree = TREE

    def _act(self, name, *args):
        self.started.set()
        if self.gate is not None:
            self.gate.wait(5)
        if self.fail_with is not None:
            raise self.fail_with
        self.calls.append((name, *args))

    def is_up(self):
        return True

    def is_locked(self):
        return False

    screenshots = 0

    def screenshot(self):
        self.screenshots += 1
        return b"png-bytes"

    def source(self):
        return self.tree

    def tap(self, x, y):
        self._act("tap", x, y)

    def swipe(self, x1, y1, x2, y2, seconds):
        self._act("swipe", x1, y1, x2, y2, seconds)

    def type_text(self, text):
        self._act("text", text)

    session_id = "s1"
    idle_fails = False

    def set_wait_for_idle(self, seconds):
        if self.idle_fails:
            raise WDAError("settings refused")
        self.calls.append(("idle", seconds))


ROOM = {"kind": "room", "id": "r1"}
AGENT = {"kind": "agent", "id": "a1"}


class BridgeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        self.client = FakeClient()
        self.control = ControlOwner(self.dir)
        self.bridge = sb.Bridge(
            client=self.client, control=self.control, control_busy=ControlBusy,
            wda_error=WDAError, wda_timeout=WDATimeout,
            stop_file=lambda: self.dir / "STOP", mjpeg_url="http://127.0.0.1:9100/", now_ms=lambda: 42,
        )

    def call(self, op, **args):
        return self.bridge.handle({"id": 1, "op": op, "args": args})

    def err(self, response):
        self.assertFalse(response["ok"], response)
        return response["error"]["code"]

    def test_gestures_skip_the_idle_wait_and_reads_restore_it(self):
        self.bridge.settle_wait = 2.0
        self.call("acquireOwnership", owner=ROOM)
        tap = {"as": ROOM, "point": {"x": 1, "y": 2}}
        self.call("tap", **tap)
        self.call("tap", **tap)
        self.call("observe", **{"as": ROOM})
        self.call("observe", **{"as": ROOM})
        self.call("tap", **tap)
        self.assertEqual(
            self.client.calls,
            [("idle", 0), ("tap", 1.0, 2.0), ("tap", 1.0, 2.0), ("idle", 2.0), ("idle", 0), ("tap", 1.0, 2.0)],
        )
        # A new WDA session starts on its own defaults: set it again.
        self.client.calls.clear()
        self.client.session_id = "s2"
        self.call("tap", **tap)
        self.assertEqual(self.client.calls, [("idle", 0), ("tap", 1.0, 2.0)])

    def test_a_refused_idle_setting_never_blocks_the_gesture(self):
        self.bridge.settle_wait = 2.0
        self.client.idle_fails = True
        self.call("acquireOwnership", owner=ROOM)
        r = self.call("tap", **{"as": ROOM, "point": {"x": 1, "y": 2}})
        self.assertEqual(r["value"]["confirmation"], "confirmed")
        self.assertEqual(self.client.calls, [("tap", 1.0, 2.0)])

    def test_unknown_op_is_unsupported(self):
        self.assertEqual(self.err(self.call("installApp")), "unsupported-operation")
        self.assertEqual(self.client.calls, [])

    def test_ownership_lifecycle(self):
        self.assertEqual(self.call("getOwnership")["value"], {"owner": None, "commandInFlight": False})
        self.assertEqual(self.call("acquireOwnership", owner=ROOM)["value"]["owner"], ROOM)
        self.assertEqual(self.err(self.call("acquireOwnership", owner=AGENT)), "not-owner")
        self.assertEqual(self.err(self.call("releaseOwnership", owner=AGENT)), "not-owner")
        self.assertEqual(self.call("releaseOwnership", owner=ROOM)["value"]["owner"], None)

    def test_commands_require_owner(self):
        self.assertEqual(self.err(self.call("tap", **{"as": ROOM, "point": {"x": 1, "y": 2}})), "not-owner")
        self.call("acquireOwnership", owner=ROOM)
        r = self.call("tap", **{"as": ROOM, "point": {"x": 1, "y": 2}})
        self.assertEqual(r["value"], {"accepted": True, "confirmation": "confirmed"})
        self.assertEqual(self.client.calls, [("tap", 1.0, 2.0)])

    def test_stop_blocks_commands_not_observation(self):
        self.call("acquireOwnership", owner=ROOM)
        self.assertTrue(self.call("setStopState", engaged=True)["value"])
        self.assertEqual(self.err(self.call("text", **{"as": ROOM, "value": "hi"})), "stop-engaged")
        self.assertTrue(self.call("observe", **{"as": ROOM})["ok"])
        self.assertFalse(self.call("setStopState", engaged=False)["value"])
        self.assertEqual(self.client.calls, [])

    def test_observe_fingerprint_ignores_status_bar(self):
        self.call("acquireOwnership", owner=ROOM)
        first = self.call("observe", **{"as": ROOM})["value"]
        self.assertEqual(first["timestamp"], 42)
        self.assertEqual(first["screenSize"], {"width": 440, "height": 956})
        self.assertIn("Cell:Battery", first["uiSummary"])
        self.assertNotIn("9:41", first["uiSummary"])
        self.client.tree = json.loads(json.dumps(TREE).replace("9:41", "9:42"))
        self.assertEqual(self.call("observe", **{"as": ROOM})["value"]["fingerprint"], first["fingerprint"])
        self.client.tree = json.loads(json.dumps(TREE).replace("Battery", "General"))
        self.assertNotEqual(self.call("observe", **{"as": ROOM})["value"]["fingerprint"], first["fingerprint"])

    def test_observe_without_screenshot_reads_only_the_tree(self):
        self.call("acquireOwnership", owner=ROOM)
        shots = self.client.screenshots
        value = self.call("observe", **{"as": ROOM, "screenshot": False})["value"]
        self.assertNotIn("screenshot", value)
        self.assertIn("fingerprint", value)
        self.assertEqual(self.client.screenshots, shots)
        self.assertIn("screenshot", self.call("observe", **{"as": ROOM})["value"])
        self.assertEqual(self.client.screenshots, shots + 1)

    def test_keyboard_visible(self):
        app = {"type": "XCUIElementTypeApplication", "children": [{"type": "XCUIElementTypeTextField", "label": "Message"}]}
        self.assertFalse(sb.keyboard_visible(app))
        app["children"].append({"type": "XCUIElementTypeKeyboard", "children": [{"type": "XCUIElementTypeKey", "label": "q"}]})
        self.assertTrue(sb.keyboard_visible(app))
        # A keyboard WDA marks as not visible does not count.
        app["children"][1]["isVisible"] = "0"
        self.assertFalse(sb.keyboard_visible(app))

    def test_fingerprint_ignores_control_center_battery_readout(self):
        def cc(width, percent):
            return {"type": "XCUIElementTypeApplication", "rect": {"x": 0, "y": 0, "width": 440, "height": 956}, "children": [
                {"type": "XCUIElementTypeImage", "name": "Battery", "label": "Battery charging", "rect": {"x": 295, "y": 88, "width": width, "height": 16}},
                {"type": "XCUIElementTypeStaticText", "name": percent, "label": percent, "value": percent, "rect": {"x": 315, "y": 85, "width": 39, "height": 21}},
                {"type": "XCUIElementTypeButton", "label": "Flashlight", "rect": {"x": 40, "y": 600, "width": 70, "height": 70}},
            ]}
        a = sb.fingerprint_tree(cc(17, "99%"))
        self.assertEqual(sb.fingerprint_tree(cc(16, "100%")), a)
        changed = cc(17, "99%")
        changed["children"][2]["label"] = "Camera"
        self.assertNotEqual(sb.fingerprint_tree(changed), a)
        # A Settings row named "Battery" is a real target and stays in.
        row = {"type": "XCUIElementTypeApplication", "children": [{"type": "XCUIElementTypeCell", "label": "Battery", "rect": {"x": 0, "y": 300, "width": 440, "height": 50}}]}
        self.assertIn("Cell:Battery", sb.summarize_tree(row))
        self.assertNotEqual(sb.fingerprint_tree(row), sb.fingerprint_tree({"type": "XCUIElementTypeApplication", "children": []}))

    def test_hidden_elements_do_not_count(self):
        def screen(cc_visible):
            return {"type": "XCUIElementTypeApplication", "isVisible": "1", "children": [
                {"type": "XCUIElementTypeIcon", "label": "Mail", "isVisible": "0" if cc_visible else "1", "rect": {"x": 20, "y": 100, "width": 60, "height": 60}},
                {"type": "XCUIElementTypeButton", "label": "Flashlight", "isVisible": "1" if cc_visible else "0", "rect": {"x": 40, "y": 600, "width": 70, "height": 70}},
            ]}
        home, cc = screen(False), screen(True)
        # Wrapped in a hidden window, as iOS 27 does: the visible children still count.
        wrap = lambda t: {"type": "XCUIElementTypeApplication", "isVisible": "1", "children": [{"type": "XCUIElementTypeWindow", "isVisible": "0", "children": t["children"]}]}
        self.assertNotEqual(sb.fingerprint_tree(wrap(home)), sb.fingerprint_tree(wrap(cc)))
        self.assertIn("Icon:Mail", sb.summarize_tree(wrap(home)))
        self.assertNotEqual(sb.fingerprint_tree(home), sb.fingerprint_tree(cc))
        self.assertIn("Icon:Mail", sb.summarize_tree(home))
        self.assertNotIn("Flashlight", sb.summarize_tree(home))
        self.assertIn("Button:Flashlight", sb.summarize_tree(cc))

    def test_outcome_mapping(self):
        self.call("acquireOwnership", owner=ROOM)
        tap = {"as": ROOM, "point": {"x": 1, "y": 1}}
        self.client.fail_with = WDATimeout("slow")
        self.assertEqual(self.call("tap", **tap)["value"]["confirmation"], "unconfirmed")
        self.client.fail_with = WDAError("POST /actions: invalid element: gone")
        self.assertEqual(self.call("tap", **tap)["value"]["confirmation"], "definitively-failed")
        self.client.fail_with = WDAError("Cannot reach WebDriverAgent at http://127.0.0.1:8100")
        v = self.call("tap", **tap)["value"]
        self.assertEqual((v["confirmation"], v["errorCode"]), ("unconfirmed", "device-unreachable"))

    def test_revoke_refused_while_command_in_flight(self):
        self.call("acquireOwnership", owner=ROOM)
        self.client.gate = threading.Event()
        results = {}
        t = threading.Thread(target=lambda: results.update(r=self.call("tap", **{"as": ROOM, "point": {"x": 1, "y": 1}})))
        t.start()
        self.assertTrue(self.client.started.wait(3))
        self.assertTrue(self.call("getOwnership")["value"]["commandInFlight"])
        self.assertEqual(self.err(self.call("revokeOwnership")), "command-in-flight")
        self.client.gate.set()
        t.join(5)
        self.assertEqual(results["r"]["value"]["confirmation"], "confirmed")
        self.assertEqual(self.call("revokeOwnership")["value"], {"owner": None, "commandInFlight": False})
        self.assertEqual(self.err(self.call("tap", **{"as": ROOM, "point": {"x": 1, "y": 1}})), "not-owner")

    def test_corrupt_state_fails_closed(self):
        self.control.state.write_text("broken")
        self.assertEqual(self.err(self.call("getOwnership")), "unknown")
        self.assertEqual(self.err(self.call("tap", **{"as": ROOM, "point": {"x": 1, "y": 1}})), "unknown")
        self.assertEqual(self.client.calls, [])

    def test_spike_mcp_token_reports_as_agent(self):
        self.control.acquire("0123abcd")
        self.assertEqual(self.call("getOwnership")["value"]["owner"], {"kind": "agent", "id": "0123abcd"})

    def test_input_validation(self):
        self.call("acquireOwnership", owner=ROOM)
        self.assertEqual(self.err(self.call("tap", **{"as": ROOM, "point": {"x": -1, "y": 1}})), "unknown")
        self.assertEqual(self.err(self.call("text", **{"as": ROOM, "value": ""})), "unknown")
        self.assertEqual(self.err(self.call("acquireOwnership", owner={"kind": "room", "id": "a:b"})), "unknown")
        self.assertEqual(self.client.calls, [])

    def test_frames_only_loopback(self):
        self.assertEqual(self.call("frames")["value"], {"mjpegUrl": "http://127.0.0.1:9100/"})
        self.bridge.mjpeg_url = "http://192.168.1.5:9100/"
        self.assertEqual(self.err(self.call("frames")), "unknown")

    def test_errors_hide_backend_output(self):
        self.bridge.ops["boom"] = lambda _a: (_ for _ in ()).throw(RuntimeError("secret token xyz"))
        r = self.call("boom")
        self.assertEqual(r["error"], {"code": "unknown", "detail": "bridge operation failed"})

    def test_serve_over_stdio_releases_on_eof(self):
        lines = "\n".join(json.dumps(x) for x in [
            {"id": "a", "op": "acquireOwnership", "args": {"owner": ROOM}},
            "not json",
        ]) + "\n"
        out = io.StringIO()
        sb.serve(self.bridge, io.StringIO(lines), out)
        responses = {r["id"]: r for r in map(json.loads, out.getvalue().splitlines())}
        self.assertTrue(responses["a"]["ok"])
        self.assertEqual(responses[None]["error"]["code"], "unknown")
        self.assertEqual(self.control._read()["owner"], None)


if __name__ == "__main__":
    unittest.main()
