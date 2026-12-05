// Host UI. All data is rendered with textContent; nothing from the main process is parsed as HTML.
// The window's CSP forbids inline styles, so sizes set at run time go through the CSSOM (el.style.x).
"use strict";
(() => {
  const api = window.phoneHarness;
  const $ = (id) => document.getElementById(id);
  const el = (tag, props = {}, ...children) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null) continue;
      if (k === "class") n.className = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (k === "aria" || k === "data") for (const [a, b] of Object.entries(v)) n.setAttribute(`${k}-${a}`, String(b));
      else n[k] = v;
    }
    for (const c of children) if (c !== null && c !== undefined && c !== false) n.append(c instanceof Node ? c : String(c));
    return n;
  };
  const svgUse = (id, cls) => {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", cls || "i");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(ns, "use");
    use.setAttribute("href", "#" + id);
    svg.append(use);
    return svg;
  };
  const press = (node, on) => node.setAttribute("aria-pressed", String(!!on));
  const check = (node, on) => node.setAttribute("aria-checked", String(!!on));

  let state = null;
  /** When the last state arrived, to count down the turn locally between updates. */
  let stateAt = 0;
  let signingDirty = false;
  let tokenFocused = false;
  let tokenSaving = "";
  let tokenTimer = null;
  let lastToastAt = 0;
  let bannerTimer = null;
  /** A done step the Host reopened from the stepper, or null to show the first unfinished one. */
  let viewStep = null;
  /** Which screen of Step 1 is showing: "platform", "signing" (iPhone only) or "connect". */
  let phoneStage = null;
  let rulesOpen = false;
  let view = "room";

  // ================= helpers =================
  function showBanner(text, ms) {
    const b = $("banner");
    b.textContent = text;
    b.hidden = false;
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => (b.hidden = true), ms);
  }
  const errorText = (e) => (e && e.message ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(e));
  const showError = (e) => showBanner(errorText(e), 8000);

  async function call(method, ...args) {
    try {
      return await api.invoke(method, ...args);
    } catch (e) {
      showError(e);
      return undefined;
    } finally {
      await refresh();
    }
  }
  function busy(button, fn, label = "Working…") {
    return async () => {
      if (button.disabled) return;
      button.disabled = true;
      const old = [...button.childNodes];
      button.textContent = label;
      try { await fn(); } finally { button.replaceChildren(...old); button.disabled = false; render(); }
    };
  }
  function confirmDialog(title, text, ok) {
    return new Promise((resolve) => {
      const d = $("confirm-dialog");
      $("confirm-title").textContent = title;
      $("confirm-text").textContent = text;
      $("confirm-ok").textContent = ok;
      const done = (v) => { d.close(); resolve(v); };
      $("confirm-ok").onclick = () => done(true);
      $("confirm-cancel").onclick = () => done(false);
      d.oncancel = () => resolve(false);
      d.showModal();
    });
  }
  const callout = (cls, title, body) => el("div", { class: "callout " + cls }, el("strong", {}, title), body);
  const providerName = (s) => (s.sharing.offered.find((p) => p.id === s.sharing.selected) || {}).displayName || "ngrok";
  const phoneLabel = (s) => s.phoneName || (s.platform === "android" ? "Android phone" : "iPhone");
  const secs = (ms) => `${Math.max(0, Math.round(ms / 1000))} s`;
  const clock = (ms) => { const t = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };
  function ago(at) {
    const d = Math.max(0, Date.now() - at);
    if (d < 10_000) return "just now";
    if (d < 60_000) return `${Math.round(d / 1000)} s ago`;
    if (d < 3_600_000) return `${Math.round(d / 60_000)} min ago`;
    return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  function avatar(name, id) {
    let h = 0;
    for (const ch of String(id || name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return el("span", { class: `av c${h % 6}`, aria: { hidden: "true" } }, (name || "?").trim().charAt(0).toUpperCase() || "?");
  }
  const RESULT = { succeeded: ["ok", "Done"], failed: ["bad", "Did not work"], uncertain: ["warn", "Not sure"] };
  /**
   * For the host's own tracking, keep the detail: "tapped at (10, 20)", "swiped down 340 pt
   * from (120, 200) to (120, 540)", typed "hello". Points are the phone's screen points.
   */
  function verb(desc) {
    let m = /^Ask AI "(.*)"(?: → (.*))?$/s.exec(desc);
    if (m) return !m[2] ? `asked the AI "${m[1]}"` : m[2].startsWith("no action") ? `asked the AI "${m[1]}" · ${m[2]}` : `asked the AI "${m[1]}" → ${verb(m[2])}`;
    m = /^Tap at (.*)$/.exec(desc);
    if (m) return `tapped at ${m[1]}`;
    m = /^Swipe from \((-?\d+), (-?\d+)\) to \((-?\d+), (-?\d+)\)$/.exec(desc);
    if (m) {
      const [x1, y1, x2, y2] = m.slice(1).map(Number);
      const dx = x2 - x1, dy = y2 - y1;
      const dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "down" : "up";
      return `swiped ${dir} ${Math.round(Math.hypot(dx, dy))} pt from (${x1}, ${y1}) to (${x2}, ${y2})`;
    }
    m = /^Type (.*)$/.exec(desc);
    if (m) return `typed ${m[1]}`;
    if (desc === "AI task") return "asked the AI";
    return desc.charAt(0).toLowerCase() + desc.slice(1);
  }

  // ================= navigation =================
  function show(v) {
    view = v;
    for (const [id, name] of [["nav-room", "room"], ["nav-history", "history"], ["nav-settings", "settings"]]) {
      if (name === v) $(id).setAttribute("aria-current", "page");
      else $(id).removeAttribute("aria-current");
    }
    sessionStorage.setItem("ph-view", v);
    if (v === "history") loadProof();
    if (v === "settings") loadUsage();
    render();
  }
  $("nav-room").addEventListener("click", () => show("room"));
  $("nav-history").addEventListener("click", () => show("history"));
  $("nav-settings").addEventListener("click", () => show("settings"));
  $("health-phone").addEventListener("click", () => { if (!state || !state.room.active) { viewStep = "phone"; phoneStage = phoneStage === "platform" ? "platform" : "connect"; } show("room"); });
  $("health-share").addEventListener("click", () => { if (state && !state.room.active && state.setup.ready) viewStep = "sharing"; show("room"); });
  $("health-ai").addEventListener("click", () => { show("settings"); document.querySelector('.subnav a[data-sec="set-ai"]').click(); });

  function render() {
    if (!state) return;
    const s = state;
    const live = s.room.active;
    $("nav-live").hidden = !live;
    $("page-setup").hidden = view !== "room" || live;
    $("page-room").hidden = view !== "room" || !live;
    $("page-history").hidden = view !== "history";
    $("page-settings").hidden = view !== "settings";
    renderHealth(s);
    renderRules(s, live);
    if (live) renderRoom(s);
    else renderSetup(s);
    renderSettings(s);
    renderNotices(s);
    const t = s.sharing.toast;
    if (t && t.at > lastToastAt) {
      lastToastAt = t.at;
      if (Date.now() - t.at < 60_000) showBanner(t.message, 8000);
    }
  }

  // ---- sidebar status ----
  function health(key, tone, word) {
    $("dot-" + key).className = "dot " + tone;
    $("hv-" + key).textContent = word;
    $("health-" + key).title = `${{ phone: "Phone", share: "Sharing", ai: "AI" }[key]}: ${word}`;
  }
  function renderHealth(s) {
    if (s.setup.ready) health("phone", "ok", s.phoneName || "Ready");
    else if (s.setup.steps.some((st) => st.done) || s.setup.autoChecking) health("phone", "warn", "Checking");
    else health("phone", "off", "Not set up");
    if (s.sharing.ready) health("share", "ok", providerName(s));
    else if (s.sharing.checking) health("share", "warn", "Checking");
    else if (s.sharing.state === "failed") health("share", "bad", "Check failed");
    else health("share", "off", "Not set up");
    const using = AI_INFO[s.settings.aiProvider];
    if (s.ai.configured) health("ai", s.settings.aiEnabled ? "ok" : "off", using ? using.name : "API key");
    else health("ai", "off", "Connect");
  }

  // ================= setup =================
  const STEP_ORDER = ["phone", "sharing", "start"];
  function renderSetup(s) {
    const phoneDone = s.setup.ready;
    const shareDone = s.sharing.ready;
    const currentStep = !phoneDone ? "phone" : !shareDone ? "sharing" : "start";
    const reachable = { phone: true, sharing: phoneDone, start: phoneDone && shareDone };
    if (viewStep && (!reachable[viewStep] || viewStep === currentStep)) viewStep = null;
    const shown = viewStep || currentStep;
    const ios = s.platform === "ios";

    if (phoneStage === null) {
      const started = s.setup.steps.some((st) => st.done);
      phoneStage = started || (ios && !s.setup.needsSigningInfo) ? "connect" : "platform";
    }
    if (phoneStage === "signing" && !ios) phoneStage = "connect";
    if (phoneStage === "connect" && ios && s.setup.needsSigningInfo && !phoneDone) phoneStage = "signing";

    // Stepper
    const done = { phone: phoneDone, sharing: shareDone, start: false };
    for (const li of $("stepper").children) {
      const step = li.dataset.step;
      li.classList.toggle("done", done[step] && step !== shown);
      if (step === shown) li.setAttribute("aria-current", "step");
      else li.removeAttribute("aria-current");
      li.querySelector(".n").textContent = done[step] && step !== shown ? "✓" : String(STEP_ORDER.indexOf(step) + 1);
      li.querySelector("button").disabled = !reachable[step];
    }
    $("step-of").textContent = `Step ${STEP_ORDER.indexOf(shown) + 1} of 3`;
    $("sum-phone").textContent = phoneDone ? `${phoneLabel(s)} · ready` : ios ? "iPhone" : "Android";
    const checks = s.sharing.checks;
    const passed = checks.filter((c) => c.passed).length;
    $("sum-share").textContent = shareDone ? `${providerName(s)} · ${passed} of ${checks.length} checks` : s.sharing.checking ? `Checking ${providerName(s)}` : "Public link for friends";
    $("substeps").hidden = shown !== "phone";
    const subOrder = ios ? ["platform", "signing", "connect"] : ["platform", "connect"];
    for (const sp of $("substeps").children) {
      const k = sp.dataset.sub;
      sp.hidden = !subOrder.includes(k);
      const i = subOrder.indexOf(k), at = subOrder.indexOf(phoneStage);
      sp.className = phoneDone || i < at ? "done" : i === at ? "cur" : "";
    }

    // Panes
    const pane = shown === "phone" ? "pane-" + phoneStage : "pane-" + shown;
    for (const id of ["pane-platform", "pane-signing", "pane-connect", "pane-sharing", "pane-start"]) $(id).hidden = id !== pane;

    // 1a
    for (const b of document.querySelectorAll("[data-platform]")) check(b, b.dataset.platform === s.platform);
    $("platform-next-text").textContent = ios ? "Next: sign the control runner with your Apple ID" : "Next: connect your phone with a USB cable";

    // 1b
    renderSigning(s);

    // 1c
    $("connect-title").textContent = ios ? "Connect your iPhone" : "Connect your Android phone";
    $("connect-lead").textContent = s.setup.autoChecking
      ? "The app checks each step for you every 2 seconds. Follow the highlighted one."
      : phoneDone ? "Your phone is connected and ready." : "Follow the highlighted step, then press Check now.";
    $("connect-platform").textContent = ios ? "iPhone" : "Android";
    $("ios-control").hidden = !ios;
    const argent = s.settings.iosControl === "argent";
    for (const b of $("ios-control-seg").children) { press(b, b.dataset.control === s.settings.iosControl); b.disabled = s.room.active; }
    $("ios-control-text").textContent = s.room.active
      ? "End the room to change this."
      : argent
        ? "Experimental. Argent sends input; SideTap still shows the screen. Needs Argent's runner on the phone (installed on first use) and Node 22.18 or later. Switch back to SideTap if taps misbehave."
        : "SideTap's runner sends input and shows the screen. Argent is optional and experimental.";
    const g = s.setup.signing;
    const team = g && g.teamId ? (g.teams.find((t) => t.teamId === g.teamId) || {}).name || g.teamId : null;
    $("connect-signed").hidden = !team;
    $("connect-signed").textContent = team ? `Signed by ${team}` : "";
    const rows = [];
    s.setup.steps.forEach((st, i) => {
      const cls = st.done ? "done" : st.current ? "now" : "later";
      rows.push(el("li", { class: cls },
        el("span", { class: "c" }, st.done ? "✓" : st.current ? "" : String(i + 1)),
        st.current ? el("strong", {}, st.label) : el("span", {}, st.label),
        st.current ? el("span", { class: "pill warn" }, s.setup.autoChecking ? "Waiting" : "Now") : el("span", { class: "small" })));
      if (st.current && s.setup.instructions.length) {
        rows.push(el("li", { class: "howto-row" }, el("div", { class: "howto" },
          el("strong", {}, ios ? "On the iPhone" : "On the phone"),
          el("ol", {}, ...s.setup.instructions.map((line) => el("li", {}, line))))));
      }
    });
    $("setup-steps").replaceChildren(...rows);
    $("setup-failure").hidden = !s.setup.failure;
    if (s.setup.failure) $("setup-failure").replaceChildren(el("strong", {}, "Not yet"), s.setup.failure.correctiveAction);
    $("setup-summary").hidden = !s.setup.summary;
    $("setup-summary").textContent = s.setup.summary || "";
    const awake = s.setup.screenAwake;
    $("awake-box").hidden = !awake || awake.stayOn;
    if (awake && !awake.stayOn) {
      const sec = awake.timeoutMs ? Math.round(awake.timeoutMs / 1000) : null;
      $("awake-text").textContent = `Your phone locks after ${sec ? sec + " seconds" : "a short time"} without a touch, which pauses the room. This turns on Developer options › Stay awake, so the screen stays on while the phone charges.`;
    }
    $("setup-auto").textContent = phoneDone ? "All checks passed" : s.setup.autoChecking ? "Checking automatically" : "Press Check now after each step";
    $("btn-verify").hidden = phoneDone || s.setup.autoChecking;
    $("phone-foot").hidden = !phoneDone;

    // 2
    renderSharing(s, passed);

    // 3
    const why = !phoneDone ? "Connect your phone first" : !shareDone ? "Run the sharing checks first" : s.controls.crash ? "Check the phone and press Resume first" : `${phoneLabel(s)} and ${providerName(s)} are ready`;
    $("ready-dot").className = "dot " + (phoneDone && shareDone && !s.controls.crash ? "ok" : "warn");
    $("ready-text").textContent = why;
    $("crash-box").hidden = !s.controls.crash;
    $("btn-start").disabled = !phoneDone || !shareDone || s.controls.crash;

    // Preview column
    $("pv-phone").hidden = !(shown === "phone" && phoneStage !== "signing");
    $("pv-signing").hidden = !(shown === "phone" && phoneStage === "signing");
    $("pv-map").hidden = shown !== "sharing";
    $("pv-friends").hidden = shown !== "start";
    const current = s.setup.steps.find((st) => st.current);
    const waiting = !phoneDone && phoneStage === "connect" && current;
    $("pv-ring").hidden = !waiting;
    $("pv-plug").toggleAttribute("hidden", !!waiting || phoneDone);
    $("pv-title").textContent = phoneDone ? "Ready" : waiting ? `Waiting for ${current.label.replace(/^(Turn on|Plug in|Start|Sign) /, "")}` : "Plug in your phone";
    $("pv-sub").textContent = phoneDone ? phoneLabel(s) : waiting ? phoneLabel(s) : "Any port on this Mac";
    $("pv-phone").querySelector(".phone").classList.toggle("ready", phoneDone);
    $("pv-cap").textContent = phoneDone ? "Your phone shows here while a room runs." : "Your phone appears here once it is connected.";
    $("map-phone").textContent = phoneLabel(s);
    renderFriendsPreview(s);
  }

  function renderSigning(s) {
    const g = s.setup.signing;
    if (!g) return;
    if (!signingDirty) {
      $("team-id").value = g.teamId || g.suggestedTeamId || (g.teams.length === 1 ? g.teams[0].teamId : "");
      $("bundle-id").value = g.bundleId || g.suggestedBundleId;
    }
    const current = $("team-id").value.trim().toUpperCase();
    // The runner already on the phone, for its team; otherwise a name built from the team.
    const suggestion = g.onPhone && current === g.suggestedTeamId ? g.suggestedBundleId : /^[A-Z0-9]{10}$/.test(current) ? `${g.bundleBase}.${current.toLowerCase()}` : g.suggestedBundleId;
    const found = g.teams.some((t) => t.teamId === current);
    const custom = !found && /^[A-Z0-9]{10}$/.test(current) ? current : "";
    const opt = (sel, name, sub, tag, onclick) => el("button", { type: "button", class: "opt" + (sel ? " sel" : ""), role: "radio", aria: { checked: sel }, onclick },
      el("span", { class: "r" }), el("span", {}, el("span", { class: "name" }, name), el("span", { class: "small mono" }, sub)), tag || el("span"));
    $("team-picker").replaceChildren(
      ...g.teams.map((t) => {
        const free = /personal team/i.test(t.name);
        return opt(t.teamId === current, t.name, `${t.teamId} · expires ${new Date(t.expires).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}`,
          el("span", { class: "pill" + (free ? "" : " ok") }, free ? "Free" : "Paid"), () => pickTeam(g, t.teamId));
      }),
      opt(!!custom, custom ? "Other team" : "Enter a Team ID", custom ? `${custom} · click to change` : "Type one in yourself", null, () => openTeamDialog(custom)),
    );
    $("team-found").textContent = g.teams.length ? "Found on this Mac" : "No signing certificate on this Mac yet";
    $("btn-bundle-suggest").hidden = $("bundle-id").value === suggestion;
    $("btn-bundle-suggest").dataset.value = suggestion;
    const saved = !!(g.teamId && g.bundleId) && !signingDirty;
    $("signing-saved").hidden = !saved;
  }
  function pickTeam(g, teamId) {
    signingDirty = true;
    const b = $("bundle-id").value;
    const auto = !b || b === g.bundleBase || b.startsWith(g.bundleBase + ".") || (g.onPhone && b === g.suggestedBundleId);
    if (auto) $("bundle-id").value = g.onPhone && teamId === g.suggestedTeamId ? g.suggestedBundleId : `${g.bundleBase}.${teamId.toLowerCase()}`;
    $("team-id").value = teamId;
    render();
  }
  function openTeamDialog(value) {
    $("team-error").hidden = true;
    $("team-custom").value = value || "";
    $("team-dialog").showModal();
    $("team-custom").focus();
  }

  const SHARE_LEAD = {
    ngrok: "ngrok gives your room a public link. Only the room page is shared, never the phone connection.",
    "tailscale-funnel": "Tailscale Funnel gives your room a free public link. It needs a Tailscale account. Only the room page is shared, never the phone connection.",
    "localhost-run": "localhost.run gives your room a free public link with no account and nothing to install. The link changes each time you share. Only the room page is shared, never the phone connection.",
  };
  function renderSharing(s, passed) {
    const n = s.sharing.ngrok;
    const live = s.room.active;
    const isNgrok = (s.sharing.selected || "ngrok") === "ngrok";
    $("share-lead").textContent = SHARE_LEAD[s.sharing.selected] || SHARE_LEAD.ngrok;
    $("share-provider").hidden = s.sharing.offered.length < 2;
    $("share-provider").replaceChildren(...s.sharing.offered.map((p) => {
      const b = el("button", { type: "button", disabled: live || s.sharing.checking, onclick: () => { if (p.id !== s.sharing.selected) call("selectProvider", p.id); } },
        p.id === "tailscale-funnel" ? "Tailscale Funnel" : p.id === "localhost-run" ? "localhost.run · free" : p.displayName);
      press(b, p.id === (s.sharing.selected || "ngrok"));
      return b;
    }));
    $("ts-panel").hidden = s.sharing.selected !== "tailscale-funnel";
    $("btn-ts-auto").disabled = live || !s.sharing.canAutoSetup || !!(s.sharing.autoSetup && s.sharing.autoSetup.running);
    $("ts-steps").replaceChildren(...(isNgrok ? [] : s.sharing.steps.map((st) =>
      el("li", {}, el("strong", {}, st.title), el("span", {}, st.instructions, st.helpUrl ? el("a", { href: st.helpUrl, target: "_blank", rel: "noopener" }, " Open help ↗") : null)))));
    $("provider-steps").closest("details").hidden = !isNgrok;
    const notInstalled = n.installed === false;
    $("ngrok-install").hidden = !isNgrok || !notInstalled;
    $("ngrok-token-panel").hidden = !isNgrok || notInstalled;
    $("ngrok-installed").hidden = n.installed !== true;
    $("ngrok-token-input").disabled = live;
    $("ngrok-token-input").placeholder = n.tokens.length ? "Paste another token" : "Paste your token from dashboard.ngrok.com";
    $("ngrok-tokens").replaceChildren(...n.tokens.map((t) => {
      const sel = t.id === n.activeTokenId;
      return el("div", { class: "opt" + (sel ? " sel" : "") },
        el("button", { type: "button", class: "r opt-r", role: "radio", aria: { checked: sel, label: t.label }, disabled: live || s.sharing.checking, onclick: () => call("selectNgrokToken", t.id) }),
        el("span", {}, el("span", { class: "mono" }, t.label), el("span", { class: "small" }, t.source === "saved" ? " · Saved encrypted on this Mac" : " · From your ngrok config")),
        t.source === "saved"
          ? el("button", { type: "button", class: "btn ghost sm", disabled: live, onclick: async () => {
              if (await confirmDialog("Remove this token?", `${t.label} is deleted from this Mac.`, "Remove")) call("removeNgrokToken", t.id);
            } }, "Remove")
          : el("span"));
    }));
    const auto = s.sharing.autoSetup;
    $("auto-sharing").hidden = !auto;
    $("auto-sharing").textContent = auto ? (auto.running ? "⏳ " : "") + auto.message : "";
    $("btn-auto-sharing").disabled = !s.sharing.canAutoSetup || !!(auto && auto.running && !auto.needsToken);
    if (auto && auto.needsToken && !tokenFocused) {
      tokenFocused = true;
      $("ngrok-token-input").focus();
    }
    if (!auto || !auto.needsToken) tokenFocused = false;
    const checks = s.sharing.checks;
    $("checks").replaceChildren(...(checks.length
      ? checks.map((c) => el("li", { class: c.passed ? "done" : "fail" }, el("span", { class: "c" }, c.passed ? "✓" : "✕"), el("span", {}, c.label), el("span", { class: "small", title: c.detail || "" }, c.detail || "")))
      : [el("li", { class: "later" }, el("span", { class: "c" }, "·"), el("span", {}, s.sharing.checking ? `Checking ${providerName(s)}…` : isNgrok ? "Not checked yet. Add a token, then press Check." : s.sharing.selected === "localhost-run" ? "Not checked yet. Press Check to open a free link." : "Not checked yet. Finish the steps above, then press Check."), el("span"))]));
    const all = checks.length > 0 && passed === checks.length;
    $("checks-pill").className = "pill" + (all ? " ok" : checks.length ? " bad" : "");
    $("checks-pill").textContent = checks.length ? `${passed} of ${checks.length} passed` : "Not checked";
    $("checks-pill").hidden = !checks.length && !s.sharing.checking;
    const c = $("btn-checks");
    c.textContent = s.sharing.checking ? "Checking…" : checks.length ? "Check again" : "Check";
    c.disabled = !s.sharing.selected || s.sharing.checking || live || (isNgrok && !n.activeTokenId);
    $("sharing-guidance").replaceChildren(...s.sharing.guidance.map((g) => callout("warn", g.title, g.correctiveAction)));
    $("provider-steps").replaceChildren(...s.sharing.steps.map((st) =>
      el("li", {}, el("strong", {}, st.title + ". "), st.instructions, st.helpUrl ? el("a", { href: st.helpUrl, target: "_blank", rel: "noopener" }, " Open help") : null)));
    $("not-validated").textContent = s.sharing.notValidated.map((o) => `${o.label}: ${o.note.toLowerCase()}`).join(" · ");
    $("btn-sharing-next").disabled = !s.sharing.ready;
  }

  // ================= room rules =================
  const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

  const isSwipeOnly = (st) => sameSet(st.allowedActions.filter((a) => a !== "agent-task"), ["swipe"]);
  function renderRules(s, live) {
    const slot = $(live ? "rules-slot-live" : "rules-slot-start");
    if ($("room-rules").parentElement !== slot) slot.append($("room-rules"));
    const st = s.settings;
    for (const b of $("rule-mode").children) press(b, b.dataset.v === st.admissionMode);
    for (const b of $("rule-vis").children) press(b, b.dataset.v === st.proofVisibility);
    $("row-turn").hidden = st.admissionMode !== "turn";
    if (document.activeElement !== $("turn")) $("turn").value = Math.round(st.turnDurationMs / 1000);
    const aiOn = s.ai.configured && st.aiEnabled && st.allowedActions.includes("agent-task");
    for (const b of $("rule-actions").children) {
      const ai = b.dataset.v === "agent-task";
      press(b, ai ? aiOn : st.allowedActions.includes(b.dataset.v));
      b.disabled = ai && !s.ai.configured;
    }
    $("actions-help").textContent = isSwipeOnly(st) ? "Swipe only: friends get big Swipe left and Swipe right buttons." : s.ai.configured ? "Pick what friends can do on the phone." : "Ask the AI needs an AI account.";
    check($("rule-shots"), st.screenshotPermission);
    check($("rule-chat"), !st.chatMute);
    $("rule-ai-connect").hidden = s.ai.configured;
    $("rule-ai").hidden = !s.ai.configured;
    check($("rule-ai"), aiOn);
    const using = AI_INFO[st.aiProvider];
    $("rule-ai-help").textContent = s.ai.configured ? `Uses ${using ? using.name : "your API key"}. One step on the phone per request.` : "Connect Claude or ChatGPT to turn this on.";
    // The AI's own rules: one app, and which actions.
    $("row-ai-app").hidden = !aiOn;
    $("row-ai-actions").hidden = !aiOn;
    const locked = st.aiApp || "";
    const lockBtn = $("ai-app-lock");
    lockBtn.textContent = locked || (s.phoneApp ? s.phoneApp : "The app on screen");
    lockBtn.disabled = !locked && !s.phoneApp;
    lockBtn.title = !locked && !s.phoneApp ? "Open the app on the phone first, then pick it here." : "";
    for (const b of $("ai-app").children) press(b, b.dataset.v === "" ? !locked : !!locked);
    $("ai-app-help").textContent = locked
      ? `The AI only acts while the phone is in ${locked}, and is kept from leaving it.${s.phoneApp && s.phoneApp !== locked ? ` The phone shows ${s.phoneApp} now.` : ""}`
      : s.phoneApp ? `Pick ${s.phoneApp} to keep the AI in the app on screen.` : "Open the app on the phone, then pick it here to keep the AI in it.";
    for (const b of $("ai-actions").children) press(b, st.aiActions.includes(b.dataset.v));
  }
  function setAllowed(kind, on) {
    const st = state.settings;
    const set = new Set(st.allowedActions);
    if (on) set.add(kind); else set.delete(kind);
    const allowedActions = ["tap", "swipe", "text", "agent-task"].filter((k) => set.has(k));
    if (!allowedActions.some((k) => k !== "agent-task")) {
      showBanner("Leave at least one action on, or friends can only watch.", 4000);
      if (!allowedActions.length) return;
    }
    call("updateSettings", kind === "agent-task" ? { allowedActions, aiEnabled: on } : { allowedActions });
  }
  for (const b of $("rule-mode").children) b.addEventListener("click", () => call("updateSettings", { admissionMode: b.dataset.v }));
  for (const b of $("rule-vis").children) b.addEventListener("click", () => call("updateSettings", { proofVisibility: b.dataset.v }));
  for (const b of $("rule-actions").children) b.addEventListener("click", () => setAllowed(b.dataset.v, b.getAttribute("aria-pressed") !== "true"));
  $("turn").addEventListener("change", () => {
    const v = Math.round(Number($("turn").value));
    if (!(v >= 5 && v <= 600)) {
      showBanner("Turn length is 5 to 600 seconds.", 3000);
      $("turn").value = Math.round(state.settings.turnDurationMs / 1000);
      return;
    }
    call("updateSettings", { turnDurationMs: v * 1000 });
  });
  $("rule-shots").addEventListener("click", () => call("updateSettings", { screenshotPermission: !state.settings.screenshotPermission }));
  $("rule-chat").addEventListener("click", () => call("updateSettings", { chatMute: !state.settings.chatMute }));
  $("rule-ai").addEventListener("click", () => setAllowed("agent-task", $("rule-ai").getAttribute("aria-checked") !== "true"));
  for (const b of $("ai-app").children) b.addEventListener("click", () => {
    if (b.dataset.v === "") return call("updateSettings", { aiApp: "" });
    const app = state.settings.aiApp || state.phoneApp;
    if (app) call("updateSettings", { aiApp: app });
  });
  for (const b of $("ai-actions").children) b.addEventListener("click", () => {
    const set = new Set(state.settings.aiActions);
    if (set.has(b.dataset.v)) {
      if (set.size === 1) return showBanner("The AI needs at least one action. Turn off Let friends ask the AI instead.", 4000);
      set.delete(b.dataset.v);
    } else set.add(b.dataset.v);
    call("updateSettings", { aiActions: ["tap", "swipe", "text"].filter((k) => set.has(k)) });
  });
  $("rule-ai-connect").addEventListener("click", () => openAiDialog(null));

  function renderFriendsPreview(s) {
    const st = s.settings;
    const turns = st.admissionMode === "turn";
    $("fp-turn").firstElementChild.textContent = turns ? "Maya's turn" : "Anyone can act";
    $("fp-turn").querySelector(".meter").hidden = !turns;
    $("fp-time").textContent = turns ? clock(Math.min(st.turnDurationMs, 18_000)) : "";
    const btns = isSwipeOnly(st)
      ? [el("span", { class: "swipe-l" }, "✕ Swipe left"), el("span", { class: "swipe-r" }, "♥ Swipe right")]
      : [["tap", "Tap"], ["swipe", "Swipe"], ["text", "Type"], ["agent-task", "Ask AI"]].map(([k, label]) => {
          const on = k === "agent-task" ? s.ai.configured && st.aiEnabled && st.allowedActions.includes(k) : st.allowedActions.includes(k);
          return el("span", { class: on ? "" : "off" }, label);
        });
    $("fp-btns").replaceChildren(...btns);
    const vis = { "result-only": "Past actions show the result only", blurred: "Past actions show blurred screenshots", full: "Past actions show full screenshots" }[st.proofVisibility];
    $("fp-note").textContent = [vis, st.screenshotPermission ? "friends can save screenshots" : null, st.chatMute ? "chat is off" : null].filter(Boolean).join(" · ");
  }

  // ================= live room =================
  function renderRoom(s) {
    const c = s.controls;
    const pill = $("room-pill");
    pill.className = "pill " + (c.stop ? "bad" : c.blocked ? "warn" : "ok live");
    pill.textContent = c.stop || c.blocked ? "Paused" : "Live";
    $("room-started").textContent = s.room.startedAt ? `Started ${ago(s.room.startedAt).replace("just now", "just now")}` : "";
    $("btn-stop").hidden = c.stop;
    $("btn-clear-stop").hidden = !c.stop;
    $("blocked").hidden = !c.blocked;
    $("blocked").textContent = c.blocked ? `Paused: ${c.blocked}` : "";
    $("recovery").replaceChildren(...s.recovery.guidance.map((g) => callout(g.failed === "crash" ? "bad" : "warn", g.title, g.correctiveAction)));
    $("ownership").textContent = c.takeover ? "You're in control" : c.ownership;
    // Friends controlling the phone is the normal state of a room: say nothing then.
    $("ownership").hidden = !c.takeover && c.ownership.startsWith("Viewers are controlling");
    $("ownership").className = "pill" + (c.takeover ? " warn" : "");
    $("btn-takeover").hidden = c.takeover;
    $("btn-release").hidden = !c.takeover;
    if ($("room-link").value !== (s.room.link || "")) $("room-link").value = s.room.link || "";
    $("viewer-count").textContent = String(s.room.viewers);
    const turns = s.settings.admissionMode === "turn";
    $("stat-turn").hidden = !turns;
    $("stat-mode").hidden = turns;
    const kinds = { tap: "tap", swipe: "swipe", text: "type", "agent-task": "AI" };
    const acts = s.settings.allowedActions.map((k) => kinds[k]).join(", ");
    $("mode-sub").textContent = acts ? acts.charAt(0).toUpperCase() + acts.slice(1) : "Watch only";
    tickTurn();
    const checks = s.sharing.checks;
    $("live-share").textContent = providerName(s);
    $("live-checks").textContent = checks.length ? `${checks.filter((x) => x.passed).length} of ${checks.length} checks passed` : "";
    $("people").replaceChildren(...s.room.people.map((p) =>
      el("span", { class: "person" + (p.turn ? " turn" : "") }, avatar(p.name, p.id), p.name + (p.next ? " · next" : ""))));
    // Rules
    $("rules-closed").hidden = rulesOpen;
    $("rules-open").hidden = !rulesOpen;
    const st = s.settings;
    const vis = { "result-only": "Result only", blurred: "Blurred screenshots", full: "Full screenshots" }[st.proofVisibility];
    const aiOn = s.ai.configured && st.aiEnabled && st.allowedActions.includes("agent-task");
    const names = st.allowedActions.filter((k) => k !== "agent-task").map((k) => ({ tap: "tap", swipe: "swipe", text: "type" })[k]).join(", ");
    $("rules-sum").replaceChildren(...[
      turns ? `Take turns · ${secs(st.turnDurationMs)}` : "Anyone, any time",
      names ? names.charAt(0).toUpperCase() + names.slice(1) : "Watch only",
      vis,
      aiOn ? "AI on" : "AI off",
      st.screenshotPermission ? "Screenshots allowed" : null,
      st.chatMute ? "Chat off" : null,
    ].filter(Boolean).map((t) => el("span", { class: "pill" }, t)));
    renderChat(s);
    renderActivity(s);
  }
  function tickTurn() {
    if (!state || !state.room.active) return;
    const t = state.room.turn;
    const left = t ? Math.max(0, t.remainingMs - (Date.now() - stateAt)) : 0;
    $("turn-name").textContent = t ? t.name : state.room.people.length ? "Waiting" : "Nobody yet";
    $("turn-left").textContent = t ? `${secs(left)} left` : "";
    $("turn-meter").style.width = t ? `${Math.round((left / t.durationMs) * 100)}%` : "0%";
    if (state.room.startedAt) $("room-started").textContent = `Started ${ago(state.room.startedAt)}`;
  }
  function renderChat(s) {
    $("chat-muted").hidden = !s.settings.chatMute;
    const list = $("chat-list");
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    const entries = s.room.chat;
    list.replaceChildren(...(entries.length ? entries.map((m) => {
      if (m.kind === "notice") return el("li", { class: "notice" }, m.text);
      if (m.kind === "ai") return el("li", { class: "ai" }, avatar(m.name, m.viewerId),
        el("div", {}, el("div", { class: "who" }, `${m.name} asked the AI`, el("time", {}, new Date(m.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }))), el("div", { class: "msg" }, m.text)));
      const time = new Date(m.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      return el("li", { class: m.kind === "reaction" ? "react" : "" },
        m.viewerId === "host" ? el("span", { class: "av host" }, "Y") : avatar(m.name, m.viewerId),
        el("div", {}, el("div", { class: "who" }, m.viewerId === "host" ? "You" : m.name, el("time", {}, time)), el("div", { class: "msg" }, m.text)));
    }) : [el("li", { class: "empty" }, "No messages yet. Friends can chat from the room page.")]));
    if (atBottom) list.scrollTop = list.scrollHeight;
  }
  function renderActivity(s) {
    const items = s.room.activity.slice(0, 12);
    $("activity").replaceChildren(...(items.length ? items.map((a) => {
      const [cls, label] = RESULT[a.result] || ["", a.result];
      return el("li", {},
        el("span", { class: "thumb" }),
        el("div", {}, el("div", { class: "t" }, `${a.actor} ${verb(a.description)}`),
          el("div", { class: "meta" }, el("span", { class: "pill " + cls }, label), speedText(a))),
        el("span", { class: "when" }, ago(a.at)));
    }) : [el("li", { class: "empty" }, "No actions yet. When friends tap or swipe, it shows here.")]));
    // Typical time from a touch until the room can act again, over the last 20 actions.
    const ready = s.room.activity.slice(0, 20).map((a) => a.readyMs).filter((v) => typeof v === "number").sort((a, b) => a - b);
    const speed = $("activity-speed");
    if (speed) speed.textContent = ready.length ? `Typical ${(ready[Math.floor(ready.length / 2)] / 1000).toFixed(1)} s · slowest ${(ready[ready.length - 1] / 1000).toFixed(1)} s` : "";
  }
  function speedText(a) {
    if (typeof a.readyMs === "number") {
      const sent = typeof a.sentMs === "number" ? `sent ${(a.sentMs / 1000).toFixed(1)} s · ` : "";
      return `· ${sent}done ${(a.readyMs / 1000).toFixed(1)} s`;
    }
    return a.elapsedMs !== null ? `· ${(a.elapsedMs / 1000).toFixed(1)} s` : null;
  }

  // ---- phone mirror ----
  let frameAt = null;
  let mirrorBusy = false;
  async function pollMirror() {
    if (mirrorBusy || !state || !state.room.active || view !== "room" || document.hidden) return;
    mirrorBusy = true;
    try {
      const f = await api.invoke("latestFrame");
      if (f && f.dataUrl) {
        if ($("mirror-img").src !== f.dataUrl) $("mirror-img").src = f.dataUrl;
        frameAt = f.capturedAt;
      }
      $("mirror-img").hidden = !(f && f.dataUrl) && !frameAt;
      $("mirror-wait").hidden = !$("mirror-img").hidden;
    } catch {
      /* the mirror is best effort */
    } finally {
      mirrorBusy = false;
      updateMirrorCap();
    }
  }
  function updateMirrorCap() {
    if (!state) return;
    const age = frameAt ? Date.now() - frameAt : null;
    $("mirror-cap").textContent = `${phoneLabel(state)}${age === null ? " · waiting for the screen" : ` · updated ${age < 1500 ? "just now" : secs(age) + " ago"}`}`;
    $("mirror-cap").classList.toggle("warn-text", age !== null && age > 5000);
  }

  // ================= history =================
  let proofLoading = false;
  async function loadProof() {
    if (proofLoading) return;
    proofLoading = true;
    let items = [];
    try {
      items = (await api.invoke("proofHistory", 100)) || [];
    } catch (e) {
      showError(e);
    } finally {
      proofLoading = false;
    }
    $("proof-count").textContent = items.length ? `${items.length} most recent` : "";
    $("proof").replaceChildren(...(items.length ? items.map((p) => {
      const imgs = ["beforeImage", "afterImage"].filter((k) => p[k]).map((k) => {
        const src = "data:" + (p[k].startsWith("iVBOR") ? "image/png" : "image/jpeg") + ";base64," + p[k];
        return el("img", { class: "thumb", alt: k === "beforeImage" ? "Before" : "After", title: k === "beforeImage" ? "Before" : "After", src, onclick: () => lightbox(src) });
      });
      const [cls, label] = RESULT[p.result] || ["", p.result];
      return el("li", {},
        imgs.length ? el("div", { class: "shots" }, ...imgs) : el("span", { class: "thumb none" }),
        el("div", {}, el("div", { class: "t" }, p.description), el("div", { class: "meta" }, el("span", { class: "pill " + cls }, label), p.elapsedMs === null ? null : `· ${(p.elapsedMs / 1000).toFixed(1)} s`)),
        el("span", { class: "when" }, new Date(p.timestamp).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })));
    }) : [el("li", { class: "empty" }, "No actions yet.")]));
  }
  function lightbox(src) {
    const d = el("dialog", { class: "lightbox", onclick: () => d.close(), onclose: () => d.remove() }, el("img", { src, alt: "Screenshot" }));
    document.body.append(d);
    d.showModal();
  }
  function renderNotices(s) {
    $("notices").replaceChildren(...(s.notices.length ? s.notices.map((n) =>
      el("li", { class: n.level }, el("time", {}, new Date(n.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })), el("span", {}, n.message))) : [el("li", { class: "empty" }, "No messages.")]));
  }

  // ================= settings =================
  const PLAN = "Your plan's usage limits apply.";
  const AI_INFO = {
    claude: { name: "Claude", title: "Claude subscription", mark: "m-claude", kind: "cli", about: `Use your Claude subscription. ${PLAN}`, missing: "Not installed. Install Claude Code CLI." },
    chatgpt: { name: "ChatGPT", title: "ChatGPT subscription", mark: "m-openai", kind: "cli", about: `Use your ChatGPT subscription. ${PLAN}`, missing: "Not installed. Install Codex CLI." },
    antigravity: { name: "Antigravity", title: "Antigravity", mark: "m-antigravity", kind: "cli", about: "Sign in with Google. Uses your Antigravity plan limits.", missing: "Not installed. Install Antigravity CLI." },
    grok: { name: "Grok", title: "Grok", mark: "m-grok", kind: "cli", about: "Connect with your Grok account.", missing: "Install the Grok CLI on macOS." },
    opencode: { name: "OpenCode Zen", title: "OpenCode Zen", mark: "m-opencode", kind: "key", about: "Use your OpenCode Zen key. Usage is billed by OpenCode.", missing: "Not installed. Install OpenCode.",
      notice: "Use your OpenCode Zen API key. Validation sends a tiny test request that may incur a small charge. The key is saved encrypted on this Mac." },
    openrouter: { name: "OpenRouter", title: "OpenRouter", mark: "m-openrouter", kind: "key", about: "Use your OpenRouter key for hundreds of models. Usage is billed by OpenRouter.", missing: "Not installed. Install OpenCode.",
      notice: "Use your OpenRouter API key. Validation only reads the key's limits and costs nothing. Usage is billed by OpenRouter. The key is saved encrypted on this Mac." },
    local: { name: "Local model", title: "Local model", mark: "m-local", kind: "local", about: "Use Ollama, LM Studio or another server on this computer.", missing: "Not installed. Install OpenCode." },
    anthropic: { name: "Anthropic API key", kind: "apikey" },
    openai: { name: "OpenAI API key", kind: "apikey" },
  };
  const AI_ORDER = ["claude", "chatgpt", "antigravity", "grok", "opencode", "openrouter", "local"];

  function renderSettings(s) {
    const st = s.settings;
    // AI
    const subs = s.ai.subscriptions || [];
    const byId = Object.fromEntries(subs.map((a) => [a.provider, a]));
    const aiOn = s.ai.configured && st.aiEnabled && st.allowedActions.includes("agent-task");
    check($("ai-enabled"), aiOn);
    $("ai-enabled").disabled = !s.ai.configured;
    const using = AI_INFO[st.aiProvider];
    $("ai-status").textContent = s.ai.configured
      ? `The AI does one step on the phone per request. Uses ${using ? using.name : "your API key"}.`
      : "Connect an account below first. Rooms work without it.";
    $("ai-accounts").replaceChildren(...AI_ORDER.map((id) => {
      const inf = AI_INFO[id];
      const a = byId[id] || { installed: true, status: "disconnected" };
      const on = a.status === "connected";
      const inUse = on && st.aiProvider === id;
      const status = on ? (inUse ? "Connected · in use" : "Connected") : a.installed === false ? inf.missing : a.status === "pending" ? "Signing in…" : "Not connected";
      return el("div", { class: "acct" },
        el("span", { class: "logo " + id }, svgUse(inf.mark, "i")),
        el("div", {}, el("div", { class: "l" }, inf.title), el("div", { class: "small" }, status)),
        el("div", { class: "acts" },
          on && !inUse ? el("button", { type: "button", class: "btn ghost sm", onclick: () => call("updateSettings", { aiProvider: id, aiModel: "" }) }, "Use") : null,
          on ? el("button", { type: "button", class: "btn outline sm", disabled: aiBusy, onclick: () => aiDisconnect(id) }, "Disconnect")
            : el("button", { type: "button", class: "btn outline sm", disabled: aiBusy || a.installed === false, onclick: () => openAiDialog(id) }, "Connect")));
    }));
    const keyInUse = st.aiProvider === "anthropic" || st.aiProvider === "openai";
    $("apikey-status").textContent = keyInUse && s.ai.configured ? `${AI_INFO[st.aiProvider].name} · in use${st.aiModel ? " · " + st.aiModel : ""}` : "Anthropic or OpenAI";
    $("btn-api-key").textContent = keyInUse ? "Replace key" : "Add key";
    if ($("ai-dialog").open) renderAiDialog(subs);
    // History and data
    check($("keep-history"), st.keepHistory);
    check($("keep-screenshots"), st.keepScreenshots);
    $("keep-screenshots").disabled = !st.keepHistory;
    for (const b of $("history-days").children) { press(b, Number(b.dataset.days) === st.historyDays); b.disabled = !st.keepHistory; }
    // About
    $("limits").replaceChildren(...s.limits.map((l) => el("li", {}, l)));
    $("adapters").textContent = `Phone connections: ${s.adapters.join(", ")}.`;
    renderThemeToggle();
  }
  let usageLoading = false;
  async function loadUsage() {
    if (usageLoading) return;
    usageLoading = true;
    try {
      const u = await api.invoke("historyUsage");
      const mb = u.bytes / 1_048_576;
      const size = mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(u.bytes / 1024))} KB`;
      $("history-usage").textContent = u.count ? `${u.count} action${u.count === 1 ? "" : "s"}, ${size}` : "Nothing saved yet";
      $("btn-clear-history").disabled = u.count === 0;
    } catch {
      $("history-usage").textContent = "Could not read the history folder.";
    } finally {
      usageLoading = false;
    }
  }
  const flip = (id) => $(id).getAttribute("aria-checked") !== "true";
  $("ai-enabled").addEventListener("click", () => setAllowed("agent-task", flip("ai-enabled")));
  $("keep-history").addEventListener("click", () => call("updateSettings", { keepHistory: flip("keep-history") }));
  $("keep-screenshots").addEventListener("click", () => call("updateSettings", { keepScreenshots: flip("keep-screenshots") }));
  for (const b of $("history-days").children) b.addEventListener("click", async () => {
    await call("updateSettings", { historyDays: Number(b.dataset.days) });
    loadUsage();
  });
  $("btn-clear-history").addEventListener("click", async () => {
    if (!(await confirmDialog("Delete all history?", "Every saved action and screenshot is deleted from this Mac. This cannot be undone.", "Delete history"))) return;
    await call("clearHistory");
    loadUsage();
    if (view === "history") loadProof();
  });
  // Settings shows one section at a time; the side list switches between them.
  for (const a of document.querySelectorAll(".subnav a")) a.addEventListener("click", (e) => {
    e.preventDefault();
    for (const o of document.querySelectorAll(".subnav a")) {
      const on = o === a;
      if (on) o.setAttribute("aria-current", "true");
      else o.removeAttribute("aria-current");
      $(o.dataset.sec).hidden = !on;
    }
  });

  // ---- API key dialog ----
  let apikeyProvider = "anthropic";
  $("btn-api-key").addEventListener("click", () => {
    apikeyProvider = state && state.settings.aiProvider === "openai" ? "openai" : "anthropic";
    for (const b of $("apikey-provider").children) press(b, b.dataset.v === apikeyProvider);
    $("apikey-input").value = "";
    $("apikey-model").value = state && (state.settings.aiProvider === apikeyProvider) ? state.settings.aiModel : "";
    $("apikey-model").placeholder = apikeyProvider === "anthropic" ? "claude-sonnet-5-5" : "Model name, for example gpt-5";
    $("apikey-error").hidden = true;
    $("apikey-dialog").showModal();
    $("apikey-input").focus();
  });
  for (const b of $("apikey-provider").children) b.addEventListener("click", () => {
    apikeyProvider = b.dataset.v;
    for (const o of $("apikey-provider").children) press(o, o === b);
    $("apikey-model").placeholder = apikeyProvider === "anthropic" ? "claude-sonnet-5-5" : "Model name, for example gpt-5";
  });
  $("apikey-cancel").addEventListener("click", () => $("apikey-dialog").close());
  $("apikey-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const key = $("apikey-input").value.trim();
    const model = $("apikey-model").value.trim() || (apikeyProvider === "anthropic" ? "claude-sonnet-5-5" : "");
    const fail = (t) => { $("apikey-error").textContent = t; $("apikey-error").hidden = false; };
    if (!key) return fail("Paste your API key.");
    if (!model) return fail("Enter the model to use.");
    try {
      await api.invoke("setAiKey", apikeyProvider, key);
      await api.invoke("updateSettings", { aiProvider: apikeyProvider, aiModel: model });
      $("apikey-dialog").close();
      showBanner("API key saved, encrypted on this Mac.", 4000);
    } catch (err) {
      fail(errorText(err));
    } finally {
      $("apikey-input").value = "";
      refresh();
    }
  });

  // ---- Connect your AI dialog ----
  let aiStep = null;
  let aiSubmitted = false;
  let aiBusy = false;
  function aiMessage(text) {
    $("ai-message").textContent = text || "";
    $("ai-message").hidden = !text;
  }
  function openAiDialog(id) {
    aiStep = null;
    aiMessage("");
    $("ai-dialog").showModal();
    if (id) void aiBegin(id);
    else rerenderAi();
  }
  function renderAiDialog(subs) {
    const byId = Object.fromEntries(subs.map((a) => [a.provider, a]));
    const current = aiStep ? byId[aiStep] : null;
    const info = aiStep ? AI_INFO[aiStep] : null;
    if (info && info.kind === "cli" && current && current.status === "connected") {
      aiStep = null;
      $("ai-dialog").close();
      showBanner(`${info.name} is connected.`, 4000);
      return;
    }
    $("ai-back").hidden = !aiStep;
    $("ai-back").disabled = aiBusy;
    $("ai-dialog-title").textContent = info ? (info.kind === "local" ? "Connect a local model" : `Connect ${info.name}`) : "Connect your AI";
    $("ai-list").hidden = !!aiStep;
    $("ai-step").hidden = !info || info.kind !== "cli";
    $("ai-key-step").hidden = !info || info.kind !== "key";
    $("ai-local-step").hidden = !info || info.kind !== "local";
    if (!aiStep) {
      $("ai-rows").replaceChildren(...AI_ORDER.map((id) => {
        const inf = AI_INFO[id];
        const a = byId[id] || { installed: true, status: "disconnected" };
        const isOn = a.status === "connected";
        const text = el("span", {}, el("span", { class: "name" }, inf.name, isOn ? el("span", { class: "connected" }, "Connected") : null),
          el("span", { class: "desc" }, a.installed === false ? inf.missing : inf.about));
        const row = el("div", { role: "listitem" });
        if (isOn) row.append(el("div", { class: "row-menu-item" }, svgUse(inf.mark, "mark " + id), text,
          el("button", { type: "button", class: "btn outline sm disconnect", disabled: aiBusy, onclick: () => aiDisconnect(id) }, "Disconnect")));
        else row.append(el("button", { type: "button", class: "row-menu-item", disabled: aiBusy || a.installed === false, onclick: () => aiBegin(id) }, svgUse(inf.mark, "mark " + id), text));
        return row;
      }));
      $("ai-check-again").hidden = !subs.some((a) => a.installed === false);
      $("ai-check-again").disabled = aiBusy;
      return;
    }
    if (info.kind === "key") {
      $("ai-key-notice").textContent = info.notice;
      $("ai-key-label").textContent = `${info.name} API key`;
      $("ai-key-submit").disabled = aiBusy || !$("ai-key-input").value.trim();
      $("ai-key-submit").textContent = aiBusy ? "Validating…" : "Save and validate";
      $("ai-key-input").disabled = aiBusy;
      return;
    }
    if (info.kind === "local") {
      $("ai-local-submit").disabled = aiBusy || !$("ai-local-url").value.trim();
      $("ai-local-submit").textContent = aiBusy ? "Checking…" : "Check and connect";
      $("ai-local-url").disabled = aiBusy;
      return;
    }
    const name = info.name;
    const agy = aiStep === "antigravity";
    const error = current && current.status === "error";
    const ready = current && current.status === "pending" && (current.verificationUrl || agy);
    $("ai-step-preparing").hidden = error || (ready && !agy);
    $("ai-step-preparing-text").textContent = agy
      ? (current && current.status === "pending" ? "Complete Google sign-in in the browser opened by Antigravity. Waiting for sign-in…" : "Opening Antigravity sign-in…")
      : "Preparing sign-in…";
    $("ai-step-error").hidden = !error;
    $("ai-step-error-text").textContent = error ? current.message || "Sign-in could not finish." : "";
    $("ai-retry").textContent = agy ? "Retry connection" : "Retry sign-in";
    $("ai-step-ready").hidden = !ready || agy;
    if (!ready || agy) return;
    const claude = aiStep === "claude";
    $("ai-step-text").textContent = claude
      ? "Open Claude sign-in, approve the connection, then paste the code shown in your browser."
      : `Open ${name} sign-in and enter or confirm this one-time code:`;
    $("ai-step-code").hidden = !current.userCode;
    $("ai-step-code").textContent = current.userCode || "";
    $("ai-step-code").setAttribute("aria-label", `${name} device code`);
    $("ai-reopen").textContent = `Open ${name} sign-in ↗`;
    $("ai-code-form").hidden = !claude || aiSubmitted;
    $("ai-step-waiting").hidden = claude && !aiSubmitted;
    $("ai-code-submit").disabled = aiBusy || !$("ai-code").value.trim();
  }
  const rerenderAi = () => state && renderAiDialog(state.ai.subscriptions || []);
  async function aiRun(work, failure) {
    aiBusy = true;
    aiMessage("");
    rerenderAi();
    try {
      return { ok: true, value: await work() };
    } catch {
      aiMessage(failure);
      return { ok: false };
    } finally {
      aiBusy = false;
      await refresh();
    }
  }
  async function aiBegin(id) {
    aiSubmitted = false;
    aiMessage("");
    $("ai-code").value = "";
    $("ai-key-input").value = "";
    if (AI_INFO[id].kind !== "cli") {
      aiStep = id;
      rerenderAi();
      (AI_INFO[id].kind === "key" ? $("ai-key-input") : $("ai-local-url")).focus();
      return;
    }
    if ((await aiRun(() => api.invoke("aiConnect", id), "Could not start sign-in. Please retry.")).ok) {
      aiStep = id;
      rerenderAi();
    }
  }
  async function aiBack(close) {
    const cli = aiStep && AI_INFO[aiStep].kind === "cli";
    const ok = !cli || (await aiRun(() => api.invoke("aiCancel"), "Could not cancel sign-in. Please retry.")).ok;
    if (ok || !aiStep) {
      aiStep = null;
      aiSubmitted = false;
      $("ai-code").value = "";
      $("ai-key-input").value = "";
      if (close) $("ai-dialog").close();
      else rerenderAi();
    }
  }
  function aiDisconnect(id) {
    void aiRun(() => api.invoke("aiDisconnect", id), "Could not disconnect. Please retry.");
  }
  async function aiFinish(id, result) {
    if (!result.ok) return;
    if (result.value && result.value.ok) {
      aiStep = null;
      $("ai-key-input").value = "";
      $("ai-dialog").close();
      showBanner(`${AI_INFO[id].name} is connected.`, 4000);
    } else aiMessage((result.value && result.value.message) || "Validation failed. Please retry.");
  }
  $("ai-back").addEventListener("click", () => void aiBack(false));
  $("ai-close").addEventListener("click", () => (aiStep ? void aiBack(true) : $("ai-dialog").close()));
  $("ai-dialog").addEventListener("cancel", (e) => {
    if (!aiStep) return;
    e.preventDefault();
    if (!aiBusy) void aiBack(true);
  });
  $("ai-dialog").addEventListener("click", (e) => {
    const r = $("ai-dialog").getBoundingClientRect();
    const outside = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    if (e.target !== $("ai-dialog") || !outside || aiBusy) return;
    if (aiStep) void aiBack(true);
    else $("ai-dialog").close();
  });
  $("ai-check-again").addEventListener("click", () => void aiRun(() => api.invoke("aiCheckAgain"), "Could not check the installed CLIs. Restart the app and retry."));
  $("ai-retry").addEventListener("click", () => aiStep && void aiBegin(aiStep));
  $("ai-reopen").addEventListener("click", () => {
    api.invoke("aiReopen").catch(() => aiMessage("Could not open sign-in. Go back and retry."));
  });
  $("ai-code").addEventListener("input", () => ($("ai-code-submit").disabled = aiBusy || !$("ai-code").value.trim()));
  $("ai-code-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = $("ai-code").value.trim();
    if (!code) return;
    if ((await aiRun(() => api.invoke("aiSubmitCode", "claude", code), "Could not submit that code. Check it and retry.")).ok) {
      $("ai-code").value = "";
      aiSubmitted = true;
      rerenderAi();
    }
  });
  $("ai-key-input").addEventListener("input", () => ($("ai-key-submit").disabled = aiBusy || !$("ai-key-input").value.trim()));
  $("ai-key-step").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = aiStep;
    const key = $("ai-key-input").value.trim();
    if (!id || !key) return;
    await aiFinish(id, await aiRun(() => api.invoke("aiSaveKey", id, key), "Could not save the API key. Please retry."));
  });
  $("ai-local-url").addEventListener("input", () => ($("ai-local-submit").disabled = aiBusy || !$("ai-local-url").value.trim()));
  $("ai-local-step").addEventListener("submit", async (e) => {
    e.preventDefault();
    await aiFinish("local", await aiRun(() => api.invoke("aiConnectLocal", $("ai-local-url").value.trim()), "Could not connect to the local model server. Please retry."));
  });

  // ---- theme: the sidebar toggle flips between light and dark ----
  function renderThemeToggle() {
    const light = !document.documentElement.classList.contains("dark");
    const label = light ? "Switch to dark mode" : "Switch to light mode";
    $("btn-theme").title = label;
    $("btn-theme").setAttribute("aria-label", label);
    $("theme-icon").setAttribute("href", light ? "#i-moon" : "#i-sun");
  }
  $("btn-theme").addEventListener("click", () => {
    window.phTheme.set(document.documentElement.classList.contains("dark") ? "light" : "dark");
    renderThemeToggle();
  });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", renderThemeToggle);
  renderThemeToggle();

  async function refresh() {
    try {
      state = await api.invoke("state");
      stateAt = Date.now();
      render();
      document.body.classList.remove("booting");
    } catch (e) {
      showError(e);
    }
  }

  // ================= wiring =================
  for (const li of $("stepper").children) {
    li.querySelector("button").addEventListener("click", () => {
      viewStep = li.dataset.step;
      if (viewStep === "phone" && state && state.setup.ready) phoneStage = "connect";
      render();
    });
  }
  const goPhone = (stage) => { phoneStage = stage; render(); };
  for (const b of document.querySelectorAll("[data-platform]")) b.addEventListener("click", () => {
    if (state && state.platform !== b.dataset.platform) call("setPlatform", b.dataset.platform);
  });
  for (const b of $("ios-control-seg").children) b.addEventListener("click", () => {
    if (state && state.settings.iosControl !== b.dataset.control) call("setIosControl", b.dataset.control);
  });
  $("btn-platform-next").addEventListener("click", () => goPhone(state && state.platform === "ios" ? "signing" : "connect"));
  $("btn-signing-back").addEventListener("click", () => goPhone("platform"));
  $("btn-phone-change").addEventListener("click", () => goPhone(state && state.platform === "ios" ? "signing" : "platform"));
  $("btn-phone-continue").addEventListener("click", () => { viewStep = null; render(); });
  $("btn-sharing-back").addEventListener("click", () => { viewStep = "phone"; phoneStage = "connect"; render(); });
  $("btn-sharing-next").addEventListener("click", () => { viewStep = null; render(); });
  $("btn-help").addEventListener("click", () => $("help-dialog").showModal());
  $("help-close").addEventListener("click", () => $("help-dialog").close());

  $("btn-stop").addEventListener("click", () => call("stop"));
  $("btn-clear-stop").addEventListener("click", () => call("clearStop"));
  $("btn-takeover").addEventListener("click", async () => {
    const r = await call("takeover");
    if (r && !r.ok) showError(new Error(r.message));
  });
  $("btn-release").addEventListener("click", () => call("releaseTakeover"));
  $("btn-resume").addEventListener("click", () => call("resumeAfterCrash"));
  $("btn-refresh").addEventListener("click", busy($("btn-refresh"), () => call("refreshScreen"), "Looking…"));
  $("btn-restart-runner").addEventListener("click", busy($("btn-restart-runner"), () => call("restartRunner"), "Reconnecting…"));
  $("btn-verify").addEventListener("click", busy($("btn-verify"), () => call("verifySetupStep"), "Checking…"));
  $("btn-awake").addEventListener("click", busy($("btn-awake"), () => call("keepScreenAwake")));
  $("btn-checks").addEventListener("click", () => call("runSharingChecks"));
  $("btn-auto-sharing").addEventListener("click", busy($("btn-auto-sharing"), () => call("autoSetupSharing")));
  $("btn-ts-auto").addEventListener("click", busy($("btn-ts-auto"), () => call("autoSetupSharing")));
  $("btn-start").addEventListener("click", busy($("btn-start"), async () => {
    viewStep = null;
    rulesOpen = false;
    frameAt = null;
    await call("startRoom");
  }, "Starting…"));
  $("btn-end").addEventListener("click", async () => {
    if (await confirmDialog("Close the room?", "Friends lose the link and can no longer act on the phone.", "Close room")) call("endRoom");
  });
  $("btn-copy").addEventListener("click", () => {
    navigator.clipboard.writeText($("room-link").value).catch(() => { $("room-link").select(); document.execCommand("copy"); });
    $("copy-label").textContent = "Copied";
    setTimeout(() => ($("copy-label").textContent = "Copy link"), 1500);
  });
  $("btn-open-viewer").addEventListener("click", () => call("joinRoom", $("room-link").value));
  $("btn-live-history").addEventListener("click", () => show("history"));
  $("btn-proof").addEventListener("click", () => loadProof());
  $("btn-edit-rules").addEventListener("click", () => { rulesOpen = true; render(); });
  $("btn-rules-done").addEventListener("click", () => { rulesOpen = false; render(); });
  $("chat-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = $("chat-input").value.trim();
    if (!text) return;
    try {
      await api.invoke("sendChat", text);
      $("chat-input").value = "";
    } catch (err) {
      showError(err);
    }
    refresh();
  });

  // ---- join a room ----
  const dialog = $("join-dialog");
  $("btn-join").addEventListener("click", () => {
    $("join-error").hidden = true;
    $("join-link").value = "";
    dialog.showModal();
    $("join-link").focus();
  });
  $("join-cancel").addEventListener("click", () => dialog.close());
  $("join-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api.invoke("joinRoom", $("join-link").value);
      dialog.close();
    } catch (err) {
      $("join-error").textContent = errorText(err);
      $("join-error").hidden = false;
    }
  });

  // ---- signing ----
  $("pane-signing").addEventListener("input", () => { signingDirty = true; render(); });
  $("team-dialog").addEventListener("close", () => render());
  $("team-cancel").addEventListener("click", () => $("team-dialog").close());
  $("team-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const v = $("team-custom").value.trim().toUpperCase();
    if (!/^[A-Z0-9]{10}$/.test(v)) {
      $("team-error").textContent = "A Team ID is 10 letters and numbers, like ABCDE12345.";
      $("team-error").hidden = false;
      return;
    }
    const g = state && state.setup.signing;
    if (g) pickTeam(g, v);
    $("team-dialog").close();
  });
  $("pane-signing").addEventListener("submit", async (e) => {
    e.preventDefault();
    await call("setSigningInfo", $("team-id").value, $("bundle-id").value);
    const g = state && state.setup.signing;
    if (g && g.teamId === $("team-id").value.trim().toUpperCase() && g.bundleId === $("bundle-id").value.trim()) signingDirty = false;
    if (state && !state.setup.needsSigningInfo) goPhone("connect");
  });
  $("btn-bundle-suggest").addEventListener("click", () => {
    signingDirty = true;
    $("bundle-id").value = $("btn-bundle-suggest").dataset.value || "";
    render();
  });
  $("btn-teams-refresh").addEventListener("click", busy($("btn-teams-refresh"), () => call("refreshSigningTeams"), "Looking…"));

  // ---- sharing token: saved as soon as a whole token is pasted or typed ----
  const NGROK_TOKEN = /^[A-Za-z0-9_-]{20,200}$/;
  function tokenError(text) {
    $("ngrok-token-error").textContent = text || "";
    $("ngrok-token-error").hidden = !text;
  }
  async function saveToken(showInvalid) {
    clearTimeout(tokenTimer);
    const input = $("ngrok-token-input");
    const value = input.value.trim();
    if (!value) return tokenError("");
    if (!NGROK_TOKEN.test(value)) {
      if (showInvalid) tokenError("That does not look like an ngrok auth token. Copy it again from the ngrok dashboard.");
      return;
    }
    if (value === tokenSaving) return;
    tokenSaving = value;
    tokenError("");
    try {
      if (await call("saveProviderToken", "ngrok", value)) {
        if (input.value.trim() === value) input.value = "";
        showBanner("ngrok token saved, encrypted on this Mac. Checking it now…", 4000);
      }
    } finally {
      tokenSaving = "";
    }
  }
  $("ngrok-token").addEventListener("submit", (e) => { e.preventDefault(); saveToken(true); });
  $("ngrok-token-input").addEventListener("paste", () => setTimeout(() => saveToken(true), 0));
  $("ngrok-token-input").addEventListener("input", () => {
    tokenError("");
    clearTimeout(tokenTimer);
    tokenTimer = setTimeout(() => saveToken(false), 600);
  });
  $("ngrok-token-input").addEventListener("change", () => saveToken(true));

  // Live clocks: turn countdown, "started" and frame age; the mirror polls once a second.
  let ticks = 0;
  setInterval(() => {
    // Friends joining and leaving have no change event; refresh every 2 s while live.
    if (state && state.room.active && ++ticks % 2 === 0 && !document.hidden) void refresh();
    tickTurn();
    updateMirrorCap();
    void pollMirror();
  }, 1000);

  api.onChanged(() => refresh());
  const saved = sessionStorage.getItem("ph-view");
  show(saved === "history" || saved === "settings" ? saved : "room");
  refresh();
})();
