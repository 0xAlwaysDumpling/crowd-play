#!/usr/bin/env python3
"""Run SideTap's viewer against an externally managed, loopback WDA runner.

Use .spike/sidetap-venv/bin/python spikes/run_sidetap.py. The upstream clone
and its MIT license stay in .spike/sidetap. No Windows lifecycle jobs run.
"""

import json
import os
from pathlib import Path
import sys
import urllib.request
from control_owner import ControlOwner, ControlBusy

ROOT = Path(__file__).resolve().parents[1]
UPSTREAM = ROOT / ".spike/sidetap"
os.environ.update(
    DO_NOT_TRACK="1",
    SIDETAP_STATE_DIR=str(ROOT / ".spike/sidetap-state"),
    WDA_PORT="8100", MJPEG_PORT="9100", VIEWER_PORT="8770",
    MJPEG_FPS="30", MJPEG_QUALITY="70", MJPEG_SCALE="50",
    VIEWER_PHONE_POLL_SECONDS="0",
)
sys.path.insert(0, str(UPSTREAM / "src"))

from phone_harness import config, viewer  # noqa: E402

CONTROL = ControlOwner(config.STATE_DIR)

OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
GET_PATHS = {
    "/api/status", "/api/screenshot", "/api/phone", "/api/config",
    "/api/actions", "/api/activity", "/api/stop", "/api/send_approval",
    "/api/pending_send",
}
POST_PATHS = {
    "/api/tap", "/api/swipe", "/api/type", "/api/key",
    "/api/long_press", "/api/stop",
}
HIDDEN = [
    "btn-unlock", "btn-lock", "btn-up", "btn-fix", "btn-setup",
    "btn-lock-ports", "btn-clip-to-phone", "btn-clip-from-phone",
    "btn-img-from-phone", "col-actions", "gate", "sent", "btn-photos",
    "photos-note", "col-console",
]


class Handler(viewer.Handler):
    def deny(self, code=404, message="Not enabled in the external-WDA spike"):
        self.close_connection = True
        self._json({"error": message}, code)

    def _json(self, payload, code=200):
        if self.path.split("?")[0] == "/api/status" and isinstance(payload, dict):
            try:
                payload.update(CONTROL.status())
            except ControlBusy:
                payload["agent_controls"] = True
        return super()._json(payload, code)

    def do_GET(self):
        if not self._allowed():
            return self.deny(403, "forbidden")
        path = self.path.split("?")[0]
        if path == "/":
            html = viewer._HTML.read_text()
            html = html.replace(
                "screen.src = 'http://' + location.hostname + ':' + port + '/';",
                "screen.src = '/stream';",
            )
            html = html.replace("Your iPhone, driven from Windows over USB.", "Local iPhone control through WDA.")
            html = html.replace("inputEnabled = !!s.input;", "inputEnabled = !!s.input && !s.agent_controls;")
            html = html.replace('<div id="phone-pane">', '<div id="phone-pane"><div id="control-owner" role="status" style="padding:8px;text-align:center;background:#233047;flex-shrink:0;width:100%;border-radius:8px">Checking control ownership…</div><button id="take-control" style="display:none">Take control</button>')
            html = html.replace("points = s.window;", """points = s.window;
    document.getElementById('control-owner').textContent = s.agent_controls
      ? 'Agent controlling — human input locked; video stays live'
      : 'Human control available';
    document.getElementById('take-control').style.display = s.agent_controls ? '' : 'none';
    document.getElementById('btn-home').disabled = !!s.agent_controls;
    document.getElementById('btn-paste-send').disabled = !!s.agent_controls;
    document.getElementById('paste-text').disabled = !!s.agent_controls;
""")
            html = html.replace("</body>", """<script>
 document.getElementById('take-control').onclick = async () => {
   const r = await fetch('/api/control/takeover', {method:'POST',
     headers:{'Content-Type':'application/json'}, body:'{}'});
   const j = await r.json();
   if (!r.ok) document.getElementById('control-owner').textContent = j.error;
   else location.reload();
 };
</script></body>""")
            html = html.replace(": inputEnabled\n        ? 'Click to tap", ": s.agent_controls ? 'Agent controlling. Take control to interact.' : inputEnabled\n        ? 'Click to tap")
            css = ",".join("#" + item for item in HIDDEN) + "{display:none!important}"
            html = html.replace("</head>", "<style>" + css + "</style></head>")
            return self._send(200, html.encode(), "text/html; charset=utf-8")
        if path == "/stream":
            self.close_connection = True
            try:
                with OPENER.open(config.WDA_URL.replace(":8100", ":9100"), timeout=5) as stream:
                    self.send_response(200)
                    self.send_header("Content-Type", stream.headers["Content-Type"])
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Connection", "close")
                    self.end_headers()
                    while chunk := stream.read1(65536):
                        self.wfile.write(chunk)
                        self.wfile.flush()
            except (OSError, TimeoutError):
                pass
            return
        if path == "/api/doctor":
            try:
                ready = self.client.is_up()
            except Exception:
                ready = False
            return self._json([{
                "name": "Externally managed WDA",
                "ok": ready,
                "detail": "Xcode runner and USB forwards managed by the spike",
            }])
        if path in {"/api/apps", "/api/running"}:
            return self._json([])
        if path in GET_PATHS:
            return super().do_GET()
        return self.deny()

    def do_POST(self):
        path = self.path.split("?")[0]
        if path == "/api/stop":
            return self._post_authorized()
        if not self._allowed():
            return self.deny(403, "forbidden")
        try:
            if path == "/api/control/takeover":
                if self.headers.get("Transfer-Encoding") or self.headers.get("Content-Type") != "application/json" or self.headers.get("Content-Length") != "2":
                    return self.deny(400, "Expected empty JSON object")
                if self.rfile.read(2) != b"{}":
                    return self.deny(400, "Expected empty JSON object")
                return self._json(CONTROL.takeover())
            with CONTROL.command():
                return self._post_authorized()
        except ControlBusy as exc:
            return self.deny(409, str(exc))

    def _post_authorized(self):
        if not self._allowed():
            return self.deny(403, "forbidden")
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return self.deny(400, "invalid content length")
        if not 0 <= length <= 16384 or self.headers.get("Transfer-Encoding"):
            return self.deny(413, "invalid request size")
        if not self.headers.get("Content-Type", "").startswith("application/json"):
            return self.deny(403, "JSON required")
        path = self.path.split("?")[0]
        if path in {"/api/home", "/api/enter"}:
            try:
                json.loads(self.rfile.read(length) or b"{}")
                with viewer._human_gesture(self.client):
                    if path == "/api/home":
                        self.client.home()
                    else:
                        self.client.type_text("\n")
                return self._json({"ok": True})
            except Exception:
                return self._json({"error": "Command failed; inspect phone before retrying"}, 502)
        if path in POST_PATHS:
            return super().do_POST()
        return self.deny()


if __name__ == "__main__":
    config.STATE_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(config.STATE_DIR, 0o700)
    Handler.client._http.trust_env = False
    if not Handler.client.is_up():
        raise SystemExit("WDA is unavailable on 127.0.0.1:8100; start the runner first")
    Handler.client.ensure_session()
    # Do not start upstream serve(): it owns go-ios healing and syslog jobs.
    server = viewer._Server(("127.0.0.1", config.VIEWER_PORT), Handler)
    print("SideTap spike: http://127.0.0.1:8770", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
