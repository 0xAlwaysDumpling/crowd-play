// Mock bridge for previewing the Host renderer in a browser. ?s=platform|signing|connect|sharing|start|live|live-rules
"use strict";
(() => {
  const q = new URLSearchParams(location.search);
  const scene = q.get("s") || "live";
  if (q.get("theme")) localStorage.setItem("phone-harness-theme", q.get("theme"));
  const now = Date.now();
  const steps = ["Plug in your iPhone with a cable", "Trust this Mac on the phone", "Turn on Developer Mode", "Sign the phone control runner", "Start the control runner"];
  const doneN = { platform: 0, signing: 0, connect: 2 }[scene] ?? 5;
  const phoneReady = doneN === 5;
  const shareReady = !["platform", "signing", "connect", "sharing"].includes(scene);
  const live = scene.startsWith("live");
  const checks = ["Token accepted by ngrok", "Public link reaches this Mac", "Only the room page is reachable", "Phone ports stay private", "Link uses HTTPS"];
  const frame = (() => {
    const c = document.createElement("canvas"); c.width = 390; c.height = 844;
    const g = c.getContext("2d");
    g.fillStyle = "#f2f2f7"; g.fillRect(0, 0, 390, 844);
    g.fillStyle = "#000"; g.font = "bold 34px -apple-system, sans-serif"; g.fillText("Settings", 20, 120);
    const rows = [["#ff9500", "Airplane Mode"], ["#007aff", "Wi‑Fi"], ["#007aff", "Bluetooth"], ["#34c759", "Cellular"], ["#ff3b30", "Notifications"], ["#ff2d55", "Sounds & Haptics"], ["#5856d6", "Focus"], ["#5856d6", "Screen Time"]];
    rows.forEach(([col, t], i) => {
      const y = 170 + i * 52 + (i >= 4 ? 24 : 0);
      g.fillStyle = "#fff"; g.fillRect(16, y, 358, 52);
      g.fillStyle = col; g.fillRect(30, y + 12, 28, 28);
      g.fillStyle = "#000"; g.font = "17px -apple-system, sans-serif"; g.fillText(t, 72, y + 32);
    });
    return c.toDataURL("image/jpeg", 0.8);
  })();
  const AI_ON = new URLSearchParams(location.search).get("ai") === "1";
  const settings = {
    allowedActions: AI_ON ? ["tap", "swipe", "text", "agent-task"] : ["tap", "swipe", "text"], proofVisibility: "blurred", turnDurationMs: 30000, admissionMode: "turn", aiEnabled: AI_ON,
    screenshotPermission: false, chatMute: false, aiApp: "", aiActions: ["tap", "swipe", "text"], selectedSharingProvider: "ngrok", phonePlatform: "ios", iosControl: "sidetap", teamId: doneN || scene !== "signing" ? "ABCDE12345" : "",
    runnerBundleId: "com.johnny.phoneharness.abcde12345", ngrokTokenId: "ngrok", aiProvider: AI_ON ? "chatgpt" : null, aiModel: "", keepHistory: true, keepScreenshots: true, historyDays: 0,
  };
  const state = {
    platform: "ios",
    setup: {
      steps: steps.map((label, i) => ({ id: "s" + i, label, done: i < doneN, current: i === doneN })),
      ready: phoneReady, summary: phoneReady ? "Your phone is ready: iPhone 15, iOS 27.2." : null, failure: null,
      needsSigningInfo: scene === "signing" || scene === "platform", instructions: doneN === 2 ? ["Open Settings › Privacy & Security › Developer Mode.", "Turn it on and restart the phone when asked."] : [],
      autoChecking: false, screenAwake: null,
      signing: { teamId: scene === "signing" ? "" : "ABCDE12345", bundleId: scene === "signing" ? "" : settings.runnerBundleId, suggestedBundleId: "com.johnny.phoneharness.abcde12345", bundleBase: "com.johnny.phoneharness",
        teams: [{ teamId: "ABCDE12345", name: "Johnny Appleseed (Personal Team)", expires: "2027-01-01" }, { teamId: "ZX9Y8W7V6U", name: "Example Inc.", expires: "2027-08-03" }] },
    },
    sharing: {
      offered: [{ id: "ngrok", displayName: "ngrok" }, { id: "tailscale-funnel", displayName: "Tailscale Funnel" }], notValidated: [], selected: new URLSearchParams(location.search).get("p") || "ngrok", state: shareReady ? "ready" : "checking", ready: shareReady,
      checks: scene === "sharing" ? checks.slice(0, 3).map((label) => ({ label, passed: true })).concat([{ label: checks[3], passed: false, detail: "8100 answered from outside" }]) : shareReady ? checks.map((label) => ({ label, passed: true })) : [],
      guidance: [], steps: new URLSearchParams(location.search).get("p") ? [{ id: "install", title: "Install Tailscale", instructions: "Install the Tailscale app for macOS and open it once.", helpUrl: "https://tailscale.com/download/mac" }, { id: "sign-in", title: "Sign in to Tailscale", instructions: "Open Tailscale from the menu bar and sign in." }, { id: "enable-funnel", title: "Allow Funnel for this Mac", instructions: "In the Tailscale admin console, turn on HTTPS certificates and add the Funnel attribute for this Mac in the access controls.", helpUrl: "https://tailscale.com/kb/1223/funnel" }] : [{ id: "a", title: "Install ngrok", instructions: "brew install ngrok" }], autoSetup: null, canAutoSetup: true, checking: false,
      ngrok: { installed: true, tokens: [{ id: "ngrok", label: "Token ••••8f2a", source: "saved" }], activeTokenId: "ngrok" }, toast: null,
    },
    room: {
      active: live, link: live ? "https://a1b2-c3d4.ngrok-free.app/r/k7Qp2xYz9AbCdEfG" : null, viewers: live ? 3 : 0, startedAt: live ? now - 14 * 60000 : null,
      people: live ? [{ id: "m", name: "Maya", turn: true, next: false }, { id: "l", name: "Leo", turn: false, next: true }, { id: "a", name: "Ava", turn: false, next: false }] : [],
      turn: live ? { name: "Maya", remainingMs: 18000, durationMs: 30000 } : null,
      activity: live ? [
        { requestId: "0", actor: "Ava", description: 'Ask AI "turn on dark mode" → Tap at (220, 612)', result: "succeeded", elapsedMs: 4200, at: now - 2000 },
        { requestId: "1", actor: "Maya", description: "Tap at (120, 340)", result: "succeeded", elapsedMs: 800, at: now - 30000 },
        { requestId: "2", actor: "Leo", description: "Swipe from (200, 700) to (200, 300)", result: "succeeded", elapsedMs: 1400, at: now - 55000 },
        { requestId: "3", actor: "Ava", description: 'Type "airplane"', result: "succeeded", elapsedMs: 2100, at: now - 80000 },
      ] : [],
      chat: live ? [
        { id: "c1", at: now - 120000, kind: "message", name: "Leo", viewerId: "l", text: "ok now open wifi and switch it off 😈" },
        { id: "c2", at: now - 100000, kind: "message", name: "Maya", viewerId: "m", text: "on it" },
        { id: "c3", at: now - 90000, kind: "notice", name: "Ava", viewerId: "a", text: "Ava saved a screenshot" },
        { id: "c4", at: now - 60000, kind: "reaction", name: "Ava", viewerId: "a", text: "😂" },
        { id: "c5", at: now - 30000, kind: "message", name: "Host", viewerId: "host", text: "careful 👀" },
        { id: "c6", at: now - 6000, kind: "ai", name: "Ava", viewerId: "a", text: "turn on dark mode" },
      ] : [],
    },
    phoneName: phoneReady ? "iPhone 15" : null,
    controls: { stop: false, takeover: false, crash: false, blocked: null, ownership: "Friends in control" },
    recovery: { guidance: [] }, settings,
    phoneApp: "Hinge",
    ai: { configured: AI_ON, subscriptions: [{ provider: "claude", installed: true, status: "disconnected" }, { provider: "chatgpt", installed: true, status: AI_ON ? "connected" : "disconnected" }, { provider: "grok", installed: false, status: "disconnected" }] },
    adapters: ["iPhone (WebDriverAgent)", "Android (adb)"], limits: ["Exclusive control only protects against apps that use this app's phone connection.", "Friends see the phone's current screen only."],
    notices: [{ level: "info", message: "ngrok token saved.", at: now - 500000 }],
  };
  const listeners = [];
  window.phoneHarness = {
    async invoke(method, ...args) {
      if (method === "state") return JSON.parse(JSON.stringify(state));
      if (method === "latestFrame") return live ? { dataUrl: frame, capturedAt: Date.now() - 800 } : { dataUrl: null, capturedAt: null };
      if (method === "historyUsage") return { count: 42, bytes: 7_400_000 };
      if (method === "proofHistory") return [{ requestId: "x", description: "Tap at (120, 340)", result: "succeeded", timestamp: now - 3000, elapsedMs: 800, beforeImage: frame.split(",")[1], afterImage: frame.split(",")[1] }];
      if (method === "updateSettings") { Object.assign(state.settings, args[0]); return state.settings; }
      if (method === "setPlatform") { state.platform = args[0]; return; }
      if (method === "sendChat") { state.room.chat.push({ id: String(Math.random()), at: Date.now(), kind: "message", name: "Host", viewerId: "host", text: args[0] }); return; }
      console.log("invoke", method, args);
      return undefined;
    },
    onChanged(fn) { listeners.push(fn); return () => {}; },
  };
  window.__mockState = state;
  window.__go = (s) => { location.search = "?s=" + s + "&theme=" + (q.get("theme") || "light"); };
})();
