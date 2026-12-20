(function () {
  "use strict";

  /** @type {Array<{id:string,label:string,url:string,notes?:string,order?:number,username?:string}>} */
  let servers = [];


  const $ = (sel) => document.querySelector(sel);

  const els = {
    serverList: $("#server-list"),
    search: $("#server-search"),
    noMatch: $("#server-no-match"),
    theme: $("#theme-picker"),
    serverListEmpty: $("#server-list-empty"),
    incognito: $("#incognito-toggle"),
    mudToggle: $("#mud-toggle"),
    loadingBannerToggle: $("#loading-banner-toggle"),
    webglStatus: $("#webgl-status"),
    webglOverride: $("#webgl-override-select"),
    notifications: $("#notifications"),
    mudPanel: $("#mud-setup-panel"),
    mudState: $("#mud-setup-state"),
    mudNotice: $("#mud-setup-notice"),
    mudForm: $("#mud-setup-form"),
    mudError: $("#mud-setup-error"),
    aiPreset: $("#ai-preset"),
    aiPresetHint: $("#ai-preset-hint"),
    aiSignupLink: $("#ai-signup-link"),
    aiBaseUrl: $("#ai-base-url"),
    aiKeyRow: $("#ai-key-row"),
    aiApiKey: $("#ai-api-key"),
    aiKeyToggle: $("#ai-key-toggle-btn"),
    aiTestBtn: $("#ai-test-btn"),
    aiTestResult: $("#ai-test-result"),
    aiModel: $("#ai-model"),
    mudSave: $("#mud-setup-save"),
    serverListPanel: $("#server-list-panel"),
    serverListToggle: $("#server-list-toggle"),
    serverListSummary: $("#server-list-summary"),
    mudSetupToggle: $("#mud-setup-toggle"),
    mudProviderName: $("#mud-provider-name"),
    mudStatusLight: $("#mud-status-light"),
    settingsImportBtn: $("#settings-import-btn"),
    settingsExportBtn: $("#settings-export-btn"),
    checkUpdateBtn: $("#check-update-btn"),
    addServerBtn: $("#add-server-btn"),
  };

  /** Collapsed state of the two collapsible panels (persisted in app prefs). */
  const collapsed = { servers: false, mud: false };

  /** @type {Array<{id:string,label:string,group:string,baseUrl:string,keyRequired:boolean,signupUrl:string,hint:string}>} */
  let aiPresets = [];
  /** @type {{preset:string,baseUrl:string,model:string,hasKey:boolean}|null} */
  let aiSettings = null;
  let aiTestedOk = false;

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function displayHost(url) {
    try {
      const u = new URL(url.includes("://") ? url : `https://${url}`);
      return u.host;
    } catch {
      return url;
    }
  }

  /** @type {Record<string, { cacheBytes?: number | null, objects?: number | null }>} */
  let cacheByServer = {};
  let cacheReq = 0;

  function formatBytes(value) {
    if (typeof value !== "number" || !Number.isFinite(value)) return "—";
    const sign = value < 0 ? "-" : "";
    let abs = Math.abs(value);
    const units = ["B", "KB", "MB", "GB", "TB"];
    let index = 0;
    while (abs >= 1024 && index < units.length - 1) {
      abs /= 1024;
      index += 1;
    }
    if (index === 0) {
      const rounded = Math.round(abs);
      return `${rounded === 0 ? "" : sign}${rounded} B`;
    }
    const text = abs.toFixed(1);
    const shown = text.endsWith(".0") ? text.slice(0, -2) : text;
    return `${shown === "0" ? "" : sign}${shown} ${units[index]}`;
  }

  function cacheLine(info) {
    if (!info || typeof info !== "object") return "";
    const bytes = info.cacheBytes;
    const objects = info.objects;
    const bytesMissing = !(typeof bytes === "number" && Number.isFinite(bytes));
    const objectsMissing = !(typeof objects === "number" && Number.isFinite(objects));
    if ((bytesMissing || bytes === 0) && objectsMissing) return "";
    const bytesText = bytesMissing ? "—" : formatBytes(bytes);
    let line = `cache ${bytesText}`;
    if (!objectsMissing) line += ` · ${Math.round(objects)} objects`;
    return line;
  }

  function applyCacheBadges() {
    const nodes = document.querySelectorAll("[data-cache-for]");
    for (const node of nodes) {
      const id = node.getAttribute("data-cache-for");
      const text = cacheLine(id ? cacheByServer[id] : null);
      node.textContent = text;
      node.hidden = !text;
      if (text) node.title = text;
      else node.removeAttribute("title");
    }
  }

  async function refreshCacheInfo() {
    const readCache = window.flc?.servers?.cacheInfo;
    if (typeof readCache !== "function") return;
    const token = ++cacheReq;
    try {
      const info = await readCache();
      if (token !== cacheReq) return;
      cacheByServer = info && typeof info === "object" ? info : {};
      applyCacheBadges();
    } catch {
      // Leave the list as rendered. A later cache event can fill the badges in.
    }
  }

  /**
   * @param {string} message
   * @param {'info'|'warn'|'error'} [level]
   */
  function showNotification(message, level = "info", options = {}) {
    const persist = options.persist === true;
    const toast = document.createElement("div");
    toast.className = `toast toast-${level}`;
    if (persist) toast.classList.add("toast-persist");
    toast.setAttribute("role", level === "error" ? "alert" : "status");

    const p = document.createElement("p");
    p.className = "toast-message";
    p.textContent = message;
    toast.appendChild(p);

    if (persist && Array.isArray(options.approvalCommands)) {
      for (const block of options.approvalCommands) {
        if (!block || typeof block.text !== "string" || block.text.length === 0) continue;
        const wrap = document.createElement("div");
        wrap.className = "toast-approval";
        const label = document.createElement("p");
        label.className = "toast-approval-label";
        label.textContent = typeof block.label === "string" ? block.label : "";
        const pre = document.createElement("pre");
        pre.className = "toast-approval-text";
        pre.textContent = block.text;
        const copy = document.createElement("button");
        copy.type = "button";
        copy.className = "btn btn-ghost btn-sm toast-approval-copy";
        copy.textContent = "Copy";
        copy.addEventListener("click", () => {
          const write = window.flc && typeof window.flc.copyText === "function" ? window.flc.copyText : null;
          if (!write) return;
          Promise.resolve(write(block.text)).then((ok) => {
            if (ok === false || !copy.isConnected) return;
            copy.textContent = "Copied";
            window.setTimeout(() => {
              if (copy.isConnected) copy.textContent = "Copy";
            }, 1500);
          }).catch(() => {});
        });
        wrap.appendChild(label);
        wrap.appendChild(pre);
        wrap.appendChild(copy);
        toast.appendChild(wrap);
      }
    }

    if (!persist) {
      const close = document.createElement("button");
      close.type = "button";
      close.className = "toast-close";
      close.setAttribute("aria-label", "Dismiss");
      close.textContent = "×";
      close.addEventListener("click", () => toast.remove());
      toast.appendChild(close);
    }

    if (persist) {
      for (const old of els.notifications.querySelectorAll(".toast-persist")) old.remove();
    }
    els.notifications.appendChild(toast);

    if (!persist && level !== "error") {
      window.setTimeout(() => {
        if (toast.isConnected) toast.remove();
      }, 5000);
    }
  }

  function sortedServers() {
    return [...servers].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  function filterServers() {
    els.search.hidden = servers.length < 2;
    if (els.search.hidden) els.search.value = "";
    const term = els.search.value.trim().toLowerCase();
    const visible = new Set(servers.filter((s) =>
      [s.label, s.url, s.username, s.notes].some((v) => String(v || "").toLowerCase().includes(term))
    ).map((s) => s.id));
    els.noMatch.hidden = !servers.length || visible.size !== 0;
    for (const row of els.serverListPanel.querySelectorAll("[data-server-id]")) {
      row.hidden = !visible.has(row.dataset.serverId);
    }
    for (const move of els.serverList.querySelectorAll(".server-order")) move.hidden = servers.length < 2 || Boolean(term);
  }

  function statusLine(result) {
    if (!result?.ok) return "Status unavailable. You can still try Connect.";
    const parts = [result.worldActive === false ? "World inactive" : result.worldActive ? "World active" : "Reachable"];
    if (result.version) parts.push("Foundry " + result.version);
    if (result.system) parts.push(result.system);
    if (result.active != null) parts.push(result.active + (result.total == null ? "" : "/" + result.total) + " online");
    return parts.join(" · ");
  }

  async function checkServer(server, card) {
    const check = card.querySelector('[data-action="check"]');
    const status = card.querySelector(".server-status");
    check.disabled = true;
    status.hidden = false;
    status.textContent = "Checking…";
    status.classList.remove("ok");
    try {
      const result = await window.flc.servers.status(server.id);
      status.textContent = statusLine(result);
      status.classList.toggle("ok", Boolean(result?.ok && result.worldActive !== false));
    } catch {
      status.textContent = statusLine(null);
    } finally {
      check.disabled = false;
    }
  }

  async function moveServer(id, direction) {
    try {
      servers = await window.flc.servers.move(id, direction);
      renderServerList();
      const row = els.serverList.querySelector('[data-server-id="' + CSS.escape(id) + '"]');
      const button = row?.querySelector('[data-move="' + direction + '"]:enabled') || row?.querySelector('[data-move]:enabled');
      button?.focus();
    } catch {
      showNotification("Could not change the server order.", "error");
    }
  }

  /** Compact rows (label + session username) shown while the panel is collapsed. */
  function renderServerCompactList() {
    const existing = els.serverListPanel.querySelector(".server-compact-list");
    if (existing) existing.remove();
    els.serverListSummary.textContent = "";
    if (!collapsed.servers) return;

    const sorted = sortedServers();
    els.serverListSummary.textContent = `${sorted.length} server${sorted.length === 1 ? "" : "s"}`;
    if (sorted.length === 0) return;

    const list = document.createElement("div");
    list.className = "server-compact-list";
    list.setAttribute("role", "list");
    for (const server of sorted) {
      const row = document.createElement("div");
      row.className = "server-compact";
      row.dataset.serverId = server.id;
      row.setAttribute("role", "listitem");
      const user = (server.username || "").trim();
      row.innerHTML = `
        <span class="server-compact-label" title="${escapeHtml(server.url)}">${escapeHtml(server.label)}</span>
        <span class="server-compact-user${user ? "" : " none"}">${escapeHtml(user || "no session user")}</span>
        <span class="server-cache-line" data-cache-for="${escapeHtml(server.id)}" hidden></span>
        <button type="button" class="btn btn-primary btn-sm" data-action="connect">Connect</button>
      `;
      row.querySelector('[data-action="connect"]').addEventListener("click", () =>
        handleConnect(server)
      );
      list.appendChild(row);
    }
    els.serverListPanel.appendChild(list);
    applyCacheBadges();
  }

  function renderServerList() {
    els.serverList.innerHTML = "";
    const sorted = sortedServers();

    els.serverListEmpty.hidden = sorted.length > 0;
    renderServerCompactList();

    for (const [index, server] of sorted.entries()) {
      const card = document.createElement("article");
      card.className = "server-card";
      card.setAttribute("role", "listitem");
      card.dataset.serverId = server.id;

      const notesText = (server.notes || "").trim();
      const user = (server.username || "").trim();

      card.innerHTML = `
        <div class="server-card-body">
          <h3 class="server-card-label">${escapeHtml(server.label)}</h3>
          <p class="server-card-url" title="${escapeHtml(server.url)}">${escapeHtml(displayHost(server.url))}</p>
          ${user ? '<p class="server-user">' + escapeHtml(user) + (server.autoJoin === false ? ' · Manual login' : ' · Auto-login') + '</p>' : ''}
          ${notesText ? '<p class="server-card-notes">' + escapeHtml(notesText) + '</p>' : ''}
          <p role="status" class="server-status" hidden></p>
          <p class="server-cache-line" data-cache-for="${escapeHtml(server.id)}" hidden></p>
        </div>
        <div class="server-card-actions">
          <button type="button" class="btn btn-primary btn-sm" data-action="connect">Connect</button>
          <button type="button" class="btn btn-secondary btn-sm" data-action="check" title="Check Foundry status without signing in">Check</button>
          <button type="button" class="btn btn-secondary btn-sm" data-action="edit">Edit</button>
          <button type="button" class="btn btn-secondary btn-sm" data-action="clone" title="New server configuration pre-filled from this one">Clone</button>
          <div class="server-order" ${sorted.length < 2 ? "hidden" : ""}>
            <button type="button" class="btn btn-secondary btn-sm" data-move="-1" aria-label="Move ${escapeHtml(server.label)} up" title="Move up" ${index === 0 ? "disabled" : ""}>↑</button>
            <button type="button" class="btn btn-secondary btn-sm" data-move="1" aria-label="Move ${escapeHtml(server.label)} down" title="Move down" ${index === sorted.length - 1 ? "disabled" : ""}>↓</button>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" data-action="forget-layout" title="Forget this session's screen layout, prompt appearance and cached files. Login stays. Next connection uses the defaults and downloads fresh.">Forget layout</button>
          <button type="button" class="btn btn-danger btn-sm" data-action="delete">Delete</button>
        </div>
      `;

      card.querySelector('[data-action="connect"]').addEventListener("click", () =>
        handleConnect(server)
      );
      card.querySelector('[data-action="check"]').addEventListener("click", () => checkServer(server, card));
      for (const move of card.querySelectorAll("[data-move]")) {
        move.addEventListener("click", () => moveServer(server.id, Number(move.dataset.move)));
      }
      card.querySelector('[data-action="edit"]').addEventListener("click", () =>
        openServerConfig("edit", server.id)
      );
      card.querySelector('[data-action="clone"]').addEventListener("click", () =>
        openServerConfig("clone", server.id)
      );
      card.querySelector('[data-action="forget-layout"]').addEventListener("click", () =>
        handleForgetLayout(server)
      );
      card.querySelector('[data-action="delete"]').addEventListener("click", () =>
        handleDelete(server)
      );
      if (typeof window.flcPaintSlowBadge === "function") window.flcPaintSlowBadge(card, server.id);

      els.serverList.appendChild(card);
    }
    filterServers();
    applyCacheBadges();
    refreshCacheInfo();
  }

  /**
   * @param {'add'|'edit'|'clone'} mode
   * @param {string} [id]
   */
  async function openServerConfig(mode, id) {
    const open = window.flc?.serverConfig?.open;
    if (typeof open !== "function") {
      showNotification("Server configuration is not available", "error");
      return;
    }
    try {
      const result = await open(mode, id);
      if (result && result.ok === false) {
        showNotification("That server no longer exists.", "error");
        await loadServers();
      }
    } catch (err) {
      showNotification(err && err.message ? err.message : String(err), "error");
    }
  }

  async function handleForgetLayout(server) {
    const forget = window.flc?.layout?.forget;
    if (typeof forget !== "function") return;
    try {
      const result = await forget(server.id);
      if (result == null) return;
      const cleared = result.clearedBytes;
      const message = typeof cleared === "number" && Number.isFinite(cleared)
        ? `Forgot the screen layout, prompt appearance and cached files for "${server.label}". Cleared ${formatBytes(cleared)}. Login stays. Next connection uses the defaults and downloads fresh.`
        : `Forgot the screen layout and prompt appearance for "${server.label}". Next connection uses the defaults.`;
      showNotification(message, "info");
      refreshCacheInfo();
    } catch (err) {
      showNotification(err && err.message ? err.message : String(err), "error");
    }
  }

  async function loadServers() {
    if (typeof window.flc?.servers?.list !== "function") {
      console.warn("[FLC] window.flc.servers.list is not available");
      showNotification("Server storage API not available", "error");
      return;
    }

    try {
      servers = await window.flc.servers.list();
      if (!Array.isArray(servers)) servers = [];

      renderServerList();
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      showNotification(msg, "error");
    }
  }

  async function handleConnect(server) {
    const incognito = Boolean(els.incognito.checked);
    const connect = window.flc?.game?.connect;

    if (typeof connect !== "function") {
      showNotification("Game window not available yet", "warn");
      return;
    }

    try {
      const result = await connect({ id: server.id, incognito });
      if (result?.conflict) {
        showNotification("This server is already open with a different address or privacy setting. Close its game window before connecting again.", "warn");
      }
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      showNotification(msg, "error");
    }
  }

  async function handleDelete(server) {
    const ok = window.confirm(`Delete server "${server.label}"?`);
    if (!ok) return;

    if (typeof window.flc?.servers?.delete !== "function") {
      showNotification("Server storage API not available", "error");
      return;
    }

    try {
      servers = await window.flc.servers.delete(server.id);
      if (!Array.isArray(servers)) servers = [];
      renderServerList();
      showNotification("Server deleted", "info");
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      showNotification(msg, "error");
    }
  }

  function applyWebglStatusToUi(status) {
    if (!status || !els.webglStatus) return;

    const labels = { hardware: "Hardware", software: "Software", unavailable: "Unavailable", unknown: "Unknown" };
    const badge = els.webglStatus;
    badge.classList.toggle("mode-hardware", status.mode === "hardware");
    badge.classList.toggle("mode-software", status.mode === "software" || status.mode === "unavailable");
    badge.textContent = "WebGL: " + (labels[status.mode] || labels.unknown);
    badge.title = [status.renderer, status.reason, status.lastFallbackReason].filter(Boolean).join(" · ") || badge.textContent;
    els.webglOverride.value = status.preferSoftwareWebgl ? "software" : "auto";
  }

  window.__flcUpdateWebglStatus = function (status) {
    applyWebglStatusToUi(status);

    if (status && status.mode === "software") {
      const reason = status.lastFallbackReason
        ? `WebGL fell back to software rendering: ${status.lastFallbackReason}`
        : "WebGL fell back to software rendering (see logs)";
      showNotification(reason, "warn");
    }
  };

  async function refreshWebglStatusFromBackend() {
    const getStatus = window.flc?.game?.getWebglStatus;
    if (typeof getStatus !== "function") {
      if (els.webglStatus) els.webglStatus.textContent = "WebGL: —";
      return;
    }
    try {
      const status = await getStatus();
      applyWebglStatusToUi(status);
    } catch (err) {
      console.warn("[FLC] getWebglStatus failed", err);
    }
  }

  async function applyWebglOverride(value) {
    const setSoftware = window.flc?.game?.setSoftwareWebgl;
    if (typeof setSoftware !== "function") {
      showNotification("WebGL preference API not available yet", "warn");
      return;
    }

    if (!window.confirm("Changing graphics mode restarts this copy of FLC. Restart now?")) {
      await refreshWebglStatusFromBackend();
      return;
    }
    try {
      const result = await setSoftware(value === "software");
      if (result === false) showNotification("Close this copy’s game windows before changing graphics mode.", "warn");
    } catch {
      showNotification("Could not change graphics mode.", "error");
    }
    await refreshWebglStatusFromBackend();
  }

  function subscribeWebglFallback() {
    try {
      const onFallback = window.flc?.onWebglFallback;
      if (typeof onFallback !== "function") return;

      onFallback((info) => {
        const status = {
          mode: "software",
          preferSoftwareWebgl: true,
          lastFallbackReason: info && (info.reason || info.message),
        };
        window.__flcUpdateWebglStatus(status);
      });
    } catch (err) {
      console.warn("[FLC] onWebglFallback subscription failed", err);
    }
  }

  // ---------------------------------------------------------------------
  // Mud toggle + AI provider setup
  // ---------------------------------------------------------------------

  const AI_ERROR_TEXT = {
    unreachable: "Could not reach the server. Is it running / is the URL right?",
    unauthorized: "The server rejected the API key.",
    forbidden: "The server refused the request (forbidden).",
    not_found: "No /models endpoint at that URL. Check the URL ends with /v1.",
    rate_limited: "Rate limited. Wait a moment and try again.",
    no_models: "Connected, but no models are available. Load a model first.",
    invalid_url: "That is not a valid http(s) URL.",
    http_error: "The server returned an error.",
  };

  function setMudSetupError(message) {
    els.mudError.hidden = !message;
    els.mudError.textContent = message || "";
  }

  function currentPreset() {
    return aiPresets.find((p) => p.id === els.aiPreset.value) || null;
  }

  function isAiConfigured() {
    if (!aiSettings) return false;
    const preset = aiPresets.find((p) => p.id === aiSettings.preset);
    const keyOk = preset && !preset.keyRequired ? true : aiSettings.hasKey;
    return Boolean(aiSettings.baseUrl && aiSettings.model && keyOk);
  }

  function refreshMudSetupState() {
    const configured = isAiConfigured();
    els.mudState.classList.toggle("ok", configured);
    els.mudState.textContent = configured
      ? `Ready · ${aiSettings.model}`
      : "Not set up";
    els.mudNotice.hidden = configured || !els.mudToggle.checked;
    const preset = aiSettings && aiPresets.find((p) => p.id === aiSettings.preset);
    els.mudProviderName.textContent = preset ? preset.label : aiSettings?.preset || "";
    if (!configured) setMudStatusLight("unknown", "AI server: not set up");
  }

  /**
   * @param {"ok"|"bad"|"unknown"|"checking"} state
   * @param {string} title
   */
  function setMudStatusLight(state, title) {
    els.mudStatusLight.className = `status-light ${state}`;
    els.mudStatusLight.title = title;
    els.mudStatusLight.setAttribute("aria-label", title);
  }

  const MUD_PING_INTERVAL_MS = 60_000;
  let mudPingTimer = null;
  let mudPingInFlight = false;

  /** Ping the saved AI server (using the saved key) and set the red/green light. */
  async function pingMudServer() {
    const api = window.flc?.ai;
    if (!api || mudPingInFlight) return;
    if (!isAiConfigured()) {
      setMudStatusLight("unknown", "AI server: not set up");
      return;
    }
    mudPingInFlight = true;
    els.mudStatusLight.classList.add("checking");
    try {
      const result = await api.testConnection({
        preset: aiSettings.preset,
        baseUrl: aiSettings.baseUrl,
        apiKey: undefined, // use the saved key
      });
      if (result && result.ok) {
        const hasModel = result.models.includes(aiSettings.model);
        setMudStatusLight(
          hasModel ? "ok" : "bad",
          hasModel
            ? `AI server: connected (${result.models.length} model${result.models.length === 1 ? "" : "s"})`
            : `AI server: connected, but model "${aiSettings.model}" is not loaded`
        );
      } else {
        setMudStatusLight(
          "bad",
          `AI server: ${AI_ERROR_TEXT[result && result.error] || AI_ERROR_TEXT.http_error}`
        );
      }
    } catch {
      setMudStatusLight("bad", `AI server: ${AI_ERROR_TEXT.http_error}`);
    } finally {
      mudPingInFlight = false;
      els.mudStatusLight.classList.remove("checking");
    }
  }

  function startMudPing() {
    stopMudPing();
    pingMudServer();
    mudPingTimer = setInterval(pingMudServer, MUD_PING_INTERVAL_MS);
  }

  function stopMudPing() {
    if (mudPingTimer !== null) {
      clearInterval(mudPingTimer);
      mudPingTimer = null;
    }
  }

  /**
   * @param {"servers"|"mud"} panel
   * @param {boolean} isCollapsed
   * @param {{ persist?: boolean }} [opts]
   */
  function setPanelCollapsed(panel, isCollapsed, opts = {}) {
    collapsed[panel] = Boolean(isCollapsed);
    const section = panel === "servers" ? els.serverListPanel : els.mudPanel;
    const toggle = panel === "servers" ? els.serverListToggle : els.mudSetupToggle;
    section.classList.toggle("collapsed", collapsed[panel]);
    toggle.setAttribute("aria-expanded", collapsed[panel] ? "false" : "true");
    if (panel === "servers") {
      renderServerCompactList();
      filterServers();
    } else {
      // Expanded header shows "Ready · model"; collapsed shows provider + light only.
      els.mudState.hidden = collapsed.mud;
    }
    if (opts.persist !== false) {
      const setPrefs = window.flc?.prefs?.set;
      if (typeof setPrefs === "function") {
        const key = panel === "servers" ? "serversCollapsed" : "mudCollapsed";
        setPrefs({ [key]: collapsed[panel] }).catch(() => {});
      }
    }
  }

  function applyPresetToForm(presetId, opts = {}) {
    const preset = aiPresets.find((p) => p.id === presetId);
    if (!preset) return;
    els.aiPreset.value = preset.id;
    els.aiPresetHint.textContent = preset.hint || "";
    if (preset.signupUrl) {
      els.aiSignupLink.hidden = false;
      els.aiSignupLink.textContent = preset.keyRequired
        ? "Get a free key"
        : "Download";
    } else {
      els.aiSignupLink.hidden = true;
    }
    els.aiKeyRow.querySelector("label").textContent = preset.keyRequired
      ? "API key"
      : "API key (optional — only if your server requires one)";
    if (!opts.keepUrl) {
      els.aiBaseUrl.value = preset.baseUrl || "";
    }
    els.aiBaseUrl.readOnly = false;
  }

  function resetModelDropdown(placeholder) {
    els.aiModel.innerHTML = "";
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = placeholder;
    els.aiModel.appendChild(opt);
    els.aiModel.disabled = true;
    aiTestedOk = false;
    els.mudSave.disabled = true;
  }

  function fillModelDropdown(models, preferred) {
    els.aiModel.innerHTML = "";
    for (const id of models) {
      const opt = document.createElement("option");
      opt.value = id;
      opt.textContent = id;
      els.aiModel.appendChild(opt);
    }
    if (preferred && models.includes(preferred)) {
      els.aiModel.value = preferred;
    }
    els.aiModel.disabled = false;
    aiTestedOk = true;
    els.mudSave.disabled = !els.aiModel.value;
  }

  function populatePresetSelect() {
    const groups = [
      ["local", "Local (free, runs on this computer)"],
      ["hosted-free", "Hosted (free tier, needs a free key)"],
      ["paid", "Paid"],
      ["custom", "Custom"],
    ];
    els.aiPreset.innerHTML = "";
    for (const [groupId, label] of groups) {
      const items = aiPresets.filter((p) => p.group === groupId);
      if (items.length === 0) continue;
      const og = document.createElement("optgroup");
      og.label = label;
      for (const p of items) {
        const opt = document.createElement("option");
        opt.value = p.id;
        opt.textContent = p.label;
        og.appendChild(opt);
      }
      els.aiPreset.appendChild(og);
    }
  }

  async function loadAiSetup() {
    const api = window.flc?.ai;
    if (!api) return;
    try {
      aiPresets = await api.getPresets();
      aiSettings = await api.getSettings();
    } catch (err) {
      console.warn("[FLC] AI setup load failed", err);
      return;
    }
    populatePresetSelect();
    applyPresetToForm(aiSettings.preset || aiPresets[0]?.id, { keepUrl: true });
    els.aiBaseUrl.value = aiSettings.baseUrl || currentPreset()?.baseUrl || "";
    els.aiApiKey.value = "";
    els.aiApiKey.placeholder = aiSettings.hasKey
      ? "Key saved (leave blank to keep it)"
      : "Paste your key";
    if (aiSettings.model) {
      fillModelDropdown([aiSettings.model], aiSettings.model);
      aiTestedOk = false;
      els.mudSave.disabled = true;
    } else {
      resetModelDropdown("Press Test Server first");
    }
    refreshMudSetupState();
  }

  function updateKeyHint() {
    const url = els.aiBaseUrl.value.trim().replace(/\/+$/, "");
    const saved = aiSettings?.hasKey && els.aiPreset.value === aiSettings.preset
      && url === aiSettings.baseUrl.replace(/\/+$/, "");
    els.aiApiKey.placeholder = saved ? "Key saved (leave blank to keep it)" : "Paste your key";
  }

  function readAiForm() {
    const preset = currentPreset();
    const key = els.aiApiKey.value;
    return {
      preset: preset ? preset.id : "custom",
      baseUrl: els.aiBaseUrl.value.trim(),
      // undefined = keep the saved key; '' = explicitly cleared
      apiKey: key === "" && aiSettings && aiSettings.hasKey ? undefined : key,
      model: els.aiModel.value || "",
    };
  }

  async function handleTestServer() {
    const api = window.flc?.ai;
    if (!api) return;
    setMudSetupError("");
    const cfg = readAiForm();
    if (!cfg.baseUrl) {
      setMudSetupError("Server URL is required.");
      els.aiBaseUrl.focus();
      return;
    }
    els.aiTestBtn.disabled = true;
    els.aiTestBtn.textContent = "Testing…";
    els.aiTestResult.className = "field-hint";
    els.aiTestResult.textContent = "";
    try {
      const result = await api.testConnection(cfg);
      if (result && result.ok) {
        fillModelDropdown(result.models, aiSettings?.model);
        els.aiTestResult.className = "field-hint ok";
        els.aiTestResult.textContent = `Connected · ${result.models.length} model${result.models.length === 1 ? "" : "s"}`;
      } else {
        resetModelDropdown("Test failed");
        els.aiTestResult.className = "field-hint bad";
        els.aiTestResult.textContent =
          AI_ERROR_TEXT[result && result.error] || AI_ERROR_TEXT.http_error;
      }
    } catch (err) {
      resetModelDropdown("Test failed");
      els.aiTestResult.className = "field-hint bad";
      els.aiTestResult.textContent = AI_ERROR_TEXT.http_error;
    } finally {
      els.aiTestBtn.disabled = false;
      els.aiTestBtn.textContent = "Test Server";
    }
  }

  async function handleMudSetupSave(event) {
    event.preventDefault();
    const api = window.flc?.ai;
    if (!api) return;
    setMudSetupError("");
    if (!aiTestedOk || !els.aiModel.value) {
      setMudSetupError("Press Test Server and pick a model before saving.");
      return;
    }
    try {
      aiSettings = await api.saveSettings(readAiForm());
      els.aiApiKey.value = "";
      els.aiApiKey.placeholder = aiSettings.hasKey
        ? "Key saved (leave blank to keep it)"
        : "Paste your key";
      refreshMudSetupState();
      startMudPing();
      showNotification("Mud AI server saved", "info");
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      setMudSetupError(msg);
    }
  }

  function showMudPanel(show, opts = {}) {
    els.mudPanel.hidden = !show;
    refreshMudSetupState();
    if (show) {
      startMudPing();
      if (opts.expand) setPanelCollapsed("mud", false);
      if (opts.scroll) {
        els.mudPanel.scrollIntoView({ block: "start", behavior: "smooth" });
      }
    } else {
      stopMudPing();
    }
  }

  async function handleMudToggle() {
    const enabled = Boolean(els.mudToggle.checked);
    const setPrefs = window.flc?.prefs?.set;
    if (typeof setPrefs === "function") {
      try {
        await setPrefs({ mudEnabled: enabled });
      } catch (err) {
        showNotification("Could not save Mud preference", "error");
      }
    }
    // Turning Mud on that isn't set up yet: open the panel so the user sees what to do.
    showMudPanel(enabled, { expand: enabled && !isAiConfigured(), scroll: enabled });
    if (enabled && !isAiConfigured()) {
      showNotification(
        "FLC MUD needs an AI server (LM Studio, Ollama, a free hosted key, or OpenAI). Set it up in Mud Setup.",
        "warn"
      );
    }
  }

  async function loadPrefs() {
    const getPrefs = window.flc?.prefs?.get;
    if (typeof getPrefs !== "function") return;
    try {
      const prefs = await getPrefs();
      els.theme.value = prefs.theme;
      document.documentElement.dataset.theme = prefs.theme;
      setPanelCollapsed("servers", Boolean(prefs && prefs.serversCollapsed), { persist: false });
      setPanelCollapsed("mud", Boolean(prefs && prefs.mudCollapsed), { persist: false });
      els.mudToggle.checked = Boolean(prefs && prefs.mudEnabled);
      if (els.loadingBannerToggle) els.loadingBannerToggle.checked = !prefs || prefs.loadingBannerEnabled !== false;
      showMudPanel(els.mudToggle.checked);
    } catch (err) {
      console.warn("[FLC] prefs load failed", err);
    }
  }

  async function saveBoolPref(key, checked, failText) {
    const setPrefs = window.flc?.prefs?.set;
    if (typeof setPrefs !== "function") return;
    try {
      const patch = {};
      patch[key] = Boolean(checked);
      await setPrefs(patch);
    } catch (err) {
      showNotification(failText, "error");
    }
  }

  function bindMudUi() {
    els.mudToggle.addEventListener("change", handleMudToggle);
    if (els.loadingBannerToggle) {
      els.loadingBannerToggle.addEventListener("change", () => {
        saveBoolPref("loadingBannerEnabled", els.loadingBannerToggle.checked, "Could not save Loading banner preference");
      });
    }
    els.aiPreset.addEventListener("change", () => {
      applyPresetToForm(els.aiPreset.value);
      els.aiApiKey.value = "";
      updateKeyHint();
      resetModelDropdown("Press Test Server first");
      els.aiTestResult.textContent = "";
      setMudSetupError("");
    });
    els.aiBaseUrl.addEventListener("input", () => {
      updateKeyHint();
      if (aiTestedOk) resetModelDropdown("URL changed — press Test Server");
    });
    els.aiApiKey.addEventListener("input", () => {
      if (aiTestedOk) resetModelDropdown("Key changed — press Test Server");
    });
    els.aiModel.addEventListener("change", () => {
      els.mudSave.disabled = !(aiTestedOk && els.aiModel.value);
    });
    els.aiTestBtn.addEventListener("click", handleTestServer);
    els.mudForm.addEventListener("submit", handleMudSetupSave);
    els.aiSignupLink.addEventListener("click", (event) => {
      event.preventDefault();
      const preset = currentPreset();
      if (preset && window.flc?.ai?.openSignup) {
        window.flc.ai.openSignup(preset.id);
      }
    });
    els.aiKeyToggle.addEventListener("click", () => {
      const showing = els.aiApiKey.type === "text";
      els.aiApiKey.type = showing ? "password" : "text";
      els.aiKeyToggle.textContent = showing ? "Show" : "Hide";
      els.aiKeyToggle.setAttribute("aria-pressed", showing ? "false" : "true");
    });

    els.serverListToggle.addEventListener("click", () =>
      setPanelCollapsed("servers", !collapsed.servers)
    );
    els.mudSetupToggle.addEventListener("click", () => setPanelCollapsed("mud", !collapsed.mud));
    els.mudStatusLight.addEventListener("click", () => pingMudServer());

    if (typeof window.flc?.onOpenMudSetup === "function") {
      window.flc.onOpenMudSetup(() => {
        showMudPanel(true, { expand: true, scroll: true });
      });
    }
    if (typeof window.flc?.onAutologinStatus === "function") {
      window.flc.onAutologinStatus((status) => {
        if (!status) return;
        if (status.matched === false && status.userCount !== undefined) {
          showNotification(
            `Auto-join: no user named "${status.username || "?"}" on ${status.label || "that server"}. Pick a user manually.`,
            "warn"
          );
        } else if (status.matched === false && status.error) {
          showNotification("Auto-join could not run on the join page.", "warn");
        }
      });
    }
  }

  const IMPORT_ERROR_TEXT = {
    invalid_json: "That file is not valid JSON.",
    not_settings_file: "Choose a settings backup or a Foundry Lightweight Client server list.",
    no_remote_servers: "No valid remote servers found. Local Node servers cannot be imported.",
    unsupported_format: "That settings file was made by a newer version of FLC.",
    read_failed: "Could not read that file.",
    apply_failed: "Import failed part-way; some settings may have been applied.",
    write_failed: "Could not write the settings file.",
  };

  async function handleExportSettings() {
    const api = window.flc?.settings;
    if (!api) return;
    els.settingsExportBtn.disabled = true;
    try {
      const result = await api.exportToFile();
      if (result && result.ok) {
        showNotification(
          `Settings exported (${result.servers} server${result.servers === 1 ? "" : "s"}, Mud setup, preferences, window layouts). The file contains your passwords and API key — keep it private.`,
          "info"
        );
      } else if (result && !result.canceled) {
        showNotification(IMPORT_ERROR_TEXT[result.error] || IMPORT_ERROR_TEXT.write_failed, "error");
      }
    } finally {
      els.settingsExportBtn.disabled = false;
    }
  }

  async function handleImportSettings() {
    const api = window.flc?.settings;
    if (!api) return;
    els.settingsImportBtn.disabled = true;
    try {
      const result = await api.importFromFile();
      if (result && result.ok) {
        const s = result.servers || { added: 0, updated: 0, skipped: 0 };
        const parts = [];
        if (result.applied.includes("servers")) {
          parts.push(`servers: ${s.added} added, ${s.updated} updated${s.skipped ? `, ${s.skipped} skipped` : ""}`);
        }
        if (result.applied.includes("aiProvider")) parts.push("Mud setup");
        if (result.applied.includes("narratorSettings")) parts.push("Mud options");
        if (result.applied.includes("appPrefs")) parts.push("preferences");
        if (result.applied.includes("windowState")) parts.push("window layouts");
        showNotification(`Imported ${parts.join(" · ") || "nothing"}.`, "info");
        // Refresh everything the import may have touched.
        await loadServers();
        await loadAiSetup();
        await loadPrefs();
      } else if (result && !result.canceled) {
        showNotification(IMPORT_ERROR_TEXT[result.error] || IMPORT_ERROR_TEXT.read_failed, "error");
      }
    } finally {
      els.settingsImportBtn.disabled = false;
    }
  }

  function setUpdateButton(mode) {
    const btn = els.checkUpdateBtn;
    if (!btn) return;
    btn.dataset.mode = mode;
    if (mode === "checking") {
      btn.disabled = true;
      btn.textContent = "Checking…";
      return;
    }
    if (mode === "downloading") {
      btn.disabled = true;
      btn.textContent = "Downloading…";
      return;
    }
    if (mode === "download") {
      btn.disabled = false;
      btn.textContent = "Download update";
      btn.title = "Save the newer installer in your Downloads folder. Close the app, then run that file yourself.";
      return;
    }
    btn.disabled = false;
    btn.textContent = "Check for updates";
    btn.title = "Check for a newer installer. Nothing is checked until you press this.";
  }

  async function handleCheckUpdate() {
    const check = window.flc?.update?.check;
    if (typeof check !== "function" || !els.checkUpdateBtn) return;
    setUpdateButton("checking");
    try {
      const result = await check();
      const message = result && result.message ? result.message : "Could not check for an update.";
      if (result && result.status === "available") {
        setUpdateButton("download");
        showNotification(message, "info");
      } else {
        setUpdateButton("check");
        showNotification(message, result && result.status === "error" ? "error" : "info");
      }
    } catch {
      setUpdateButton("check");
      showNotification("Could not check for an update.", "error");
    }
  }

  async function handleDownloadUpdate() {
    const download = window.flc?.update?.download;
    if (typeof download !== "function" || !els.checkUpdateBtn) return;
    setUpdateButton("downloading");
    try {
      const result = await download();
      const message = result && result.message ? result.message : "Could not download the update.";
      const status = result && result.status;
      if (status === "downloaded") {
        setUpdateButton("download");
        showNotification(message, "info", {
          persist: true,
          approvalCommands: result && result.approvalCommands,
        });
      } else if (status === "error" || status === "available") {
        setUpdateButton("download");
        showNotification(message, status === "error" ? "error" : "info");
      } else {
        setUpdateButton("check");
        showNotification(message, "info");
      }
    } catch {
      setUpdateButton("download");
      showNotification("Could not download the update.", "error");
    }
  }

  function onUpdateButtonClick() {
    if (els.checkUpdateBtn && els.checkUpdateBtn.dataset.mode === "download") {
      handleDownloadUpdate();
      return;
    }
    handleCheckUpdate();
  }

  function bindUi() {
    bindMudUi();
    els.theme.addEventListener("change", async () => {
      const theme = els.theme.value;
      document.documentElement.dataset.theme = theme;
      try {
        await window.flc.prefs.set({ theme });
      } catch {
        showNotification("Could not save theme.", "error");
      }
    });
    els.search.addEventListener("input", filterServers);
    document.addEventListener("keydown", (event) => {
      if (!els.search.hidden && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        els.search.focus();
        els.search.select();
      }
    });
    window.flc.onWebglStatus(applyWebglStatusToUi);
    els.settingsExportBtn.addEventListener("click", handleExportSettings);
    els.settingsImportBtn.addEventListener("click", handleImportSettings);
    els.checkUpdateBtn.addEventListener("click", onUpdateButtonClick);
    els.addServerBtn.addEventListener("click", () => openServerConfig("add"));
    if (typeof window.flc?.onServersChanged === "function") {
      window.flc.onServersChanged(() => {
        loadServers();
      });
    }
    if (typeof window.flc?.onCacheChanged === "function") {
      window.flc.onCacheChanged(() => {
        refreshCacheInfo();
      });
    }

    if (els.webglOverride) {
      els.webglOverride.addEventListener("change", () => {
        applyWebglOverride(els.webglOverride.value);
      });
    }
  }

  function showAppVersion() {
    const badge = document.getElementById("app-version");
    if (!badge || typeof window.flc?.version !== "function") return;
    window.flc.version().then((version) => {
      if (typeof version !== "string" || !/^\d+\.\d+\.\d+/.test(version)) return;
      badge.textContent = `v${version}`;
      badge.hidden = false;
    }).catch(() => {});
  }

  function init() {
    bindUi();
    showAppVersion();
    subscribeWebglFallback();
    refreshWebglStatusFromBackend();
    loadServers();
    loadAiSetup().then(loadPrefs);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
