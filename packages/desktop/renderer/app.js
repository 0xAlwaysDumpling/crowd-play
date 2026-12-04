// Host UI. All data is rendered with textContent; nothing from the main process is parsed as HTML.
"use strict";
(() => {
  const api = window.phoneHarness;
  const $ = (id) => document.getElementById(id);
  const el = (tag, props = {}, ...children) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") n.className = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n[k] = v;
    }
    for (const c of children) if (c !== null && c !== undefined) n.append(c instanceof Node ? c : String(c));
    return n;
  };
  let state = null;
  let signingDirty = false;
  let tokenFocused = false;
  /** True once the Host types in the token field, so renders keep their input. */
  /** The last token sent to be saved, so a paste and the input after it save once. */
  let tokenSaving = "";
  let tokenTimer = null;
  /** The newest automatic-check toast already shown. */
  let lastToastAt = 0;
  let bannerTimer = null;
  /** A done step the Host reopened from the stepper, or null to show the first unfinished one. */
  let viewStep = null;
  const STEPS = ["phone", "sharing", "start"];
  /** Which screen of Step 1 is showing: "platform", "signing" (iPhone only) or "connect". Null until the first state arrives. */
  let phoneStage = null;
  let lastProofLoad = 0;

  // ---- views: home (host flow or live room), settings, history ----
  const views = ["home", "settings", "history"];
  function show(view) {
    for (const v of views) {
      const sec = document.querySelector(`[data-view="${v}"]`);
      if (sec) sec.hidden = v !== view;
    }
    $("nav-settings").toggleAttribute("aria-current", view === "settings");
    $("nav-history").toggleAttribute("aria-current", view === "history");
    if (view === "history") loadProof($("proof"), 100);
    if (view === "settings") loadUsage();
    sessionStorage.setItem("ph-view", view);
  }
  $("btn-home").addEventListener("click", () => show("home"));
  $("nav-settings").addEventListener("click", () => show("settings"));
  $("nav-history").addEventListener("click", () => show("history"));
  for (const b of document.querySelectorAll("[data-back]")) b.addEventListener("click", () => show("home"));
  show(sessionStorage.getItem("ph-view") || "home");

  function showBanner(text, ms) {
    const b = $("banner");
    b.textContent = text;
    b.hidden = false;
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => (b.hidden = true), ms);
  }
  function showError(e) {
    showBanner(e && e.message ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(e), 8000);
  }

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

  function busy(button, fn) {
    return async () => {
      button.disabled = true;
      const label = button.textContent;
      button.textContent = "Working…";
      try { await fn(); } finally { button.textContent = label; button.disabled = false; render(); }
    };
  }

  const callout = (cls, title, body) => el("div", { class: "callout " + cls }, el("strong", {}, title), body);
  function setPill(id, cls, text) {
    const p = $(id);
    p.className = "pill" + (cls ? " " + cls : "");
    p.textContent = text;
  }
  const phoneName = (s) => (s.setup.summary ? s.setup.summary.replace(/^Your phone is ready: /, "").replace(/\.$/, "") : null);
  const providerName = (s) => (s.sharing.offered.find((p) => p.id === s.sharing.selected) || {}).displayName || null;

  /** One step card. Only the shown step is visible; the stepper above holds the rest. */
  function stepState(id, { done, shown }) {
    const card = $(id);
    card.hidden = !shown;
    card.classList.toggle("done", done);
    card.classList.toggle("current", shown);
  }
  /** The top stepper: done steps get a check and can be reopened; later steps wait. */
  function renderStepper(shown, done, reachable) {
    for (const li of $("host-stepper").children) {
      const step = li.dataset.step;
      li.classList.toggle("done", done[step]);
      li.classList.toggle("current", step === shown);
      li.querySelector(".dot-num").textContent = done[step] ? "✓" : String(STEPS.indexOf(step) + 1);
      const b = li.querySelector("button");
      b.disabled = !reachable[step];
      if (step === shown) b.setAttribute("aria-current", "step");
      else b.removeAttribute("aria-current");
    }
  }

  function render() {
    if (!state) return;
    const s = state;
    const live = s.room.active;

    // ---- header ----
    // STOP only matters while friends can act on the phone; Clear STOP shows whenever it is on.
    $("btn-stop").hidden = !live || s.controls.stop;
    $("btn-clear-stop").hidden = !s.controls.stop;
    $("host-flow").hidden = live;
    $("live-room").hidden = !live;

    if (live) renderLive(s);
    else renderFlow(s);
    renderRules(s, live);
    renderSettings(s);
  }

  // ================= host flow =================
  function renderFlow(s) {
    const phoneDone = s.setup.ready;
    const shareDone = s.sharing.ready;
    const currentStep = !phoneDone ? "phone" : !shareDone ? "sharing" : "start";
    const done = { phone: phoneDone, sharing: shareDone, start: false };
    const reachable = { phone: true, sharing: phoneDone, start: phoneDone && shareDone };
    // Follow the first unfinished step unless the Host reopened an earlier one that is still reachable.
    if (viewStep && (!reachable[viewStep] || viewStep === currentStep)) viewStep = null;
    const shown = viewStep || currentStep;
    renderStepper(shown, done, reachable);

    // ---- step 1: phone ----
    stepState("step-phone", { done: phoneDone, shown: shown === "phone" });
    $("phone-summary").textContent = phoneDone ? phoneName(s) || "Ready" : s.platform === "android" ? "Android" : "iPhone";
    for (const r of document.querySelectorAll("input[name=platform]")) r.checked = r.value === s.platform;
    // Start a returning host where they left off: on "connect" once checks have begun or signing is saved.
    if (phoneStage === null) {
      const started = s.setup.steps.some((st) => st.done);
      phoneStage = started || (s.platform === "ios" && !s.setup.needsSigningInfo) ? "connect" : "platform";
    }
    if (phoneStage === "signing" && s.platform !== "ios") phoneStage = "connect";
    // The iPhone checks cannot pass without signing info, so send the host back for it.
    if (phoneStage === "connect" && s.platform === "ios" && s.setup.needsSigningInfo && !phoneDone) phoneStage = "signing";
    // Back sits in the step header, only while the step is open past its first screen.
    const phoneOpen = shown === "phone";
    $("btn-phone-back").hidden = !phoneOpen || phoneStage === "platform";
    // Past the first screen the Back chevron stands in for the step number.
    $("step-phone").querySelector(".step-num").hidden = !$("btn-phone-back").hidden;
    $("phone-pane-platform").hidden = phoneStage !== "platform";
    $("phone-pane-connect").hidden = phoneStage !== "connect";
    renderSigning(s);
    $("signing").hidden = phoneStage !== "signing" || !s.setup.signing;
    $("setup-steps").replaceChildren(...s.setup.steps.map((st, i) =>
      el("li", { class: st.done ? "done" : st.current ? "current" : "" }, el("span", { class: "num" }, st.done ? "✓" : String(i + 1)), st.label)));
    const current = s.setup.steps.find((st) => st.current);
    $("setup-now").hidden = !current;
    $("setup-now-title").textContent = current ? "Now: " + current.label : "";
    $("setup-instructions").replaceChildren(...s.setup.instructions.map((line) => el("li", {}, line)));
    $("setup-auto").hidden = !s.setup.autoChecking;
    $("setup-failure").hidden = !s.setup.failure;
    if (s.setup.failure) $("setup-failure").replaceChildren(el("strong", {}, "Not yet"), s.setup.failure.correctiveAction);
    $("setup-summary").hidden = !s.setup.summary;
    $("setup-summary").textContent = s.setup.summary || "";
    $("btn-verify").hidden = phoneDone || s.setup.autoChecking;
    const awake = s.setup.screenAwake;
    $("awake-box").hidden = !awake || awake.stayOn;
    if (awake && !awake.stayOn) {
      const secs = awake.timeoutMs ? Math.round(awake.timeoutMs / 1000) : null;
      $("awake-text").textContent = `Your phone locks after ${secs ? secs + " seconds" : "a short time"} without a touch, which pauses the room. This turns on Developer options > Stay awake, so the screen stays on while the phone charges. You can turn it off there later.`;
    }

    // ---- step 2: sharing ----
    stepState("step-sharing", { done: shareDone, shown: shown === "sharing" });
    $("sharing-summary").textContent = shareDone ? `${providerName(s)} · all five checks passed` : !phoneDone ? "After your phone is connected" : providerName(s) || "Not chosen yet";
    $("not-validated").textContent = s.sharing.notValidated.map((o) => `${o.label}: ${o.note.toLowerCase()}`).join(" · ");
    setPill("sharing-pill", shareDone ? "ok" : s.sharing.state === "failed" ? "bad" : s.sharing.selected ? "wait" : "",
      shareDone ? "Ready" : s.sharing.state === "failed" ? "Check failed" : "Not checked");
    $("provider-steps").replaceChildren(...s.sharing.steps.map((st) =>
      el("li", {}, el("strong", {}, st.title + ". "), st.instructions, st.helpUrl ? el("a", { href: st.helpUrl, target: "_blank", rel: "noopener" }, " Open help") : null)));
    renderNgrok(s);
    const auto = s.sharing.autoSetup;
    $("auto-sharing").hidden = !auto;
    $("auto-sharing").textContent = auto ? (auto.running ? "⏳ " : "") + auto.message : "";
    $("btn-auto-sharing").disabled = !s.sharing.canAutoSetup || !!(auto && auto.running && !auto.needsToken);
    if (auto && auto.needsToken && !tokenFocused) {
      tokenFocused = true;
      $("ngrok-token-input").focus();
    }
    if (!auto || !auto.needsToken) tokenFocused = false;
    $("checks").replaceChildren(...s.sharing.checks.map((c) =>
      el("li", { class: c.passed ? "pass" : "fail" }, el("span", { class: "mark" }, c.passed ? "✓" : "✗"), el("span", {}, c.label, c.detail ? el("span", { class: "detail" }, " — " + c.detail) : null))));
    $("sharing-guidance").replaceChildren(...s.sharing.guidance.map((g) => callout("", g.title, g.correctiveAction)));

    // ---- step 3: start ----
    stepState("step-start", { done: false, shown: shown === "start" });
    $("start-summary").textContent = phoneDone && shareDone ? "Everything is ready." : "After the first two steps";
    $("crash-box").hidden = !s.controls.crash;
    $("btn-start").disabled = !phoneDone || !shareDone || s.controls.crash;
  }

  /**
   * ngrok: "Set up for me" only while ngrok is not installed; otherwise the token list
   * and a field that saves a pasted token. Tokens never reach this window, only labels.
   */
  function renderNgrok(s) {
    const n = s.sharing.ngrok;
    const live = s.room.active;
    const notInstalled = n.installed === false;
    $("ngrok-install").hidden = !notInstalled;
    $("ngrok-tokens-box").hidden = n.tokens.length === 0;
    $("ngrok-token-label").textContent = n.tokens.length ? "Add another token" : "Ngrok Auth Token";
    $("ngrok-token-input").disabled = live;
    $("ngrok-tokens").replaceChildren(...n.tokens.map((t) =>
      el("label", { class: "choice" },
        el("input", { type: "radio", name: "ngrok-token", value: t.id, checked: t.id === n.activeTokenId, disabled: live || s.sharing.checking,
          onchange: () => call("selectNgrokToken", t.id) }),
        el("span", { class: "mono" }, t.label),
        t.source === "saved"
          ? el("button", { type: "button", class: "btn ghost sm", disabled: live, textContent: "Remove",
              onclick: (e) => {
                e.preventDefault();
                if (confirm(`Remove the ngrok token ${t.label.replace(/^Token /, "")}?`)) call("removeNgrokToken", t.id);
              } })
          : null)));
    const c = $("btn-checks");
    c.hidden = notInstalled;
    if (!c.dataset.busy) c.textContent = s.sharing.checking ? "Checking…" : "Check";
    c.disabled = !s.sharing.selected || s.sharing.checking || live || !n.activeTokenId;
    const t = s.sharing.toast;
    if (t && t.at > lastToastAt) {
      lastToastAt = t.at;
      if (Date.now() - t.at < 60_000) showBanner(t.message, 8000);
    }
  }
  /** Selects a team and moves a suggested bundle id along with it. */
  function pickTeam(g, teamId) {
    signingDirty = true;
    const b = $("bundle-id").value;
    if (!b || b === g.bundleBase || b.startsWith(g.bundleBase + ".")) $("bundle-id").value = `${g.bundleBase}.${teamId.toLowerCase()}`;
    $("team-id").value = teamId;
    render();
  }
  function openTeamDialog(value) {
    $("team-error").hidden = true;
    $("team-custom").value = value || "";
    $("team-dialog").showModal();
    $("team-custom").focus();
  }
  function renderSigning(s) {
    const g = s.setup.signing;
    $("signing").hidden = !g;
    if (!g) return;
    const saved = !!(g.teamId && g.bundleId);
    setPill("signing-pill", saved ? "ok" : "wait", saved ? "Saved" : "Needed");
    if (!signingDirty) {
      $("team-id").value = g.teamId || (g.teams.length === 1 ? g.teams[0].teamId : "");
      $("bundle-id").value = g.bundleId || g.suggestedBundleId;
    }
    const current = $("team-id").value.trim().toUpperCase();
    const suggestion = /^[A-Z0-9]{10}$/.test(current) ? `${g.bundleBase}.${current.toLowerCase()}` : g.suggestedBundleId;
    // One card per team found on this Mac, then a last card for typing a Team ID.
    const found = g.teams.some((t) => t.teamId === current);
    const custom = !found && /^[A-Z0-9]{10}$/.test(current) ? current : "";
    $("team-picker").replaceChildren(
      ...g.teams.map((t) =>
        el("label", { class: "choice" },
          el("input", { type: "radio", name: "team", value: t.teamId, checked: t.teamId === current, onchange: () => pickTeam(g, t.teamId) }),
          el("span", {}, t.name, el("small", { class: "mono" }, `${t.teamId} · expires ${new Date(t.expires).toLocaleDateString()}`)))),
      el("label", { class: "choice" },
        el("input", { type: "radio", name: "team", value: "", checked: !!custom, onchange: () => openTeamDialog(custom) }),
        el("span", {}, custom ? "Other team" : "Enter a Team ID",
          el("small", { class: custom ? "mono" : "" }, custom ? `${custom} · click to change` : "Type one in yourself"))),
    );
    // Reopen the dialog when the selected "Other team" card is clicked again.
    const otherCard = $("team-picker").lastElementChild;
    if (custom) otherCard.addEventListener("click", (e) => { e.preventDefault(); openTeamDialog(custom); });
    $("team-found").hidden = g.teams.length > 0;
    $("btn-bundle-suggest").hidden = $("bundle-id").value === suggestion;
    $("btn-bundle-suggest").dataset.value = suggestion;
  }

  // ================= live room =================
  function renderLive(s) {
    $("room-status").textContent = s.controls.blocked ? `Paused: ${s.controls.blocked}` : "Send the link to your friends. They open it in any browser.";
    setPill("room-pill", s.controls.stop ? "bad" : s.controls.blocked ? "wait" : "ok", s.controls.stop ? "STOP" : s.controls.blocked ? "Paused" : "Live");
    if ($("room-link").value !== (s.room.link || "")) $("room-link").value = s.room.link || "";
    $("viewer-count").textContent = String(s.room.viewers);
    $("live-phone").textContent = phoneName(s) || "Phone";
    $("live-share").textContent = providerName(s) || "";
    $("ownership").textContent = s.controls.ownership;
    $("blocked").textContent = s.controls.blocked ? `Paused: ${s.controls.blocked}` : "Actions are open.";
    $("btn-takeover").hidden = s.controls.takeover;
    $("btn-release").hidden = !s.controls.takeover;
    $("recovery").replaceChildren(...s.recovery.guidance.map((g) => callout(g.failed === "crash" ? "bad" : "", g.title, g.correctiveAction)));
    // Keep the recent-actions list fresh without hammering the main process.
    if (Date.now() - lastProofLoad > 3000) loadProof($("live-proof"), 5);
  }

  async function loadProof(list, limit) {
    lastProofLoad = Date.now();
    let items = [];
    try {
      items = (await api.invoke("proofHistory", limit)) || [];
    } catch (e) {
      showError(e);
    }
    list.replaceChildren(...(items.length ? items.map((p) => {
      const imgs = ["beforeImage", "afterImage"].filter((k) => p[k]).map((k) =>
        el("img", { alt: k === "beforeImage" ? "Before" : "After", src: "data:" + (p[k].startsWith("iVBOR") ? "image/png" : "image/jpeg") + ";base64," + p[k] }));
      const ms = p.elapsedMs === null ? "" : `${(p.elapsedMs / 1000).toFixed(1)} s`;
      const cls = { succeeded: "ok", failed: "bad", uncertain: "wait" }[p.result] || "";
      const label = { succeeded: "Done", failed: "Did not work", uncertain: "Not sure" }[p.result] || p.result;
      return el("li", {},
        el("div", { class: "top" }, el("span", { class: "pill " + cls }, label), el("span", {}, p.description), el("span", { class: "small mono" }, `${new Date(p.timestamp).toLocaleTimeString()}  ${ms}`)),
        list.id === "proof" && imgs.length ? el("div", {}, ...imgs) : null);
    }) : [el("li", { class: "small" }, "No actions yet.")]));
  }

  // ================= room rules (Step 3, and the live room) =================
  function renderRules(s, live) {
    // One form: it sits in Step 3 before the room starts and in the live room after.
    const slot = $(live ? "rules-slot-live" : "rules-slot-start");
    if ($("room-rules").parentElement !== slot) slot.append($("room-rules"));
    const st = s.settings;
    for (const r of document.querySelectorAll("input[name=mode]")) r.checked = r.value === st.admissionMode;
    for (const r of document.querySelectorAll("input[name=vis]")) r.checked = r.value === st.proofVisibility;
    for (const c of document.querySelectorAll("input[name=allowed]")) c.checked = st.allowedActions.includes(c.value);
    if (document.activeElement !== $("turn")) $("turn").value = Math.round(st.turnDurationMs / 1000);
    $("turn-field").hidden = st.admissionMode !== "turn";
    const aiBox = document.querySelector("input[name=allowed][value=agent-task]");
    const using = AI_INFO[st.aiProvider];
    aiBox.disabled = !s.ai.configured;
    if (!s.ai.configured) aiBox.checked = false;
    else aiBox.checked = aiBox.checked && st.aiEnabled;
    $("ai-action-hint").textContent = s.ai.configured ? (using ? `Uses ${using.name}` : "") : "Connect an AI with the plug button first";
  }

  // ================= settings and status =================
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

  function renderSettings(s) {
    const st = s.settings;
    $("keep-history").setAttribute("aria-checked", String(st.keepHistory));
    $("keep-screenshots").setAttribute("aria-checked", String(st.keepScreenshots));
    $("keep-screenshots").disabled = !st.keepHistory;
    $("history-days").value = String(st.historyDays);
    $("history-days").disabled = !st.keepHistory;
    renderAi(s);
    renderThemeToggle();
    $("limits").replaceChildren(...s.limits.map((l) => el("li", {}, l)));
    $("adapters").textContent = `Phone connections: ${s.adapters.join(", ")}.`;
    $("notices").replaceChildren(...(s.notices.length ? s.notices.map((n) =>
      el("li", { class: n.level }, el("time", {}, new Date(n.at).toLocaleTimeString()), n.message)) : [el("li", { class: "small" }, "No messages.")]));
  }

  // ---- Connect your AI: bottom-left plug button and dialog ----
  const PLAN = "Your plan's usage limits apply.";
  const AI_INFO = {
    chatgpt: { name: "ChatGPT", mark: "m-openai", kind: "cli", about: `Use your ChatGPT subscription. ${PLAN}`, missing: "Not installed. Install Codex CLI." },
    claude: { name: "Claude", mark: "m-claude", kind: "cli", about: `Use your Claude subscription. ${PLAN}`, missing: "Not installed. Install Claude Code CLI." },
    antigravity: { name: "Antigravity", mark: "m-antigravity", kind: "cli", about: "Sign in with Google. Uses your Antigravity plan limits.", missing: "Not installed. Install Antigravity CLI." },
    grok: { name: "Grok", mark: "m-grok", kind: "cli", about: "Connect with your Grok account.", missing: "Install the Grok CLI on macOS." },
    opencode: { name: "OpenCode Zen", mark: "m-opencode", kind: "key", about: "Use your OpenCode Zen key. Usage is billed by OpenCode.", missing: "Not installed. Install OpenCode.",
      notice: "Use your OpenCode Zen API key. Validation sends a tiny test request that may incur a small charge. The key is saved encrypted on this Mac." },
    openrouter: { name: "OpenRouter", mark: "m-openrouter", kind: "key", about: "Use your OpenRouter key for hundreds of models. Usage is billed by OpenRouter.", missing: "Not installed. Install OpenCode.",
      notice: "Use your OpenRouter API key. Validation only reads the key's limits and costs nothing. Usage is billed by OpenRouter. The key is saved encrypted on this Mac." },
    local: { name: "Local model", mark: "m-local", kind: "local", about: "Use Ollama, LM Studio or another server on this computer.", missing: "Not installed. Install OpenCode." },
  };
  const AI_ORDER = ["chatgpt", "claude", "antigravity", "grok", "opencode", "openrouter", "local"];
  /** The provider whose setup step is showing, or null for the provider list. */
  let aiStep = null;
  let aiSubmitted = false;
  let aiBusy = false;
  const svgUse = (id, cls) => {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", cls);
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(ns, "use");
    use.setAttribute("href", "#" + id);
    svg.append(use);
    return svg;
  };
  function aiMessage(text) {
    $("ai-message").textContent = text || "";
    $("ai-message").hidden = !text;
  }
  function renderAi(s) {
    const subs = s.ai.subscriptions || [];
    $("sb-ai-dot").hidden = !subs.some((a) => a.status === "connected");
    if ($("ai-dialog").open) renderAiDialog(subs);
  }
  function renderAiDialog(subs) {
    const byId = Object.fromEntries(subs.map((a) => [a.provider, a]));
    const current = aiStep ? byId[aiStep] : null;
    const info = aiStep ? AI_INFO[aiStep] : null;
    // A sign-in that finished while its step was showing: done.
    if (info && info.kind === "cli" && current && current.status === "connected") {
      const name = info.name;
      aiStep = null;
      $("ai-dialog").close();
      showBanner(`${name} is connected.`, 4000);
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
        const text = el("span", {},
          el("span", { class: "name" }, inf.name, isOn ? el("span", { class: "connected" }, "Connected") : null),
          el("span", { class: "desc" }, a.installed === false ? inf.missing : inf.about));
        const row = el("div", { role: "listitem" });
        if (isOn) {
          row.append(el("div", { class: "row-menu-item" }, svgUse(inf.mark, "mark " + id), text,
            el("button", { type: "button", class: "btn outline sm disconnect", disabled: aiBusy, ariaLabel: `Disconnect ${inf.name}`, onclick: () => aiDisconnect(id) }, "Disconnect")));
        } else {
          row.append(el("button", { type: "button", class: "row-menu-item", disabled: aiBusy || a.installed === false, onclick: () => aiBegin(id) }, svgUse(inf.mark, "mark " + id), text));
        }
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
    // Antigravity has no code or link: agy opens Google sign-in itself.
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
  /** Key and local steps report their own result; on success the dialog closes. */
  async function aiFinish(id, result) {
    if (!result.ok) return;
    if (result.value && result.value.ok) {
      aiStep = null;
      $("ai-key-input").value = "";
      $("ai-dialog").close();
      showBanner(`${AI_INFO[id].name} is connected.`, 4000);
    } else aiMessage((result.value && result.value.message) || "Validation failed. Please retry.");
  }
  $("sb-ai").addEventListener("click", () => {
    aiStep = null;
    aiMessage("");
    $("ai-dialog").showModal();
    rerenderAi();
  });
  $("ai-back").addEventListener("click", () => void aiBack(false));
  $("ai-close").addEventListener("click", () => (aiStep ? void aiBack(true) : $("ai-dialog").close()));
  // Esc: cancel any sign-in in progress before closing.
  $("ai-dialog").addEventListener("cancel", (e) => {
    if (!aiStep) return;
    e.preventDefault();
    if (!aiBusy) void aiBack(true);
  });
  // Click outside the dialog (on the backdrop) closes it, cancelling any sign-in like Esc.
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

  async function refresh() {
    try {
      state = await api.invoke("state");
      render();
      document.body.classList.remove("booting");
    } catch (e) {
      showError(e);
    }
  }

  // ================= wiring =================
  for (const r of document.querySelectorAll("input[name=platform]")) r.addEventListener("change", () => call("setPlatform", r.value));
  for (const li of $("host-stepper").children) {
    li.querySelector("button").addEventListener("click", () => { viewStep = li.dataset.step; render(); });
  }
  // ---- Step 1 screens ----
  const goPhone = (stage) => { phoneStage = stage; render(); };
  $("btn-platform-next").addEventListener("click", () => goPhone(state && state.platform === "ios" ? "signing" : "connect"));
  $("btn-phone-back").addEventListener("click", () =>
    goPhone(phoneStage === "connect" && state && state.platform === "ios" ? "signing" : "platform"));
  // ---- room rules: each change saves right away ----
  for (const r of document.querySelectorAll("input[name=mode]")) r.addEventListener("change", () => call("updateSettings", { admissionMode: r.value }));
  for (const r of document.querySelectorAll("input[name=vis]")) r.addEventListener("change", () => call("updateSettings", { proofVisibility: r.value }));
  // "Ask the AI" also turns AI on or off: there is no separate switch.
  for (const c of document.querySelectorAll("input[name=allowed]")) c.addEventListener("change", () => {
    const allowedActions = [...document.querySelectorAll("input[name=allowed]:checked")].map((x) => x.value);
    call("updateSettings", c.value === "agent-task" ? { allowedActions, aiEnabled: c.checked } : { allowedActions });
  });
  $("turn").addEventListener("change", () => {
    const secs = Math.min(600, Math.max(5, Math.round(Number($("turn").value) || 30)));
    $("turn").value = secs;
    call("updateSettings", { turnDurationMs: secs * 1000 });
  });
  $("room-rules").addEventListener("submit", (e) => e.preventDefault());

  $("btn-stop").addEventListener("click", () => call("stop"));
  $("btn-clear-stop").addEventListener("click", () => call("clearStop"));
  $("btn-takeover").addEventListener("click", async () => {
    const r = await call("takeover");
    if (r && !r.ok) showError(new Error(r.message));
  });
  $("btn-release").addEventListener("click", () => call("releaseTakeover"));
  $("btn-resume").addEventListener("click", () => call("resumeAfterCrash"));
  $("btn-refresh").addEventListener("click", () => call("refreshScreen"));
  $("btn-restart-runner").addEventListener("click", busy($("btn-restart-runner"), () => call("restartRunner")));
  $("btn-verify").addEventListener("click", busy($("btn-verify"), () => call("verifySetupStep")));
  $("btn-awake").addEventListener("click", busy($("btn-awake"), () => call("keepScreenAwake")));
  $("btn-checks").addEventListener("click", async () => {
    const b = $("btn-checks");
    b.dataset.busy = "1";
    b.disabled = true;
    b.textContent = "Checking…";
    try { await call("runSharingChecks"); } finally { delete b.dataset.busy; render(); }
  });
  $("btn-auto-sharing").addEventListener("click", busy($("btn-auto-sharing"), () => call("autoSetupSharing")));
  $("btn-start").addEventListener("click", busy($("btn-start"), async () => {
    viewStep = null;
    await call("startRoom");
  }));
  $("btn-end").addEventListener("click", busy($("btn-end"), () => call("endRoom")));
  $("btn-copy").addEventListener("click", () => {
    $("room-link").select();
    navigator.clipboard.writeText($("room-link").value).catch(() => document.execCommand("copy"));
  });
  $("btn-open-viewer").addEventListener("click", () => call("joinRoom", $("room-link").value));
  $("btn-live-history").addEventListener("click", () => show("history"));
  $("btn-proof").addEventListener("click", () => loadProof($("proof"), 100));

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
      $("join-error").textContent = err && err.message ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err);
      $("join-error").hidden = false;
    }
  });

  // ---- signing ----
  $("signing").addEventListener("input", () => (signingDirty = true));
  // Closing the Team ID dialog without a value puts the previous selection back.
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
  $("btn-signing-help").addEventListener("click", () => $("signing-help-dialog").showModal());
  $("signing-help-close").addEventListener("click", () => $("signing-help-dialog").close());
  $("signing").addEventListener("submit", async (e) => {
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
  /** Placeholder team cards while the keychain is read again; render() replaces them. */
  function teamPickerSkeleton() {
    const card = () => el("div", { class: "choice sk-choice" },
      el("span", { class: "skeleton sk-circle", ariaHidden: "true" }),
      el("div", { class: "sk-stack" }, el("span", { class: "skeleton sk-line", ariaHidden: "true" }), el("span", { class: "skeleton sk-line-sm", ariaHidden: "true" })));
    $("team-picker").setAttribute("aria-busy", "true");
    $("team-picker").replaceChildren(card(), card());
    $("team-found").hidden = true;
  }
  $("btn-teams-refresh").addEventListener("click", busy($("btn-teams-refresh"), async () => {
    teamPickerSkeleton();
    try { await call("refreshSigningTeams"); } finally { $("team-picker").removeAttribute("aria-busy"); }
  }));
  for (const b of document.querySelectorAll(".info-tag")) {
    b.addEventListener("click", () => b.setAttribute("aria-expanded", String(b.getAttribute("aria-expanded") !== "true")));
    b.addEventListener("blur", () => b.setAttribute("aria-expanded", "false"));
  }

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
  // ---- settings: history and data (each change saves right away) ----
  const flip = (id) => $(id).getAttribute("aria-checked") !== "true";
  $("keep-history").addEventListener("click", () => call("updateSettings", { keepHistory: flip("keep-history") }));
  $("keep-screenshots").addEventListener("click", () => call("updateSettings", { keepScreenshots: flip("keep-screenshots") }));
  $("history-days").addEventListener("change", async () => {
    await call("updateSettings", { historyDays: Number($("history-days").value) });
    loadUsage();
  });
  $("btn-clear-history").addEventListener("click", () => $("clear-dialog").showModal());
  $("clear-cancel").addEventListener("click", () => $("clear-dialog").close());
  $("clear-confirm").addEventListener("click", busy($("clear-confirm"), async () => {
    await call("clearHistory");
    $("clear-dialog").close();
    loadUsage();
  }));
  // Bottom-bar toggle: flips between light and dark from whatever is showing now.
  function renderThemeToggle() {
    const light = !document.documentElement.classList.contains("dark");
    const b = $("sb-theme");
    b.title = light ? "Switch to dark mode" : "Switch to light mode";
    $("sb-theme-icon").setAttribute("href", light ? "#i-moon" : "#i-sun");
    b.setAttribute("aria-label", light ? "Switch to dark mode" : "Switch to light mode");
  }
  $("sb-theme").addEventListener("click", () => {
    window.phTheme.set(document.documentElement.classList.contains("dark") ? "light" : "dark");
    renderThemeToggle();
  });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", renderThemeToggle);
  renderThemeToggle();
  api.onChanged(() => refresh());
  refresh();
})();
