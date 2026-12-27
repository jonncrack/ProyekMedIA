const APP_VERSION = "1.0.3";
document.getElementById("appVersionBadge").textContent = "v" + APP_VERSION;
const infoVerBadge = document.getElementById("infoVersionBadge");
if (infoVerBadge) infoVerBadge.textContent = "v" + APP_VERSION;

// Ring-buffer liviano + persistencia rotativa en disco (/api/diagnostics/client-log)
const CLIENT_ERROR_LOG = [];
const _pendingDiskLogs = [];
let _clientLogFlushTimer = null;
const CONSOLE_SESSION_KEY = "proyekmedia_console_session_active";

function flushClientLogsToServer(useBeacon = false) {
  if (!_pendingDiskLogs.length) return;
  const batch = _pendingDiskLogs.splice(0, 25);
  const bodyObj = {
    meta: {
      app_version: APP_VERSION,
      page: "console",
      screen: typeof currentScreenId === "string" ? currentScreenId : "bien",
      low_spec: document.documentElement.getAttribute("data-low-spec") === "1",
      device_memory: navigator.deviceMemory ?? null,
      hw_concurrency: navigator.hardwareConcurrency ?? null,
    },
    events: batch,
  };
  const bodyStr = JSON.stringify(bodyObj);
  try {
    if (useBeacon && navigator.sendBeacon) {
      const blob = new Blob([bodyStr], { type: "application/json" });
      if (navigator.sendBeacon("/api/diagnostics/client-log", blob)) return;
    }
    fetch("/api/diagnostics/client-log", {
      method: "POST",
      keepalive: true,
      headers: typeof lanAuthHeaders === "function" ? lanAuthHeaders({ "Content-Type": "application/json" }) : { "Content-Type": "application/json" },
      body: bodyStr,
    }).catch(() => {});
  } catch (e) {}
}

function pushClientError(kind, msg, extra = null) {
  const clean = String(msg || "").slice(0, 320);
  if (!clean) return;
  const at = new Date().toISOString().slice(11, 19);
  CLIENT_ERROR_LOG.push({ at, kind, msg: clean });
  if (CLIENT_ERROR_LOG.length > 25) CLIENT_ERROR_LOG.shift();
  const diskEv = { at, kind, msg: clean, page: typeof currentScreenId === "string" ? currentScreenId : "console" };
  if (extra && typeof extra === "object" && extra.duration_ms != null) {
    diskEv.duration_ms = Math.round(Number(extra.duration_ms) || 0);
  }
  _pendingDiskLogs.push(diskEv);
  if (_pendingDiskLogs.length > 40) _pendingDiskLogs.shift();
  clearTimeout(_clientLogFlushTimer);
  _clientLogFlushTimer = setTimeout(() => flushClientLogsToServer(false), 1200);
}

window.addEventListener("error", e => {
  pushClientError("error", `${e.message || "Error"} (${(e.filename || "").split("/").pop()}:${e.lineno || 0})`);
});
window.addEventListener("unhandledrejection", e => {
  const reason = e.reason && e.reason.message ? e.reason.message : String(e.reason || "Promise rejection");
  pushClientError("promise", reason);
});

try {
  const prevRaw = localStorage.getItem(CONSOLE_SESSION_KEY);
  if (prevRaw) {
    const prev = JSON.parse(prevRaw);
    if (prev && !prev.clean && prev.ts && (Date.now() - Number(prev.ts)) < 86_400_000) {
      pushClientError("unclean_exit", `Sesión previa cerrada inesperadamente (última vista: ${prev.screen || "desconocida"})`);
    }
  }
  localStorage.setItem(CONSOLE_SESSION_KEY, JSON.stringify({ ts: Date.now(), screen: "bien", clean: false }));
} catch (e) {}

const markCleanConsoleExit = () => {
  try {
    localStorage.setItem(CONSOLE_SESSION_KEY, JSON.stringify({ ts: Date.now(), screen: typeof currentScreenId === "string" ? currentScreenId : "bien", clean: true }));
  } catch (e) {}
  flushClientLogsToServer(true);
};
window.addEventListener("pagehide", markCleanConsoleExit);
window.addEventListener("beforeunload", markCleanConsoleExit);

if (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes && PerformanceObserver.supportedEntryTypes.includes("longtask")) {
  try {
    const ltObs = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (entry.duration >= 1800) {
          pushClientError("ui_stall", `Bloqueo largo de interfaz (${Math.round(entry.duration)} ms)`, { duration_ms: entry.duration });
        }
      }
    });
    ltObs.observe({ entryTypes: ["longtask"] });
  } catch (e) {}
}

let _lastWatchdogTick = performance.now();
setInterval(() => {
  const now = performance.now();
  const gap = now - _lastWatchdogTick;
  _lastWatchdogTick = now;
  if (!document.hidden && gap > 4500) {
    pushClientError("ui_freeze_gap", `Hilo principal congelado ~${Math.round(gap)} ms`, { duration_ms: gap });
  }
}, 2000);

const LIVE_BOOT_ID = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
const VISOR_ALIVE_KEY = "proyekmedia_visor_alive";
const VISOR_FS_KEY = "proyekmedia_visor_fs";
const stageChannel = new BroadcastChannel("proyekmedia_stage");
let visorWin = null;
let letradorWin = null;
let liveSeq = 0;
let lastBroadcastPayload = null;
let pendingConfirmResolve = null;
let visorVersionMismatch = false;
let visorMismatchWarned = false;

const REMOTE_AUDIO_TARGET_KEY = "proyekmedia_remote_audio_target";
let remoteAudioTarget = "host";
let remoteAudioChosenInSession = false;
try {
  const savedTarget = sessionStorage.getItem(REMOTE_AUDIO_TARGET_KEY);
  if (savedTarget === "host" || savedTarget === "local") {
    remoteAudioTarget = savedTarget;
    remoteAudioChosenInSession = true;
  }
} catch (e) {}
let hostAudioSnapshot = {
  commandSeq: 0,
  lastCommand: null,
  yt: { id: "", title: "", playing: false, loop: true, volume: 0.8, currentTime: 0, updatedAt: 0 },
  tts: { speaking: false, verse: 0, label: "", updatedAt: 0 },
};
let lastHandledHostAudioCmdSeq = 0;

function isLocalConsole() {
  const h = (location.hostname || "").toLowerCase();
  const isHostName = h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
  return isHostName && (typeof lanAuthState === "undefined" || lanAuthState.isLocal !== false);
}

function isRemoteUsingHostAudio() {
  return !isLocalConsole() && remoteAudioTarget === "host";
}

function syncAudioTargetChrome() {
  const isLocal = isLocalConsole();
  if (typeof document !== "undefined" && document.body) {
    document.body.classList.toggle("is-remote-console", !isLocal);
  }
  const btn = document.getElementById("btnTopAudioTarget");
  const lbl = document.getElementById("btnTopAudioTargetLabel");
  if (!btn) return;
  btn.hidden = isLocal;
  if (isLocal) return;
  const toHost = remoteAudioTarget === "host";
  btn.classList.toggle("is-target-host", toHost);
  btn.classList.toggle("is-target-local", !toHost);
  if (lbl) lbl.textContent = toHost ? "Audio: Principal" : "Audio: Aquí";
  btn.title = toHost
    ? "Audio dirigido a la Computadora Principal (clic para cambiar a este dispositivo)"
    : "Audio reproduciéndose en este dispositivo (clic para enviar a Computadora Principal)";
}

function setRemoteAudioTarget(target, announce = true) {
  remoteAudioTarget = target === "local" ? "local" : "host";
  remoteAudioChosenInSession = true;
  try { sessionStorage.setItem(REMOTE_AUDIO_TARGET_KEY, remoteAudioTarget); } catch (e) {}
  syncAudioTargetChrome();
  if (typeof syncYtAudioUi === "function") syncYtAudioUi();
  if (announce) {
    showToast(
      remoteAudioTarget === "host"
        ? "Audio configurado para sonar en la Computadora Principal"
        : "Audio configurado para sonar en este dispositivo"
    );
  }
}

function promptRemoteAudioTargetIfNeeded(forceOpen = false) {
  if (isLocalConsole()) return;
  if (!forceOpen && remoteAudioChosenInSession) return;
  const dlg = document.getElementById("remoteAudioTargetDialog");
  if (dlg && typeof dlg.showModal === "function" && !dlg.open) {
    dlg.showModal();
  }
}

document.getElementById("btnRemoteAudioHost")?.addEventListener("click", () => {
  setRemoteAudioTarget("host", true);
  try { document.getElementById("remoteAudioTargetDialog")?.close(); } catch (e) {}
});
document.getElementById("btnRemoteAudioLocal")?.addEventListener("click", () => {
  setRemoteAudioTarget("local", true);
  try { document.getElementById("remoteAudioTargetDialog")?.close(); } catch (e) {}
});
document.getElementById("btnTopAudioTarget")?.addEventListener("click", () => {
  if (isLocalConsole()) return;
  promptRemoteAudioTargetIfNeeded(true);
});

async function sendHostAudioCommand(cmd) {
  try {
    const res = await fetch("/api/audio/host", {
      method: "POST",
      cache: "no-store",
      headers: lanAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(cmd || {}),
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data && data.hostAudio) {
      hostAudioSnapshot = data.hostAudio;
      if (typeof syncYtAudioUi === "function") syncYtAudioUi();
    }
    return data;
  } catch (e) {
    showToast("No se pudo enviar orden de audio a la PC Principal", true);
    return null;
  }
}

let lastHostAudioReportSig = "";
let lastHostAudioReportTs = 0;
function reportHostAudioToServer(force = false) {
  if (!isLocalConsole()) return;
  const ytEl = document.getElementById("ytMusicOnlyPlayer");
  const hasYt = Boolean(typeof ytAudioState !== "undefined" && ytAudioState.id);
  const ytPlaying = Boolean(hasYt && ytEl && !ytEl.paused);
  const payload = {
    yt: {
      id: hasYt ? ytAudioState.id : "",
      title: hasYt ? (ytAudioState.title || ytAudioState.id) : "",
      playing: ytPlaying,
      loop: Boolean(typeof ytAudioState !== "undefined" ? ytAudioState.loop : true),
      volume: Number(typeof ytAudioState !== "undefined" ? ytAudioState.volume : 0.8),
      currentTime: ytEl ? Math.floor(Number(ytEl.currentTime || 0)) : 0,
    },
    tts: {
      speaking: Boolean(typeof bibleAudioState !== "undefined" && bibleAudioState.speakingVerse > 0),
      verse: Number(typeof bibleAudioState !== "undefined" ? (bibleAudioState.speakingVerse || 0) : 0),
    },
  };
  const sig = JSON.stringify([payload.yt.id, payload.yt.playing, payload.yt.loop, Math.round(payload.yt.volume * 100), payload.tts.speaking, payload.tts.verse]);
  const now = Date.now();
  if (!force && sig === lastHostAudioReportSig && (now - lastHostAudioReportTs) < 2200) return;
  lastHostAudioReportSig = sig;
  lastHostAudioReportTs = now;
  fetch("/api/audio/host_report", {
    method: "POST",
    cache: "no-store",
    headers: lanAuthHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  }).catch(() => {});
}

function handleIncomingHostAudio(hostAudio) {
  if (!hostAudio || typeof hostAudio !== "object") return;
  hostAudioSnapshot = hostAudio;
  if (!isLocalConsole()) {
    if (typeof syncYtAudioUi === "function") syncYtAudioUi();
    return;
  }
  const cmd = hostAudio.lastCommand;
  if (!cmd || typeof cmd.seq !== "number") return;
  if (lastHandledHostAudioCmdSeq === 0) {
    lastHandledHostAudioCmdSeq = cmd.seq;
    return;
  }
  if (cmd.seq <= lastHandledHostAudioCmdSeq) return;
  lastHandledHostAudioCmdSeq = cmd.seq;
  const act = String(cmd.action || "");
  const ytEl = document.getElementById("ytMusicOnlyPlayer");
  if (act === "yt_play" && cmd.id && typeof playYoutubeAudioOnly === "function") {
    playYoutubeAudioOnly(cmd.id, cmd.title || "", { forceLocal: true });
  } else if (act === "yt_pause" && ytEl) {
    ytEl.pause();
    if (typeof syncYtAudioUi === "function") syncYtAudioUi();
    reportHostAudioToServer(true);
  } else if (act === "yt_resume" && ytEl && typeof ytAudioState !== "undefined" && ytAudioState.id) {
    ytEl.muted = Boolean(liveState.appMuted);
    ytEl.play().catch(() => showToast("Toca en la PC Principal para habilitar audio", true));
    if (typeof syncYtAudioUi === "function") syncYtAudioUi();
    reportHostAudioToServer(true);
  } else if (act === "yt_stop" && typeof stopYoutubeAudioOnly === "function") {
    stopYoutubeAudioOnly({ forceLocal: true });
  } else if (act === "yt_loop" && typeof ytAudioState !== "undefined") {
    ytAudioState.loop = Boolean(cmd.loop);
    if (ytEl) ytEl.loop = ytAudioState.loop;
    if (typeof syncYtAudioUi === "function") syncYtAudioUi();
    reportHostAudioToServer(true);
  } else if (act === "yt_volume" && typeof ytAudioState !== "undefined") {
    const vol = Math.max(0, Math.min(1, Number(cmd.volume ?? 0.8)));
    ytAudioState.volume = vol;
    if (ytEl) ytEl.volume = vol;
    const rng = document.getElementById("ytAudioVolRange");
    const lbl = document.getElementById("ytAudioVolVal");
    if (rng) rng.value = String(Math.round(vol * 100));
    if (lbl) lbl.textContent = `${Math.round(vol * 100)}%`;
  } else if (act === "tts_play" && cmd.verse && typeof speakBibleVerseOnClick === "function") {
    if (!bibleAudioState.enabled) bibleAudioState.enabled = true;
    speakBibleVerseOnClick(cmd.verse, -1, { forceLocal: true });
  } else if (act === "tts_stop" && typeof stopBibleVerseAudio === "function") {
    stopBibleVerseAudio("Voz detenida remotamente");
  }
}

function syncViewportScrollFallback() {
  if (typeof document === "undefined" || !document.body) return;
  const ftr = document.querySelector(".footer-bar");
  const clipped = ftr ? ftr.getBoundingClientRect().bottom > window.innerHeight + 3 : false;
  const need = !isLocalConsole() && (window.innerHeight <= 720 || window.innerWidth <= 1120 || clipped);
  document.body.classList.toggle("is-scroll-fallback", need);
}
window.addEventListener("resize", syncViewportScrollFallback, { passive: true });

let userWantsFullscreen = false;
let userExitedFullscreenManually = false;

function syncTopFullscreenButton() {
  const btn = document.getElementById("btnTopFullscreen");
  const lbl = document.getElementById("btnTopFullscreenLabel");
  const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  if (btn) btn.setAttribute("aria-pressed", isFs ? "true" : "false");
  if (lbl) lbl.textContent = isFs ? "Salir pantalla" : "Pantalla completa";
  if (isFs) {
    userExitedFullscreenManually = false;
    try { navigator.keyboard?.lock?.(["Escape"])?.catch?.(() => {}); } catch (e) {}
  } else {
    try { navigator.keyboard?.unlock?.(); } catch (e) {}
    if (userWantsFullscreen && !userExitedFullscreenManually) {
      userWantsFullscreen = false;
      try {
        window.focus();
        showToast("El sistema salió de pantalla completa tras el diálogo. Haz clic en «Pantalla completa» si deseas volver.");
      } catch (e) {}
    }
  }
  syncViewportScrollFallback();
}
document.addEventListener("fullscreenchange", syncTopFullscreenButton);
document.addEventListener("webkitfullscreenchange", syncTopFullscreenButton);
document.getElementById("btnTopFullscreen")?.addEventListener("click", () => {
  const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  if (!isFs) {
    const req = document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen;
    if (req) {
      userWantsFullscreen = true;
      userExitedFullscreenManually = false;
      Promise.resolve(req.call(document.documentElement))
        .then(syncTopFullscreenButton)
        .catch(() => {
          userWantsFullscreen = false;
          showToast("Tu navegador bloqueó pantalla completa; puedes deslizar verticalmente sin problema");
        });
    } else {
      showToast("Este navegador móvil no soporta pantalla completa; desliza hacia abajo para ver toda la barra inferior");
    }
  } else {
    userExitedFullscreenManually = true;
    userWantsFullscreen = false;
    const ex = document.exitFullscreen || document.webkitExitFullscreen;
    if (ex) Promise.resolve(ex.call(document)).then(syncTopFullscreenButton).catch(() => {});
  }
});

function isVisorAliveSync() {
  if (visorWin && !visorWin.closed) return true;
  try {
    const ts = Number(localStorage.getItem(VISOR_ALIVE_KEY) || "0");
    return ts > 0 && (Date.now() - ts) < 3500;
  } catch (e) {
    return false;
  }
}

function isVisorFullscreenSync() {
  try {
    if (visorWin && !visorWin.closed && visorWin.document) {
      if (visorWin.document.fullscreenElement || visorWin.document.webkitFullscreenElement) return true;
    }
    return localStorage.getItem(VISOR_FS_KEY) === "1";
  } catch (e) {
    return false;
  }
}

const confirmDialog = document.getElementById("confirmDialog");
if (confirmDialog) {
  confirmDialog.addEventListener("close", () => {
    const accepted = confirmDialog.returnValue === "confirm";
    confirmDialog.returnValue = "";
    const resolve = pendingConfirmResolve;
    pendingConfirmResolve = null;
    if (resolve) resolve(accepted);
  });
}

function openConfirmModal({ title = "Confirmar acción", message = "", confirmLabel = "Confirmar" } = {}) {
  if (!confirmDialog || typeof confirmDialog.showModal !== "function") {
    return Promise.resolve(false);
  }
  if (pendingConfirmResolve) {
    pendingConfirmResolve(false);
    pendingConfirmResolve = null;
  }
  const titleEl = document.getElementById("confirmDialogTitle");
  const msgEl = document.getElementById("confirmDialogMessage");
  const okEl = document.getElementById("btnConfirmDialogOk");
  if (titleEl) titleEl.textContent = title;
  if (msgEl) msgEl.textContent = message;
  if (okEl) okEl.textContent = confirmLabel;
  confirmDialog.returnValue = "";
  return new Promise(resolve => {
    pendingConfirmResolve = resolve;
    confirmDialog.showModal();
  });
}
try {
  localStorage.removeItem("proyekmedia_live_state");
  localStorage.removeItem("proyekmedia_shutdown");
} catch (e) {}

const liveState = {
  text: "",
  ref: "",
  stageKind: "",
  stageTitle: "",
  nextText: "",
  nextRef: "",
  nextSlideUrl: "",
  bgUrl: "",
  bgType: "v",
  ytId: "",
  presType: "",
  presUrl: "",
  presTitle: "",
  presZoomScale: 1,
  presZoomX: 50,
  presZoomY: 50,
  ajuste: "fill",
  iluminacion: "51",
  tamano: "20",
  maxtam: "1",
  textScalePct: "100",
  fuente: "Inter",
  anim: "crossfade",
  animSpeed: "smooth",
  negrilla: "1",
  mostrarver: "1",
  mayus: "0",
  borrartexto: "0",
  colorlet: "#FFFFFF",
  colorsom: "rgba(0,0,0,1)",
  marg_arr: "1.5",
  marg_aba: "1.5",
  marg_izq: "2.5",
  marg_der: "2.5",
  refSizePct: "100",
  anuncio: "",
  anuncioSpeed: "30",
  timerMode: "off",
  timerLabel: "",
  timerPlacement: "corner",
  timerCorner: "top-right",
  timerTarget: "visor",
  timerClock24h: "0",
  timerRunning: false,
  timerTargetTs: 0,
  timerStartTs: 0,
  timerPausedMs: 0,
  timerSizePct: "100",
  videoMuted: true,
  appMuted: false,
  videoCommand: "",
  blackout: false,
  obsConfig: {
    visible: true,
    preset: "cintillo_oscuro",
    bgMode: "transparent",
    fontFamily: "Inter",
    fontSize: 34,
    bold: true,
    position: "bottom",
    align: "center",
    maxWidthPct: 90,
    boxColor: "#0a0f1c",
    boxOpacity: 82,
    borderRadius: 14,
    textColor: "#ffffff",
    refColor: "#ffffff",
    refBgColor: "#093B80",
    showRef: true,
    shadow: true,
    showMarquee: true,
    mirror: false
  },
  ctx: {}
};

function clearStageNextMeta() {
  liveState.stageKind = "";
  liveState.stageTitle = "";
  liveState.nextText = "";
  liveState.nextRef = "";
  liveState.nextSlideUrl = "";
  liveState.ctx = {};
}

const LAN_TOKEN_KEY = "proyekmedia_lan_token";
let lanAuthState = { lanMode: false, requiresToken: false, isLocal: true };
let lanPromptPromise = null;

function getLanToken() {
  try {
    return (localStorage.getItem(LAN_TOKEN_KEY) || "").trim();
  } catch (e) {
    return "";
  }
}

function syncBackupLinkToken() {
  const link = document.getElementById("btnDbBackupDownload");
  if (!link) return;
  const tok = getLanToken();
  link.href = (lanAuthState.requiresToken && tok)
    ? `/api/db/backup?token=${encodeURIComponent(tok)}`
    : "/api/db/backup";
}

document.getElementById("btnDbBackupDownload")?.addEventListener("click", async e => {
  const link = e.currentTarget;
  if (!link || typeof fetch !== "function" || typeof URL?.createObjectURL !== "function") return;
  e.preventDefault();
  const prevText = link.textContent;
  link.setAttribute("aria-busy", "true");
  link.textContent = "Generando respaldo...";
  try {
    const url = link.getAttribute("href") || "/api/db/backup";
    const resp = await fetch(url, { headers: lanAuthHeaders() });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const blob = await resp.blob();
    const disp = resp.headers.get("Content-Disposition") || "";
    const m = /filename="?([^"]+)"?/i.exec(disp);
    const fname = (m && m[1]) ? m[1] : `proyekmedia_backup_${Date.now()}.db`;
    const objUrl = URL.createObjectURL(blob);
    const tmpA = document.createElement("a");
    tmpA.href = objUrl;
    tmpA.download = fname;
    tmpA.style.display = "none";
    document.body.appendChild(tmpA);
    tmpA.click();
    setTimeout(() => {
      try { tmpA.remove(); } catch (err) {}
      try { URL.revokeObjectURL(objUrl); } catch (err) {}
    }, 2000);
    showToast(`Respaldo descargado: ${fname}`);
  } catch (err) {
    showToast("No se pudo descargar el respaldo .db", true);
  } finally {
    link.removeAttribute("aria-busy");
    link.textContent = prevText;
    if (isLocalConsole()) {
      setTimeout(() => {
        try { window.focus(); } catch (err) {}
        fetch("/api/ui/focus", {
          method: "POST",
          headers: lanAuthHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ role: "console", focus_window: true }),
        }).catch(() => {});
      }, 350);
    }
  }
});

function setLanToken(tok) {
  const clean = String(tok || "").trim();
  try {
    if (clean) localStorage.setItem(LAN_TOKEN_KEY, clean);
    else localStorage.removeItem(LAN_TOKEN_KEY);
  } catch (e) {}
  syncBackupLinkToken();
}

function lanAuthHeaders(extra = {}) {
  const headers = { ...extra };
  const tok = getLanToken();
  if (tok) headers["X-ProyekMedia-Token"] = tok;
  return headers;
}

function promptLanToken() {
  if (lanPromptPromise) return lanPromptPromise;
  const dlg = document.getElementById("lanAuthDialog");
  const form = document.getElementById("lanAuthForm");
  const inp = document.getElementById("lanTokenInput");
  const errEl = document.getElementById("lanAuthError");
  const cancelBtn = document.getElementById("btnCancelLanAuth");
  if (!dlg || !form || !inp) return Promise.resolve(null);

  lanPromptPromise = new Promise(resolve => {
    if (errEl) {
      errEl.hidden = true;
      errEl.textContent = "";
    }
    inp.value = getLanToken();

    const cleanup = val => {
      form.removeEventListener("submit", onSubmit);
      if (cancelBtn) cancelBtn.removeEventListener("click", onCancel);
      dlg.removeEventListener("cancel", onCancel);
      lanPromptPromise = null;
      resolve(val);
    };

    const onCancel = () => {
      try { dlg.close(); } catch (e) {}
      cleanup(null);
    };

    const onSubmit = async e => {
      e.preventDefault();
      const cand = inp.value.trim();
      if (!cand) return;
      try {
        const res = await fetch("/api/auth/status", { headers: { "X-ProyekMedia-Token": cand } });
        const st = await res.json().catch(() => ({}));
        if (st && st.authenticated) {
          setLanToken(cand);
          try { dlg.close(); } catch (err) {}
          showToast("Token LAN validado y conectado");
          cleanup(cand);
          return;
        }
      } catch (err) {}
      if (errEl) {
        errEl.textContent = "Token LAN inválido. Verifica el código mostrado en la Computadora Principal.";
        errEl.hidden = false;
      }
      inp.focus();
      inp.select();
    };

    form.addEventListener("submit", onSubmit);
    if (cancelBtn) cancelBtn.addEventListener("click", onCancel);
    dlg.addEventListener("cancel", onCancel);
    if (!dlg.open) dlg.showModal();
    setTimeout(() => inp.focus(), 40);
  });
  return lanPromptPromise;
}

async function initLanAuth() {
  try {
    const sp = new URLSearchParams(location.search);
    const urlTok = (sp.get("token") || "").trim();
    if (urlTok) {
      setLanToken(urlTok);
      sp.delete("token");
      const cleanQs = sp.toString();
      const cleanUrl = location.pathname + (cleanQs ? `?${cleanQs}` : "") + location.hash;
      try { history.replaceState(null, "", cleanUrl); } catch (e) {}
    }
    const stRes = await fetch("/api/auth/status", { headers: lanAuthHeaders() });
    if (!stRes.ok) return;
    const st = await stRes.json().catch(() => ({}));
    lanAuthState = {
      lanMode: Boolean(st.lan_mode),
      requiresToken: Boolean(st.requires_token),
      isLocal: st.is_local !== false,
    };
    if (lanAuthState.requiresToken && !st.authenticated) {
      if (st.is_local) {
        const bRes = await fetch("/api/auth/bootstrap");
        if (bRes.ok) {
          const bData = await bRes.json().catch(() => ({}));
          if (bData && bData.token) setLanToken(bData.token);
        }
      } else {
        await promptLanToken();
      }
    }
    syncBackupLinkToken();
  } catch (e) {}
}

let lanNetworkInfo = { enabled: false, cli_forced: false, ips: [], urls: {}, token: "" };
let pairPollTimer = null;
let activePairId = "";

function stopPairPolling() {
  if (pairPollTimer) {
    clearInterval(pairPollTimer);
    pairPollTimer = null;
  }
  const dlg = document.getElementById("pairPinDialog");
  if (dlg && dlg.open) {
    try { dlg.close(); } catch (e) {}
  }
  activePairId = "";
}

async function pollPendingPairings() {
  if (!lanNetworkInfo.enabled || !lanAuthState.isLocal) return;
  try {
    const res = await fetch("/api/auth/pair/pending");
    if (!res.ok) return;
    const data = await res.json().catch(() => ({}));
    const list = Array.isArray(data.pending) ? data.pending : [];
    const dlg = document.getElementById("pairPinDialog");
    if (!dlg) return;
    if (list.length > 0) {
      const top = list[0];
      activePairId = top.pair_id;
      const devEl = document.getElementById("pairPinDevice");
      const codeEl = document.getElementById("pairPinCode");
      const cdEl = document.getElementById("pairPinCountdown");
      if (devEl) devEl.textContent = `📱 ${top.device_label} (${top.client_ip})`;
      if (codeEl) codeEl.textContent = String(top.pin || "0000");
      if (cdEl) cdEl.textContent = `Expira en ${top.remaining_sec} s`;
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open && activePairId) {
      activePairId = "";
      try { dlg.close(); } catch (e) {}
    }
  } catch (e) {}
}

function syncPairPolling() {
  if (lanNetworkInfo.enabled && lanAuthState.isLocal) {
    if (!pairPollTimer) {
      pollPendingPairings();
      pairPollTimer = setInterval(pollPendingPairings, 1200);
    }
  } else {
    stopPairPolling();
  }
}

document.getElementById("btnRejectPairPin")?.addEventListener("click", async () => {
  const pid = activePairId;
  activePairId = "";
  try { document.getElementById("pairPinDialog")?.close(); } catch (e) {}
  if (!pid) return;
  try {
    await api("/api/auth/pair/reject", {
      method: "POST",
      body: JSON.stringify({ pair_id: pid }),
    });
    showToast("Solicitud rechazada");
  } catch (e) {}
});

document.getElementById("btnRotateLetradorToken")?.addEventListener("click", async () => {
  try {
    await api("/api/auth/letrador/rotate", { method: "POST", body: "{}" });
    showToast("Tablets y iPads desvinculados — deberán ingresar un nuevo PIN");
  } catch (err) {
    showToast(err.message || "No se pudo desvincular", true);
  }
});

let lanQrTarget = "mando";
let selectedLanIp = "";

function describeLanIpLabel(ip) {
  const s = String(ip || "");
  if (s.startsWith("172.20.10.")) return `Hotspot / USB · ${s}`;
  if (s.startsWith("192.168.") || s.startsWith("10.")) return `WiFi / Red local · ${s}`;
  return `Red · ${s}`;
}

function renderLanQrBox() {
  const qrBox = document.getElementById("lanQrBox");
  const cap = document.getElementById("lanQrCaption");
  const svgs = (lanNetworkInfo && lanNetworkInfo.qr_svgs) || {};
  if (qrBox) {
    qrBox.innerHTML = svgs[lanQrTarget] || '<span style="font-size:11px;color:#64748b;padding:10px;text-align:center;">Sin QR disponible</span>';
  }
  if (cap) {
    const captions = {
      mando: "Escanea con Android o iPhone conectado al mismo WiFi para abrir <strong>/mando</strong> ya autorizado con tu clave LAN.",
      visor: "Escanea desde otra pantalla, tablet o iPad para abrir el <strong>Visor público (/visor)</strong> en solo lectura.",
      letrador: "Escanea en tu tablet o iPad de púlpito para abrir <strong>/letrador</strong> (luego pedirá el PIN de 4 dígitos en este equipo)."
    };
    cap.innerHTML = captions[lanQrTarget] || captions.mando;
  }
  document.querySelectorAll("#lanQrTabGroup [data-qr-target]").forEach(btn => {
    const active = btn.dataset.qrTarget === lanQrTarget;
    btn.classList.toggle("btn-brand", active);
  });
}

document.querySelectorAll("#lanQrTabGroup [data-qr-target]").forEach(btn => {
  btn.addEventListener("click", () => {
    lanQrTarget = btn.dataset.qrTarget || "mando";
    renderLanQrBox();
  });
});

function renderLanUi(info) {
  lanNetworkInfo = info || lanNetworkInfo;
  syncPairPolling();
  const on = Boolean(lanNetworkInfo.enabled);
  const ips = Array.isArray(lanNetworkInfo.ips) ? lanNetworkInfo.ips : [];
  const serverSel = lanNetworkInfo.selected_ip || "";
  if (serverSel && ips.includes(serverSel)) selectedLanIp = serverSel;
  else if (!selectedLanIp || !ips.includes(selectedLanIp)) selectedLanIp = ips[0] || "";
  const ipIdx = Math.max(0, ips.indexOf(selectedLanIp));
  const firstIp = selectedLanIp || ips[0] || "WiFi";
  const topBtn = document.getElementById("btnTopLanToggle");
  if (topBtn) {
    const lbl = document.getElementById("btnTopLanLabel") || topBtn;
    lbl.textContent = on ? "LAN: On" : "LAN: Off";
    topBtn.classList.toggle("active", on);
    topBtn.classList.toggle("is-lan-on", on);
    topBtn.classList.toggle("is-lan-off", !on);
    topBtn.setAttribute("aria-pressed", on ? "true" : "false");
  }
  const homeLan = document.getElementById("homeLanStatusText");
  if (homeLan) {
    homeLan.textContent = on ? `Activo en WiFi (${firstIp})` : "Solo este equipo";
    homeLan.classList.toggle("is-ok", on);
  }
  const modalBadge = document.getElementById("modalLanBadge");
  if (modalBadge) {
    modalBadge.textContent = on ? `Activo (${firstIp})` : "Solo este equipo";
    modalBadge.classList.toggle("ok", on);
  }
  const modalBtn = document.getElementById("btnModalLanToggle");
  if (modalBtn) {
    modalBtn.textContent = on ? "Desactivar Red LAN" : "Activar Red LAN";
    modalBtn.classList.toggle("btn-brand", !on);
    modalBtn.disabled = Boolean(on && lanNetworkInfo.cli_forced);
  }
  const dlgStatus = document.getElementById("lanDialogStatusText");
  const dlgBtn = document.getElementById("btnLanDialogToggle");
  const dlgBox = document.getElementById("lanDialogUrlsBox");
  const dlgNote = document.getElementById("lanDialogOffNote");
  const ipSelectorWrap = document.getElementById("lanIpSelectorWrap");
  const ipChipsEl = document.getElementById("lanIpChips");
  if (dlgStatus) {
    dlgStatus.textContent = on
      ? `Estado: Activo en WiFi local (${ips.join(", ") || "0.0.0.0"})`
      : "Estado: Solo este equipo (127.0.0.1)";
  }
  if (dlgBtn) {
    dlgBtn.textContent = on ? "Desactivar Red LAN" : "Activar Red LAN";
    dlgBtn.classList.toggle("btn-brand", !on);
    dlgBtn.classList.toggle("btn-danger", on);
    dlgBtn.disabled = Boolean(on && lanNetworkInfo.cli_forced);
  }
  if (ipSelectorWrap && ipChipsEl) {
    if (on && ips.length > 0) {
      ipChipsEl.innerHTML = "";
      ips.forEach(ip => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = `btn lan-ip-chip${ip === selectedLanIp ? " active" : ""}`;
        chip.dataset.lanIp = ip;
        chip.textContent = describeLanIpLabel(ip);
        chip.addEventListener("click", () => {
          selectedLanIp = ip;
          refreshLanNetworkState(ip);
        });
        ipChipsEl.appendChild(chip);
      });
      ipSelectorWrap.hidden = false;
    } else {
      ipSelectorWrap.hidden = true;
      ipChipsEl.innerHTML = "";
    }
  }
  if (dlgBox) dlgBox.hidden = !on;
  if (dlgNote) dlgNote.hidden = on;
  if (on) {
    const pickUrl = arr => (Array.isArray(arr) && (arr[ipIdx] || arr[0])) || "";
    const letr = pickUrl(lanNetworkInfo.urls && lanNetworkInfo.urls.letrador);
    const vis = pickUrl(lanNetworkInfo.urls && lanNetworkInfo.urls.visor);
    const obsUrl = pickUrl(lanNetworkInfo.urls && lanNetworkInfo.urls.obs);
    const mandoBase = pickUrl(lanNetworkInfo.urls && lanNetworkInfo.urls.mando);
    const ctrlBase = pickUrl(lanNetworkInfo.urls && lanNetworkInfo.urls.controller);
    const tok = lanNetworkInfo.token || getLanToken() || "";
    const ctrlUrl = ctrlBase && tok ? ctrlBase.replace(/\/#?$/, `/?token=${encodeURIComponent(tok)}`) : ctrlBase;
    const mandoUrl = lanNetworkInfo.mando_qr_url || (mandoBase && tok ? `${mandoBase}?token=${encodeURIComponent(tok)}` : mandoBase);
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    setVal("lanUrlMando", mandoUrl);
    setVal("lanUrlLetrador", letr);
    setVal("lanUrlVisor", vis);
    setVal("lanUrlObs", obsUrl);
    setVal("lanUrlController", ctrlUrl);
    setVal("lanTokenDisplay", tok);
    renderLanQrBox();
  }
}

async function refreshLanNetworkState(chosenIp = selectedLanIp) {
  try {
    const qs = chosenIp ? `?ip=${encodeURIComponent(chosenIp)}` : "";
    const res = await fetch(`/api/network/lan${qs}`, { headers: lanAuthHeaders(), cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json().catch(() => ({}));
    if (data && data.ok) {
      if (data.enabled && data.token && !getLanToken()) setLanToken(data.token);
      renderLanUi(data);
    }
  } catch (e) {}
}

async function setLanNetworkEnabled(wantOn, openDialogAfter = false) {
  try {
    const data = await api("/api/network/lan", {
      method: "POST",
      body: JSON.stringify({ enabled: Boolean(wantOn) }),
    });
    if (data.enabled && data.token) {
      setLanToken(data.token);
      lanAuthState.lanMode = true;
      lanAuthState.requiresToken = true;
    } else if (!data.enabled) {
      lanAuthState.lanMode = false;
      lanAuthState.requiresToken = false;
      syncBackupLinkToken();
    }
    renderLanUi(data);
    showToast(data.enabled ? "Red Local (iPad / LAN) activada" : "Red Local desactivada (solo este equipo)");
    if (openDialogAfter) {
      const dlg = document.getElementById("lanInfoDialog");
      if (dlg && !dlg.open) dlg.showModal();
    }
  } catch (err) {
    showToast(err.message || "No se pudo cambiar el modo LAN", true);
  }
}

function openLanInfoDialog() {
  refreshLanNetworkState().then(() => {
    const dlg = document.getElementById("lanInfoDialog");
    if (dlg && !dlg.open) dlg.showModal();
  });
}

document.getElementById("btnTopLanToggle")?.addEventListener("click", async () => {
  await refreshLanNetworkState();
  if (!lanNetworkInfo.enabled) {
    await setLanNetworkEnabled(true, true);
  } else {
    openLanInfoDialog();
  }
});
document.getElementById("btnModalLanToggle")?.addEventListener("click", () => {
  setLanNetworkEnabled(!lanNetworkInfo.enabled, !lanNetworkInfo.enabled);
});
document.getElementById("btnModalLanDetails")?.addEventListener("click", openLanInfoDialog);
document.getElementById("btnLanDialogToggle")?.addEventListener("click", () => {
  setLanNetworkEnabled(!lanNetworkInfo.enabled, false);
});
document.getElementById("btnLanRefreshIps")?.addEventListener("click", async () => {
  await refreshLanNetworkState(selectedLanIp);
  showToast("Interfaces de red actualizadas");
});
document.getElementById("closeLanInfoBtn")?.addEventListener("click", () => {
  document.getElementById("lanInfoDialog")?.close();
});
document.querySelectorAll("[data-copy-input]").forEach(btn => {
  btn.addEventListener("click", async () => {
    const inp = document.getElementById(btn.dataset.copyInput);
    if (!inp || !inp.value) return;
    try {
      await navigator.clipboard.writeText(inp.value);
      showToast("Copiado al portapapeles");
    } catch (e) {
      inp.select();
      document.execCommand("copy");
      showToast("Copiado");
    }
  });
});

let savedBgIluminacion = "51";

function isPresentingVisual() {
  return Boolean((liveState.ytId || "").trim() || (liveState.presUrl || "").trim());
}

function applyIlumUi(val) {
  const clean = String(val ?? "51");
  const range = document.getElementById("ilumRange");
  const label = document.getElementById("ilumVal");
  if (range) range.value = clean;
  if (label) label.textContent = clean + "%";
}

function syncReturnBgButton() {
  const btn = document.getElementById("btnReturnBg");
  if (btn) btn.hidden = !isPresentingVisual();
}

function enterVisualPresentationMode(forceReset100 = true) {
  if (!isPresentingVisual()) {
    savedBgIluminacion = String(liveState.iluminacion || "51");
  }
  if (forceReset100) {
    liveState.iluminacion = "100";
    applyIlumUi("100");
  }
}

function exitVisualPresentationMode() {
  liveState.iluminacion = savedBgIluminacion;
  applyIlumUi(savedBgIluminacion);
}

let activeToastTimer = null;
function showToast(msg, isError = false, opts = null) {
  const box = document.getElementById("toastBox");
  if (!box) return;
  if (activeToastTimer) {
    clearTimeout(activeToastTimer);
    activeToastTimer = null;
  }
  box.innerHTML = "";
  const el = document.createElement("div");
  el.className = "toast-msg" + (isError ? " error" : "");
  el.title = msg;
  const txt = document.createElement("span");
  txt.textContent = msg;
  txt.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;";
  el.appendChild(txt);
  const hasAction = Boolean(opts && opts.actionLabel && typeof opts.onAction === "function");
  const ms = (opts && Number(opts.duration)) || (hasAction ? 5500 : 3200);
  if (hasAction) {
    const actBtn = document.createElement("button");
    actBtn.type = "button";
    actBtn.className = "toast-action-btn";
    actBtn.textContent = opts.actionLabel;
    actBtn.addEventListener("click", () => {
      if (activeToastTimer) {
        clearTimeout(activeToastTimer);
        activeToastTimer = null;
      }
      el.remove();
      try { opts.onAction(); } catch (e) {}
    });
    el.appendChild(actBtn);
  }
  box.appendChild(el);
  activeToastTimer = setTimeout(() => {
    el.remove();
    activeToastTimer = null;
  }, ms);
}

function promptUnmuteToast(msg, onActivated = null) {
  showToast(msg, true, {
    actionLabel: "Activar sonido",
    onAction: () => {
      liveState.appMuted = false;
      syncMuteChrome();
      broadcastState();
      if (typeof onActivated === "function") {
        try { onActivated(); } catch (e) {}
      } else {
        showToast("🔊 Sonido activado");
      }
    },
  });
}

function formatBgBadgeName(url, fallback = "Fondo activo") {
  const raw = String(url || "").trim();
  if (!raw) return "Sin fondo";
  if (/^data:/i.test(raw)) return fallback;
  try {
    const tail = raw.split("?")[0].split("#")[0].split("/").pop() || "";
    const decoded = decodeURIComponent(tail).trim();
    return decoded || fallback;
  } catch (e) {
    return fallback;
  }
}

function syncBlackoutChrome() {
  const on = Boolean(liveState.blackout);
  const btn = document.getElementById("btnFooterBlackout");
  const lbl = document.getElementById("btnFooterBlackoutLabel");
  if (btn) {
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.classList.toggle("is-blackout-on", on);
  }
  if (lbl) lbl.textContent = on ? "Quitar Negro" : "Pantalla Negra";
}

function syncVisorStatusUi() {
  const alive = isVisorAliveSync();
  const btn = document.getElementById("btnOpenVisor");
  const lbl = document.getElementById("btnOpenVisorLabel");
  if (btn) btn.classList.toggle("is-visor-live", alive);
  if (lbl) lbl.textContent = alive ? "Visor Activo" : "Abrir Visor";
  const stepBadge = document.getElementById("homeStepVisorBadge");
  if (stepBadge) {
    stepBadge.textContent = alive ? "✓ Conectado" : "En espera";
    stepBadge.classList.toggle("badge-live-emerald", alive);
  }
  const homeStatus = document.getElementById("homeVisorStatusText");
  if (homeStatus) {
    const cNum = displayState.consoleDisplay ? displayState.consoleDisplay.num : null;
    const vNum = displayState.secondary ? displayState.secondary.num : null;
    const routeTag = (displayState.displays.length >= 2 && cNum && vNum)
      ? `Consola: P${cNum} → Visor: P${vNum}`
      : (cNum ? `Pantalla ${cNum}` : "");
    if (alive) {
      homeStatus.textContent = routeTag ? `Activo (${routeTag})` : "Activo y sincronizado";
    } else {
      homeStatus.textContent = routeTag ? `En espera · ${routeTag}` : "En espera — pulsa Abrir Visor";
    }
    homeStatus.classList.toggle("is-ok", alive);
  }
  const miniPill = document.getElementById("miniVisorStatusPill");
  if (miniPill) {
    miniPill.textContent = alive ? "● En vivo" : "Modo ensayo · Visor cerrado";
    miniPill.classList.toggle("is-live", alive);
    miniPill.classList.toggle("is-rehearsal", !alive);
    miniPill.title = alive
      ? "El Visor público está abierto y recibiendo cambios en vivo"
      : "El Visor público está cerrado: puedes ensayar aquí sin proyectar aún";
  }
}

const LETRADOR_ALIVE_KEY = "proyekmedia_letrador_alive";
let remoteLetradorOnline = false;

function isLetradorAliveSync() {
  if (letradorWin && !letradorWin.closed) return true;
  if (remoteLetradorOnline) return true;
  try {
    const ts = Number(localStorage.getItem(LETRADOR_ALIVE_KEY) || "0");
    return ts > 0 && (Date.now() - ts) < 3500;
  } catch (e) {
    return false;
  }
}

function syncLetradorStatusUi() {
  const alive = isLetradorAliveSync();
  const btn = document.getElementById("btnOpenLetrador");
  const lbl = document.getElementById("btnOpenLetradorLabel");
  if (btn) btn.classList.toggle("is-visor-live", alive);
  if (lbl) lbl.textContent = alive ? "Púlpito Activo" : "Monitor de Púlpito";
}

async function pollServerLetradorDiagnostics() {
  try {
    const res = await fetch(`/api/diagnostics/sync?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return;
    const d = await res.json().catch(() => null);
    if (d && typeof d.letrador_online === "boolean") {
      remoteLetradorOnline = d.letrador_online;
      syncLetradorStatusUi();
    }
  } catch (e) {}
}

window.addEventListener("storage", e => {
  if (e.key === VISOR_ALIVE_KEY) syncVisorStatusUi();
  if (e.key === LETRADOR_ALIVE_KEY) syncLetradorStatusUi();
});
setInterval(() => {
  syncVisorStatusUi();
  syncLetradorStatusUi();
}, 2500);
setInterval(pollServerLetradorDiagnostics, 4500);

const dobleFrame = document.getElementById("doble");
if (dobleFrame) {
  dobleFrame.addEventListener("load", () => {
    if (lastBroadcastPayload && dobleFrame.contentWindow) {
      try { dobleFrame.contentWindow.postMessage({ type: "STATE", payload: lastBroadcastPayload }, "*"); } catch (e) {}
    }
  });
}

let liveStatePostInFlight = false;
let pendingLiveStatePost = null;
let liveStateRetryTimer = null;
let lastServerAckSeq = 0;

function scheduleLiveStateRetry(delayMs = 900) {
  if (liveStateRetryTimer) return;
  liveStateRetryTimer = setTimeout(() => {
    liveStateRetryTimer = null;
    if (pendingLiveStatePost) flushLiveStatePost();
  }, delayMs);
}

async function flushLiveStatePost() {
  if (liveStatePostInFlight || !pendingLiveStatePost) return;
  liveStatePostInFlight = true;
  const payload = pendingLiveStatePost;
  pendingLiveStatePost = null;

  try {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const tid = ctrl ? setTimeout(() => ctrl.abort(), 3800) : null;
    let res;
    try {
      res = await fetch("/api/live_state", {
        method: "POST",
        cache: "no-store",
        headers: lanAuthHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(payload),
        signal: ctrl ? ctrl.signal : undefined
      });
    } finally {
      if (tid) clearTimeout(tid);
    }

    if (res && res.status === 401 && lanAuthState.isLocal) {
      try {
        const bRes = await fetch("/api/auth/bootstrap", { cache: "no-store" });
        const bData = bRes.ok ? await bRes.json().catch(() => null) : null;
        if (bData && bData.token) {
          setLanToken(bData.token);
          res = await fetch("/api/live_state", {
            method: "POST",
            cache: "no-store",
            headers: lanAuthHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify(payload)
          });
        }
      } catch (err) {}
    }

    if (res && res.ok) {
      const data = await res.json().catch(() => null);
      if (data && data._seq) lastServerAckSeq = Number(data._seq);
    } else {
      const stCode = res ? res.status : 0;
      pushClientError("sync", `POST /api/live_state falló (HTTP ${stCode})`);
      if (!pendingLiveStatePost) pendingLiveStatePost = payload;
      scheduleLiveStateRetry(1200);
    }
  } catch (err) {
    pushClientError("sync", `POST /api/live_state error: ${err && err.message ? err.message : "red"}`);
    if (!pendingLiveStatePost) pendingLiveStatePost = payload;
    scheduleLiveStateRetry(1200);
  } finally {
    liveStatePostInFlight = false;
    if (pendingLiveStatePost) {
      Promise.resolve().then(flushLiveStatePost);
    }
  }
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && lastBroadcastPayload) {
    pendingLiveStatePost = lastBroadcastPayload;
    flushLiveStatePost();
  }
});
window.addEventListener("online", () => {
  if (lastBroadcastPayload) {
    pendingLiveStatePost = lastBroadcastPayload;
    flushLiveStatePost();
  }
});

function broadcastState(extraCmd = "") {
  const payload = {
    ...liveState,
    savedBgIluminacion: String(savedBgIluminacion || liveState.iluminacion || "51"),
    appVersion: APP_VERSION,
    videoCommand: extraCmd,
    _lastActor: isLocalConsole() ? "desktop" : "remote-desktop",
    _bootId: LIVE_BOOT_ID,
    _seq: ++liveSeq
  };
  lastBroadcastPayload = payload;
  try { localStorage.setItem("proyekmedia_live_state", JSON.stringify(payload)); } catch (e) {}
  stageChannel.postMessage({ type: "STATE", payload });
  try {
    if (dobleFrame && dobleFrame.contentWindow) dobleFrame.contentWindow.postMessage({ type: "STATE", payload }, "*");
  } catch (e) {}
  try {
    if (visorWin && !visorWin.closed) visorWin.postMessage({ type: "STATE", payload }, "*");
  } catch (e) {}
  pendingLiveStatePost = payload;
  flushLiveStatePost();
  syncBlackoutChrome();
  if (typeof syncNotesAnunciosLiveUi === "function") syncNotesAnunciosLiveUi();
}

let lastServerFocusSeq = 0;

function applyRemoteStageSnapshot(st) {
  if (!st || typeof st !== "object") return;
  const incomingFocusSeq = Number(st._focusSeq || 0);
  if (incomingFocusSeq > lastServerFocusSeq) {
    const isInitialSync = lastServerFocusSeq === 0;
    lastServerFocusSeq = incomingFocusSeq;
    if (!isInitialSync) {
      try { window.focus(); } catch (e) {}
      if (st._focusMessage && typeof showToast === "function") showToast(st._focusMessage);
    }
  }
  if (st.hostAudio) handleIncomingHostAudio(st.hostAudio);
  if (st._bootId === LIVE_BOOT_ID) return;
  if (st._seq && Number(st._seq) > liveSeq) liveSeq = Number(st._seq);
  const syncKeys = [
    "text", "ref", "stageKind", "stageTitle", "nextText", "nextRef", "nextSlideUrl",
    "bgUrl", "bgType", "ytId", "presType", "presUrl", "presTitle",
    "presZoomScale", "presZoomX", "presZoomY",
    "ajuste", "iluminacion", "tamano", "maxtam", "textScalePct", "fuente", "anim", "animSpeed",
    "negrilla", "mostrarver", "mayus", "borrartexto", "colorlet", "colorsom",
    "marg_arr", "marg_aba", "marg_izq", "marg_der", "refSizePct", "anuncio", "anuncioSpeed",
    "timerMode", "timerLabel", "timerPlacement", "timerCorner", "timerTarget", "timerClock24h", "timerRunning",
    "timerTargetTs", "timerStartTs", "timerPausedMs", "timerSizePct",
    "videoMuted", "appMuted", "blackout", "obsConfig", "ctx"
  ];
  for (const k of syncKeys) {
    if (k in st) liveState[k] = st[k];
  }
  if (st.savedBgIluminacion != null) savedBgIluminacion = String(st.savedBgIluminacion);
  applyIlumUi(liveState.iluminacion);
  if (typeof applyTextScaleUi === "function") applyTextScaleUi(liveState.textScalePct ?? (liveState.maxtam === "0" ? "75" : "100"));
  syncReturnBgButton();
  syncMuteChrome();
  syncBlackoutChrome();
  syncActiveBackgroundCards(liveState.bgUrl || "");
  if (typeof syncPresZoomUi === "function") syncPresZoomUi();
  if (typeof syncLocalVideoLiveBar === "function") syncLocalVideoLiveBar();
  if (typeof syncNotesAnunciosLiveUi === "function") syncNotesAnunciosLiveUi();
  const cleanBg = liveState.bgUrl ? formatBgBadgeName(liveState.bgUrl) : "Sin fondo";
  const nowBadge = document.getElementById("topMediosNowBadge");
  if (nowBadge && liveState.bgUrl) nowBadge.textContent = cleanBg;
  const payload = { ...liveState, appVersion: APP_VERSION, videoCommand: st.videoCommand || "", _bootId: st._bootId || LIVE_BOOT_ID, _seq: st._seq || liveSeq };
  lastBroadcastPayload = payload;
  try { localStorage.setItem("proyekmedia_live_state", JSON.stringify(payload)); } catch (e) {}
  stageChannel.postMessage({ type: "STATE", payload });
  try { if (dobleFrame && dobleFrame.contentWindow) dobleFrame.contentWindow.postMessage({ type: "STATE", payload }, "*"); } catch (e) {}
  try { if (visorWin && !visorWin.closed) visorWin.postMessage({ type: "STATE", payload }, "*"); } catch (e) {}
}

let desktopSyncEs = null;
let desktopLastPollSig = "";
function initDesktopStageSync() {
  const connectDesktopSse = () => {
    if (typeof EventSource === "undefined") return;
    try { if (desktopSyncEs) desktopSyncEs.close(); } catch (e) {}
    try {
      desktopSyncEs = new EventSource("/api/stage/stream");
      desktopSyncEs.onmessage = ev => {
        try {
          const st = JSON.parse(ev.data || "{}");
          applyRemoteStageSnapshot(st);
        } catch (e) {}
      };
      desktopSyncEs.onerror = () => {
        try { desktopSyncEs.close(); } catch (e) {}
        setTimeout(connectDesktopSse, 1600);
      };
    } catch (e) {}
  };
  connectDesktopSse();

  const pollRole = isLocalConsole() ? "console" : "remote_console";
  const pollOnce = async () => {
    if (document.hidden) return;
    try {
      const st = await fetch(`/api/live_state?role=${pollRole}&t=${Date.now()}`, {
        cache: "no-store",
        headers: lanAuthHeaders(),
      }).then(r => r.ok ? r.json() : null);
      if (!st || typeof st !== "object") return;
      const sig = JSON.stringify([st._bootId || "", st._seq || 0, st._focusSeq || 0, st.hostAudio?.commandSeq || 0, st.hostAudio?.yt?.playing || false, st.hostAudio?.yt?.id || ""]);
      if (sig !== desktopLastPollSig) {
        desktopLastPollSig = sig;
        applyRemoteStageSnapshot(st);
      }
    } catch (e) {}
  };
  setInterval(pollOnce, isLocalConsole() ? 3000 : 1800);
  window.addEventListener("focus", pollOnce);
}

stageChannel.onmessage = e => {
  if (e.data && e.data.type === "LETRADOR_BYE") {
    remoteLetradorOnline = false;
    try { localStorage.removeItem(LETRADOR_ALIVE_KEY); } catch (err) {}
    syncLetradorStatusUi();
    return;
  }
  if (e.data && e.data.type === "LETRADOR_PONG") {
    try { localStorage.setItem(LETRADOR_ALIVE_KEY, String(Date.now())); } catch (err) {}
    syncLetradorStatusUi();
    return;
  }
  if (e.data && e.data.type === "VISOR_BYE") {
    visorVersionMismatch = false;
    try {
      localStorage.removeItem(VISOR_ALIVE_KEY);
      localStorage.removeItem(VISOR_FS_KEY);
    } catch (err) {}
    syncVisorStatusUi();
    return;
  }
  if (e.data && e.data.type === "VISOR_PONG") {
    const v = e.data.version || "";
    visorVersionMismatch = v !== APP_VERSION;
    syncVisorStatusUi();
    if (visorVersionMismatch && !visorMismatchWarned) {
      visorMismatchWarned = true;
      showToast("⚠️ El Visor externo está en una versión anterior: pulsa «Abrir Visor» o recárgalo (Cmd+R)", true);
    }
    return;
  }
  if (e.data && e.data.type === "PRES_STEP") {
    const dir = Number(e.data.dir || 0);
    if (!dir) return;
    if (liveState.presType === "slide" && presState && presState.activeSlides.length) {
      const base = presState.activeSlideIdx < 0 ? 0 : presState.activeSlideIdx + dir;
      const target = Math.max(0, Math.min(presState.activeSlides.length - 1, base));
      selectPresSlide(target);
    } else if (presState && presState.activeTab === "outlines" && outlineState && outlineState.points.length) {
      stepOutlinePoint(dir);
    }
  }
};

async function api(url, opts = {}) {
  const buildHeaders = () => lanAuthHeaders({ "Content-Type": "application/json", ...(opts.headers || {}) });
  let res = await fetch(url, {
    ...opts,
    headers: buildHeaders()
  });
  if (res.status === 401) {
    setLanToken("");
    const entered = await promptLanToken();
    if (entered) {
      res = await fetch(url, {
        ...opts,
        headers: buildHeaders()
      });
    }
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Error HTTP " + res.status);
  return data;
}

// ============================================================
// NAVEGACIÓN LATERAL Y FOOTER ESPEJO 1:1
// ============================================================
const screenNavBtns = Array.from(document.querySelectorAll("[data-screen]"));
const views = Array.from(document.querySelectorAll("[data-view]"));

let activeDbTab = "bibles";
function openDbTab(tabName = "bibles") {
  activeDbTab = tabName;
  document.querySelectorAll(".db-tab-btn").forEach(b => {
    const on = b.dataset.dbTab === tabName;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  });
  const map = {
    bibles: "panelDbBibles",
    online: "panelDbOnlineBibles",
    songbooks: "panelDbSongbooks",
    templates: "panelDbTemplates"
  };
  Object.entries(map).forEach(([k, id]) => {
    const el = document.getElementById(id);
    if (el) el.hidden = k !== tabName;
  });
  if (tabName === "online") {
    if (typeof loadApiBibleStatus === "function") loadApiBibleStatus().catch(() => {});
    renderOnlineBiblesCatalog().catch(() => {});
  }
}

const SCREENS_WITHOUT_MINI_VISOR = new Set(["bien", "crearfondos", "updates", "info", "ayuda"]);
let currentScreenId = "bien";
let lastNonHelpScreenId = "bien";

function openScreen(screenId, opts = {}) {
  if (screenId !== "ayuda") lastNonHelpScreenId = screenId;
  currentScreenId = screenId;
  try { localStorage.setItem(CONSOLE_SESSION_KEY, JSON.stringify({ ts: Date.now(), screen: screenId, clean: false })); } catch (e) {}
  screenNavBtns.forEach(b => b.dataset.screen === screenId ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  views.forEach(v => { v.hidden = v.dataset.view !== screenId; });
  const mv = document.getElementById("miniVisorFloat");
  if (mv) {
    const hideMini = SCREENS_WITHOUT_MINI_VISOR.has(screenId);
    mv.hidden = hideMini;
    if (!hideMini && typeof positionMiniVisorOverCol1 === "function") {
      requestAnimationFrame(positionMiniVisorOverCol1);
    }
  }
  if (screenId === "marco" && !bibleState.booksLoaded) loadBibleBooks();
  if (screenId === "canciones" && !songState.loaded) loadCancionesInit();
  if (screenId === "fondos" && !fondosState.loaded) loadFondosDirs();
  if (screenId === "videoplayer" && !presState.loaded) loadPresentations();
  if (screenId === "crearfondos") renderIaToolGuide(iaGuideState.activeId);
  if (screenId === "updates") {
    if (opts.dbTab) openDbTab(opts.dbTab);
    refreshDbManagement();
  }
  if (screenId === "ayuda") {
    if (mediosPanel && mediosPanel.matches(":popover-open")) {
      try { mediosPanel.hidePopover(); } catch (e) {}
      if (typeof syncMediosChrome === "function") syncMediosChrome();
    }
    if (window.ProyekMediaManual && typeof window.ProyekMediaManual.onEnter === "function") {
      window.ProyekMediaManual.onEnter(opts);
    }
  }
}

window.ProyekMediaAppBridge = {
  version: APP_VERSION,
  api: (url, opts) => api(url, opts),
  showToast: (msg, isError) => showToast(msg, isError),
  openScreen: (id, opts) => openScreen(id, opts),
  getLastScreen: () => lastNonHelpScreenId || "bien",
  getClientDiagnostics: () => ({
    app_version: APP_VERSION,
    browser: navigator.userAgent || "",
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    theme: document.documentElement.getAttribute("data-theme") || "light",
    low_spec: document.documentElement.getAttribute("data-low-spec") === "1",
    device_memory: navigator.deviceMemory ?? null,
    hw_concurrency: navigator.hardwareConcurrency ?? null,
    last_screen: lastNonHelpScreenId || "bien",
    visor_open: isVisorAliveSync(),
    js_errors: CLIENT_ERROR_LOG.slice(),
  }),
};

screenNavBtns.forEach(btn => btn.addEventListener("click", () => openScreen(btn.dataset.screen)));
document.getElementById("btnTopFeedback")?.addEventListener("click", () => {
  const ctxScreen = currentScreenId || "bien";
  openScreen("ayuda", { contextScreen: ctxScreen });
  setTimeout(() => {
    if (window.ProyekMediaManual && typeof window.ProyekMediaManual.openFeedback === "function") {
      window.ProyekMediaManual.openFeedback(ctxScreen);
    }
  }, 40);
});
document.querySelectorAll("[data-jump-screen]").forEach(btn => {
  btn.addEventListener("click", () => openScreen(btn.dataset.jumpScreen));
});
document.querySelectorAll("[data-proxy-click]").forEach(btn => {
  btn.addEventListener("click", () => {
    const target = document.querySelector(btn.dataset.proxyClick);
    if (target) target.click();
  });
});

// Tooltips flotantes visibles fuera del rail (.rail usa overflow:visible + capa fija z-index:9999) y encima del footer compacto
const floatingTooltip = document.getElementById("floatingTooltip");
function showFloatingTooltip(el) {
  if (!floatingTooltip || !el || !el.dataset.tip) return;
  floatingTooltip.textContent = el.dataset.tip;
  floatingTooltip.hidden = false;
  floatingTooltip.classList.add("show");
  const rect = el.getBoundingClientRect();
  const tipRect = floatingTooltip.getBoundingClientRect();
  let left;
  let top;
  if (el.classList.contains("footer-nav-btn")) {
    left = Math.max(8, Math.min(window.innerWidth - tipRect.width - 8, Math.round(rect.left + rect.width / 2 - tipRect.width / 2)));
    top = Math.max(8, Math.round(rect.top - tipRect.height - 8));
  } else {
    left = Math.round(rect.right + 10);
    top = Math.max(8, Math.min(window.innerHeight - tipRect.height - 8, Math.round(rect.top + rect.height / 2 - tipRect.height / 2)));
  }
  floatingTooltip.style.left = `${left}px`;
  floatingTooltip.style.top = `${top}px`;
}
function hideFloatingTooltip() {
  if (!floatingTooltip) return;
  floatingTooltip.classList.remove("show");
  floatingTooltip.hidden = true;
}
document.querySelectorAll(".rail-btn[data-tip], .footer-nav-btn[data-tip]").forEach(btn => {
  btn.addEventListener("mouseenter", () => showFloatingTooltip(btn));
  btn.addEventListener("focus", () => showFloatingTooltip(btn));
  btn.addEventListener("mouseleave", hideFloatingTooltip);
  btn.addEventListener("blur", hideFloatingTooltip);
  btn.addEventListener("click", hideFloatingTooltip);
});

// ============================================================
// TEMA CLARO / OSCURO + PERSISTENCIA SETTINGS
// ============================================================
const DEFAULT_UI_COLOR = "#880e4f";
let currentUiColor = DEFAULT_UI_COLOR;

function parseHexRgb(hex) {
  const m = String(hex || "").trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return { r: 136, g: 14, b: 79, hex: DEFAULT_UI_COLOR };
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, hex: "#" + m[1].toLowerCase() };
}

function shadeRgb({ r, g, b }, factor) {
  const adj = c => factor < 0
    ? Math.round(c * (1 + factor))
    : Math.round(c + (255 - c) * factor);
  const rr = Math.max(0, Math.min(255, adj(r)));
  const gg = Math.max(0, Math.min(255, adj(g)));
  const bb = Math.max(0, Math.min(255, adj(b)));
  return "#" + [rr, gg, bb].map(v => v.toString(16).padStart(2, "0")).join("");
}

function applyUiColor(hexColor) {
  const rgb = parseHexRgb(hexColor);
  currentUiColor = rgb.hex;
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  const lum = (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255;

  const brandHex = lum > 0.72 ? shadeRgb(rgb, -0.35) : rgb.hex;
  const brandRgb = parseHexRgb(brandHex);
  const navBg = isDark ? shadeRgb(brandRgb, -0.38) : shadeRgb(brandRgb, -0.12);
  const sidebarBg = isDark ? shadeRgb(brandRgb, -0.46) : brandHex;
  const brandDeep = shadeRgb(brandRgb, -0.22);
  const brandLight = shadeRgb(brandRgb, 0.16);
  const brandSoft = `rgba(${brandRgb.r}, ${brandRgb.g}, ${brandRgb.b}, ${isDark ? 0.22 : 0.11})`;
  const brandBorder = `rgba(${brandRgb.r}, ${brandRgb.g}, ${brandRgb.b}, ${isDark ? 0.45 : 0.36})`;
  const brandInk = isDark ? shadeRgb(brandRgb, Math.max(0.55, 0.72 - lum * 0.25)) : brandHex;

  const rootStyle = document.documentElement.style;
  rootStyle.setProperty("--brand", brandHex);
  rootStyle.setProperty("--brand-deep", brandDeep);
  rootStyle.setProperty("--brand-light", brandLight);
  rootStyle.setProperty("--brand-soft", brandSoft);
  rootStyle.setProperty("--brand-border", brandBorder);
  rootStyle.setProperty("--brand-ink", brandInk);
  rootStyle.setProperty("--nav-bg", navBg);
  rootStyle.setProperty("--sidebar-bg", sidebarBg);

  const popPicker = document.getElementById("popUiColor");
  if (popPicker && popPicker.value.toLowerCase() !== rgb.hex) popPicker.value = rgb.hex;
  const dot = document.getElementById("topUiColorDot");
  if (dot) dot.style.background = rgb.hex;
  document.querySelectorAll(".ui-swatch").forEach(btn => {
    btn.classList.toggle("active", (btn.dataset.color || "").toLowerCase() === rgb.hex);
  });
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme === "dark" ? "dark" : "light");
  const toggleBtn = document.getElementById("btnToggleTheme");
  if (toggleBtn) toggleBtn.textContent = theme === "dark" ? "☀️ Cambiar a Modo Claro" : "🌙 Cambiar a Modo Oscuro";
  applyUiColor(currentUiColor);
}

document.getElementById("btnToggleTheme")?.addEventListener("click", () => {
  const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
  applyTheme(next);
  saveSettings({ theme: next });
});

document.getElementById("btnUiColorQuick")?.addEventListener("click", () => {
  document.getElementById("btnTopAppearance")?.click();
});

// Fallback defensivo solo si el navegador no soporta Popover API nativo
if (!Object.hasOwn(HTMLElement.prototype, "popover")) {
  const appBtn = document.getElementById("btnTopAppearance");
  const appPop = document.getElementById("appearancePopover");
  if (appBtn && appPop) {
    appPop.hidden = true;
    appBtn.addEventListener("click", () => {
      appPop.hidden = !appPop.hidden;
      appPop.classList.toggle(":popover-open", !appPop.hidden);
    });
  }
}

document.querySelectorAll(".ui-swatch").forEach(btn => {
  btn.addEventListener("click", () => {
    const col = btn.dataset.color || DEFAULT_UI_COLOR;
    applyUiColor(col);
    saveSettings({ uicolor: currentUiColor });
  });
});

document.getElementById("optUiColor")?.addEventListener("input", e => {
  applyUiColor(e.target.value);
  saveSettings({ uicolor: currentUiColor });
});
document.getElementById("popUiColor")?.addEventListener("input", e => {
  applyUiColor(e.target.value);
  saveSettings({ uicolor: currentUiColor });
});

document.getElementById("btnResetUiColor")?.addEventListener("click", () => {
  applyUiColor(DEFAULT_UI_COLOR);
  saveSettings({ uicolor: DEFAULT_UI_COLOR });
});
document.getElementById("btnPopResetUiColor")?.addEventListener("click", () => {
  applyUiColor(DEFAULT_UI_COLOR);
  saveSettings({ uicolor: DEFAULT_UI_COLOR });
});

let settingsTimer = null;
let pendingSettings = {};
function saveSettings(partial, immediate = false) {
  Object.assign(pendingSettings, partial);
  clearTimeout(settingsTimer);
  if (immediate) {
    const batch = pendingSettings;
    pendingSettings = {};
    return api("/api/settings", { method: "PUT", body: JSON.stringify(batch) }).catch(() => {});
  }
  settingsTimer = setTimeout(() => {
    const batch = pendingSettings;
    pendingSettings = {};
    api("/api/settings", { method: "PUT", body: JSON.stringify(batch) }).catch(() => {});
  }, 250);
  return Promise.resolve();
}

// ============================================================
// BIBLIA (BÚSQUEDA INSTANTÁNEA FTS5 + NAVEGACIÓN)
// ============================================================
const bibleState = {
  bibles: [],
  activeBibleId: 1,
  activeAbbr: "RV1960",
  testament: "0",
  books: [],
  booksLoaded: false,
  selectedBook: null,
  loadedBookId: 0,
  selectedChapter: 1,
  verses: [],
  selectedVerseIdx: -1,
  activeSearchQuery: "",
  searchRows: [],
  searchActiveIdx: -1,
  previewOnly: false,
  previewVerseIdx: -1,
  history: (() => {
    try {
      const arr = JSON.parse(localStorage.getItem("proyekmedia_bible_history") || "[]");
      if (!Array.isArray(arr)) return [];
      if (localStorage.getItem("proyekmedia_bible_hist_order") !== "chrono_v1") {
        arr.reverse();
        try {
          localStorage.setItem("proyekmedia_bible_history", JSON.stringify(arr.slice(-80)));
          localStorage.setItem("proyekmedia_bible_hist_order", "chrono_v1");
        } catch (e) {}
      }
      return arr;
    } catch (e) { return []; }
  })()
};

function saveBibleHistory() {
  try {
    localStorage.setItem("proyekmedia_bible_history", JSON.stringify(bibleState.history.slice(-80)));
    localStorage.setItem("proyekmedia_bible_hist_order", "chrono_v1");
  } catch (e) {}
}

function recordBibleHistory(v) {
  const key = `${v.book_id}:${v.chapter}:${v.verse}:${bibleState.activeAbbr}`;
  const existingIdx = bibleState.history.findIndex(h => h.key === key);
  if (existingIdx >= 0) {
    // Mantener posición cronológica original donde se proyectó por primera vez
    bibleState.history[existingIdx].text = v.text;
  } else {
    bibleState.history.push({
      key,
      book_id: v.book_id,
      book_name: v.book_name,
      chapter: v.chapter,
      verse: v.verse,
      text: v.text,
      abbr: bibleState.activeAbbr
    });
    if (bibleState.history.length > 80) {
      bibleState.history = bibleState.history.slice(-80);
    }
  }
  saveBibleHistory();
  renderHistoryBlockOnly();
}

let bibleHistoryCollapsed = new Set();
try {
  const savedCollapsed = JSON.parse(localStorage.getItem("proyekmedia_bible_hist_collapsed") || "[]");
  if (Array.isArray(savedCollapsed)) {
    savedCollapsed.forEach(name => { if (name) bibleHistoryCollapsed.add(String(name)); });
  }
} catch (e) {}

function saveBibleHistoryCollapsed() {
  try {
    localStorage.setItem("proyekmedia_bible_hist_collapsed", JSON.stringify([...bibleHistoryCollapsed]));
  } catch (e) {}
}

function buildBibleHistoryEl() {
  const wrap = document.createElement("div");
  wrap.className = "hist-wrap";
  wrap.id = "bibleHistoryWrap";

  const head = document.createElement("div");
  head.className = "hist-header";
  head.innerHTML = `<span>Historial por libro (${bibleState.history.length})</span>`;
  if (bibleState.history.length) {
    const clrBtn = document.createElement("button");
    clrBtn.type = "button";
    clrBtn.className = "btn btn-sm";
    clrBtn.textContent = "Limpiar";
    clrBtn.addEventListener("click", () => {
      bibleState.history = [];
      bibleHistoryCollapsed.clear();
      saveBibleHistory();
      saveBibleHistoryCollapsed();
      renderHistoryBlockOnly();
    });
    head.appendChild(clrBtn);
  }
  wrap.appendChild(head);

  if (!bibleState.history.length) {
    const empty = document.createElement("p");
    empty.style.cssText = "margin:4px 0 0;font-size:12px;color:var(--text-muted);";
    empty.textContent = "Los versículos proyectados aparecerán agrupados por libro aquí.";
    wrap.appendChild(empty);
    return wrap;
  }

  // Agrupar cronológicamente (primero que se mostró arriba, seguido de los demás) y ordenar de menor a mayor
  const groups = new Map();
  bibleState.history.forEach(item => {
    if (!groups.has(item.book_name)) groups.set(item.book_name, []);
    groups.get(item.book_name).push(item);
  });

  groups.forEach((items, bookName) => {
    const orderedItems = items.slice().sort((a, b) => (Number(a.chapter) - Number(b.chapter)) || (Number(a.verse) - Number(b.verse)));
    const det = document.createElement("details");
    det.className = "hist-group";
    det.dataset.bookGroup = bookName;
    det.open = !bibleHistoryCollapsed.has(bookName);
    det.addEventListener("toggle", () => {
      if (det.open) bibleHistoryCollapsed.delete(bookName);
      else bibleHistoryCollapsed.add(bookName);
      saveBibleHistoryCollapsed();
    });
    const sum = document.createElement("summary");
    sum.className = "hist-group-head";
    sum.innerHTML = `<span>${bookName}</span><span class="badge">${orderedItems.length}</span>`;
    det.appendChild(sum);

    const listBox = document.createElement("div");
    listBox.className = "hist-group-items";
    orderedItems.forEach(item => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "hist-verse-btn";
      btn.innerHTML = `<strong>${item.chapter}:${item.verse}</strong> <span style="color:var(--text-muted);">(${item.abbr})</span> — ${item.text.slice(0, 74)}${item.text.length > 74 ? "…" : ""}`;
      btn.addEventListener("click", async () => {
        const matchedBook = bibleState.books.find(b => b.book_id === item.book_id);
        if (matchedBook) {
          bibleState.selectedBook = matchedBook;
          renderBibleBooks();
        }
        await loadBibleChapter(item.book_id, item.chapter, item.verse);
        const foundIdx = bibleState.verses.findIndex(v => v.verse === item.verse);
        if (foundIdx >= 0) selectBibleVerse(foundIdx);
      });
      listBox.appendChild(btn);
    });
    det.appendChild(listBox);
    wrap.appendChild(det);
  });
  return wrap;
}

function renderHistoryBlockOnly() {
  const existing = document.getElementById("bibleHistoryWrap");
  if (!existing) return;
  const replacement = buildBibleHistoryEl();
  existing.replaceWith(replacement);
}

async function loadBiblesList() {
  bibleState.bibles = await api("/api/bibles");
  const curStillVisible = bibleState.bibles.find(b => b.id === Number(bibleState.activeBibleId));
  const def = curStillVisible || bibleState.bibles.find(b => b.is_default) || bibleState.bibles[0];
  if (def) {
    bibleState.activeBibleId = def.id;
    bibleState.activeAbbr = def.abbr;
  }
  const opts = bibleState.bibles.map(b => `<option value="${b.id}">${b.name} (${b.abbr})</option>`).join("") +
    `<option value="__online__">🌐 Buscar en Biblias En Línea...</option>`;
  const sel = document.getElementById("bibleVersionSelect");
  sel.innerHTML = opts;
  if (def) sel.value = String(bibleState.activeBibleId);
}

function setActiveBible(id) {
  if (id === "__online__") {
    document.getElementById("bibleVersionSelect").value = String(bibleState.activeBibleId);
    openOnlineBibleDialog();
    return;
  }
  bibleState.activeBibleId = Number(id);
  const found = bibleState.bibles.find(b => b.id === bibleState.activeBibleId);
  bibleState.activeAbbr = found ? found.abbr : "";
  document.getElementById("bibleVersionSelect").value = String(id);
  if (bibleState.booksLoaded) loadBibleBooks();
  if (bibleState.selectedBook) loadBibleChapter(bibleState.selectedBook.book_id, bibleState.selectedChapter);
}

document.getElementById("bibleVersionSelect").addEventListener("change", e => setActiveBible(e.target.value));
document.getElementById("btnOpenOnlineBibles")?.addEventListener("click", () => openOnlineBibleDialog());
document.getElementById("btnManageBibles").addEventListener("click", () => openScreen("updates", { dbTab: "bibles" }));

const bibleBookFilterInput = document.getElementById("bibleBookFilter");
const btnClearBibleBookFilter = document.getElementById("btnClearBibleBookFilter");
function syncBookFilterClearBtn() {
  if (btnClearBibleBookFilter) btnClearBibleBookFilter.hidden = !bibleBookFilterInput.value.length;
}

async function loadBibleBooks() {
  const data = await api(`/api/bibles/books?bible_id=${bibleState.activeBibleId}&testament=${bibleState.testament}`);
  bibleState.books = data.books || [];
  bibleState.booksLoaded = true;
  renderBibleBooks();
  const mid = document.getElementById("bibleMiddlePane");
  if (!mid.children.length && !bibleState.selectedBook) {
    mid.appendChild(buildBibleHistoryEl());
  }
}

function renderBibleBooks(scrollToActive = false) {
  syncBookFilterClearBtn();
  const q = bibleBookFilterInput.value.trim().toLowerCase();
  const box = document.getElementById("bibleBooksContainer");
  box.innerHTML = "";
  let activeBtn = null;
  const filtered = bibleState.books.filter(b => !q || b.book_name.toLowerCase().includes(q));
  const showSeparators = String(bibleState.testament || "0") === "0";
  const otBooks = filtered.filter(b => Number(b.book_id) <= 39);
  const ntBooks = filtered.filter(b => Number(b.book_id) >= 40);

  const appendBookBtn = b => {
    const btn = document.createElement("button");
    btn.type = "button";
    const isAct = Boolean(bibleState.selectedBook && bibleState.selectedBook.book_id === b.book_id);
    btn.className = "list-item" + (isAct ? " active" : "");
    btn.innerHTML = `<span>${b.book_name}</span><span class="badge">${b.chapters}</span>`;
    btn.addEventListener("click", () => {
      bibleState.selectedBook = b;
      renderBibleBooks();
      renderChapterGrid(b);
    });
    if (isAct) activeBtn = btn;
    box.appendChild(btn);
  };

  if (showSeparators && (otBooks.length || ntBooks.length)) {
    if (otBooks.length) {
      const sep = document.createElement("div");
      sep.className = "bible-testament-sep";
      sep.innerHTML = `<span>Antiguo Testamento</span><span>${otBooks.length}</span>`;
      box.appendChild(sep);
      otBooks.forEach(appendBookBtn);
    }
    if (ntBooks.length) {
      const sep = document.createElement("div");
      sep.className = "bible-testament-sep";
      sep.innerHTML = `<span>Nuevo Testamento</span><span>${ntBooks.length}</span>`;
      box.appendChild(sep);
      ntBooks.forEach(appendBookBtn);
    }
  } else {
    filtered.forEach(appendBookBtn);
  }
  if (scrollToActive && activeBtn) {
    activeBtn.scrollIntoView({ block: "nearest" });
  }
}
bibleBookFilterInput.addEventListener("input", renderBibleBooks);
btnClearBibleBookFilter.addEventListener("click", () => {
  bibleBookFilterInput.value = "";
  renderBibleBooks();
  bibleBookFilterInput.focus();
});

function renderChapterGrid(book) {
  document.getElementById("bibleChapterTitle").textContent = `${book.book_name} · Capítulos`;
  document.getElementById("btnBackToChapters").hidden = true;
  const mid = document.getElementById("bibleMiddlePane");
  const grid = document.createElement("div");
  grid.className = "chapter-grid";
  for (let c = 1; c <= book.chapters; c++) {
    const btn = document.createElement("button");
    btn.type = "button";
    const isActiveChap = Number(bibleState.loadedBookId) === Number(book.book_id) && c === bibleState.selectedChapter;
    btn.className = "chap-btn" + (isActiveChap ? " active" : "");
    btn.textContent = c;
    btn.addEventListener("click", () => loadBibleChapter(book.book_id, c));
    grid.appendChild(btn);
  }
  mid.innerHTML = "";
  mid.appendChild(grid);
  mid.appendChild(buildBibleHistoryEl());
  mid.scrollTop = 0;
}

async function loadBibleChapter(bookId, chapter, targetVerse = null, opts = {}) {
  const preserveSearch = Boolean(opts && opts.preserveSearch);
  const projectTarget = Boolean(opts && opts.projectTarget);
  const previewOnly = targetVerse != null && Boolean(opts && opts.previewOnly) && !projectTarget;
  bibleState.loadedBookId = Number(bookId);
  bibleState.selectedChapter = chapter;
  const verses = await api(`/api/bibles/chapter?bible_id=${bibleState.activeBibleId}&book_id=${bookId}&chapter=${chapter}`);
  bibleState.verses = verses;
  const targetIdx = targetVerse != null ? verses.findIndex(v => v.verse === Number(targetVerse)) : 0;
  const resolvedIdx = targetIdx >= 0 ? targetIdx : 0;
  bibleState.selectedVerseIdx = resolvedIdx;
  bibleState.previewOnly = previewOnly;
  bibleState.previewVerseIdx = previewOnly ? resolvedIdx : -1;

  const matchedBook = bibleState.books.find(b => b.book_id === Number(bookId));
  if (matchedBook) {
    bibleState.selectedBook = matchedBook;
    renderBibleBooks(preserveSearch || targetVerse != null);
    if (!preserveSearch) renderChapterGrid(matchedBook);
  } else {
    bibleState.selectedBook = null;
    renderBibleBooks(false);
    if (!preserveSearch) {
      const bookName = verses[0] ? verses[0].book_name : "Capítulo";
      document.getElementById("bibleChapterTitle").textContent = `${bookName} ${chapter}`;
      document.getElementById("btnBackToChapters").hidden = true;
      const mid = document.getElementById("bibleMiddlePane");
      mid.innerHTML = "";
      mid.appendChild(buildBibleHistoryEl());
      mid.scrollTop = 0;
    }
  }

  renderBibleReader(verses);
  if (typeof refreshBibleChapterTtsStatus === "function") {
    await refreshBibleChapterTtsStatus(bookId, chapter, verses.length);
  }
  if (
    typeof prefetchBibleVerseAtIndex === "function" &&
    bibleAudioState.enabled &&
    !liveState.appMuted &&
    !bibleAudioState.prepRunning &&
    !bibleAudioState.antifonalMode &&
    !projectTarget &&
    verses.length > 0
  ) {
    const chKey = `${bibleState.activeBibleId || 0}:${Number(bookId)}:${Number(chapter)}`;
    const preIdx = targetVerse != null ? resolvedIdx : 0;
    prefetchBibleVerseAtIndex(preIdx, chKey);
  }
  if (targetVerse != null && resolvedIdx >= 0) {
    const cards = document.querySelectorAll("#bibleReaderBody .stanza-card");
    if (cards[resolvedIdx]) scrollBibleCardIntoSafeView(cards[resolvedIdx], true);
  }
  if (projectTarget && resolvedIdx >= 0) {
    selectBibleVerse(resolvedIdx);
  }
}

document.getElementById("btnBackToChapters").addEventListener("click", () => {
  bibleState.searchRows = [];
  bibleState.searchActiveIdx = -1;
  if (bibleState.selectedBook) {
    renderChapterGrid(bibleState.selectedBook);
  } else if (bibleState.books.length) {
    bibleState.selectedBook = bibleState.books[0];
    renderBibleBooks();
    renderChapterGrid(bibleState.selectedBook);
  }
});

function buildBibleHighlightRegex(query) {
  const q = String(query || "").trim();
  if (!q || /\d+\s*:\s*\d+/.test(q)) return null;
  const norm = q.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const toks = norm.split(/[^0-9a-zA-Z\u00C0-\u024F_]+/).filter(Boolean);
  if (!toks.length) return null;
  if (toks.length === 1 && toks[0].length < 2) return null;
  const foldChar = ch => {
    switch (ch) {
      case "a": return "[aáàâä]";
      case "e": return "[eéèêë]";
      case "i": return "[iíìîï]";
      case "o": return "[oóòôö]";
      case "u": return "[uúùûü]";
      case "n": return "[nñ]";
      default: return ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  };
  const foldTok = tok => Array.from(tok).map(foldChar).join("");
  const sep = "[\\s,;:.¡!¿?\"'()«»—\\-]+";
  const suffix = "[0-9A-Za-z\\u00C0-\\u024F_]*";
  const core = toks.length >= 2
    ? toks.map((t, i) => foldTok(t) + (i === toks.length - 1 ? suffix : "")).join(sep)
    : (foldTok(toks[0]) + suffix);
  try {
    return new RegExp(`(?:^|[^0-9A-Za-z\\u00C0-\\u024F_])(${core})`, "gi");
  } catch (e) {
    return null;
  }
}

function extractMatchSnippet(rawText, query, maxLen = 96) {
  const text = String(rawText || "");
  if (text.length <= maxLen) return text;
  const re = buildBibleHighlightRegex(query);
  if (!re) return `${text.slice(0, maxLen).trimEnd()}…`;
  const m = re.exec(text);
  if (!m) return `${text.slice(0, maxLen).trimEnd()}…`;
  const leadLen = m[0].length - m[1].length;
  const mStart = m.index + leadLen;
  const mEnd = mStart + m[1].length;
  if (mEnd <= maxLen - 6) return `${text.slice(0, maxLen).trimEnd()}…`;
  let start = Math.max(0, mStart - 28);
  if (start > 0) {
    const sp = text.indexOf(" ", start);
    if (sp > start && sp < mStart) start = sp + 1;
  }
  const end = Math.min(text.length, start + maxLen);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

function buildHighlightedTextFragment(rawText, query) {
  const frag = document.createDocumentFragment();
  const text = String(rawText || "");
  const re = buildBibleHighlightRegex(query);
  if (!re) {
    frag.appendChild(document.createTextNode(text));
    return frag;
  }
  let cursor = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (!m[0].length) break;
    const leadLen = m[0].length - m[1].length;
    const mStart = m.index + leadLen;
    const mEnd = mStart + m[1].length;
    if (mStart > cursor) {
      frag.appendChild(document.createTextNode(text.slice(cursor, mStart)));
    }
    const mark = document.createElement("mark");
    mark.className = "bible-hit-mark";
    mark.textContent = text.slice(mStart, mEnd);
    frag.appendChild(mark);
    cursor = mEnd;
    re.lastIndex = mEnd;
  }
  if (cursor < text.length) {
    frag.appendChild(document.createTextNode(text.slice(cursor)));
  }
  return frag;
}

function renderBibleReader(verses) {
  const body = document.getElementById("bibleReaderBody");
  if (!verses.length) {
    body.innerHTML = `<p style="color:var(--text-muted);">No se encontraron versículos.</p>`;
    return;
  }
  document.getElementById("bibleReaderHeader").textContent = `${verses[0].book_name} ${verses[0].chapter} (${bibleState.activeAbbr})`;
  body.innerHTML = "";
  const hlQuery = bibleState.activeSearchQuery;
  verses.forEach((v, idx) => {
    const card = document.createElement("button");
    card.type = "button";
    const isActive = !bibleState.previewOnly && idx === bibleState.selectedVerseIdx;
    const isPreviewTarget = bibleState.previewOnly && idx === bibleState.previewVerseIdx;
    card.className = "stanza-card" + (isActive ? " active" : "") + (isPreviewTarget ? " search-target-verse" : "");
    card.style.marginBottom = "8px";

    const head = document.createElement("div");
    head.className = "stanza-label";
    head.innerHTML = `<span>${v.book_name} ${v.chapter}:${v.verse}</span><span>Proyectar</span>`;

    const textDiv = document.createElement("div");
    textDiv.appendChild(buildHighlightedTextFragment(v.text, hlQuery));

    card.append(head, textDiv);
    card.addEventListener("click", () => selectBibleVerse(idx));
    body.appendChild(card);
  });
  body.scrollTop = 0;
  updateAntifonalModeUI();
}

const bibleAudioState = {
  enabled: false,
  antifonalMode: false,
  playToken: 0,
  abortCtrl: null,
  prefetchCtrl: null,
  cachedSet: new Set(),
  cachedChapterKey: "",
  lastSpokenIdx: -1,
  lastSpokenChapterKey: "",
  audio: new Audio(),
  speakingVerse: 0,
  prepPollTimer: null,
  prepRunning: false,
  cfg: null,
};
bibleAudioState.audio.preload = "auto";

function isAntifonalVerseSpoken(verseNum, totalVerses) {
  const vn = Number(verseNum || 0);
  const tot = Number(totalVerses || 0);
  return vn > 0 && ((vn % 2 === 0) || (tot > 0 && vn === tot));
}

function updateAntifonalModeUI() {
  const antiBtn = document.getElementById("btnBibleTtsPrepAntifonal");
  const active = Boolean(bibleAudioState.antifonalMode);
  if (antiBtn) {
    antiBtn.setAttribute("aria-pressed", active ? "true" : "false");
    antiBtn.classList.toggle("btn-antifonal-active", active);
    if (!bibleAudioState.prepRunning) {
      antiBtn.textContent = active ? "⚡ Antifonal: ON" : "⚡ Antifonal";
    }
  }
  const tot = (bibleState.verses || []).length;
  document.querySelectorAll("#bibleReaderBody .stanza-card").forEach((card, i) => {
    const vObj = bibleState.verses[i];
    const vNum = vObj ? Number(vObj.verse) : 0;
    const isSkipped = active && vNum > 0 && !isAntifonalVerseSpoken(vNum, tot);
    card.classList.toggle("is-antifonal-skipped", isSkipped);
    let skipPill = card.querySelector(".tts-skip-dot");
    if (isSkipped && !skipPill) {
      skipPill = document.createElement("span");
      skipPill.className = "tts-skip-dot";
      skipPill.title = "Modo Antifonal: silenciado (lo lee el dirigente)";
      skipPill.textContent = "🔇 Dirigente";
      card.appendChild(skipPill);
    } else if (!isSkipped && skipPill) {
      skipPill.remove();
    }
  });
}

function setBibleTtsStatus(msg) {
  const el = document.getElementById("bibleTtsStatus");
  if (el) el.textContent = msg;
}

function syncBibleTtsLoader(customLabel = "") {
  const loader = document.getElementById("bibleTtsLoader");
  const lbl = document.getElementById("bibleTtsLoaderLabel");
  const active = Boolean(bibleAudioState.verseGenerating || bibleAudioState.prefetchGenerating || bibleAudioState.prepRunning);
  if (loader) {
    loader.hidden = !active;
    loader.classList.toggle("is-active", active);
  }
  if (lbl && active) {
    if (customLabel) {
      lbl.textContent = customLabel;
    } else if (bibleAudioState.prepRunning) {
      lbl.textContent = "Precarga…";
    } else if (bibleAudioState.verseGenerating) {
      lbl.textContent = "Generando…";
    } else {
      lbl.textContent = "Audio…";
    }
  }
}

function clearBibleTtsHighlight() {
  document.querySelectorAll("#bibleReaderBody .stanza-card.tts-speaking").forEach(el => {
    el.classList.remove("tts-speaking");
  });
  const stopBtn = document.getElementById("btnBibleTtsStop");
  if (stopBtn) stopBtn.disabled = true;
}

function updateBibleTtsToggleUI() {
  const btn = document.getElementById("btnBibleTtsToggle");
  if (!btn) return;
  btn.textContent = bibleAudioState.enabled ? "🔊 Voz: On" : "🔇 Voz: Off";
  btn.setAttribute("aria-pressed", bibleAudioState.enabled ? "true" : "false");
  btn.classList.toggle("btn-brand", bibleAudioState.enabled);
}

function abortBiblePrefetch() {
  if (bibleAudioState.prefetchCtrl) {
    try { bibleAudioState.prefetchCtrl.abort(); } catch (e) {}
    bibleAudioState.prefetchCtrl = null;
  }
  bibleAudioState.prefetchGenerating = false;
  syncBibleTtsLoader();
}

function stopBibleVerseAudio(reasonText = "") {
  bibleAudioState.playToken += 1;
  bibleAudioState.verseGenerating = false;
  if (bibleAudioState.abortCtrl) {
    try { bibleAudioState.abortCtrl.abort(); } catch (e) {}
    bibleAudioState.abortCtrl = null;
  }
  abortBiblePrefetch();
  try {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  } catch (e) {}
  try {
    bibleAudioState.audio.onended = null;
    bibleAudioState.audio.onerror = null;
    bibleAudioState.audio.pause();
    bibleAudioState.audio.currentTime = 0;
    bibleAudioState.audio.removeAttribute("src");
    bibleAudioState.audio.load();
  } catch (e) {}
  bibleAudioState.speakingVerse = 0;
  clearBibleTtsHighlight();
  if (reasonText) {
    setBibleTtsStatus(reasonText);
  } else {
    setBibleTtsStatus(bibleAudioState.enabled ? "Listo (clic en un versículo)" : "Voz apagada (suena al hacer clic)");
  }
  reportHostAudioToServer(true);
}

function handleGlobalMuteTtsSync(isMuted) {
  bibleAudioState.audio.muted = !!isMuted;
  if (isMuted) stopBibleVerseAudio("App silenciada (🔇)");
}

function speakWithBrowserFallback(text, token, verseNum = 0, onDoneLabel = "") {
  if (token !== bibleAudioState.playToken || liveState.appMuted) return false;
  if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
    return false;
  }
  try {
    window.speechSynthesis.cancel();
    const utt = new SpeechSynthesisUtterance(String(text || ""));
    utt.lang = "es-419";
    const voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
    const esVoice = voices.find(v => /^es[-_](MX|US|419|SV|GT|CO|ES)/i.test(v.lang)) || voices.find(v => /^es/i.test(v.lang));
    if (esVoice) {
      utt.voice = esVoice;
      utt.lang = esVoice.lang;
    }
    const spd = Math.max(0.75, Math.min(1.5, Number((bibleAudioState.cfg && bibleAudioState.cfg.tts_speed) || 1.0)));
    utt.rate = spd;
    utt.volume = Math.max(0, Math.min(1, Number((bibleAudioState.cfg && bibleAudioState.cfg.tts_volume) || 1.0)));
    const stopBtn = document.getElementById("btnBibleTtsStop");
    if (stopBtn) stopBtn.disabled = false;
    setBibleTtsStatus(verseNum > 0 ? `🔊 Leyendo v.${verseNum} (voz local del equipo)` : "🔊 Probando voz local del equipo...");
    utt.onend = () => {
      if (token !== bibleAudioState.playToken) return;
      bibleAudioState.speakingVerse = 0;
      clearBibleTtsHighlight();
      if (stopBtn) stopBtn.disabled = true;
      setBibleTtsStatus(onDoneLabel || (verseNum > 0 ? `Leído v.${verseNum} (voz del equipo — prepara con WiFi para voz neural)` : "Listo (voz del equipo)"));
      reportHostAudioToServer(true);
    };
    utt.onerror = () => {
      if (token !== bibleAudioState.playToken) return;
      bibleAudioState.speakingVerse = 0;
      clearBibleTtsHighlight();
      if (stopBtn) stopBtn.disabled = true;
    };
    window.speechSynthesis.speak(utt);
    return true;
  } catch (e) {
    return false;
  }
}

function playBibleAudioUrlWithToken(audioUrl, token, verseNum, labelNote = "") {
  if (token !== bibleAudioState.playToken || liveState.appMuted) return;
  const audioEl = bibleAudioState.audio;
  const stopBtn = document.getElementById("btnBibleTtsStop");
  if (stopBtn) stopBtn.disabled = false;
  const vol = Math.max(0, Math.min(1, Number((bibleAudioState.cfg && bibleAudioState.cfg.tts_volume) || 1.0)));
  audioEl.volume = Number.isFinite(vol) ? vol : 1.0;
  audioEl.muted = !!liveState.appMuted;
  audioEl.onended = () => {
    if (token !== bibleAudioState.playToken) return;
    // CRÍTICO: Nunca avanzar automáticamente al siguiente versículo; solo leer cuando el operador haga clic.
    bibleAudioState.speakingVerse = 0;
    clearBibleTtsHighlight();
    setBibleTtsStatus(labelNote ? `Leído v.${verseNum} (${labelNote})` : `Leído v.${verseNum}`);
    reportHostAudioToServer(true);
  };
  audioEl.onerror = () => {
    if (token !== bibleAudioState.playToken) return;
    bibleAudioState.speakingVerse = 0;
    clearBibleTtsHighlight();
    setBibleTtsStatus("Error al reproducir audio");
    reportHostAudioToServer(true);
  };
  audioEl.src = audioUrl;
  setBibleTtsStatus(verseNum > 0 ? `Leyendo v.${verseNum}...` : "Reproduciendo muestra...");
  reportHostAudioToServer(true);
  audioEl.play().catch(() => {
    if (token !== bibleAudioState.playToken) return;
    clearBibleTtsHighlight();
    setBibleTtsStatus("Toca para habilitar audio");
  });
}

async function prefetchBibleVerseAtIndex(targetIdx, chKey) {
  if (!bibleAudioState.enabled || liveState.appMuted || bibleAudioState.prepRunning) return;
  if (typeof targetIdx !== "number" || targetIdx < 0) return;
  const totalV = (bibleState.verses || []).length;
  const nextV = bibleState.verses && bibleState.verses[targetIdx];
  if (!nextV || !nextV.text) return;
  if (bibleAudioState.antifonalMode && !isAntifonalVerseSpoken(Number(nextV.verse), totalV)) return;
  const nextBid = Number(nextV.book_id || (bibleState.selectedBook ? bibleState.selectedBook.book_id : 0));
  const nextCh = Number(nextV.chapter || bibleState.selectedChapter || 0);
  const nextKey = `${bibleState.activeBibleId || 0}:${nextBid}:${nextCh}`;
  if (nextKey !== chKey) return;
  if (bibleAudioState.cachedChapterKey === chKey && bibleAudioState.cachedSet.has(Number(nextV.verse))) return;

  abortBiblePrefetch();
  const pfCtrl = new AbortController();
  bibleAudioState.prefetchCtrl = pfCtrl;
  bibleAudioState.prefetchGenerating = true;
  syncBibleTtsLoader("Pre-carga…");
  try {
    const resp = await fetch("/api/tts/prefetch", {
      method: "POST",
      headers: lanAuthHeaders({ "Content-Type": "application/json" }),
      signal: pfCtrl.signal,
      body: JSON.stringify({
        source_ref: bibleState.activeBibleId ? `local:${bibleState.activeBibleId}` : "local",
        book_id: nextBid,
        book_name: nextV.book_name || (bibleState.selectedBook ? (bibleState.selectedBook.book_name || bibleState.selectedBook.name || "") : ""),
        chapter: nextCh,
        verse: nextV.verse || 0,
        text: nextV.text,
      }),
    });
    if (bibleAudioState.prefetchCtrl === pfCtrl) bibleAudioState.prefetchCtrl = null;
    if (!resp.ok || pfCtrl.signal.aborted) return;
    if (`${bibleState.activeBibleId || 0}:${bibleState.selectedBook ? bibleState.selectedBook.book_id : 0}:${bibleState.selectedChapter || 0}` === chKey) {
      refreshBibleChapterTtsStatus(nextBid, nextCh, bibleState.verses.length);
    }
  } catch (e) {
    if (bibleAudioState.prefetchCtrl === pfCtrl) bibleAudioState.prefetchCtrl = null;
  } finally {
    if (!bibleAudioState.prefetchCtrl) {
      bibleAudioState.prefetchGenerating = false;
      syncBibleTtsLoader();
    }
  }
}

async function scheduleUpcomingVersePrefetch(verseIdx, chKey) {
  if (!bibleAudioState.enabled || liveState.appMuted || bibleAudioState.prepRunning) return;
  if (typeof verseIdx !== "number" || verseIdx < 0) return;
  const totalV = (bibleState.verses || []).length;
  let targetIdx = -1;
  if (bibleAudioState.antifonalMode) {
    for (let i = verseIdx + 1; i < totalV; i += 1) {
      const cand = bibleState.verses[i];
      if (cand && isAntifonalVerseSpoken(cand.verse, totalV)) {
        targetIdx = i;
        break;
      }
    }
  } else {
    targetIdx = verseIdx + 1;
  }
  bibleAudioState.lastSpokenIdx = verseIdx;
  bibleAudioState.lastSpokenChapterKey = chKey;
  await prefetchBibleVerseAtIndex(targetIdx, chKey);
}

async function speakBibleVerseOnClick(v, verseIdx = -1, opts = null) {
  if (!v || !v.text) return;
  const forceLocal = Boolean(opts && opts.forceLocal);
  if (!bibleAudioState.enabled && !forceLocal) {
    stopBibleVerseAudio("Voz apagada (suena al hacer clic)");
    return;
  }
  if (liveState.appMuted) {
    stopBibleVerseAudio("App silenciada (🔇)");
    return;
  }
  const isLocalReader = verseIdx >= 0;
  if (isLocalReader && bibleAudioState.antifonalMode && !isAntifonalVerseSpoken(Number(v.verse), (bibleState.verses || []).length)) {
    stopBibleVerseAudio(`⚡ Antifonal: v.${v.verse} silenciado`);
    return;
  }
  if (!forceLocal && isRemoteUsingHostAudio()) {
    const bid = Number(v.book_id || (bibleState.selectedBook ? bibleState.selectedBook.book_id : 0));
    const ch = Number(v.chapter || bibleState.selectedChapter || 0);
    const sref = v.source_ref || (bibleState.activeBibleId ? `local:${bibleState.activeBibleId}` : "local");
    setBibleTtsStatus(`🖥️ Enviado v.${v.verse} a Principal...`);
    await sendHostAudioCommand({
      action: "tts_play",
      verse: {
        source_ref: sref,
        book_id: bid,
        book_name: v.book_name || (bibleState.selectedBook ? bibleState.selectedBook.name : ""),
        chapter: ch,
        verse: v.verse || 0,
        text: v.text,
      },
    });
    return;
  }
  stopBibleVerseAudio();
  const myToken = ++bibleAudioState.playToken;
  const ctrl = new AbortController();
  bibleAudioState.abortCtrl = ctrl;
  const bid = Number(v.book_id || (bibleState.selectedBook ? bibleState.selectedBook.book_id : 0));
  const ch = Number(v.chapter || bibleState.selectedChapter || 0);
  const sref = v.source_ref || (bibleState.activeBibleId ? `local:${bibleState.activeBibleId}` : "local");
  const chKey = `${bibleState.activeBibleId || 0}:${bid}:${ch}`;
  bibleAudioState.speakingVerse = Number(v.verse || 0);

  if (isLocalReader) {
    const cards = document.querySelectorAll("#bibleReaderBody .stanza-card");
    if (cards[verseIdx]) cards[verseIdx].classList.add("tts-speaking");
  }
  const stopBtn = document.getElementById("btnBibleTtsStop");
  if (stopBtn) stopBtn.disabled = false;
  setBibleTtsStatus(`Generando v.${v.verse}...`);
  bibleAudioState.verseGenerating = true;
  syncBibleTtsLoader(`Generando v.${v.verse}`);

  try {
    const resp = await fetch("/api/tts/verse", {
      method: "POST",
      headers: lanAuthHeaders({ "Content-Type": "application/json" }),
      signal: ctrl.signal,
      body: JSON.stringify({
        source_ref: sref,
        book_id: bid,
        book_name: v.book_name || (bibleState.selectedBook ? bibleState.selectedBook.name : ""),
        chapter: ch,
        verse: v.verse || 0,
        text: v.text,
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || (!data.audio_url && !data.fallback_browser_tts)) {
      throw new Error(data.error || `Error TTS HTTP ${resp.status}`);
    }
    if (myToken !== bibleAudioState.playToken || !bibleAudioState.enabled || liveState.appMuted) return;
    if (bibleAudioState.abortCtrl === ctrl) bibleAudioState.abortCtrl = null;
    bibleAudioState.verseGenerating = false;
    syncBibleTtsLoader();
    if (data.fallback_browser_tts) {
      const okLocal = speakWithBrowserFallback(data.spoken_text || v.text, myToken, Number(v.verse || 0));
      if (!okLocal) {
        clearBibleTtsHighlight();
        setBibleTtsStatus("Sin internet (usa Preparar audio con WiFi)");
        showToast("Sin conexión a internet: usa «Preparar audio» con WiFi para guardar el capítulo", true);
      }
      return;
    }
    if (isLocalReader) refreshBibleChapterTtsStatus(bid, ch, bibleState.verses.length);
    const voiceLabel = data.voice_used === "lola" ? "Lola offline" : "Voz neural";
    const note = data.cached ? "caché" : voiceLabel;
    playBibleAudioUrlWithToken(data.audio_url, myToken, Number(v.verse || 0), note);
    if (isLocalReader) scheduleUpcomingVersePrefetch(verseIdx, chKey);
  } catch (err) {
    if (err && err.name === "AbortError") return;
    if (myToken !== bibleAudioState.playToken) return;
    clearBibleTtsHighlight();
    setBibleTtsStatus("Error de voz");
    showToast(err.message || "No se pudo sintetizar la lectura bíblica", true);
  } finally {
    if (myToken === bibleAudioState.playToken || bibleAudioState.abortCtrl === null) {
      bibleAudioState.verseGenerating = false;
      syncBibleTtsLoader();
    }
  }
}

async function refreshBibleChapterTtsStatus(bookId, chapter, totalVerses) {
  const badge = document.getElementById("bibleTtsCacheBadge");
  const prepBtn = document.getElementById("btnBibleTtsPrepare");
  const antiBtn = document.getElementById("btnBibleTtsPrepAntifonal");
  if (!badge) return;
  const bid = Number(bookId || (bibleState.selectedBook && bibleState.selectedBook.book_id) || 0);
  const ch = Number(chapter || bibleState.selectedChapter || 0);
  const tot = Number(totalVerses || bibleState.verses.length || 0);
  const sref = bibleState.activeBibleId ? `local:${bibleState.activeBibleId}` : "";
  try {
    const res = await api(`/api/tts/chapter/status?source_ref=${encodeURIComponent(sref)}&book_id=${bid}&chapter=${ch}&total_verses=${tot}`);
    const cache = res.cache || {};
    const job = res.job || {};
    const cCount = Number(cache.cached_verses || 0);
    const tCount = Number(tot || cache.total_verses || 0);
    const antiReady = Number(cache.antifonal_ready || 0);
    const antiTotal = Number(cache.antifonal_total || 0);

    if (antiTotal > 0 && antiReady >= antiTotal && cCount < tCount) {
      badge.textContent = `${antiReady}/${antiTotal} ant.`;
      badge.classList.add("ok");
    } else {
      badge.textContent = `${cCount}/${tCount} listos`;
      badge.classList.toggle("ok", tCount > 0 && cCount >= tCount);
    }

    const cachedSet = new Set((cache.verse_numbers || []).map(Number));
    bibleAudioState.cachedSet = cachedSet;
    bibleAudioState.cachedChapterKey = `${bibleState.activeBibleId || 0}:${bid}:${ch}`;
    document.querySelectorAll("#bibleReaderBody .stanza-card").forEach((card, i) => {
      const vObj = bibleState.verses[i];
      const vNum = vObj ? Number(vObj.verse) : 0;
      const isReady = vNum > 0 && cachedSet.has(vNum);
      card.classList.toggle("has-tts-cache", isReady);
      let pill = card.querySelector(".tts-ready-dot");
      if (isReady && !pill) {
        pill = document.createElement("span");
        pill.className = "tts-ready-dot";
        pill.title = "Audio listo en caché";
        pill.textContent = "♪ listo";
        card.appendChild(pill);
      } else if (!isReady && pill) {
        pill.remove();
      }
    });

    const running = job.status === "running";
    const jobMode = job.mode || "all";
    bibleAudioState.prepRunning = running;
    syncBibleTtsLoader(running ? "Precarga…" : "");
    if (prepBtn) {
      prepBtn.disabled = running && jobMode === "antifonal";
      prepBtn.textContent = running && jobMode !== "antifonal" ? `Cancelar (${job.done || 0}/${job.total || 0})` : "Preparar audio";
    }
    if (antiBtn) {
      antiBtn.disabled = running && jobMode !== "antifonal";
      antiBtn.textContent = running && jobMode === "antifonal"
        ? `Cancelar (${job.done || 0}/${job.total || 0})`
        : (bibleAudioState.antifonalMode ? "⚡ Antifonal: ON" : "⚡ Antifonal");
      antiBtn.classList.toggle("btn-antifonal-active", Boolean(bibleAudioState.antifonalMode));
      antiBtn.setAttribute("aria-pressed", bibleAudioState.antifonalMode ? "true" : "false");
    }
    updateAntifonalModeUI();
    if (running) {
      const modeLbl = jobMode === "antifonal" ? "antifonal" : "cap.";
      setBibleTtsStatus(`Precarga ${modeLbl} ${job.done || 0}/${job.total || 0}...`);
      if (!bibleAudioState.prepPollTimer) {
        bibleAudioState.prepPollTimer = setInterval(() => refreshBibleChapterTtsStatus(bid, ch, tCount), 650);
      }
    } else if (bibleAudioState.prepPollTimer) {
      clearInterval(bibleAudioState.prepPollTimer);
      bibleAudioState.prepPollTimer = null;
      if (job.status === "done" && job.book_id === bid && job.chapter === ch) {
        if (Number(job.failed || 0) > 0 && job.last_error) {
          setBibleTtsStatus(`Listo c/ ${job.failed} aviso(s)`);
          showToast(`Precarga terminada con ${job.failed} error(es): ${job.last_error}`, true);
        } else if (jobMode === "antifonal") {
          setBibleTtsStatus(`Antifonal listo (${antiReady}/${antiTotal})`);
        } else {
          setBibleTtsStatus(`Capítulo listo (${cCount}/${tCount} caché)`);
        }
      }
    }
  } catch (e) {}
}

function syncTtsSpeedPresetUi(val) {
  const num = Number(val || 1.0);
  document.querySelectorAll("#ttsSpeedPresetGroup [data-tts-speed]").forEach(btn => {
    const pv = Number(btn.dataset.ttsSpeed || 1.0);
    btn.classList.toggle("is-active", Math.abs(pv - num) < 0.03);
  });
}

document.querySelectorAll("#ttsSpeedPresetGroup [data-tts-speed]").forEach(btn => {
  btn.addEventListener("click", () => {
    const inp = document.getElementById("cfgTtsSpeed");
    if (inp) inp.value = btn.dataset.ttsSpeed || "1.0";
    syncTtsSpeedPresetUi(btn.dataset.ttsSpeed || "1.0");
  });
});

document.getElementById("cfgTtsSpeed")?.addEventListener("input", e => {
  syncTtsSpeedPresetUi(e.target.value);
});

async function loadTtsConfigIntoModal() {
  try {
    const cfg = await api("/api/tts/config");
    bibleAudioState.cfg = cfg;
    bibleAudioState.enabled = cfg.tts_enabled === "1";
    updateBibleTtsToggleUI();
    const setVal = (id, val) => { const el = document.getElementById(id); if (el && val != null) el.value = String(val); };
    const voiceSel = document.getElementById("cfgTtsVoicePreset");
    const caps = cfg.capabilities || {};
    if (voiceSel && Array.isArray(caps.voices) && caps.voices.some(v => v.engine === "pocket")) {
      caps.voices.filter(v => v.engine === "pocket").forEach(v => {
        if (![...voiceSel.options].some(o => o.value === v.id)) {
          const opt = document.createElement("option");
          opt.value = v.id;
          opt.textContent = v.label;
          voiceSel.appendChild(opt);
        }
      });
    }
    setVal("cfgTtsVoicePreset", cfg.tts_voice_preset || "latam_alonso");
    setVal("cfgTtsSpeed", cfg.tts_speed || "1.0");
    syncTtsSpeedPresetUi(cfg.tts_speed || "1.0");
    const ann = document.getElementById("cfgTtsAnnounceRef");
    if (ann) ann.checked = cfg.tts_announce_ref === "1";
    const badge = document.getElementById("cfgTtsStatusBadge");
    if (badge) {
      const isHybrid = (cfg.tts_engine === "edge");
      const ok = isHybrid ? (caps.edge_ready !== false || caps.browser_fallback !== false) : (caps.pocket_ready !== false);
      badge.textContent = ok ? (isHybrid ? "Caché Offline" : "100% offline") : "No disponible";
      badge.title = caps.status_message || "";
      badge.classList.toggle("ok", ok);
    }
  } catch (e) {}
}

function collectTtsFormPayload() {
  const getVal = id => (document.getElementById(id) ? document.getElementById(id).value : "");
  return {
    tts_voice_preset: getVal("cfgTtsVoicePreset") || "latam_alonso",
    tts_speed: getVal("cfgTtsSpeed") || "1.0",
    tts_announce_ref: document.getElementById("cfgTtsAnnounceRef")?.checked ? "1" : "0",
  };
}

(function initBibleTtsController() {
  const toggleBtn = document.getElementById("btnBibleTtsToggle");
  const stopBtn = document.getElementById("btnBibleTtsStop");
  const prepBtn = document.getElementById("btnBibleTtsPrepare");
  const prepAntiBtn = document.getElementById("btnBibleTtsPrepAntifonal");
  const openCfgBtn = document.getElementById("btnBibleTtsSettings");
  const openModal2Btn = document.getElementById("btnOpenModal2");

  if (toggleBtn) {
    toggleBtn.addEventListener("click", async () => {
      bibleAudioState.enabled = !bibleAudioState.enabled;
      updateBibleTtsToggleUI();
      if (!bibleAudioState.enabled) {
        stopBibleVerseAudio("Voz apagada (suena al hacer clic)");
      } else {
        setBibleTtsStatus("Listo (clic en un versículo)");
        if (liveState.appMuted) {
          promptUnmuteToast("«Silenciar todo» está activo: actívalo para escuchar la Voz Bíblica.", () => {
            updateBibleTtsToggleUI();
            showToast("🔊 Sonido activado: clic en un versículo para escucharlo");
          });
        } else if (!bibleAudioState.prepRunning && !bibleAudioState.antifonalMode && bibleState.verses && bibleState.verses.length > 0) {
          const firstV = bibleState.verses[0];
          const bid = Number(firstV.book_id || (bibleState.selectedBook ? bibleState.selectedBook.book_id : 0));
          const ch = Number(firstV.chapter || bibleState.selectedChapter || 0);
          const chKey = `${bibleState.activeBibleId || 0}:${bid}:${ch}`;
          const targetIdx = bibleState.selectedVerseIdx >= 0 ? bibleState.selectedVerseIdx : 0;
          prefetchBibleVerseAtIndex(targetIdx, chKey);
        }
      }
      try {
        await api("/api/tts/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tts_enabled: bibleAudioState.enabled ? "1" : "0" }),
        });
      } catch (e) {}
    });
  }

  if (stopBtn) {
    stopBtn.addEventListener("click", () => {
      if (isRemoteUsingHostAudio()) {
        sendHostAudioCommand({ action: "tts_stop" });
        setBibleTtsStatus("Lectura detenida en Principal");
      } else {
        stopBibleVerseAudio("Lectura detenida");
      }
    });
  }

  async function triggerChapterPrepare(mode) {
    if (bibleAudioState.prepRunning) {
      try { await api("/api/tts/chapter/cancel", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); } catch (e) {}
      refreshBibleChapterTtsStatus();
      return;
    }
    if (!bibleState.verses || !bibleState.verses.length) {
      showToast("Abre primero un capítulo bíblico para prepararlo", true);
      return;
    }
    const first = bibleState.verses[0];
    const bid = Number(first.book_id || (bibleState.selectedBook && bibleState.selectedBook.book_id) || 0);
    const bname = first.book_name || (bibleState.selectedBook ? bibleState.selectedBook.name : "");
    const chap = Number(first.chapter || bibleState.selectedChapter || 0);
    try {
      await api("/api/tts/chapter/prepare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source_ref: `local:${bibleState.activeBibleId}`,
          book_id: bid,
          book_name: bname,
          chapter: chap,
          mode,
          verses: bibleState.verses.map(x => ({ verse: x.verse, text: x.text })),
        }),
      });
      refreshBibleChapterTtsStatus(bid, chap, bibleState.verses.length);
    } catch (err) {
      showToast(err.message || "Error preparando capítulo", true);
    }
  }

  if (prepBtn) prepBtn.addEventListener("click", () => triggerChapterPrepare("all"));
  if (prepAntiBtn) {
    prepAntiBtn.addEventListener("click", async () => {
      if (bibleAudioState.prepRunning) {
        triggerChapterPrepare("antifonal");
        return;
      }
      if (bibleAudioState.antifonalMode) {
        bibleAudioState.antifonalMode = false;
        updateAntifonalModeUI();
        setBibleTtsStatus(bibleAudioState.enabled ? "Modo normal (todos los versículos)" : "Voz apagada (suena al hacer clic)");
        showToast("Modo Antifonal desactivado: sonarán todos los versículos");
        return;
      }
      bibleAudioState.antifonalMode = true;
      updateAntifonalModeUI();
      const totalV = (bibleState.verses || []).length;
      if (!totalV) {
        setBibleTtsStatus("⚡ Antifonal activo (impares silenciados)");
        showToast("Modo Antifonal activado (abre un capítulo para preparar pares)");
        return;
      }
      const chKey = `${bibleState.activeBibleId || 0}:${bibleState.selectedBook ? bibleState.selectedBook.book_id : 0}:${bibleState.selectedChapter || 0}`;
      const needPrepare = bibleAudioState.cachedChapterKey !== chKey || bibleState.verses.some(
        x => isAntifonalVerseSpoken(x.verse, totalV) && !bibleAudioState.cachedSet.has(Number(x.verse))
      );
      if (needPrepare) {
        await triggerChapterPrepare("antifonal");
      } else {
        setBibleTtsStatus("⚡ Antifonal activo (impares silenciados)");
        showToast("Modo Antifonal activado: versículos impares silenciados");
      }
    });
  }

  if (openCfgBtn) {
    openCfgBtn.addEventListener("click", () => {
      loadTtsConfigIntoModal();
      const sheet = document.getElementById("modal2Sheet");
      if (sheet && typeof sheet.showModal === "function") sheet.showModal();
      const ttsCard = document.getElementById("modal2TtsCard");
      if (ttsCard) ttsCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }
  if (openModal2Btn) {
    openModal2Btn.addEventListener("click", () => loadTtsConfigIntoModal());
  }

  const btnSave = document.getElementById("btnTtsSave");
  if (btnSave) {
    btnSave.addEventListener("click", async () => {
      const fb = document.getElementById("cfgTtsFeedback");
      try {
        const saved = await api("/api/tts/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(collectTtsFormPayload()),
        });
        bibleAudioState.cfg = saved;
        await loadTtsConfigIntoModal();
        if (fb) fb.textContent = "Configuración de voz guardada.";
        showToast("Configuración de voz bíblica guardada");
      } catch (err) {
        if (fb) fb.textContent = err.message || "Error al guardar";
        showToast(err.message || "Error al guardar configuración TTS", true);
      }
    });
  }

  const btnSample = document.getElementById("btnTtsSample");
  if (btnSample) {
    btnSample.addEventListener("click", async () => {
      const fb = document.getElementById("cfgTtsFeedback");
      if (liveState.appMuted) {
        promptUnmuteToast("La aplicación está silenciada («Silenciar todo» activo).", () => btnSample.click());
        return;
      }
      stopBibleVerseAudio("Probando voz...");
      const myToken = ++bibleAudioState.playToken;
      if (fb) fb.textContent = "Generando muestra de audio...";
      try {
        const res = await api("/api/tts/sample", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(collectTtsFormPayload()),
        });
        if (res.fallback_browser_tts) {
          const okLocal = speakWithBrowserFallback(res.spoken_text || "En el principio era el Verbo, y el Verbo era con Dios.", myToken, 0, "Listo (voz del equipo)");
          if (fb) fb.textContent = okLocal ? "Listo (voz local del equipo — conecta WiFi para caché neural)." : "Conecta WiFi para generar muestra neural.";
          return;
        }
        const label = res.voice_used === "lola" ? "Lola offline" : "Voz neural en caché";
        if (fb) fb.textContent = `Listo (${label}).`;
        playBibleAudioUrlWithToken(res.audio_url, myToken, 0, label);
      } catch (err) {
        if (fb) fb.textContent = err.message || "Error generando muestra";
        showToast(err.message || "Error en prueba de voz", true);
      }
    });
  }

  const btnClear = document.getElementById("btnTtsClearCache");
  if (btnClear) {
    btnClear.addEventListener("click", async () => {
      const fb = document.getElementById("cfgTtsFeedback");
      try {
        const res = await api("/api/tts/cache", { method: "DELETE" });
        if (fb) fb.textContent = `Caché limpiada (${res.removed || 0} archivos MP3 eliminados).`;
        refreshBibleChapterTtsStatus();
        showToast(`Caché de voz eliminada (${res.removed || 0} MP3)`);
      } catch (err) {
        showToast(err.message || "No se pudo limpiar la caché TTS", true);
      }
    });
  }

  loadTtsConfigIntoModal();
})();

function scrollBibleCardIntoSafeView(card, centerOnJump = false) {
  const body = document.getElementById("bibleReaderBody");
  if (!body || !card) return;
  const bodyRect = body.getBoundingClientRect();
  const cardRect = card.getBoundingClientRect();
  const mv = document.getElementById("miniVisorFloat");
  const rawMvRect = (mv && !mv.hidden && !mv.classList.contains("is-collapsed"))
    ? mv.getBoundingClientRect()
    : null;
  const overlapsHoriz = rawMvRect && rawMvRect.right > bodyRect.left + 2 && rawMvRect.left < bodyRect.right - 2;
  const safeBottom = overlapsHoriz ? Math.min(bodyRect.bottom - 10, rawMvRect.top - 14) : (bodyRect.bottom - 10);
  const safeTop = bodyRect.top + 10;

  if (centerOnJump) {
    const targetOffset = (cardRect.top + cardRect.height / 2) - (safeTop + (safeBottom - safeTop) / 2);
    body.scrollTop = Math.max(0, body.scrollTop + targetOffset);
    return;
  }
  if (cardRect.bottom > safeBottom) {
    body.scrollTop += (cardRect.bottom - safeBottom);
  } else if (cardRect.top < safeTop) {
    body.scrollTop -= (safeTop - cardRect.top);
  }
}

function selectBibleVerse(idx) {
  if (idx < 0 || idx >= bibleState.verses.length) return;
  bibleState.selectedVerseIdx = idx;
  bibleState.previewOnly = false;
  bibleState.previewVerseIdx = -1;
  const v = bibleState.verses[idx];
  const nextV = bibleState.verses[idx + 1] || null;
  liveState.text = v.text;
  liveState.ref = `${v.book_name} ${v.chapter}:${v.verse} (${bibleState.activeAbbr})`;
  liveState.stageKind = "bible";
  liveState.stageTitle = `${v.book_name} ${v.chapter}`;
  liveState.nextText = nextV ? nextV.text : "";
  liveState.nextRef = nextV ? `v. ${nextV.verse}` : "";
  liveState.nextSlideUrl = "";
  liveState.ctx = {
    kind: "bible",
    bibleId: Number(bibleState.activeBibleId || 0),
    bookId: Number(v.book_id || 0),
    bookName: v.book_name || "",
    chapter: Number(v.chapter || 0),
    verseIdx: idx,
    verse: Number(v.verse || 0),
    versesCount: bibleState.verses.length
  };
  broadcastState();
  recordBibleHistory(v);

  let activeCard = null;
  document.querySelectorAll("#bibleReaderBody .stanza-card").forEach((el, i) => {
    el.classList.remove("search-target-verse");
    el.classList.toggle("active", i === idx);
    if (i === idx) activeCard = el;
  });
  if (activeCard) scrollBibleCardIntoSafeView(activeCard, false);
  speakBibleVerseOnClick(v, idx);
}

document.getElementById("btnPrevVerse").addEventListener("click", () => selectBibleVerse(bibleState.selectedVerseIdx - 1));
document.getElementById("btnNextVerse").addEventListener("click", () => selectBibleVerse(bibleState.selectedVerseIdx + 1));

let bibleSearchTimer = null;
const topBibleSearchInput = document.getElementById("topBibleSearch");
const btnClearTopBibleSearch = document.getElementById("btnClearTopBibleSearch");
const bibleSearchHintEl = document.getElementById("bibleSearchHint");

function syncTopBibleClearBtn() {
  if (btnClearTopBibleSearch) btnClearTopBibleSearch.hidden = !topBibleSearchInput.value.length;
}

function updateBibleSearchHint(text = "Búsqueda instantánea") {
  if (bibleSearchHintEl) bibleSearchHintEl.textContent = text;
}

async function runTopBibleSearch(q) {
  if (!q) return;
  openScreen("marco");
  if (!bibleState.booksLoaded) await loadBibleBooks();
  const rows = await api(`/api/bibles/search?bible_id=${bibleState.activeBibleId}&q=${encodeURIComponent(q)}&testament=${bibleState.testament}`);
  bibleState.activeSearchQuery = q;

  const uniqueBooks = new Set(rows.map(r => r.book_id));
  const uniqueChapters = new Set(rows.map(r => `${r.book_id}:${r.chapter}`));
  const isCitationQuery = rows.length > 0 && (
    /\d+\s*:\s*\d+/.test(q) ||
    (uniqueBooks.size === 1 && uniqueChapters.size === 1 && /^\s*(?:[1-3]\s+)?[a-záéíóúüñ.]+\s+\d+\s*$/i.test(q))
  );

  if (isCitationQuery) {
    bibleState.searchRows = [];
    bibleState.searchActiveIdx = -1;
    bibleState.loadedBookId = Number(rows[0].book_id);
    bibleState.selectedChapter = rows[0].chapter;
    bibleState.verses = rows;
    bibleState.selectedVerseIdx = 0;
    bibleState.previewOnly = false;
    bibleState.previewVerseIdx = -1;
    const matchedBook = bibleState.books.find(b => b.book_id === rows[0].book_id) || null;
    bibleState.selectedBook = matchedBook;
    renderBibleBooks(Boolean(matchedBook));
    if (matchedBook) renderChapterGrid(matchedBook);
    renderBibleReader(rows);
    if (typeof refreshBibleChapterTtsStatus === "function") {
      refreshBibleChapterTtsStatus(rows[0].book_id, rows[0].chapter, rows.length);
    }
    updateBibleSearchHint(`${rows.length} versículo${rows.length === 1 ? "" : "s"}`);
    return;
  }

  bibleState.searchRows = rows;
  bibleState.searchActiveIdx = -1;
  document.getElementById("bibleChapterTitle").textContent = `Resultados (${rows.length})`;
  document.getElementById("btnBackToChapters").hidden = false;
  updateBibleSearchHint(`${rows.length} resultado${rows.length === 1 ? "" : "s"}`);

  const mid = document.getElementById("bibleMiddlePane");
  mid.innerHTML = "";
  if (!rows.length) {
    const emptyMsg = document.createElement("p");
    emptyMsg.style.cssText = "color:var(--text-muted);font-size:12.5px;margin:4px 0 12px;";
    emptyMsg.textContent = "No se encontraron versículos con esa frase exacta.";
    mid.appendChild(emptyMsg);
    mid.appendChild(buildBibleHistoryEl());
    mid.scrollTop = 0;
    return;
  }

  rows.forEach((v, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "list-item bible-search-item";

    const refStrong = document.createElement("strong");
    refStrong.textContent = `${v.book_name} ${v.chapter}:${v.verse}`;
    const sepNode = document.createTextNode(" — ");
    const snippet = extractMatchSnippet(v.text, q, 96);

    btn.append(refStrong, sepNode, buildHighlightedTextFragment(snippet, q));
    btn.addEventListener("click", async () => {
      bibleState.searchActiveIdx = idx;
      mid.querySelectorAll(".bible-search-item").forEach((el, j) => el.classList.toggle("active", j === idx));
      await loadBibleChapter(v.book_id, v.chapter, v.verse, { preserveSearch: true, projectTarget: true });
    });
    mid.appendChild(btn);
  });
  mid.appendChild(buildBibleHistoryEl());
  mid.scrollTop = 0;
}

async function clearTopBibleSearchState({ focusInput = false } = {}) {
  clearTimeout(bibleSearchTimer);
  topBibleSearchInput.value = "";
  syncTopBibleClearBtn();
  bibleState.activeSearchQuery = "";
  bibleState.searchRows = [];
  bibleState.searchActiveIdx = -1;
  bibleState.previewOnly = false;
  bibleState.previewVerseIdx = -1;
  document.querySelectorAll("#bibleReaderBody .bible-hit-mark").forEach(m => {
    m.replaceWith(document.createTextNode(m.textContent || ""));
  });
  document.querySelectorAll("#bibleReaderBody .stanza-card.search-target-verse").forEach(el => {
    el.classList.remove("search-target-verse");
  });
  if (bibleState.selectedBook) {
    renderChapterGrid(bibleState.selectedBook);
    await loadBibleChapter(bibleState.selectedBook.book_id, bibleState.selectedChapter || 1);
  } else {
    document.getElementById("bibleChapterTitle").textContent = "Capítulos / Resultados";
    document.getElementById("btnBackToChapters").hidden = true;
    const mid = document.getElementById("bibleMiddlePane");
    mid.innerHTML = "";
    mid.appendChild(buildBibleHistoryEl());
    mid.scrollTop = 0;
  }
  updateBibleSearchHint("Búsqueda instantánea");
  if (focusInput) topBibleSearchInput.focus();
}

topBibleSearchInput.addEventListener("input", e => {
  syncTopBibleClearBtn();
  const q = e.target.value.trim();
  clearTimeout(bibleSearchTimer);
  if (!q) {
    clearTopBibleSearchState();
    return;
  }
  bibleSearchTimer = setTimeout(() => runTopBibleSearch(q), 220);
});
topBibleSearchInput.addEventListener("keydown", e => {
  if (e.key === "Enter") {
    const q = topBibleSearchInput.value.trim();
    clearTimeout(bibleSearchTimer);
    if (q) runTopBibleSearch(q);
  }
});
btnClearTopBibleSearch.addEventListener("click", () => {
  clearTopBibleSearchState({ focusInput: true });
});

document.querySelectorAll('input[name="parte"]').forEach(r => {
  r.addEventListener("change", async () => {
    bibleState.testament = r.value;
    if (bibleState.booksLoaded) await loadBibleBooks();
    const activeQ = topBibleSearchInput.value.trim();
    if (activeQ) await runTopBibleSearch(activeQ);
  });
});

// ============================================================
// CANCIONES Y MANTENIMIENTO CRUD EN DISCO
// ============================================================
const songState = {
  loaded: false,
  songbooks: [],
  songs: [],
  activeSong: null,
  stanzas: [],
  activeTags: [],
  activeStanzaIdx: -1,
  editingId: null,
  modalPreviewStanzas: []
};

function detectDefaultStanzaTag(txt) {
  const clean = (txt || "").trim();
  if (!clean || clean.includes("\n")) return "verse";
  if (/^(?:coro|estrofa|verso|puente|pre-?coro|intro|final|outro|\d+|x\d+)[:.\-]?$/i.test(clean)) return "hidden";
  if (/^(?:coro|estrofa|verso)\s*\d*[:.\-]?$/i.test(clean)) return "hidden";
  return "verse";
}

function resolveStanzaTags(stanzas, rawMeta) {
  let saved = [];
  try {
    const parsed = typeof rawMeta === "string" ? (rawMeta.trim() ? JSON.parse(rawMeta) : []) : rawMeta;
    saved = Array.isArray(parsed) ? parsed : (Array.isArray(parsed && parsed.tags) ? parsed.tags : []);
  } catch (e) {
    saved = [];
  }
  return stanzas.map((txt, idx) => {
    const v = saved[idx];
    if (v === "verse" || v === "chorus" || v === "hidden") return v;
    return detectDefaultStanzaTag(txt);
  });
}

async function persistActiveSongTags() {
  if (!songState.activeSong || !songState.activeSong.id) return;
  const serialized = JSON.stringify(songState.activeTags);
  songState.activeSong.stanza_meta = serialized;
  try {
    await api(`/api/songs/${songState.activeSong.id}/meta`, {
      method: "PUT",
      body: JSON.stringify({ stanza_meta: songState.activeTags })
    });
  } catch (err) {
    showToast("No se pudo guardar etiqueta: " + err.message, true);
  }
}

async function loadCancionesInit() {
  songState.loaded = true;
  await refreshSongbooksDropdown();
  await loadSongsList();
  await loadFavorites();
}

async function refreshSongbooksDropdown() {
  const sbSel = document.getElementById("songbookSelect");
  const prevVal = sbSel ? sbSel.value : "";
  songState.songbooks = await api("/api/songbooks");
  const smSel = document.getElementById("smSongbook");
  sbSel.innerHTML = `<option value="all">Todos los cancioneros</option>` +
    songState.songbooks.map(sb => `<option value="${sb.id}">${sb.name} (${sb.song_count})</option>`).join("");
  smSel.innerHTML = songState.songbooks.map(sb => `<option value="${sb.id}">${sb.name}</option>`).join("");
  if (prevVal && Array.from(sbSel.options).some(o => o.value === prevVal)) {
    sbSel.value = prevVal;
  } else if (songState.songbooks.length) {
    sbSel.value = String(songState.songbooks[0].id);
  }
}

const songSearchInput = document.getElementById("songSearchInput");
const btnClearSongSearch = document.getElementById("btnClearSongSearch");
function syncSongSearchClearBtn() {
  if (btnClearSongSearch) btnClearSongSearch.hidden = !songSearchInput.value.length;
}
document.getElementById("btnManageSongbooks").addEventListener("click", () => openScreen("updates", { dbTab: "songbooks" }));

function formatSongDisplayTitle(rawTitle) {
  const s = String(rawTitle || "").trim();
  const cleaned = s
    .replace(/^0+(?:\s+|(?=[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]))/, "")
    .replace(/^0\d(?=[A-Za-zÁÉÍÓÚÜÑáéíóúüñ])/, "")
    .trim();
  return cleaned || s;
}

function getSongSortKey(rawTitle) {
  return formatSongDisplayTitle(rawTitle)
    .replace(/^\d+\s*[-._)]\s*/, "")
    .trim()
    .toLowerCase();
}

async function loadSongsList() {
  syncSongSearchClearBtn();
  const sbId = document.getElementById("songbookSelect").value || "all";
  const q = encodeURIComponent(songSearchInput.value.trim());
  const rawSongs = await api(`/api/songs?songbook_id=${sbId}&q=${q}&limit=400`);
  songState.songs = rawSongs.slice().sort((a, b) =>
    getSongSortKey(a.title).localeCompare(getSongSortKey(b.title), "es", { sensitivity: "base" })
  );

  const tbody = document.getElementById("songsTableBody");
  tbody.innerHTML = "";
  if (!songState.songs.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    if (!q) {
      td.innerHTML = `<div class="songs-empty-helper">
        <span>Aún no hay coros cargados en este cancionero.</span>
        <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:center;">
          <button type="button" class="btn btn-brand btn-sm" data-open-ai-song-prompt="1">✨ Preparar mis coros con IA</button>
          <button type="button" class="btn btn-sm" data-open-new-song="1">+ Nueva canción</button>
        </div>
      </div>`;
      td.querySelector('[data-open-ai-song-prompt="1"]')?.addEventListener("click", () => openAiSongPromptModal());
      td.querySelector('[data-open-new-song="1"]')?.addEventListener("click", () => document.getElementById("btnNewSong")?.click());
    } else {
      td.textContent = "Sin coincidencias para tu búsqueda.";
      td.style.color = "var(--text-muted)";
    }
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }
  songState.songs.forEach(s => {
    const tr = document.createElement("tr");
    if (songState.activeSong && songState.activeSong.id === s.id) tr.classList.add("active");
    const td = document.createElement("td");
    td.textContent = formatSongDisplayTitle(s.title);
    if (td.textContent !== s.title) td.title = s.title;
    tr.appendChild(td);
    tr.addEventListener("click", () => selectSong(s));
    tbody.appendChild(tr);
  });
}

function getStanzaDisplayLabel(idx, tags) {
  const tag = tags[idx] || "verse";
  if (tag === "hidden") return "OCULTA (No se proyecta)";
  if (tag === "chorus") return "CORO";
  let verseNum = 0;
  for (let i = 0; i <= idx; i++) {
    if ((tags[i] || "verse") === "verse") verseNum += 1;
  }
  return `Estrofa ${verseNum || (idx + 1)}`;
}

function renderSongStanzas() {
  const box = document.getElementById("songStanzasContainer");
  box.innerHTML = "";
  if (!songState.activeSong) {
    box.innerHTML = `<p style="color:var(--text-muted);margin-top:24px;text-align:center;">Selecciona una canción de la lista para ver sus estrofas.</p>`;
    return;
  }
  songState.stanzas.forEach((txt, idx) => {
    const tag = songState.activeTags[idx] || "verse";
    const card = document.createElement("div");
    card.className = "stanza-card" +
      (songState.activeStanzaIdx === idx ? " active" : "") +
      (tag === "chorus" ? " is-chorus-fragment" : "") +
      (tag === "hidden" ? " is-hidden-fragment" : "");
    card.setAttribute("role", "button");
    if (tag === "hidden") card.dataset.hiddenFragment = "true";
    card.tabIndex = 0;

    const head = document.createElement("div");
    head.className = "stanza-label";

    const lblSpan = document.createElement("span");
    lblSpan.textContent = getStanzaDisplayLabel(idx, songState.activeTags);

    const tagBar = document.createElement("div");
    tagBar.className = "stanza-tags-bar";
    [["verse", "Estrofa"], ["chorus", "Coro"], ["hidden", "Ocultar"]].forEach(([code, label]) => {
      const tb = document.createElement("button");
      tb.type = "button";
      tb.className = "stanza-tag-btn" + (tag === code ? " active" : "");
      tb.dataset.tag = code;
      tb.textContent = label;
      tb.title = code === "hidden"
        ? "Ocultar este fragmento (no se proyecta con teclado ni con clic)"
        : `Marcar fragmento como ${label}`;
      tb.addEventListener("click", async e => {
        e.stopPropagation();
        songState.activeTags[idx] = code;
        renderSongStanzas();
        if (songModal && songModal.open) renderModalLiveStanzas();
        await persistActiveSongTags();
      });
      tagBar.appendChild(tb);
    });

    head.append(lblSpan, tagBar);
    const bodyDiv = document.createElement("div");
    bodyDiv.textContent = txt;
    card.append(head, bodyDiv);

    card.addEventListener("click", () => {
      if ((songState.activeTags[idx] || "verse") === "hidden") {
        showToast("Fragmento oculto — desactiva 'Ocultar' si deseas proyectarlo");
        return;
      }
      projectStanza(idx);
    });
    card.addEventListener("keydown", e => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if ((songState.activeTags[idx] || "verse") === "hidden") {
          showToast("Fragmento oculto — desactiva 'Ocultar' si deseas proyectarlo");
          return;
        }
        projectStanza(idx);
      }
    });
    box.appendChild(card);
  });
}

function selectSong(song, opts = {}) {
  const preserveScroll = Boolean(opts && opts.preserveScroll);
  songState.activeSong = song;
  songState.stanzas = (song.lyrics || "").split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);
  songState.activeTags = resolveStanzaTags(songState.stanzas, song.stanza_meta);
  songState.activeStanzaIdx = -1;

  document.getElementById("currentSongTitle").textContent = formatSongDisplayTitle(song.title);
  document.getElementById("songActionBtns").style.display = "flex";
  document.querySelectorAll("#songsTableBody tr").forEach((tr, i) => {
    tr.classList.toggle("active", songState.songs[i] && songState.songs[i].id === song.id);
  });
  renderSongStanzas();
  if (!preserveScroll) {
    const box = document.getElementById("songStanzasContainer");
    if (box) {
      box.scrollTop = 0;
      const scrollCard = box.closest(".card-body, .scroll-body");
      if (scrollCard) scrollCard.scrollTop = 0;
    }
  }
}

function findNextVisibleStanzaIdx(fromIdx, dir, stanzas, tags) {
  if (!stanzas.length) return -1;
  const total = stanzas.length;
  let cursor = fromIdx;
  if (cursor < 0) {
    cursor = dir > 0 ? -1 : total;
  }
  for (let i = cursor + dir; i >= 0 && i < total; i += dir) {
    if ((tags[i] || "verse") !== "hidden") return i;
  }
  if (fromIdx >= 0 && fromIdx < total && (tags[fromIdx] || "verse") !== "hidden") return fromIdx;
  const firstVis = tags.findIndex(t => t !== "hidden");
  return firstVis >= 0 ? firstVis : Math.max(0, Math.min(total - 1, cursor + dir));
}

function stepSongStanza(dir) {
  if (!songState.stanzas.length) return;
  const nextIdx = findNextVisibleStanzaIdx(songState.activeStanzaIdx, dir, songState.stanzas, songState.activeTags);
  if (nextIdx >= 0) projectStanza(nextIdx);
}

function projectStanza(idx, customTextList = null, overrideTags = null) {
  const list = customTextList || songState.stanzas;
  if (idx < 0 || idx >= list.length) return;
  const tags = overrideTags || songState.activeTags || [];
  if ((tags[idx] || "verse") === "hidden") {
    showToast("Fragmento oculto — desactiva 'Ocultar' si deseas proyectarlo");
    return;
  }
  songState.activeStanzaIdx = idx;
  const tagMap = { verse: "Estrofa", chorus: "Coro", prechorus: "Pre-Coro", bridge: "Puente", intro: "Intro", outro: "Final" };
  let nextIdx = -1;
  for (let i = idx + 1; i < list.length; i++) {
    if ((tags[i] || "verse") !== "hidden") {
      nextIdx = i;
      break;
    }
  }
  liveState.text = list[idx];
  liveState.ref = "";
  liveState.stageKind = "song";
  liveState.stageTitle = songState.activeSong ? `${songState.activeSong.title}${songState.activeSong.tone ? ` (${songState.activeSong.tone})` : ""}` : "Canción";
  liveState.nextText = nextIdx >= 0 ? list[nextIdx] : "";
  liveState.nextRef = nextIdx >= 0 ? `${tagMap[tags[nextIdx] || "verse"] || "Estrofa"} (${nextIdx + 1}/${list.length})` : "";
  liveState.nextSlideUrl = "";
  liveState.ctx = songState.activeSong ? {
    kind: "song",
    songId: Number(songState.activeSong.id || 0),
    songTitle: songState.activeSong.title || "",
    stanzaIdx: idx,
    stanzasCount: list.length
  } : {};
  broadcastState();
  document.querySelectorAll("#songStanzasContainer .stanza-card").forEach((el, i) => {
    el.classList.toggle("active", i === idx);
    if (i === idx) el.scrollIntoView({ block: "nearest" });
  });
  if (songModal && songModal.open) {
    document.querySelectorAll("#smLiveStanzasPreview .sm-live-card").forEach((el, i) => {
      el.classList.toggle("active", i === idx);
      if (i === idx) el.scrollIntoView({ block: "nearest" });
    });
  }
}

let songSearchTimer = null;
songSearchInput.addEventListener("input", () => {
  syncSongSearchClearBtn();
  clearTimeout(songSearchTimer);
  songSearchTimer = setTimeout(loadSongsList, 180);
});
btnClearSongSearch.addEventListener("click", () => {
  clearTimeout(songSearchTimer);
  songSearchInput.value = "";
  syncSongSearchClearBtn();
  loadSongsList();
  songSearchInput.focus();
});
document.getElementById("songbookSelect").addEventListener("change", loadSongsList);

document.getElementById("btnPrevStanza")?.addEventListener("click", () => stepSongStanza(-1));
document.getElementById("btnNextStanza")?.addEventListener("click", () => stepSongStanza(1));

// Lista del Culto (Favoritos reordenables)
let currentFavoritesCache = [];
async function loadFavorites() {
  const favs = await api("/api/favorites");
  currentFavoritesCache = favs;
  document.getElementById("favCountBadge").textContent = String(favs.length);
  const clearBtn = document.getElementById("btnClearFavorites");
  if (clearBtn) clearBtn.hidden = favs.length === 0;
  const box = document.getElementById("favoritesListContainer");
  box.innerHTML = "";
  if (!favs.length) {
    box.innerHTML = `<p style="color:var(--text-muted);font-size:12.5px;margin:18px auto;text-align:center;">Agrega los cantos del servicio con el botón <strong>★</strong> para tenerlos en orden aquí.</p>`;
    return;
  }
  favs.forEach((f, idx) => {
    const row = document.createElement("div");
    row.className = "fav-row";
    const num = document.createElement("span");
    num.className = "fav-order-num";
    num.textContent = `${idx + 1}.`;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "list-item";
    btn.style.flex = "1";
    btn.style.minWidth = "0";
    btn.textContent = formatSongDisplayTitle(f.title);
    btn.addEventListener("click", () => {
      if (f.lyrics) {
        selectSong({
          id: f.song_id,
          title: f.title,
          tone: f.tone,
          style: f.style,
          lyrics: f.lyrics,
          stanza_meta: f.stanza_meta || "",
          songbook_id: f.songbook_id || 1
        });
      }
    });

    const upBtn = document.createElement("button");
    upBtn.type = "button";
    upBtn.className = "btn btn-sm fav-move-btn";
    upBtn.textContent = "↑";
    upBtn.title = "Subir en la Lista del Culto";
    upBtn.setAttribute("aria-label", `Subir ${formatSongDisplayTitle(f.title)}`);
    upBtn.disabled = idx === 0;
    upBtn.addEventListener("click", async () => {
      if (idx === 0) return;
      const ids = favs.map(x => x.id);
      [ids[idx - 1], ids[idx]] = [ids[idx], ids[idx - 1]];
      await api("/api/favorites/reorder", { method: "POST", body: JSON.stringify({ ids }) });
      await loadFavorites();
    });

    const dnBtn = document.createElement("button");
    dnBtn.type = "button";
    dnBtn.className = "btn btn-sm fav-move-btn";
    dnBtn.textContent = "↓";
    dnBtn.title = "Bajar en la Lista del Culto";
    dnBtn.setAttribute("aria-label", `Bajar ${formatSongDisplayTitle(f.title)}`);
    dnBtn.disabled = idx === favs.length - 1;
    dnBtn.addEventListener("click", async () => {
      if (idx >= favs.length - 1) return;
      const ids = favs.map(x => x.id);
      [ids[idx], ids[idx + 1]] = [ids[idx + 1], ids[idx]];
      await api("/api/favorites/reorder", { method: "POST", body: JSON.stringify({ ids }) });
      await loadFavorites();
    });

    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn btn-sm fav-move-btn";
    del.textContent = "✕";
    del.title = "Quitar de la Lista del Culto";
    del.setAttribute("aria-label", `Quitar ${formatSongDisplayTitle(f.title)} de la lista`);
    del.addEventListener("click", async () => {
      await api(`/api/favorites/${f.id}`, { method: "DELETE" });
      await loadFavorites();
    });

    row.append(num, btn, upBtn, dnBtn, del);
    box.appendChild(row);
  });
}

document.getElementById("btnClearFavorites")?.addEventListener("click", async () => {
  if (!currentFavoritesCache.length) return;
  const res = await api("/api/favorites", { method: "DELETE" });
  const prevSongIds = Array.isArray(res.removed_song_ids) ? res.removed_song_ids : [];
  await loadFavorites();
  showToast(
    "Lista del Culto vaciada",
    false,
    prevSongIds.length
      ? {
          actionLabel: "Deshacer",
          duration: 6000,
          onAction: async () => {
            await api("/api/favorites/restore", { method: "POST", body: JSON.stringify({ song_ids: prevSongIds }) });
            await loadFavorites();
            showToast("Lista del Culto restaurada");
          }
        }
      : null
  );
});

document.getElementById("btnFavSong").addEventListener("click", async () => {
  if (!songState.activeSong) return;
  await api("/api/favorites", { method: "POST", body: JSON.stringify({ song_id: songState.activeSong.id }) });
  showToast("Agregada a Lista del Culto");
  loadFavorites();
});

// Modal Agregar / Editar Canción en paralelo con proyección en vivo
const songModal = document.getElementById("songModal");

function renderModalLiveStanzas() {
  const container = document.getElementById("smLiveStanzasPreview");
  if (!container) return;
  const raw = (document.getElementById("smLyrics").value || "");
  const parts = raw.split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);
  songState.modalPreviewStanzas = parts;
  const tags = resolveStanzaTags(parts, songState.editingId && songState.activeSong && songState.activeSong.id === songState.editingId ? songState.activeTags : []);

  container.innerHTML = "";
  if (!parts.length) {
    container.innerHTML = `<p style="margin:auto;text-align:center;color:var(--text-muted);font-size:12px;">Escribe o pega estrofas separadas por línea en blanco para proyectarlas aquí mientras editas.</p>`;
    return;
  }
  parts.forEach((txt, idx) => {
    const tag = tags[idx] || "verse";
    const card = document.createElement("button");
    card.type = "button";
    card.className = "sm-live-card" +
      (songState.activeStanzaIdx === idx ? " active" : "") +
      (tag === "hidden" ? " is-hidden-fragment" : "");
    const tagLbl = document.createElement("span");
    tagLbl.className = "sm-live-card-tag";
    tagLbl.textContent = getStanzaDisplayLabel(idx, tags);
    const txtSpan = document.createElement("span");
    txtSpan.textContent = txt;
    card.append(tagLbl, txtSpan);
    card.addEventListener("click", () => {
      if ((tag || "verse") === "hidden") {
        showToast("Fragmento oculto — desactiva 'Ocultar' si deseas proyectarlo");
        return;
      }
      if (songState.editingId && songState.activeSong && songState.activeSong.id === songState.editingId) {
        songState.stanzas = parts.slice();
        songState.activeTags = tags.slice();
      }
      projectStanza(idx, parts, tags);
    });
    container.appendChild(card);
  });
}

function openSongModal(song = null) {
  songState.editingId = song ? song.id : null;
  document.getElementById("songModalTitle").textContent = song ? "Editar Canción" : "Nueva Canción";
  document.getElementById("smTitle").value = song ? song.title : "";
  document.getElementById("smLyrics").value = song ? (song.lyrics || "") : "";
  if (song && song.songbook_id) document.getElementById("smSongbook").value = String(song.songbook_id);
  document.getElementById("onlineLyricsResults").style.display = "none";
  const spPanel = document.getElementById("smSpellcheckPanel");
  if (spPanel) spPanel.hidden = true;
  renderModalLiveStanzas();
  songModal.showModal();
}

let spellcheckCurrentIssues = [];
function renderSpellcheckResults(res) {
  const panel = document.getElementById("smSpellcheckPanel");
  const sum = document.getElementById("smSpellSummary");
  const list = document.getElementById("smSpellList");
  const applyBtn = document.getElementById("btnApplySpellFixes");
  if (!panel || !list) return;
  const issues = Array.isArray(res && res.issues) ? res.issues : [];
  spellcheckCurrentIssues = issues;
  list.innerHTML = "";
  panel.hidden = false;

  if (!issues.length) {
    if (sum) sum.textContent = "✓ Sin errores ortográficos ni de divinidad";
    if (applyBtn) applyBtn.disabled = true;
    list.innerHTML = `<div style="font-size:12px;color:var(--brand);padding:6px 4px;">Todo se ve correcto en español latinoamericano e inglés (incluyendo mayúsculas reverenciales).</div>`;
    return;
  }

  const c = res.counts || {};
  if (sum) {
    sum.textContent = `${issues.length} revisión${issues.length === 1 ? "" : "es"} (${c.divinidad || 0} divinidad · ${c.ortografia || 0} ortografía · ${c.sugerencia || 0} sugerencia)`;
  }
  if (applyBtn) applyBtn.disabled = false;

  issues.forEach((it, idx) => {
    const row = document.createElement("label");
    row.className = "spell-issue-row";
    row.style.cursor = "pointer";

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = Boolean(it.checked);
    cb.dataset.issueIdx = String(idx);
    cb.addEventListener("change", () => {
      it.checked = cb.checked;
    });

    const content = document.createElement("div");
    content.style.cssText = "flex:1;min-width:0;display:flex;flex-direction:column;gap:2px;";
    const head = document.createElement("div");
    head.style.cssText = "display:flex;align-items:center;gap:6px;flex-wrap:wrap;";
    const badge = document.createElement("span");
    badge.className = `spell-badge spell-badge--${it.kind || "ortografia"}`;
    badge.textContent = it.kind === "divinidad" ? "Divinidad" : (it.kind === "sugerencia" ? "Sugerencia" : "Ortografía");
    const loc = document.createElement("span");
    loc.style.cssText = "font-size:10.5px;color:var(--text-muted);";
    loc.textContent = `${it.target === "title" ? "Título" : "Línea " + it.line}`;

    const diff = document.createElement("span");
    diff.innerHTML = `<del style="color:#dc2626;">${escapeHtmlLite(it.original)}</del> → `;

    if (Array.isArray(it.alternatives) && it.alternatives.length > 1) {
      const sel = document.createElement("select");
      sel.className = "select";
      sel.style.cssText = "height:22px;font-size:11px;width:auto;padding:0 6px;display:inline-block;";
      it.alternatives.forEach(alt => {
        const opt = document.createElement("option");
        opt.value = alt;
        opt.textContent = alt;
        if (alt === it.suggested) opt.selected = true;
        sel.appendChild(opt);
      });
      sel.addEventListener("click", ev => ev.stopPropagation());
      sel.addEventListener("change", () => {
        it.suggested = sel.value;
        cb.checked = true;
        it.checked = true;
      });
      head.append(badge, loc, diff, sel);
    } else {
      const strong = document.createElement("strong");
      strong.style.color = "#047857";
      strong.textContent = it.suggested;
      head.append(badge, loc, diff, strong);
    }

    const reasonEl = document.createElement("div");
    reasonEl.style.cssText = "font-size:10.5px;color:var(--text-muted);";
    reasonEl.textContent = it.reason || "";
    content.append(head, reasonEl);
    row.append(cb, content);
    list.appendChild(row);
  });
}

function escapeHtmlLite(str) {
  return String(str || "").replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch] || ch));
}

document.getElementById("btnSpellcheckSong")?.addEventListener("click", async () => {
  const titleEl = document.getElementById("smTitle");
  const lyrEl = document.getElementById("smLyrics");
  const titleVal = titleEl ? titleEl.value : "";
  const lyricsVal = lyrEl ? lyrEl.value : "";
  if (!titleVal.trim() && !lyricsVal.trim()) {
    return showToast("Escribe el título o la letra del canto antes de revisar", true);
  }
  const btn = document.getElementById("btnSpellcheckSong");
  const origTxt = btn ? btn.textContent : "";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Revisando…";
  }
  try {
    const res = await api("/api/songs/spellcheck", {
      method: "POST",
      body: JSON.stringify({ title: titleVal, lyrics: lyricsVal }),
    });
    renderSpellcheckResults(res);
  } catch (err) {
    showToast(err.message || "Error al revisar ortografía", true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = origTxt;
    }
  }
});

document.getElementById("btnCloseSpellPanel")?.addEventListener("click", () => {
  const panel = document.getElementById("smSpellcheckPanel");
  if (panel) panel.hidden = true;
});

document.getElementById("btnApplySpellFixes")?.addEventListener("click", () => {
  const checked = (spellcheckCurrentIssues || []).filter(i => i.checked && i.suggested);
  if (!checked.length) {
    return showToast("Marca al menos una corrección para aplicar", true);
  }
  const applyToTarget = (elId, targetName) => {
    const el = document.getElementById(elId);
    if (!el) return 0;
    const items = checked
      .filter(i => i.target === targetName)
      .sort((a, b) => Number(b.start) - Number(a.start));
    if (!items.length) return 0;
    let txt = el.value;
    let applied = 0;
    for (const it of items) {
      const a = Number(it.start);
      const b = Number(it.end);
      if (txt.slice(a, b) === it.original) {
        txt = txt.slice(0, a) + it.suggested + txt.slice(b);
        applied += 1;
      }
    }
    el.value = txt;
    return applied;
  };
  const nTitle = applyToTarget("smTitle", "title");
  const nLyrics = applyToTarget("smLyrics", "lyrics");
  const totalApplied = nTitle + nLyrics;
  renderModalLiveStanzas();
  const panel = document.getElementById("smSpellcheckPanel");
  if (panel) panel.hidden = true;
  showToast(`✓ Se aplicaron ${totalApplied} corrección${totalApplied === 1 ? "" : "es"} al canto`);
});

document.getElementById("smLyrics").addEventListener("input", renderModalLiveStanzas);
document.getElementById("btnModalPrevStanza").addEventListener("click", () => {
  const parts = songState.modalPreviewStanzas;
  if (!parts.length) return;
  const tags = resolveStanzaTags(parts, songState.editingId ? songState.activeTags : []);
  const prevIdx = findNextVisibleStanzaIdx(songState.activeStanzaIdx, -1, parts, tags);
  if (prevIdx >= 0) projectStanza(prevIdx, parts);
});
document.getElementById("btnModalNextStanza").addEventListener("click", () => {
  const parts = songState.modalPreviewStanzas;
  if (!parts.length) return;
  const tags = resolveStanzaTags(parts, songState.editingId ? songState.activeTags : []);
  const nextIdx = findNextVisibleStanzaIdx(songState.activeStanzaIdx, 1, parts, tags);
  if (nextIdx >= 0) projectStanza(nextIdx, parts);
});

document.getElementById("btnNewSong").addEventListener("click", () => openSongModal(null));
document.getElementById("btnEditSong").addEventListener("click", () => {
  if (songState.activeSong) openSongModal(songState.activeSong);
});
document.getElementById("closeSongModalBtn").addEventListener("click", () => songModal.close());

document.getElementById("btnAutoSplitStanzas").addEventListener("click", () => {
  const ta = document.getElementById("smLyrics");
  ta.value = ta.value.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  renderModalLiveStanzas();
});

document.getElementById("btnSaveSong").addEventListener("click", async () => {
  const lyricsVal = document.getElementById("smLyrics").value.trim();
  const prevIdx = songState.activeStanzaIdx;
  const parts = lyricsVal.split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);
  const resolvedTags = resolveStanzaTags(parts, songState.editingId ? songState.activeTags : []);
  const payload = {
    songbook_id: Number(document.getElementById("smSongbook").value),
    title: document.getElementById("smTitle").value.trim(),
    tone: "",
    style: "0",
    lyrics: lyricsVal,
    stanza_meta: JSON.stringify(resolvedTags)
  };
  try {
    if (songState.editingId) {
      await api(`/api/songs/${songState.editingId}`, { method: "PUT", body: JSON.stringify(payload) });
      showToast("Canción actualizada en SQLite");
    } else {
      const res = await api("/api/songs", { method: "POST", body: JSON.stringify(payload) });
      songState.editingId = res.id;
      showToast("Nueva canción guardada en SQLite");
    }
    songModal.close();
    await refreshSongbooksDropdown();
    await loadSongsList();
    const updated = await api(`/api/songs/${songState.editingId}`);
    selectSong(updated, { preserveScroll: true });
    if (prevIdx >= 0 && prevIdx < songState.stanzas.length) {
      songState.activeStanzaIdx = prevIdx;
      renderSongStanzas();
    }
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("btnDeleteSong").addEventListener("click", async () => {
  if (!songState.activeSong) return;
  const accepted = await openConfirmModal({
    title: "Eliminar canción",
    message: `¿Eliminar "${songState.activeSong.title}" de la base de datos?`,
    confirmLabel: "Eliminar"
  });
  if (!accepted) return;
  await api(`/api/songs/${songState.activeSong.id}`, { method: "DELETE" });
  songState.activeSong = null;
  songState.stanzas = [];
  songState.activeTags = [];
  songState.activeStanzaIdx = -1;
  document.getElementById("currentSongTitle").textContent = "Escoge una Canción";
  document.getElementById("songActionBtns").style.display = "none";
  renderSongStanzas();
  showToast("Canción eliminada");
  await refreshSongbooksDropdown();
  await loadSongsList();
  await loadFavorites();
});

document.getElementById("btnFetchLyricsOnline").addEventListener("click", async () => {
  const titleInput = document.getElementById("smTitle");
  const lyricsInput = document.getElementById("smLyrics");
  let q = titleInput.value.trim();
  if (!q) {
    const snippet = (lyricsInput.value || "").trim().split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 2).join(" ").slice(0, 100);
    if (snippet) q = snippet;
  }
  if (!q) return showToast("Escribe un título, fragmento de letra o enlace de letras.com", true);
  const resBox = document.getElementById("onlineLyricsResults");
  resBox.style.display = "flex";
  resBox.innerHTML = "<span style='font-size:12px;color:var(--text-muted);'>Buscando letra en línea...</span>";
  try {
    const data = await api(`/api/songs/lyrics-online?q=${encodeURIComponent(q)}`);
    if (!data.results || !data.results.length) {
      resBox.innerHTML = "<span style='font-size:12px;color:var(--text-muted);'>Sin coincidencias directas. Prueba otro título, una frase exacta o pega un enlace de letras.com.</span>";
      return;
    }
    resBox.innerHTML = "";
    data.results.forEach(r => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "list-item";
      btn.textContent = r.source ? `${r.title} (${r.source})` : r.title;
      btn.addEventListener("click", async () => {
        if (r.lyrics) {
          lyricsInput.value = r.lyrics;
          if (!titleInput.value.trim() && r.track) titleInput.value = r.track;
          showToast("Letra importada");
          resBox.style.display = "none";
          return;
        }
        btn.textContent = "Descargando letra...";
        const lyr = await api(`/api/songs/fetch-lyrics?url=${encodeURIComponent(r.url)}`);
        if (lyr.lyrics) {
          lyricsInput.value = lyr.lyrics;
          showToast("Letra importada");
          resBox.style.display = "none";
        }
      });
      resBox.appendChild(btn);
    });
  } catch (err) {
    resBox.innerHTML = "<span style='font-size:12px;'>No se pudo conectar en línea.</span>";
  }
});

// ============================================================
// FONDOS Y MEDIOS UNIFICADOS + CARPETAS + CONVERSOR MP4/JPG (v2.0.0)
// ============================================================
const fondosState = {
  loaded: false,
  showNames: true,
  currentDir: "__all__",
  typeFilter: "all",
  search: "",
  limit: 36,
};
const ytBgState = {
  loaded: false,
  items: [],
  savingIds: new Set(),
};

let videoMutePrefs = {};
try {
  videoMutePrefs = JSON.parse(localStorage.getItem("proyekmedia_vid_mutes") || "{}") || {};
} catch (e) {
  videoMutePrefs = {};
}

function isVideoUrlMuted(url) {
  if (!url) return true;
  if (Object.prototype.hasOwnProperty.call(videoMutePrefs, url)) {
    return Boolean(videoMutePrefs[url]);
  }
  const ytMatch = String(url).match(/[?&]v=([a-zA-Z0-9_-]{6,20})/);
  if (ytMatch) {
    const found = (ytBgState.items || []).find(i => i.video_id === ytMatch[1]);
    if (found) return Boolean(Number(found.is_muted ?? 1));
  }
  return true;
}

function syncAllCardMuteButtons() {
  document.querySelectorAll(".thumb-mute-btn[data-mute-url]").forEach(btn => {
    const u = btn.dataset.muteUrl || "";
    const muted = (liveState.bgUrl === u) ? Boolean(liveState.videoMuted) : isVideoUrlMuted(u);
    btn.classList.toggle("is-muted", muted);
    btn.classList.toggle("is-unmuted", !muted);
    btn.setAttribute("aria-pressed", String(muted));
    btn.textContent = muted ? "🔇" : "🔊";
    btn.title = muted
      ? "Video silenciado por defecto (clic para activar sonido)"
      : "Sonido activo en este video (clic para silenciar)";
  });
}

function setVideoUrlMuted(url, nextMuted, opts = {}) {
  if (!url) return;
  const muted = Boolean(nextMuted);
  videoMutePrefs[url] = muted;
  try { localStorage.setItem("proyekmedia_vid_mutes", JSON.stringify(videoMutePrefs)); } catch (e) {}
  if (opts.ytVideoId) {
    const ytItem = (ytBgState.items || []).find(i => i.video_id === opts.ytVideoId);
    if (ytItem) ytItem.is_muted = muted ? 1 : 0;
    api("/api/youtube/bg-links/mute", {
      method: "POST",
      body: JSON.stringify({ video_id: opts.ytVideoId, is_muted: muted }),
    }).catch(() => {});
  }
  if (liveState.bgUrl === url) {
    liveState.videoMuted = muted;
    syncMuteChrome();
    broadcastState();
    if (!muted && liveState.appMuted) {
      showToast("Este video tiene sonido activo, pero el silencio general está encendido arriba");
    }
  } else {
    syncAllCardMuteButtons();
  }
}
const mediosState = {
  items: [],
  categories: [],
  folders: [],
  sources: [],
  stats: {},
  recommended_folders: [],
  probing: false,
  probeTimer: null,
  convertPollTimer: null,
  limit: 24,
  pendingOptItem: null,
  pendingUploadQueue: [],
  moveContext: null,
};

function formatMediaBytes(bytes) {
  const b = Number(bytes || 0);
  if (b <= 0) return "0 B";
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDurationClock(ms) {
  const sec = Math.round(Number(ms || 0) / 1000);
  if (sec <= 0) return "";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

let localBgVideoPaused = false;
function syncLocalVideoLiveBar() {
  const isVideoActive = Boolean(liveState.bgUrl && liveState.bgType === "v");
  const bar = document.getElementById("localVideoLiveBar");
  if (bar) bar.hidden = !isVideoActive;
  const dockBtn = document.getElementById("btnDockVideoPlayPause");
  if (dockBtn) {
    dockBtn.hidden = !isVideoActive;
    dockBtn.textContent = localBgVideoPaused ? "▶ Reanudar" : "⏸ Pausar";
  }
}

function selectBackground(url, type, displayName = "") {
  const wasPres = isPresentingVisual();
  liveState.bgUrl = url;
  liveState.bgType = type;
  const matchedItem = (mediosState.items || []).find(i => i && i.url === url);
  liveState.bgThumbUrl = (matchedItem && matchedItem.thumb_url) ? matchedItem.thumb_url : "";
  localBgVideoPaused = false;
  liveState.videoMuted = type === "v" ? isVideoUrlMuted(url) : true;
  liveState.ytId = "";
  liveState.presType = "";
  liveState.presUrl = "";
  liveState.presTitle = "";
  if (wasPres) exitVisualPresentationMode();
  syncReturnBgButton();
  syncMuteChrome();
  if (liveState.borrartexto === "1") {
    liveState.text = "";
    liveState.ref = "";
  }
  let cleanName = (displayName || "").trim();
  if (!cleanName) {
    const ytM = String(url || "").match(/[?&]v=([a-zA-Z0-9_-]{6,20})/);
    if (ytM) {
      const found = (ytBgState.items || []).find(i => i.video_id === ytM[1]);
      cleanName = found ? `YouTube Loop · ${found.title}` : `YouTube Loop · ${ytM[1]}`;
    } else {
      cleanName = formatBgBadgeName(url, "Fondo activo");
    }
  }
  const curFileEl = document.getElementById("vpCurrentFile");
  if (curFileEl) curFileEl.textContent = cleanName;
  const stBadge = document.getElementById("vpStateBadge");
  if (stBadge) stBadge.textContent = type === "v" ? "En reproducción" : "Imagen activa";
  const nowBadge = document.getElementById("topMediosNowBadge");
  if (nowBadge) nowBadge.textContent = cleanName;
  syncLocalVideoLiveBar();
  broadcastState(type === "v" ? "play" : "");
}

function syncActiveBackgroundCards(activeUrl) {
  document.querySelectorAll("#fondosGrid .thumb-card, #mediosGrid .thumb-card, #mediosYtBgGrid .thumb-card, #fondosYtBgGrid .thumb-card").forEach(c => {
    c.classList.toggle("active", c.dataset.bgUrl === activeUrl);
  });
  syncAllCardMuteButtons();
}

function buildMediaThumbCard(item, opts = {}) {
  const showTitle = opts.showTitle !== false;
  const card = document.createElement("div");
  card.className = "thumb-card" + (liveState.bgUrl === item.url ? " active" : "") + (!item.compatible ? " is-incompatible" : "");
  card.dataset.bgUrl = item.url;
  card.dataset.mediaType = item.type;
  card.dataset.compatible = item.compatible ? "1" : "0";

  const mediaWrap = document.createElement("div");
  mediaWrap.className = "thumb-media-wrap";

  const img = document.createElement("img");
  img.className = "thumb-media";
  img.loading = "lazy";
  img.alt = item.name || "";
  img.src = item.thumb_url || item.url;

  const badge = document.createElement("span");
  badge.className = "thumb-badge-meta";
  if (item.type === "video") {
    const dur = formatDurationClock(item.duration_ms);
    const resTag = item.height ? `${item.height}p` : (item.ext || "").replace(".", "").toUpperCase();
    badge.textContent = `▶ ${dur || resTag || "VIDEO"}`;
  } else {
    badge.textContent = (item.ext || "").replace(".", "").toUpperCase() || "IMG";
  }

  let incompatBanner = null;
  const attachIncompatOverlay = (msg, btnLabel) => {
    card.classList.add("is-incompatible");
    card.dataset.compatible = "0";
    if (incompatBanner) return;
    incompatBanner = document.createElement("div");
    incompatBanner.className = "thumb-incompat-banner";
    const span = document.createElement("span");
    span.textContent = msg;
    const convBtn = document.createElement("button");
    convBtn.type = "button";
    convBtn.className = "thumb-action-btn warn";
    convBtn.textContent = btnLabel;
    convBtn.addEventListener("click", ev => {
      ev.stopPropagation();
      openConvertConfirmOrStart(item);
    });
    incompatBanner.append(span, convBtn);
    mediaWrap.appendChild(incompatBanner);
  };

  if (!item.compatible) {
    const targetFmt = item.type === "video" ? "MP4" : "JPG";
    const extLbl = (item.ext || "").replace(".", "").toUpperCase();
    attachIncompatOverlay(
      `${extLbl || "Archivo"} no compatible`,
      `Convertir a ${targetFmt}`
    );
  }

  img.addEventListener("error", () => {
    const targetFmt = item.type === "video" ? "MP4" : "JPG";
    attachIncompatOverlay("Sin vista previa / formato incompatible", `Convertir a ${targetFmt}`);
  });

  mediaWrap.append(img, badge);

  if (item.type === "video") {
    const muteBtn = document.createElement("button");
    muteBtn.type = "button";
    muteBtn.className = "thumb-mute-btn";
    muteBtn.dataset.muteUrl = item.url;
    const isMuted = (liveState.bgUrl === item.url) ? Boolean(liveState.videoMuted) : isVideoUrlMuted(item.url);
    muteBtn.classList.toggle("is-muted", isMuted);
    muteBtn.classList.toggle("is-unmuted", !isMuted);
    muteBtn.setAttribute("aria-pressed", String(isMuted));
    muteBtn.setAttribute("aria-label", isMuted ? `Activar sonido de ${item.name}` : `Silenciar ${item.name}`);
    muteBtn.textContent = isMuted ? "🔇" : "🔊";
    muteBtn.title = isMuted
      ? "Video silenciado por defecto (clic para activar sonido)"
      : "Sonido activo en este video (clic para silenciar)";
    muteBtn.addEventListener("click", ev => {
      ev.stopPropagation();
      const current = (liveState.bgUrl === item.url) ? Boolean(liveState.videoMuted) : isVideoUrlMuted(item.url);
      setVideoUrlMuted(item.url, !current);
    });
    mediaWrap.appendChild(muteBtn);
  }

  const foot = document.createElement("div");
  foot.className = "thumb-foot";

  const titleEl = document.createElement("div");
  titleEl.className = "thumb-title";
  titleEl.title = `${item.name}${item.reason ? " — " + item.reason : ""}`;
  titleEl.textContent = showTitle ? item.name : "";

  foot.appendChild(titleEl);

  if (item.source_kind !== "fondos" || opts.allowMoveFondos) {
    const moveBtn = document.createElement("button");
    moveBtn.type = "button";
    moveBtn.className = "thumb-action-btn";
    moveBtn.title = "Mover a otra carpeta";
    moveBtn.setAttribute("aria-label", `Mover ${item.name} a carpeta`);
    moveBtn.textContent = "📁";
    moveBtn.addEventListener("click", ev => {
      ev.stopPropagation();
      openMoveOrCreateFolderDialog("move", item);
    });
    foot.appendChild(moveBtn);
  }

  card.append(mediaWrap, foot);
  card.addEventListener("click", () => {
    if (card.dataset.compatible === "0") {
      openConvertConfirmOrStart(item);
      return;
    }
    selectBackground(item.url, item.type === "video" ? "v" : "i");
    syncActiveBackgroundCards(item.url);
  });

  return card;
}

const MEDIA_GUIDE_HIDDEN_KEY = "proyekmedia_hide_media_guide";
function isMediaGuideDismissed() {
  try { return localStorage.getItem(MEDIA_GUIDE_HIDDEN_KEY) === "1"; } catch (e) { return false; }
}
function setMediaGuideDismissed(val) {
  try { localStorage.setItem(MEDIA_GUIDE_HIDDEN_KEY, val ? "1" : "0"); } catch (e) {}
  renderFondosViewGrid();
  renderMediosGrid(false);
}

function renderMediaOnboardingCard(containerEl, context = "fondos") {
  if (!containerEl) return;
  const stats = mediosState.stats || {};
  const needsOnboard = Boolean(stats.needs_onboarding);
  const rec = mediosState.recommended_folders || [
    "01_Adoracion",
    "02_Biblia_y_Predica",
    "03_Santa_Cena",
    "04_Eventos_y_Celebraciones",
    "05_Naturaleza",
    "06_Abstractos",
  ];

  containerEl.innerHTML = "";
  if (needsOnboard && isMediaGuideDismissed()) {
    const mini = document.createElement("div");
    mini.className = "media-onboarding-collapsed";
    const sp = document.createElement("span");
    sp.textContent = "Aún no has vinculado una carpeta de videos locales (puedes seguir usando imágenes o YouTube Loop).";
    const showBtn = document.createElement("button");
    showBtn.type = "button";
    showBtn.className = "btn btn-sm";
    showBtn.textContent = "Mostrar guía";
    showBtn.addEventListener("click", () => setMediaGuideDismissed(false));
    mini.append(sp, showBtn);
    containerEl.appendChild(mini);
    containerEl.hidden = false;
    return;
  }

  const box = document.createElement("div");
  box.className = "media-onboarding-box";

  const head = document.createElement("div");
  head.className = "media-onboarding-head";
  const h = document.createElement("strong");
  h.style.fontSize = "13.5px";
  h.textContent = needsOnboard
    ? "Aún no hay videos agregados en tu biblioteca"
    : "Esta carpeta o filtro no tiene archivos visibles";
  head.appendChild(h);
  if (needsOnboard) {
    const hideBtn = document.createElement("button");
    hideBtn.type = "button";
    hideBtn.className = "btn btn-sm";
    hideBtn.textContent = "Ocultar guía";
    hideBtn.addEventListener("click", () => setMediaGuideDismissed(true));
    head.appendChild(hideBtn);
  }

  const p = document.createElement("p");
  p.style.cssText = "margin:0;font-size:12.5px;color:var(--text-muted);line-height:1.45;";
  p.textContent = needsOnboard
    ? "Indica en qué carpeta de tu equipo guardas tus videos (ProyekMedIA los leerá directo sin duplicar gigabytes). Te sugerimos organizarlos por carpetas según los momentos del culto:"
    : "Puedes subir videos o imágenes directamente aquí, cambiar el filtro o vincular otra carpeta del equipo.";

  box.append(head, p);

  if (needsOnboard) {
    const chips = document.createElement("div");
    chips.className = "media-onboarding-cats";
    rec.forEach(name => {
      const sp = document.createElement("span");
      sp.className = "badge";
      sp.textContent = `📁 ${name}`;
      chips.appendChild(sp);
    });
    box.appendChild(chips);
  }

  const actions = document.createElement("div");
  actions.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;margin-top:2px;";

  const btnPick = document.createElement("button");
  btnPick.type = "button";
  btnPick.className = "btn btn-brand btn-sm";
  btnPick.textContent = "Elegir carpeta del equipo...";
  btnPick.addEventListener("click", () => triggerPickExternalFolder());

  const btnSuggest = document.createElement("button");
  btnSuggest.type = "button";
  btnSuggest.className = "btn btn-sm";
  btnSuggest.textContent = "Crear carpetas sugeridas";
  btnSuggest.addEventListener("click", () => createRecommendedMediaFolders());

  const btnUpload = document.createElement("button");
  btnUpload.type = "button";
  btnUpload.className = "btn btn-sm";
  btnUpload.textContent = "Subir video o imagen";
  btnUpload.addEventListener("click", () => document.getElementById("fondoFileInput")?.click());

  actions.append(btnPick, btnSuggest, btnUpload);
  if (context === "panel") {
    const btnGo = document.createElement("button");
    btnGo.type = "button";
    btnGo.className = "btn btn-sm";
    btnGo.textContent = "Abrir organizador";
    btnGo.addEventListener("click", () => {
      if (mediosPanel && mediosPanel.matches(":popover-open")) mediosPanel.hidePopover();
      openScreen("fondos");
    });
    actions.appendChild(btnGo);
  }

  box.appendChild(actions);
  containerEl.appendChild(box);
  containerEl.hidden = false;
}

function updateConvertBars(job) {
  const running = job && job.status === "running";
  const pairs = [
    ["mediaConvertBar", "mediaConvertProgress", "mediaConvertStatus"],
    ["mediosPanelConvertBar", "mediosPanelConvertProg", "mediosPanelConvertStatus"],
  ];
  pairs.forEach(([barId, progId, statId]) => {
    const bar = document.getElementById(barId);
    const prog = document.getElementById(progId);
    const st = document.getElementById(statId);
    if (!bar) return;
    bar.hidden = !running;
    if (running) {
      const pct = Number(job.current_pct || 0);
      if (prog) prog.value = pct;
      if (st) st.textContent = `Convirtiendo (${(job.completed || 0) + 1}/${job.total || 1}): ${job.current_name || "..."} (${pct}%)`;
    }
  });
}

async function pollMediaConvertStatus() {
  try {
    const res = await api("/api/media/convert/status");
    const job = res.job || {};
    updateConvertBars(job);
    if (job.status === "running") {
      if (!mediosState.convertPollTimer) {
        mediosState.convertPollTimer = setInterval(pollMediaConvertStatus, 650);
      }
      return;
    }
    if (mediosState.convertPollTimer) {
      clearInterval(mediosState.convertPollTimer);
      mediosState.convertPollTimer = null;
    }
    if (job.status === "done") {
      const okCnt = (job.results || []).length;
      const failCnt = Number(job.failed || 0);
      await loadUnifiedMediaCatalog();
      if (okCnt > 0) {
        const last = job.results[job.results.length - 1];
        if (last && last.new_url) {
          selectBackground(last.new_url, last.new_name.toLowerCase().endsWith(".jpg") ? "i" : "v");
          syncActiveBackgroundCards(last.new_url);
        }
        showToast(
          failCnt > 0
            ? `Convertidos ${okCnt} archivo(s) con ${failCnt} aviso(s)`
            : `Listo: ${okCnt} archivo(s) optimizado(s) y listo(s) para proyectar`
        );
      } else if (failCnt > 0) {
        showToast(job.last_error || "Error al convertir archivo", true);
      }
      processNextQueuedUploadOpt();
    } else if (job.status === "error") {
      await loadUnifiedMediaCatalog();
      showToast(job.last_error || "Error al convertir el archivo", true);
      processNextQueuedUploadOpt();
    }
  } catch (e) {}
}

async function startMediaConvertJob(itemsSpec, keepOriginal = false) {
  try {
    const res = await api("/api/media/convert", {
      method: "POST",
      body: JSON.stringify({ items: itemsSpec, keep_original: Boolean(keepOriginal) }),
    });
    updateConvertBars(res.job);
    if (!mediosState.convertPollTimer) {
      mediosState.convertPollTimer = setInterval(pollMediaConvertStatus, 650);
    }
  } catch (err) {
    showToast(err.message || "No se pudo iniciar la conversión", true);
  }
}

function openConvertConfirmOrStart(item) {
  openMediaUploadOptDialog(item, { fromGridCard: true });
}

function renderMediaSourcesList() {
  const box = document.getElementById("mediaSourcesList");
  if (!box) return;
  box.innerHTML = "";
  const srcs = mediosState.sources || [];
  if (!srcs.length) {
    const p = document.createElement("span");
    p.style.cssText = "font-size:11.5px;color:var(--text-muted);";
    p.textContent = "Sin carpetas vinculadas todavía.";
    box.appendChild(p);
    return;
  }
  srcs.forEach(s => {
    const row = document.createElement("div");
    row.className = "media-source-chip";
    const lbl = document.createElement("span");
    lbl.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
    lbl.title = s.root;
    lbl.textContent = s.kind === "external" ? `📂 ${s.label}` : (s.kind === "medios" ? `🎬 ${s.label}` : `🖼 ${s.label}`);
    row.appendChild(lbl);
    if (s.removable) {
      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "btn btn-sm";
      rmBtn.style.padding = "1px 6px";
      rmBtn.title = "Desvincular carpeta (no borra tus archivos)";
      rmBtn.setAttribute("aria-label", `Desvincular ${s.label}`);
      rmBtn.textContent = "✕";
      rmBtn.addEventListener("click", async () => {
        try {
          await api(`/api/media/source?path=${encodeURIComponent(s.root)}`, { method: "DELETE" });
          await loadUnifiedMediaCatalog();
          showToast(`Carpeta "${s.label}" desvinculada`);
        } catch (err) {
          showToast(err.message || "Error al desvincular", true);
        }
      });
      row.appendChild(rmBtn);
    }
    box.appendChild(row);
  });
}

function renderFondosCategorySidebar() {
  const box = document.getElementById("fondosDirsList");
  if (!box) return;
  box.innerHTML = "";

  const allBtn = document.createElement("button");
  allBtn.type = "button";
  allBtn.className = "list-item" + (fondosState.currentDir === "__all__" ? " active" : "");
  allBtn.innerHTML = `<span>Todos los medios</span><span class="badge">${mediosState.items.length}</span>`;
  allBtn.addEventListener("click", () => {
    fondosState.currentDir = "__all__";
    renderFondosCategorySidebar();
    renderFondosViewGrid();
  });
  box.appendChild(allBtn);

  (mediosState.categories || []).forEach(cat => {
    const cnt = mediosState.items.filter(i => i.category === cat).length;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "list-item" + (fondosState.currentDir === cat ? " active" : "");
    btn.innerHTML = `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${cat}">${cat}</span><span class="badge">${cnt}</span>`;
    btn.addEventListener("click", () => {
      fondosState.currentDir = cat;
      renderFondosCategorySidebar();
      renderFondosViewGrid();
    });
    box.appendChild(btn);
  });
}

function filterMediaItems(cat, typeFilter, q) {
  const query = String(q || "").trim().toLowerCase();
  return (mediosState.items || []).filter(item => {
    if (cat && cat !== "__all__" && item.category !== cat) return false;
    if (typeFilter === "video" && item.type !== "video") return false;
    if (typeFilter === "img" && item.type !== "img") return false;
    if (typeFilter === "incompatible" && item.compatible) return false;
    if (query && !item.name.toLowerCase().includes(query) && !item.category.toLowerCase().includes(query)) return false;
    return true;
  });
}

function renderFondosViewGrid(resetLimit = true) {
  if (resetLimit) fondosState.limit = 36;
  const grid = document.getElementById("fondosGrid");
  if (!grid) return;
  const headerEl = document.getElementById("fondosGridHeader");
  const badgeEl = document.getElementById("fondosCountBadge");
  const emptyEl = document.getElementById("fondosEmptyState");
  const batchBtn = document.getElementById("btnBatchConvertFolder");
  const moreWrap = document.getElementById("fondosMoreWrap");
  const moreBtn = document.getElementById("fondosMoreBtn");

  const matched = filterMediaItems(fondosState.currentDir, fondosState.typeFilter, fondosState.search);
  const slice = matched.slice(0, fondosState.limit);
  const incompat = matched.filter(i => !i.compatible);
  if (headerEl) headerEl.textContent = fondosState.currentDir === "__all__" ? "Todos los medios" : fondosState.currentDir;
  if (badgeEl) badgeEl.textContent = matched.length > slice.length ? `${slice.length} / ${matched.length} elementos` : `${matched.length} elementos`;

  if (batchBtn) {
    batchBtn.hidden = incompat.length === 0;
    batchBtn.textContent = `Convertir incompatibles (${incompat.length})`;
    batchBtn.onclick = () => {
      if (incompat.length) startMediaConvertJob(incompat.map(i => ({ source_id: i.source_id, rel_path: i.rel_path })), false);
    };
  }

  grid.innerHTML = "";
  const showOnboarding = Boolean(mediosState.stats && mediosState.stats.needs_onboarding) && fondosState.typeFilter !== "img" && (fondosState.currentDir === "__all__" || fondosState.typeFilter === "video");
  if (showOnboarding) {
    renderMediaOnboardingCard(emptyEl, "fondos");
  } else if (!matched.length) {
    renderMediaOnboardingCard(emptyEl, "fondos");
  } else if (emptyEl) {
    emptyEl.hidden = true;
    emptyEl.innerHTML = "";
  }

  slice.forEach(item => {
    grid.appendChild(buildMediaThumbCard(item, { showTitle: fondosState.showNames, gridSelector: "#fondosGrid" }));
  });

  if (moreWrap) {
    if (matched.length > fondosState.limit) {
      moreWrap.style.display = "block";
      if (moreBtn) moreBtn.textContent = `Cargar más (${matched.length - fondosState.limit} restantes)`;
    } else {
      moreWrap.style.display = "none";
    }
  }
}

async function loadUnifiedMediaCatalog() {
  fondosState.loaded = true;
  const data = await api("/api/media/catalog?t=" + Date.now());
  mediosState.items = data.items || [];
  mediosState.categories = data.categories || [];
  mediosState.folders = data.folders || [];
  mediosState.sources = data.sources || [];
  mediosState.stats = data.stats || {};
  mediosState.recommended_folders = data.recommended_folders || [];
  mediosState.probing = Boolean(data.probing);

  const sel = document.getElementById("mediosCatFilter");
  if (sel) {
    const prev = sel.value;
    sel.innerHTML = `<option value="__all__">Todas las carpetas (${mediosState.items.length})</option>` +
      mediosState.categories.map(c => {
        const cnt = mediosState.items.filter(i => i.category === c).length;
        return `<option value="${c}">${c} (${cnt})</option>`;
      }).join("");
    if (prev && Array.from(sel.options).some(o => o.value === prev)) sel.value = prev;
  }

  if (fondosState.currentDir !== "__all__" && !mediosState.categories.includes(fondosState.currentDir)) {
    fondosState.currentDir = "__all__";
  }

  renderMediaSourcesList();
  renderFondosCategorySidebar();
  renderFondosViewGrid();
  renderMediosGrid(true);
  renderYtBgLists();

  if (mediosState.probeTimer) {
    clearTimeout(mediosState.probeTimer);
    mediosState.probeTimer = null;
  }
  if (mediosState.probing) {
    mediosState.probeTimer = setTimeout(() => {
      loadUnifiedMediaCatalog().catch(() => {});
    }, 1800);
  }
}

async function loadFondosDirs() {
  return loadUnifiedMediaCatalog();
}

async function loadLocalMediosCatalog() {
  await Promise.all([loadUnifiedMediaCatalog(), loadYtBgLinks().catch(() => {})]);
}

function ytBgProxyUrl(videoId) {
  return `/api/youtube/stream?v=${encodeURIComponent(videoId)}&kind=video`;
}

function buildYtBgThumbCard(item) {
  const proxyUrl = ytBgProxyUrl(item.video_id);
  const activeUrl = (liveState.bgUrl || "");
  const isActive = activeUrl === proxyUrl || (item.local_url && activeUrl === item.local_url);
  const card = document.createElement("div");
  card.className = "thumb-card" + (isActive ? " active" : "");
  card.dataset.bgUrl = proxyUrl;
  card.dataset.ytId = item.video_id;

  const mediaWrap = document.createElement("div");
  mediaWrap.className = "thumb-media-wrap";
  const img = document.createElement("img");
  img.className = "thumb-media";
  img.loading = "lazy";
  img.alt = item.title || item.video_id;
  img.src = item.thumb_url || `https://i.ytimg.com/vi/${item.video_id}/hqdefault.jpg`;

  const badge = document.createElement("span");
  badge.className = "thumb-badge-meta";
  badge.textContent = item.local_url ? "♾ YT · MP4" : "♾ LOOP YT";

  const isMuted = (liveState.bgUrl === proxyUrl)
    ? Boolean(liveState.videoMuted)
    : (Object.prototype.hasOwnProperty.call(videoMutePrefs, proxyUrl) ? Boolean(videoMutePrefs[proxyUrl]) : Boolean(Number(item.is_muted ?? 1)));
  videoMutePrefs[proxyUrl] = isMuted;

  const muteBtn = document.createElement("button");
  muteBtn.type = "button";
  muteBtn.className = "thumb-mute-btn " + (isMuted ? "is-muted" : "is-unmuted");
  muteBtn.dataset.muteUrl = proxyUrl;
  muteBtn.setAttribute("aria-pressed", String(isMuted));
  muteBtn.setAttribute("aria-label", isMuted ? `Activar sonido de ${item.title}` : `Silenciar ${item.title}`);
  muteBtn.textContent = isMuted ? "🔇" : "🔊";
  muteBtn.title = isMuted
    ? "Loop silenciado por defecto (clic para activar sonido)"
    : "Sonido activo (clic para silenciar)";
  muteBtn.addEventListener("click", ev => {
    ev.stopPropagation();
    const cur = (liveState.bgUrl === proxyUrl) ? Boolean(liveState.videoMuted) : isVideoUrlMuted(proxyUrl);
    setVideoUrlMuted(proxyUrl, !cur, { ytVideoId: item.video_id });
  });

  mediaWrap.append(img, badge, muteBtn);

  const foot = document.createElement("div");
  foot.className = "thumb-foot";
  const titleEl = document.createElement("div");
  titleEl.className = "thumb-title";
  titleEl.title = `${item.title}${item.channel ? " · " + item.channel : ""}`;
  titleEl.textContent = item.title || item.video_id;
  foot.appendChild(titleEl);

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "thumb-action-btn";
  const isSaving = ytBgState.savingIds.has(item.video_id);
  if (item.local_url) {
    saveBtn.textContent = "✓";
    saveBtn.title = "Ya guardado en MP4 local (Fondos/YouTube)";
  } else if (isSaving) {
    saveBtn.textContent = "⏳";
    saveBtn.disabled = true;
    saveBtn.title = "Descargando MP4 a biblioteca local...";
  } else {
    saveBtn.textContent = "⬇";
    saveBtn.title = "Guardar MP4 en biblioteca local para usar sin internet";
  }
  saveBtn.addEventListener("click", ev => {
    ev.stopPropagation();
    if (item.local_url) {
      selectBackground(item.local_url, "v", item.title);
      syncActiveBackgroundCards(item.local_url);
      return;
    }
    saveYtBgToMp4(item);
  });
  foot.appendChild(saveBtn);

  const delBtn = document.createElement("button");
  delBtn.type = "button";
  delBtn.className = "thumb-action-btn";
  delBtn.textContent = "✕";
  delBtn.title = "Quitar enlace de la lista";
  delBtn.addEventListener("click", ev => {
    ev.stopPropagation();
    deleteYtBgItem(item.video_id);
  });
  foot.appendChild(delBtn);

  card.append(mediaWrap, foot);
  card.addEventListener("click", () => projectYtBgItem(item));
  return card;
}

function renderYtBgLists() {
  const pairs = [
    ["mediosYtBgWrap", "mediosYtBgGrid"],
    ["fondosYtBgWrap", "fondosYtBgGrid"],
  ];
  const items = ytBgState.items || [];
  pairs.forEach(([wrapId, gridId]) => {
    const wrap = document.getElementById(wrapId);
    const grid = document.getElementById(gridId);
    if (!wrap || !grid) return;
    grid.innerHTML = "";
    wrap.hidden = items.length === 0;
    items.forEach(item => grid.appendChild(buildYtBgThumbCard(item)));
  });
  syncAllCardMuteButtons();
}

async function loadYtBgLinks() {
  const data = await api("/api/youtube/bg-links");
  ytBgState.loaded = true;
  ytBgState.items = data.items || [];
  renderYtBgLists();
}

async function projectYtBgItem(item) {
  if (!item || !item.video_id) return;
  try {
    const stream = await api(`/api/youtube/resolve?v=${encodeURIComponent(item.video_id)}`);
    if (!stream || stream.mode !== "direct") {
      showToast(
        stream && stream.is_live
          ? "Las transmisiones en vivo no admiten loop de fondo; proyéctala en Presentar → YouTube"
          : "Este enlace no entregó flujo MP4 directo para loop; intenta guardarlo o usa Presentar → YouTube",
        true
      );
      return;
    }
    const targetUrl = ytBgProxyUrl(item.video_id);
    if (!Object.prototype.hasOwnProperty.call(videoMutePrefs, targetUrl)) {
      videoMutePrefs[targetUrl] = Boolean(Number(item.is_muted ?? 1));
    }
    selectBackground(targetUrl, "v", `YouTube Loop · ${item.title || item.video_id}`);
    syncActiveBackgroundCards(targetUrl);
    showToast(`Loop YouTube en Visor (${isVideoUrlMuted(targetUrl) ? "silenciado" : "con sonido"})`);
  } catch (err) {
    showToast(err.message || "No se pudo abrir el loop de YouTube", true);
  }
}

async function addAndProjectYtBg(rawUrl, triggerBtn = null) {
  const raw = String(rawUrl || "").trim();
  const vid = parseYoutubeId(raw);
  if (!vid) {
    showToast("Pega un enlace válido de YouTube", true);
    return;
  }
  const origTxt = triggerBtn ? triggerBtn.textContent : "";
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = "Cargando…";
  }
  try {
    const res = await api("/api/youtube/bg-links", {
      method: "POST",
      body: JSON.stringify({ url: raw, is_muted: true }),
    });
    if (res && res.item) {
      ytBgState.items = [res.item, ...(ytBgState.items || []).filter(i => i.video_id !== res.item.video_id)];
      renderYtBgLists();
      const mIn = document.getElementById("mediosYtBgInput");
      const fIn = document.getElementById("fondosYtBgInput");
      if (mIn) mIn.value = "";
      if (fIn) fIn.value = "";
      if (res.stream && res.stream.mode === "direct") {
        await projectYtBgItem(res.item);
      } else {
        showToast("Enlace guardado, pero es en vivo o restringido y no permite loop directo de fondo", true);
      }
    }
  } catch (err) {
    showToast(err.message || "Error al procesar enlace de YouTube", true);
  } finally {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = origTxt;
    }
  }
}

async function saveYtBgToMp4(item) {
  if (!item || !item.video_id || ytBgState.savingIds.has(item.video_id)) return;
  ytBgState.savingIds.add(item.video_id);
  renderYtBgLists();
  showToast(`Descargando MP4 de "${item.title}" a tu biblioteca…`);
  try {
    const res = await api("/api/youtube/save-bg", {
      method: "POST",
      body: JSON.stringify({ url: item.url || item.video_id, title: item.title || "" }),
    });
    if (res && res.ok) {
      item.local_url = res.local_url;
      showToast(`Guardado como MP4 en Fondos/YouTube`);
      await loadUnifiedMediaCatalog();
    }
  } catch (err) {
    showToast(err.message || "No se pudo guardar MP4", true);
  } finally {
    ytBgState.savingIds.delete(item.video_id);
    renderYtBgLists();
  }
}

async function deleteYtBgItem(videoId) {
  if (!videoId) return;
  try {
    await api(`/api/youtube/bg-links/${encodeURIComponent(videoId)}`, { method: "DELETE" });
    ytBgState.items = (ytBgState.items || []).filter(i => i.video_id !== videoId);
    renderYtBgLists();
    showToast("Enlace quitado de Loops de YouTube");
  } catch (err) {
    showToast(err.message || "Error al quitar enlace", true);
  }
}

function isExplicitYoutubeBgUrl(rawText) {
  const s = String(rawText || "").trim();
  if (!s) return false;
  if (/^https?:\/\//i.test(s) || /(?:youtube\.com|youtu\.be)\//i.test(s)) {
    return Boolean(parseYoutubeId(s));
  }
  return false;
}

function renderYtBgSearchResults(scope, query, items = []) {
  const boxId = scope === "fondos" ? "fondosYtSearchBox" : "mediosYtSearchBox";
  const gridId = scope === "fondos" ? "fondosYtSearchGrid" : "mediosYtSearchGrid";
  const statusId = scope === "fondos" ? "fondosYtSearchStatus" : "mediosYtSearchStatus";
  const box = document.getElementById(boxId);
  const grid = document.getElementById(gridId);
  const status = document.getElementById(statusId);
  if (!box || !grid) return;
  box.hidden = false;
  if (status) {
    status.textContent = `Resultados YouTube para "${query}" (${items.length})`;
  }
  grid.innerHTML = "";
  if (!items.length) {
    grid.innerHTML = `<div style="grid-column:1/-1;font-size:12px;color:var(--text-muted);padding:8px;">Sin resultados en YouTube para "${escapeHtmlLite(query)}". Prueba con otras palabras en español o inglés (ej. <em>worship background loop</em>).</div>`;
    return;
  }
  items.forEach(it => {
    const card = document.createElement("div");
    card.className = "yt-bg-res-card";
    card.innerHTML = `
      <div class="yt-bg-res-thumb">
        <img src="${it.thumb}" alt="" loading="lazy" />
        ${it.duration ? `<span class="yt-bg-res-dur">${escapeHtmlLite(it.duration)}</span>` : ""}
      </div>
      <div class="yt-bg-res-meta">
        <div class="yt-bg-res-title" title="${escapeHtmlLite(it.title)}">${escapeHtmlLite(it.title)}</div>
        <div class="yt-bg-res-chan">${escapeHtmlLite(it.channel || "YouTube")}</div>
        <div class="yt-bg-res-actions">
          <button type="button" class="btn btn-brand btn-sm" data-action="loop" title="Proyectar en bucle infinito sin anuncios (silenciado por defecto)">♾ Loop</button>
          <button type="button" class="btn btn-sm" data-action="mp4" title="Descargar archivo .mp4 local en Fondos/YouTube">⬇ MP4</button>
        </div>
      </div>`;
    const loopBtn = card.querySelector('[data-action="loop"]');
    const mp4Btn = card.querySelector('[data-action="mp4"]');
    loopBtn.addEventListener("click", () => addAndProjectYtBg(it.url, loopBtn));
    mp4Btn.addEventListener("click", async () => {
      mp4Btn.disabled = true;
      await saveYtBgToMp4({ video_id: it.id, url: it.url, title: it.title });
      mp4Btn.disabled = false;
    });
    grid.appendChild(card);
  });
}

async function searchYoutubeBgLoops(query, scope = "medios", triggerBtn = null) {
  const q = String(query || "").trim();
  if (!q) {
    showToast("Escribe un tema o pega un enlace de YouTube", true);
    return;
  }
  const boxId = scope === "fondos" ? "fondosYtSearchBox" : "mediosYtSearchBox";
  const gridId = scope === "fondos" ? "fondosYtSearchGrid" : "mediosYtSearchGrid";
  const statusId = scope === "fondos" ? "fondosYtSearchStatus" : "mediosYtSearchStatus";
  const closeBtnId = scope === "fondos" ? "btnCloseFondosYtSearch" : "btnCloseMediosYtSearch";
  const box = document.getElementById(boxId);
  const grid = document.getElementById(gridId);
  const status = document.getElementById(statusId);
  const closeBtn = document.getElementById(closeBtnId);
  if (box) box.hidden = false;
  if (closeBtn) closeBtn.hidden = false;
  if (status) status.textContent = `Buscando "${q}" en YouTube…`;
  if (grid) grid.innerHTML = `<div style="grid-column:1/-1;font-size:12px;color:var(--text-muted);padding:8px;">Buscando loops en YouTube…</div>`;

  const origTxt = triggerBtn ? triggerBtn.textContent : "";
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = "Buscando…";
  }
  try {
    const res = await api(`/api/youtube/search?q=${encodeURIComponent(q)}`);
    const items = (res.results || []).slice(0, 12);
    renderYtBgSearchResults(scope, q, items);
  } catch (err) {
    if (grid) {
      grid.innerHTML = `<div style="grid-column:1/-1;font-size:12px;color:#dc2626;padding:8px;">No se pudo buscar en YouTube (${escapeHtmlLite(err.message)}).</div>`;
    }
  } finally {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = origTxt;
    }
  }
}

function handleYtBgInputSubmit(rawInput, scope = "medios", triggerBtn = null) {
  const raw = String(rawInput || "").trim();
  if (!raw) {
    showToast("Escribe qué fondo buscas o pega un enlace de YouTube", true);
    return;
  }
  if (isExplicitYoutubeBgUrl(raw)) {
    addAndProjectYtBg(raw, triggerBtn);
  } else {
    searchYoutubeBgLoops(raw, scope, triggerBtn);
  }
}

[
  ["btnMediosYtBgAdd", "mediosYtBgInput", "medios"],
  ["btnFondosYtBgAdd", "fondosYtBgInput", "fondos"],
].forEach(([btnId, inpId, scope]) => {
  const btn = document.getElementById(btnId);
  const inp = document.getElementById(inpId);
  if (btn && inp) {
    btn.addEventListener("click", () => handleYtBgInputSubmit(inp.value, scope, btn));
    inp.addEventListener("keydown", e => {
      if (e.key === "Enter") {
        e.preventDefault();
        handleYtBgInputSubmit(inp.value, scope, btn);
      }
    });
  }
});

document.getElementById("btnCloseMediosYtSearch")?.addEventListener("click", () => {
  const box = document.getElementById("mediosYtSearchBox");
  const btn = document.getElementById("btnCloseMediosYtSearch");
  if (box) box.hidden = true;
  if (btn) btn.hidden = true;
});
document.getElementById("btnCloseFondosYtSearch")?.addEventListener("click", () => {
  const box = document.getElementById("fondosYtSearchBox");
  const btn = document.getElementById("btnCloseFondosYtSearch");
  if (box) box.hidden = true;
  if (btn) btn.hidden = true;
});

const freeMp4BanksDialog = document.getElementById("freeMp4BanksDialog");
document.getElementById("btnFreeMp4Banks")?.addEventListener("click", () => freeMp4BanksDialog?.showModal());
document.getElementById("btnCloseFreeMp4Banks")?.addEventListener("click", () => freeMp4BanksDialog?.close());

function renderMediosGrid(resetLimit) {
  if (resetLimit) mediosState.limit = 24;
  const catEl = document.getElementById("mediosCatFilter");
  const typeEl = document.getElementById("mediosTypeFilter");
  const searchEl = document.getElementById("mediosSearch");
  const emptyEl = document.getElementById("mediosEmptyState");
  const cat = catEl ? catEl.value || "__all__" : "__all__";
  const tFilter = typeEl ? typeEl.value || "all" : "all";
  const q = searchEl ? searchEl.value.trim().toLowerCase() : "";

  const matched = filterMediaItems(cat, tFilter, q);
  const slice = matched.slice(0, mediosState.limit);
  const grid = document.getElementById("mediosGrid");
  if (!grid) return;
  grid.innerHTML = "";

  const showPanelOnboarding = Boolean(mediosState.stats && mediosState.stats.needs_onboarding) && (tFilter === "all" || tFilter === "video") && cat === "__all__" && !q;
  if (showPanelOnboarding || !matched.length) {
    renderMediaOnboardingCard(emptyEl, "panel");
  } else if (emptyEl) {
    emptyEl.hidden = true;
    emptyEl.innerHTML = "";
  }

  slice.forEach(item => {
    grid.appendChild(buildMediaThumbCard(item, { showTitle: true, gridSelector: "#mediosGrid" }));
  });

  const countEl = document.getElementById("mediosCount");
  if (countEl) countEl.textContent = `${slice.length} / ${matched.length}`;
  const moreWrap = document.getElementById("mediosMoreWrap");
  if (moreWrap) {
    if (matched.length > mediosState.limit) {
      moreWrap.style.display = "block";
      const moreBtn = document.getElementById("mediosMoreBtn");
      if (moreBtn) moreBtn.textContent = `Cargar más (${matched.length - mediosState.limit} restantes)`;
    } else {
      moreWrap.style.display = "none";
    }
  }
}

async function triggerPickExternalFolder() {
  try {
    const res = await api("/api/media/pick-folder", {
      method: "POST",
      body: JSON.stringify({ auto_add: true }),
    });
    if (res.supported === false) {
      openLinkFolderModal();
      return;
    }
    if (res.cancelled) return;
    if (res.path) {
      await loadUnifiedMediaCatalog();
      showToast(`Carpeta vinculada: ${res.path}`);
    }
  } catch (err) {
    openLinkFolderModal();
  }
}

function openLinkFolderModal() {
  const dlg = document.getElementById("mediaLinkFolderDialog");
  const inp = document.getElementById("mediaExtPathInput");
  if (!dlg || !inp) return;
  inp.value = "";
  dlg.returnValue = "";
  dlg.showModal();
}

async function createRecommendedMediaFolders() {
  try {
    const res = await api("/api/media/folder", {
      method: "POST",
      body: JSON.stringify({ preset: "recommended" }),
    });
    await loadUnifiedMediaCatalog();
    const createdCnt = (res.created || []).length;
    showToast(createdCnt ? `Se crearon ${createdCnt} carpetas recomendadas` : "Las carpetas recomendadas ya existen");
  } catch (err) {
    showToast(err.message || "No se pudieron crear las carpetas", true);
  }
}

function openMoveOrCreateFolderDialog(mode, item = null) {
  const dlg = document.getElementById("mediaMoveDialog");
  const titleEl = document.getElementById("mediaMoveTitle");
  const lblEl = document.getElementById("mediaMoveTargetLabel");
  const sel = document.getElementById("mediaMoveDestSelect");
  const newInp = document.getElementById("mediaNewFolderInput");
  if (!dlg || !sel || !newInp) return;

  mediosState.moveContext = { mode, item };
  newInp.value = "";
  sel.innerHTML = "";

  if (mode === "create-folder") {
    titleEl.textContent = "Nueva carpeta de medios";
    lblEl.textContent = "Escribe el nombre de la nueva carpeta para organizar tus videos o imágenes:";
    sel.parentElement.hidden = true;
  } else {
    titleEl.textContent = "Mover archivo a carpeta";
    lblEl.textContent = `Archivo: "${item ? item.name : ""}"`;
    sel.parentElement.hidden = false;
    const targetSourceId = item ? item.source_id : "";
    const folders = (mediosState.folders || []).filter(f => !targetSourceId || f.source_id === targetSourceId || f.source_kind !== "fondos");
    const seen = new Set();
    const addOpt = (sid, folder, label) => {
      const k = `${sid}::${folder}`;
      if (seen.has(k)) return;
      seen.add(k);
      const o = document.createElement("option");
      o.value = JSON.stringify({ source_id: sid, folder });
      o.textContent = label;
      sel.appendChild(o);
    };
    addOpt(targetSourceId || "", "", "General (Raíz)");
    folders.forEach(f => addOpt(f.source_id, f.folder || "", f.category || f.folder || "General"));
    (mediosState.recommended_folders || []).forEach(rf => addOpt(targetSourceId || "", rf, `${rf} (sugerida)`));
  }

  dlg.returnValue = "";
  dlg.showModal();
}

function openMediaUploadOptDialog(item, opts = {}) {
  const dlg = document.getElementById("mediaUploadOptDialog");
  const dl = document.getElementById("upOptMetaList");
  const noticeEl = document.getElementById("upOptNoticeText");
  const keepCb = document.getElementById("upOptKeepOriginal");
  const btnSkip = document.getElementById("btnUpOptSkip");
  const btnConv = document.getElementById("btnUpOptConvert");
  if (!dlg || !dl) return;

  mediosState.pendingOptItem = item;
  const resText = item.width && item.height ? `${item.width} × ${item.height}` : "No detectada";
  const durText = formatDurationClock(item.duration_ms) || (item.type === "img" ? "Imagen fija" : "Desconocida");
  const fmtText = `${(item.ext || "").replace(".", "").toUpperCase()} · ${(item.codec || "—").toUpperCase()}${item.pix_fmt ? " (" + item.pix_fmt + ")" : ""}`;

  dl.innerHTML = "";
  const addRow = (k, v) => {
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = v;
    dl.append(dt, dd);
  };
  addRow("Archivo:", item.name || "");
  addRow("Peso actual:", formatMediaBytes(item.size_bytes));
  addRow("Formato / Códec:", fmtText);
  addRow("Resolución:", resText);
  addRow("Duración:", durText);
  addRow("Estado:", item.compatible ? (item.needs_optimize ? "Compatible (optimizable)" : "Compatible MP4/Web") : "No compatible directo en visor");
  if (item.reason) addRow("Detalle:", item.reason);

  const targetFmt = item.type === "video" ? "MP4 (H.264 +faststart)" : "JPG estándar";
  if (noticeEl) {
    noticeEl.innerHTML = `Por optimización y compatibilidad con el visor, se procederá a convertir este archivo a <strong>${targetFmt}</strong> y <strong>se eliminará el original</strong> para liberar espacio, dejando únicamente el nuevo archivo optimizado.`;
  }
  if (keepCb) keepCb.checked = false;

  if (btnSkip) {
    if (!item.compatible) {
      btnSkip.hidden = true;
    } else {
      btnSkip.hidden = false;
      btnSkip.textContent = opts.fromGridCard ? "Cerrar" : "Usar así sin convertir";
    }
  }
  if (btnConv) {
    btnConv.textContent = "Convertir y optimizar";
  }

  dlg.returnValue = "";
  dlg.showModal();
}

function processNextQueuedUploadOpt() {
  if (mediosState.pendingOptItem || !mediosState.pendingUploadQueue.length) return;
  const nextItem = mediosState.pendingUploadQueue.shift();
  openMediaUploadOptDialog(nextItem);
}

function uploadSingleMediaStream(file, sourceId, folder) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const q = new URLSearchParams({
      source: sourceId || "",
      folder: folder || "General",
      filename: file.name || "archivo.mp4",
    });
    xhr.open("POST", `/api/media/upload?${q.toString()}`, true);
    const lanTok = getLanToken();
    if (lanTok) xhr.setRequestHeader("X-ProyekMedia-Token", lanTok);
    xhr.upload.onprogress = e => {
      if (e.lengthComputable) {
        const pct = Math.round((e.loaded / e.total) * 100);
        updateConvertBars({ status: "running", completed: 0, total: 1, current_name: `Subiendo ${file.name}`, current_pct: pct });
      }
    };
    xhr.onload = () => {
      updateConvertBars({ status: "idle" });
      let data = {};
      try { data = JSON.parse(xhr.responseText || "{}"); } catch (e) {}
      if (xhr.status >= 200 && xhr.status < 300 && data.ok) resolve(data);
      else reject(new Error(data.error || `Error subiendo (${xhr.status})`));
    };
    xhr.onerror = () => {
      updateConvertBars({ status: "idle" });
      reject(new Error("Error de red durante la subida"));
    };
    xhr.send(file);
  });
}

async function handleMediaFilesUpload(fileList, folderOverride = "") {
  const files = Array.from(fileList || []).filter(Boolean);
  if (!files.length) return;

  let destFolder = folderOverride;
  let sourceId = "";
  if (!destFolder && fondosState.currentDir && fondosState.currentDir !== "__all__") {
    const matchedFolder = (mediosState.folders || []).find(f => f.category === fondosState.currentDir);
    if (matchedFolder) {
      sourceId = matchedFolder.source_id || "";
      destFolder = matchedFolder.folder || "General";
    }
  }
  if (!destFolder) destFolder = "General";
  if (!sourceId) {
    const destSrc = (mediosState.sources || []).find(s => s.kind === "external") || (mediosState.sources || []).find(s => s.kind === "medios");
    sourceId = destSrc ? destSrc.id : "";
  }

  for (const file of files) {
    try {
      const res = await uploadSingleMediaStream(file, sourceId, destFolder);
      const item = res.item;
      if (item && (item.type === "video" || !item.compatible || item.needs_optimize)) {
        mediosState.pendingUploadQueue.push(item);
      } else {
        showToast(`Archivo "${file.name}" guardado`);
      }
    } catch (err) {
      showToast(err.message || `No se pudo subir "${file.name}"`, true);
    }
  }
  await loadUnifiedMediaCatalog();
  processNextQueuedUploadOpt();
}

// Listeners Fondos / Medios Unificados
document.getElementById("btnToggleFondoNames")?.addEventListener("click", () => {
  fondosState.showNames = !fondosState.showNames;
  renderFondosViewGrid(false);
});
document.getElementById("fondosMoreBtn")?.addEventListener("click", () => {
  fondosState.limit += 36;
  renderFondosViewGrid(false);
});
document.getElementById("btnReloadFondos")?.addEventListener("click", () => loadUnifiedMediaCatalog());
document.getElementById("btnPickExternalFolder")?.addEventListener("click", () => triggerPickExternalFolder());
document.getElementById("btnAddFolderManual")?.addEventListener("click", () => openLinkFolderModal());
document.getElementById("btnNewMediaFolder")?.addEventListener("click", () => openMoveOrCreateFolderDialog("create-folder"));
document.getElementById("btnSuggestFolders")?.addEventListener("click", () => createRecommendedMediaFolders());
document.getElementById("fondosTypeFilter")?.addEventListener("change", e => {
  fondosState.typeFilter = e.target.value || "all";
  renderFondosViewGrid();
});
document.getElementById("fondosSearchInput")?.addEventListener("input", e => {
  fondosState.search = e.target.value || "";
  renderFondosViewGrid();
});
function syncFitButtonLabel() {
  const btn = document.getElementById("btnToggleFit");
  if (btn) btn.textContent = "Ajuste: " + (liveState.ajuste === "fill" ? "Llenar pantalla" : "Sin recortar");
}
document.getElementById("btnToggleFit")?.addEventListener("click", () => {
  liveState.ajuste = liveState.ajuste === "fill" ? "contain" : "fill";
  syncFitButtonLabel();
  broadcastState();
  saveSettings({ ajuste: liveState.ajuste });
});

const internetBgDialog = document.getElementById("internetBgDialog");
function setInetGridMessage(msg, isError = false) {
  const grid = document.getElementById("inetBgResultsGrid");
  if (!grid) return;
  const p = document.createElement("p");
  p.style.cssText = `grid-column:1/-1;color:${isError ? "var(--danger)" : "var(--text-muted)"};font-size:12.5px;margin:24px auto;text-align:center;`;
  p.textContent = msg;
  grid.replaceChildren(p);
}

async function searchInternetBg(rawQuery) {
  const q = String(rawQuery || "").trim() || "atardecer cielo nubes";
  const grid = document.getElementById("inetBgResultsGrid");
  if (!grid) return;
  setInetGridMessage("Buscando imágenes libres...");
  try {
    const data = await api(`/api/fondos/search-internet?q=${encodeURIComponent(q)}`);
    const items = Array.isArray(data) ? data : (data.results || []);
    grid.innerHTML = "";
    if (!items.length) {
      setInetGridMessage(`Sin resultados para "${q}". Prueba otra palabra o pega una URL directa abajo.`);
      return;
    }
    items.forEach(item => {
      const card = document.createElement("div");
      card.className = "inet-card";

      const img = document.createElement("img");
      img.src = item.thumb || item.url;
      img.alt = item.title || "Imagen";
      img.loading = "lazy";
      img.style.cursor = "pointer";
      img.addEventListener("click", () => {
        selectBackground(item.url, "i");
        internetBgDialog.close();
        showToast("Imagen aplicada al Visor");
      });

      const foot = document.createElement("div");
      foot.className = "inet-card-foot";

      const titleSpan = document.createElement("span");
      titleSpan.className = "inet-card-title";
      titleSpan.title = item.title || "";
      titleSpan.textContent = item.title || "Imagen libre";

      const useBtn = document.createElement("button");
      useBtn.type = "button";
      useBtn.className = "btn btn-brand btn-sm";
      useBtn.textContent = "Usar";
      useBtn.addEventListener("click", () => {
        selectBackground(item.url, "i");
        internetBgDialog.close();
        showToast("Imagen aplicada al Visor");
      });

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn btn-sm";
      saveBtn.textContent = "Guardar";
      saveBtn.title = "Descargar a tu carpeta local de Fondos";
      saveBtn.addEventListener("click", async () => {
        saveBtn.disabled = true;
        saveBtn.textContent = "...";
        try {
          const saved = await api("/api/fondos/save-url", {
            method: "POST",
            body: JSON.stringify({ url: item.url, title: item.title || "fondo" })
          });
          fondosState.currentDir = `Fondos / ${saved.folder || saved.dir || "Internet"}`;
          await loadUnifiedMediaCatalog();
          selectBackground(saved.localUrl, "i");
          internetBgDialog.close();
          showToast(`Imagen guardada en ${saved.folder || "Internet"}`);
        } catch (err) {
          saveBtn.disabled = false;
          saveBtn.textContent = "Guardar";
          showToast(err.message || "No se pudo guardar la imagen", true);
        }
      });

      foot.append(titleSpan, useBtn, saveBtn);
      card.append(img, foot);
      grid.appendChild(card);
    });
  } catch (err) {
    setInetGridMessage("No se pudo conectar con Wikimedia Commons. Verifica internet o pega una URL directa abajo.", true);
  }
}

document.getElementById("btnInternetBg").addEventListener("click", () => {
  internetBgDialog.showModal();
  const grid = document.getElementById("inetBgResultsGrid");
  if (grid && !grid.querySelector(".inet-card")) {
    const inp = document.getElementById("inetBgSearchInput");
    searchInternetBg(inp && inp.value.trim() ? inp.value : "atardecer cielo nubes");
  }
});
document.getElementById("closeInternetBgBtn").addEventListener("click", () => internetBgDialog.close());
document.getElementById("btnInetBgSearch").addEventListener("click", () => {
  searchInternetBg(document.getElementById("inetBgSearchInput").value);
});
document.getElementById("inetBgSearchInput").addEventListener("keydown", e => {
  if (e.key === "Enter") {
    e.preventDefault();
    searchInternetBg(e.target.value);
  }
});
document.querySelectorAll(".inet-chip").forEach(chip => {
  chip.addEventListener("click", () => {
    const q = chip.dataset.inetQ || chip.textContent;
    const inp = document.getElementById("inetBgSearchInput");
    if (inp) inp.value = q;
    searchInternetBg(q);
  });
});
document.getElementById("btnInetBgClearUrl").addEventListener("click", () => {
  const inp = document.getElementById("inetBgDirectUrl");
  if (inp) {
    inp.value = "";
    inp.focus();
  }
});
document.getElementById("btnInetBgApplyDirect").addEventListener("click", () => {
  const raw = document.getElementById("inetBgDirectUrl").value.trim();
  if (!raw) return showToast("Pega la URL directa de una imagen (.jpg, .png, .webp)", true);
  const url = /^https?:\/\//i.test(raw) ? raw : "https://" + raw;
  selectBackground(url, "i");
  internetBgDialog.close();
  showToast("Imagen de internet aplicada al Visor");
});

document.getElementById("btnUploadFondoTrigger")?.addEventListener("click", () => document.getElementById("fondoFileInput")?.click());
document.getElementById("fondoFileInput")?.addEventListener("change", async e => {
  if (e.target.files && e.target.files.length) {
    await handleMediaFilesUpload(e.target.files);
  }
  e.target.value = "";
});

// Controles ventana flotante #mediosPanel
document.getElementById("mediosCatFilter")?.addEventListener("change", () => renderMediosGrid(true));
document.getElementById("mediosTypeFilter")?.addEventListener("change", () => renderMediosGrid(true));
(function initMediosLocalSearchClear() {
  const inp = document.getElementById("mediosSearch");
  const clr = document.getElementById("btnClearMediosSearch");
  if (!inp) return;
  const syncClr = () => {
    if (clr) clr.hidden = !Boolean((inp.value || "").length);
  };
  inp.addEventListener("input", () => {
    syncClr();
    renderMediosGrid(true);
  });
  clr?.addEventListener("click", () => {
    inp.value = "";
    syncClr();
    renderMediosGrid(true);
    inp.focus();
  });
  syncClr();
})();
document.getElementById("mediosMoreBtn")?.addEventListener("click", () => { mediosState.limit += 24; renderMediosGrid(false); });
document.getElementById("btnMediosOpenManager")?.addEventListener("click", () => {
  if (mediosPanel && mediosPanel.matches(":popover-open")) mediosPanel.hidePopover();
  openScreen("fondos");
});
document.getElementById("mediosReloadBtn")?.addEventListener("click", async () => {
  await loadUnifiedMediaCatalog();
  showToast("Biblioteca multimedia escaneada");
});

// Listeners modales de Optimización, Mover/Crear Carpeta y Vincular Carpeta
(function initMediaDialogs() {
  const optDlg = document.getElementById("mediaUploadOptDialog");
  if (optDlg) {
    optDlg.addEventListener("close", () => {
      optDlg.returnValue = "";
      mediosState.pendingOptItem = null;
      processNextQueuedUploadOpt();
    });
    document.getElementById("closeMediaUploadOptBtn")?.addEventListener("click", () => optDlg.close());
    document.getElementById("btnUpOptSkip")?.addEventListener("click", () => {
      const it = mediosState.pendingOptItem;
      optDlg.close();
      if (it && it.compatible && it.url) {
        selectBackground(it.url, it.type === "video" ? "v" : "i");
        syncActiveBackgroundCards(it.url);
        showToast(`"${it.name}" aplicado sin convertir`);
      }
    });
    document.getElementById("btnUpOptConvert")?.addEventListener("click", () => {
      const it = mediosState.pendingOptItem;
      const keep = Boolean(document.getElementById("upOptKeepOriginal")?.checked);
      optDlg.close();
      if (it) {
        startMediaConvertJob([{ source_id: it.source_id, rel_path: it.rel_path }], keep);
      }
    });
  }

  const moveDlg = document.getElementById("mediaMoveDialog");
  if (moveDlg) {
    moveDlg.addEventListener("close", () => {
      moveDlg.returnValue = "";
      mediosState.moveContext = null;
    });
    document.getElementById("closeMediaMoveBtn")?.addEventListener("click", () => moveDlg.close());
    document.getElementById("btnCancelMediaMove")?.addEventListener("click", () => moveDlg.close());
    document.getElementById("btnConfirmMediaMove")?.addEventListener("click", async () => {
      const ctx = mediosState.moveContext;
      if (!ctx) return moveDlg.close();
      const customFolder = (document.getElementById("mediaNewFolderInput")?.value || "").trim();
      try {
        if (ctx.mode === "create-folder") {
          if (!customFolder) return showToast("Escribe un nombre para la carpeta", true);
          await api("/api/media/folder", {
            method: "POST",
            body: JSON.stringify({ folder: customFolder }),
          });
          moveDlg.close();
          await loadUnifiedMediaCatalog();
          showToast(`Carpeta "${customFolder}" creada`);
        } else if (ctx.item) {
          let destSrcId = ctx.item.source_id;
          let destFolder = customFolder;
          if (!destFolder) {
            const rawSel = document.getElementById("mediaMoveDestSelect")?.value || "{}";
            const parsed = JSON.parse(rawSel);
            destSrcId = parsed.source_id || ctx.item.source_id;
            destFolder = parsed.folder || "";
          }
          await api("/api/media/move", {
            method: "POST",
            body: JSON.stringify({
              items: [{ source_id: ctx.item.source_id, rel_path: ctx.item.rel_path }],
              dest_source_id: destSrcId,
              dest_folder: destFolder,
            }),
          });
          moveDlg.close();
          await loadUnifiedMediaCatalog();
          showToast(`Movido a "${destFolder || "General"}"`);
        }
      } catch (err) {
        showToast(err.message || "Error al organizar carpeta", true);
      }
    });
  }

  const linkDlg = document.getElementById("mediaLinkFolderDialog");
  if (linkDlg) {
    linkDlg.addEventListener("close", () => { linkDlg.returnValue = ""; });
    document.getElementById("closeMediaLinkFolderBtn")?.addEventListener("click", () => linkDlg.close());
    document.getElementById("btnCancelLinkFolder")?.addEventListener("click", () => linkDlg.close());
    document.getElementById("btnNativePickInModal")?.addEventListener("click", async () => {
      const res = await api("/api/media/pick-folder", { method: "POST", body: JSON.stringify({ auto_add: false }) });
      if (res.path) {
        const inp = document.getElementById("mediaExtPathInput");
        if (inp) inp.value = res.path;
      }
    });
    document.getElementById("btnConfirmLinkFolder")?.addEventListener("click", async () => {
      const inp = document.getElementById("mediaExtPathInput");
      const p = (inp ? inp.value : "").trim();
      if (!p) return showToast("Escribe o selecciona la ruta de la carpeta", true);
      try {
        await api("/api/media/source", { method: "POST", body: JSON.stringify({ path: p }) });
        linkDlg.close();
        await loadUnifiedMediaCatalog();
        showToast(`Carpeta vinculada: ${p}`);
      } catch (err) {
        showToast(err.message || "No se pudo vincular la carpeta", true);
      }
    });
  }
})();

// Anclaje y arrastre de Fondos de video (fijado arriba en topnav o flotante movible)
const mediosPanel = document.getElementById("mediosPanel");
const dragHandle = document.getElementById("mediosDragHandle");
const btnTopMedios = document.getElementById("btnTopMedios");
const btnMediosPin = document.getElementById("btnMediosPin");
const mediosShortcutKbd = document.getElementById("mediosShortcutKbd");
if (mediosShortcutKbd) {
  const isMacPlatform = /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent || navigator.platform || "");
  mediosShortcutKbd.textContent = isMacPlatform ? "⌥⇧F" : "Alt+Shift+F";
}
let ox = 0, oy = 0, downX = 0, downY = 0, didDragMove = false;
let mediosPinned = true;
try {
  const savedPin = localStorage.getItem("proyekmedia_medios_pinned");
  if (savedPin === "false") mediosPinned = false;
} catch (e) {}

function alignMediosBeneathTopControls() {
  if (!mediosPanel) return;
  const navControls = document.querySelector(".topnav-right");
  if (!navControls) return;
  const r = navControls.getBoundingClientRect();
  if (r.width > 200) {
    const targetLeft = Math.max(64, Math.round(r.left));
    const targetWidth = Math.max(780, Math.min(window.innerWidth - targetLeft - 16, Math.max(Math.round(r.width), 780)));
    mediosPanel.style.left = `${targetLeft}px`;
    mediosPanel.style.width = `${targetWidth}px`;
    mediosPanel.style.right = "auto";
    mediosPanel.style.top = "58px";
  }
}

function syncMediosChrome() {
  const isOpen = mediosPanel && mediosPanel.matches(":popover-open");
  const isMin = mediosPanel && mediosPanel.classList.contains("is-minimized");
  const isExpanded = Boolean(isOpen && !isMin);
  if (mediosPanel) {
    mediosPanel.classList.toggle("is-pinned", mediosPinned);
    if (mediosPinned) alignMediosBeneathTopControls();
  }
  if (btnTopMedios) {
    const lbl = btnTopMedios.querySelector("span");
    if (lbl) lbl.textContent = "Fondos";
    else btnTopMedios.textContent = "Fondos";
    btnTopMedios.classList.toggle("is-open", isExpanded);
    btnTopMedios.setAttribute("aria-expanded", String(isExpanded));
  }
  if (btnMediosPin) {
    btnMediosPin.classList.toggle("active", mediosPinned);
    btnMediosPin.setAttribute("aria-pressed", String(mediosPinned));
  }
}

function setMediosPinned(pin) {
  mediosPinned = Boolean(pin);
  try { localStorage.setItem("proyekmedia_medios_pinned", String(mediosPinned)); } catch (e) {}
  if (mediosPinned && mediosPanel) {
    alignMediosBeneathTopControls();
  }
  syncMediosChrome();
}

function restoreMediosPosition() {
  if (mediosPinned) {
    setMediosPinned(true);
    return;
  }
  try {
    const raw = localStorage.getItem("proyekmedia_medios_pos");
    if (!raw) {
      alignMediosBeneathTopControls();
      syncMediosChrome();
      return;
    }
    const pos = JSON.parse(raw);
    if (typeof pos.left === "number" && typeof pos.top === "number") {
      const maxL = Math.max(0, window.innerWidth - 340);
      const maxT = Math.max(0, window.innerHeight - 120);
      mediosPanel.style.left = Math.max(0, Math.min(pos.left, maxL)) + "px";
      mediosPanel.style.top = Math.max(0, Math.min(pos.top, maxT)) + "px";
      mediosPanel.style.right = "auto";
    }
  } catch (e) {}
  syncMediosChrome();
}
window.addEventListener("resize", () => {
  if (mediosPinned) alignMediosBeneathTopControls();
});

dragHandle.addEventListener("pointerdown", e => {
  if (e.button !== 0) return;
  const r = mediosPanel.getBoundingClientRect();
  ox = e.clientX - r.left;
  oy = e.clientY - r.top;
  downX = e.clientX;
  downY = e.clientY;
  didDragMove = false;
  dragHandle.setPointerCapture(e.pointerId);
});
dragHandle.addEventListener("pointermove", e => {
  if (!dragHandle.hasPointerCapture(e.pointerId)) return;
  if (!didDragMove && Math.hypot(e.clientX - downX, e.clientY - downY) >= 4) {
    didDragMove = true;
    if (mediosPinned) setMediosPinned(false);
  }
  if (!didDragMove) return;
  dragHandle.classList.add("dragging");
  const maxL = Math.max(0, window.innerWidth - Math.min(mediosPanel.offsetWidth || 340, window.innerWidth));
  const maxT = Math.max(0, window.innerHeight - 44);
  mediosPanel.style.left = Math.max(0, Math.min(e.clientX - ox, maxL)) + "px";
  mediosPanel.style.top = Math.max(0, Math.min(e.clientY - oy, maxT)) + "px";
  mediosPanel.style.right = "auto";
});
dragHandle.addEventListener("lostpointercapture", () => {
  dragHandle.classList.remove("dragging");
  if (didDragMove) {
    const r = mediosPanel.getBoundingClientRect();
    try { localStorage.setItem("proyekmedia_medios_pos", JSON.stringify({ left: r.left, top: r.top })); } catch (e) {}
  }
});

let mediosSavedHeight = "";
document.getElementById("btnMediosMin").addEventListener("click", () => {
  const minBtn = document.getElementById("btnMediosMin");
  const willMinimize = !mediosPanel.classList.contains("is-minimized");
  if (willMinimize) {
    mediosSavedHeight = mediosPanel.style.height || "";
    mediosPanel.classList.add("is-minimized");
    mediosPanel.style.height = "auto";
    minBtn.textContent = "▢";
    minBtn.title = "Restaurar";
  } else {
    mediosPanel.classList.remove("is-minimized");
    mediosPanel.style.height = mediosSavedHeight;
    minBtn.textContent = "_";
    minBtn.title = "Minimizar / Expandir";
  }
  syncMediosChrome();
});

if (btnTopMedios) {
  btnTopMedios.addEventListener("click", () => {
    const isOpen = mediosPanel.matches(":popover-open");
    const isMin = mediosPanel.classList.contains("is-minimized");
    if (!isOpen) {
      mediosPanel.classList.remove("is-minimized");
      mediosPanel.style.height = mediosSavedHeight;
      document.getElementById("btnMediosMin").textContent = "_";
      mediosPanel.showPopover();
    } else if (isMin) {
      mediosPanel.classList.remove("is-minimized");
      mediosPanel.style.height = mediosSavedHeight;
      document.getElementById("btnMediosMin").textContent = "_";
    } else {
      mediosPanel.hidePopover();
    }
    syncMediosChrome();
  });
}
document.getElementById("topMediosNowBadge")?.addEventListener("click", () => {
  if (btnTopMedios) btnTopMedios.click();
});
if (btnMediosPin) btnMediosPin.addEventListener("click", () => setMediosPinned(!mediosPinned));
const btnMediosClose = document.getElementById("btnMediosClose");
if (btnMediosClose) {
  btnMediosClose.addEventListener("click", () => {
    setTimeout(() => {
      if (btnTopMedios) btnTopMedios.focus();
    }, 0);
  });
}
if (mediosPanel) mediosPanel.addEventListener("toggle", syncMediosChrome);

const btnGlobalMute = document.getElementById("btnGlobalMute");
function syncMuteChrome() {
  const isMuted = Boolean(liveState.appMuted);
  if (btnGlobalMute) {
    btnGlobalMute.setAttribute("aria-pressed", String(isMuted));
    btnGlobalMute.classList.toggle("is-muted", isMuted);
    const lbl = document.getElementById("btnGlobalMuteLabel") || btnGlobalMute;
    lbl.textContent = isMuted ? "Todo silenciado" : "Silenciar todo";
    btnGlobalMute.title = isMuted
      ? "Audio de toda la app silenciado (clic para reactivar sonido)"
      : "Silenciar cualquier video de fondo o YouTube en la app";
  }
  const vpMuteBtn = document.getElementById("vpMuteBtn");
  if (vpMuteBtn) {
    vpMuteBtn.textContent = "Silenciar: " + ((isMuted || liveState.videoMuted) ? "Sí" : "No");
  }
  const ytPrevIframe = document.querySelector("#ytPreviewArea iframe");
  if (ytPrevIframe && ytPrevIframe.contentWindow) {
    try {
      ytPrevIframe.contentWindow.postMessage(JSON.stringify({ event: "command", func: isMuted ? "mute" : "unMute", args: [] }), "*");
    } catch (e) {}
  }
  document.querySelectorAll("audio, video").forEach(el => {
    if (el.closest("#mediosGrid")) return;
    el.muted = isMuted || (el.dataset.forceMute === "1");
  });
  syncAllCardMuteButtons();
  if (typeof handleGlobalMuteTtsSync === "function") handleGlobalMuteTtsSync(isMuted);
}
if (btnGlobalMute) {
  btnGlobalMute.addEventListener("click", () => {
    liveState.appMuted = !liveState.appMuted;
    syncMuteChrome();
    broadcastState();
    showToast(liveState.appMuted ? "Audio de toda la app silenciado" : "Audio de la app habilitado");
  });
}

// ============================================================
// SOLO AUDIO DE YOUTUBE EN CONSOLA PRINCIPAL + FONDO AL AZAR
// ============================================================
const ytAudioState = {
  id: "",
  title: "",
  source: "youtube",
  loop: true,
  volume: 0.8,
  playing: false,
  history: [],
  searchHistory: [],
};
try {
  const savedHist = JSON.parse(localStorage.getItem("proyekmedia_yt_audio_history") || "[]");
  if (Array.isArray(savedHist)) ytAudioState.history = savedHist.slice(0, 8);
} catch (e) {}
try {
  const savedQueries = JSON.parse(localStorage.getItem("proyekmedia_yt_audio_searches") || "[]");
  if (Array.isArray(savedQueries)) ytAudioState.searchHistory = savedQueries.filter(s => typeof s === "string" && s.trim()).slice(0, 8);
} catch (e) {}

const localAudioState = {
  tab: (() => {
    try { return localStorage.getItem("proyekmedia_audio_active_tab_v2") || "youtube"; } catch (e) { return "youtube"; }
  })(),
  items: [],
  sources: [],
  loaded: false,
  loading: false,
};

const ytMusicOnlyPlayer = document.getElementById("ytMusicOnlyPlayer");
const ytAudioPopover = document.getElementById("ytAudioPopover");
const btnTopYtAudio = document.getElementById("btnTopYtAudio");

function formatClockSec(sec) {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function saveYtAudioHistoryStorage() {
  try { localStorage.setItem("proyekmedia_yt_audio_history", JSON.stringify(ytAudioState.history || [])); } catch (e) {}
}

function saveYtAudioSearchesStorage() {
  try { localStorage.setItem("proyekmedia_yt_audio_searches", JSON.stringify(ytAudioState.searchHistory || [])); } catch (e) {}
}

function renderYtAudioRecentSearches() {
  const bar = document.getElementById("ytAudioRecentSearchesBar");
  if (!bar) return;
  const queries = ytAudioState.searchHistory || [];
  if (!queries.length) {
    bar.innerHTML = "";
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  bar.innerHTML = `<span style="font-size:10.5px;font-weight:700;color:var(--text-muted);">Últimas búsquedas:</span>`;
  queries.forEach(qTxt => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "btn btn-xs";
    chip.textContent = qTxt;
    chip.title = `Buscar "${qTxt}" de nuevo`;
    chip.addEventListener("click", () => {
      const inp = document.getElementById("ytAudioSearchInput");
      if (inp) inp.value = qTxt;
      syncYtAudioSearchClearBtn();
      runYtAudioPopoverSearch();
    });
    bar.appendChild(chip);
  });
  const clrBtn = document.createElement("button");
  clrBtn.type = "button";
  clrBtn.id = "btnClearYtAudioSearches";
  clrBtn.className = "btn btn-xs btn-danger";
  clrBtn.textContent = "🗑 Limpiar búsquedas";
  clrBtn.title = "Borrar el historial de búsquedas recientes";
  clrBtn.addEventListener("click", () => {
    const snapshot = [...(ytAudioState.searchHistory || [])];
    ytAudioState.searchHistory = [];
    saveYtAudioSearchesStorage();
    renderYtAudioRecentSearches();
    showToast("Búsquedas recientes limpiadas", false, {
      actionLabel: "Deshacer",
      onAction: () => {
        ytAudioState.searchHistory = snapshot;
        saveYtAudioSearchesStorage();
        renderYtAudioRecentSearches();
      },
    });
  });
  bar.appendChild(clrBtn);
}

function renderYtAudioHistoryList() {
  const listEl = document.getElementById("ytAudioResultsList");
  if (!listEl) return;
  const searchVal = (document.getElementById("ytAudioSearchInput")?.value || "").trim();
  if (searchVal) return;
  const hist = ytAudioState.history || [];
  if (!hist.length) {
    listEl.innerHTML = `<p style="margin:4px 0;font-size:11.5px;color:var(--text-muted);text-align:center;">Sin pistas recientes. Pega un enlace, busca arriba o usa la pestaña «Audio Local».</p>`;
    return;
  }
  listEl.innerHTML = `
    <div class="audio-hist-head">
      <span>Pistas recientes</span>
      <button type="button" class="btn btn-xs btn-danger" id="btnClearYtAudioHistory" title="Vaciar historial de pistas recientes">🗑 Limpiar</button>
    </div>`;
  document.getElementById("btnClearYtAudioHistory")?.addEventListener("click", () => {
    const snapshot = [...(ytAudioState.history || [])];
    ytAudioState.history = [];
    saveYtAudioHistoryStorage();
    renderYtAudioHistoryList();
    showToast("Pistas recientes limpiadas", false, {
      actionLabel: "Deshacer",
      onAction: () => {
        ytAudioState.history = snapshot;
        saveYtAudioHistoryStorage();
        renderYtAudioHistoryList();
      },
    });
  });
  hist.forEach(item => {
    const row = document.createElement("div");
    row.className = "yt-audio-res-row";
    row.innerHTML = `
      <img src="https://i.ytimg.com/vi/${item.id}/hqdefault.jpg" alt="" loading="lazy" />
      <div style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;">${escapeHtmlLite(item.title || item.id)}</div>
      <button type="button" class="btn btn-brand btn-sm" data-play-yt-hist="1">▶ Audio</button>
      <button type="button" class="btn btn-xs" data-del-yt-hist="1" title="Quitar del historial">✕</button>`;
    row.querySelector('[data-play-yt-hist]')?.addEventListener("click", () => playYoutubeAudioOnly(item.id, item.title));
    row.querySelector('[data-del-yt-hist]')?.addEventListener("click", () => {
      ytAudioState.history = (ytAudioState.history || []).filter(i => i.id !== item.id);
      saveYtAudioHistoryStorage();
      renderYtAudioHistoryList();
    });
    listEl.appendChild(row);
  });
}

function syncYtAudioUi() {
  const remoteHost = isRemoteUsingHostAudio();
  const srcObj = remoteHost ? ((hostAudioSnapshot && hostAudioSnapshot.yt) || {}) : ytAudioState;
  const hasTrack = Boolean(srcObj.id);
  const isPlaying = remoteHost
    ? Boolean(hasTrack && srcObj.playing)
    : Boolean(hasTrack && ytMusicOnlyPlayer && !ytMusicOnlyPlayer.paused);
  if (!remoteHost) ytAudioState.playing = isPlaying;

  if (btnTopYtAudio) {
    btnTopYtAudio.classList.toggle("is-playing", hasTrack && isPlaying);
    btnTopYtAudio.classList.toggle("is-paused", hasTrack && !isPlaying);
    const open = Boolean(ytAudioPopover && ytAudioPopover.matches(":popover-open"));
    btnTopYtAudio.setAttribute("aria-expanded", String(open));
    const lbl = document.getElementById("btnTopYtAudioLabel") || btnTopYtAudio;
    if (!hasTrack) {
      lbl.textContent = "Música / Audio";
      btnTopYtAudio.title = remoteHost
        ? "Reproducir música local o de YouTube en la Computadora Principal"
        : "Reproducir música o audio local (MP3, WAV, M4A, FLAC, WMA, OGG...) o pistas de YouTube en este equipo";
    } else {
      const shortT = (srcObj.title || srcObj.id).slice(0, 18);
      lbl.textContent = `${isPlaying ? "▶" : "⏸"} ${shortT}`;
      btnTopYtAudio.title = `${remoteHost ? "Audio en Principal" : "Solo audio en consola"}: ${srcObj.title || srcObj.id}`;
    }
  }
  const nowTitle = document.getElementById("ytAudioNowTitle");
  if (nowTitle) {
    nowTitle.textContent = hasTrack
      ? `${remoteHost ? "🖥️ " : ""}${srcObj.title || srcObj.id}`
      : "Sin pista de audio activa";
  }
  const playBtn = document.getElementById("btnYtAudioPlayPause");
  const stopBtn = document.getElementById("btnYtAudioStop");
  const loopBtn = document.getElementById("btnYtAudioLoop");
  if (playBtn) {
    playBtn.disabled = !hasTrack;
    playBtn.textContent = isPlaying ? "⏸ Pausar" : "▶ Reproducir";
  }
  if (stopBtn) stopBtn.disabled = !hasTrack;
  if (loopBtn) {
    const loopOn = Boolean(srcObj.loop);
    loopBtn.setAttribute("aria-pressed", String(loopOn));
    loopBtn.textContent = loopOn ? "♾ Loop: Sí" : "♾ Loop: No";
  }
  if (remoteHost && hasTrack && srcObj.currentTime != null) {
    const tb = document.getElementById("ytAudioTimeBadge");
    if (tb) tb.textContent = formatClockSec(srcObj.currentTime);
  }
}

async function playYoutubeAudioOnly(rawOrId, titleHint = "", opts = null) {
  const forceLocal = Boolean(opts && opts.forceLocal);
  const vid = parseYoutubeId(rawOrId);
  if (!vid) {
    showToast("Pega un enlace o ID válido de YouTube", true);
    return;
  }
  if (!forceLocal && isRemoteUsingHostAudio()) {
    await sendHostAudioCommand({ action: "yt_play", id: vid, title: titleHint || "" });
    ytAudioState.history = [
      { id: vid, title: titleHint || vid },
      ...(ytAudioState.history || []).filter(i => i.id !== vid),
    ].slice(0, 8);
    try { localStorage.setItem("proyekmedia_yt_audio_history", JSON.stringify(ytAudioState.history)); } catch (e) {}
    renderYtAudioHistoryList();
    showToast(`🖥️ Audio enviado a Computadora Principal: ${titleHint || vid}`);
    return;
  }
  if (!ytMusicOnlyPlayer) return;
  try {
    const info = await api(`/api/youtube/resolve?v=${encodeURIComponent(vid)}`);
    if (!info || info.mode !== "direct") {
      showToast(
        info && info.is_live
          ? "Las transmisiones en vivo no admiten extracción solo-audio"
          : "No se pudo obtener pista de audio directa para este enlace",
        true
      );
      return;
    }
    const audioSrc = info.audio_proxy_url || info.video_proxy_url;
    if (!audioSrc) {
      showToast("No hay pista de audio disponible en este video", true);
      return;
    }
    ytAudioState.id = info.id;
    ytAudioState.title = titleHint || info.title || info.id;
    ytAudioState.source = "youtube";
    ytMusicOnlyPlayer.src = audioSrc;
    ytMusicOnlyPlayer.loop = Boolean(ytAudioState.loop);
    ytMusicOnlyPlayer.volume = ytAudioState.volume;
    ytMusicOnlyPlayer.muted = Boolean(liveState.appMuted);
    await ytMusicOnlyPlayer.play();

    ytAudioState.history = [
      { id: ytAudioState.id, title: ytAudioState.title },
      ...(ytAudioState.history || []).filter(i => i.id !== ytAudioState.id),
    ].slice(0, 8);
    try { localStorage.setItem("proyekmedia_yt_audio_history", JSON.stringify(ytAudioState.history)); } catch (e) {}

    syncYtAudioUi();
    renderYtAudioHistoryList();
    reportHostAudioToServer(true);
    if (liveState.appMuted) {
      promptUnmuteToast("«Silenciar todo» está activo: la pista no sonará hasta activar sonido.", () => {
        showToast(`🔊 Reproduciendo solo audio en consola: ${ytAudioState.title}`);
      });
    } else {
      showToast(`🎧 Reproduciendo solo audio en consola: ${ytAudioState.title}`);
    }
  } catch (err) {
    showToast(err.message || "Error al reproducir solo audio de YouTube", true);
  }
}

function stopYoutubeAudioOnly(opts = null) {
  const forceLocal = Boolean(opts && opts.forceLocal);
  if (!forceLocal && isRemoteUsingHostAudio()) {
    sendHostAudioCommand({ action: "yt_stop" });
    return;
  }
  if (ytMusicOnlyPlayer) {
    ytMusicOnlyPlayer.pause();
    ytMusicOnlyPlayer.removeAttribute("src");
    try { ytMusicOnlyPlayer.load(); } catch (e) {}
  }
  ytAudioState.id = "";
  ytAudioState.title = "";
  ytAudioState.playing = false;
  const tb = document.getElementById("ytAudioTimeBadge");
  if (tb) tb.textContent = "0:00";
  syncYtAudioUi();
  reportHostAudioToServer(true);
}

if (ytMusicOnlyPlayer) {
  ytMusicOnlyPlayer.addEventListener("play", () => { syncYtAudioUi(); if (ytAudioState.source === "local") renderLocalAudioList(); reportHostAudioToServer(true); });
  ytMusicOnlyPlayer.addEventListener("pause", () => { syncYtAudioUi(); if (ytAudioState.source === "local") renderLocalAudioList(); reportHostAudioToServer(true); });
  ytMusicOnlyPlayer.addEventListener("ended", () => { syncYtAudioUi(); if (ytAudioState.source === "local") renderLocalAudioList(); reportHostAudioToServer(true); });
  ytMusicOnlyPlayer.addEventListener("timeupdate", () => {
    const tb = document.getElementById("ytAudioTimeBadge");
    if (tb) tb.textContent = formatClockSec(ytMusicOnlyPlayer.currentTime);
    reportHostAudioToServer(false);
  });
}

function setAudioPopoverTab(tabName) {
  const tab = tabName === "local" ? "local" : "youtube";
  localAudioState.tab = tab;
  try { localStorage.setItem("proyekmedia_audio_active_tab_v2", tab); } catch (e) {}
  const btnLoc = document.getElementById("btnAudioTabLocal");
  const btnYt = document.getElementById("btnAudioTabYoutube");
  const panLoc = document.getElementById("audioTabPanelLocal");
  const panYt = document.getElementById("audioTabPanelYoutube");
  if (btnLoc) {
    btnLoc.classList.toggle("active", tab === "local");
    btnLoc.setAttribute("aria-selected", String(tab === "local"));
  }
  if (btnYt) {
    btnYt.classList.toggle("active", tab === "youtube");
    btnYt.setAttribute("aria-selected", String(tab === "youtube"));
  }
  if (panLoc) panLoc.hidden = tab !== "local";
  if (panYt) panYt.hidden = tab !== "youtube";
  if (tab === "local" && !localAudioState.loaded && !localAudioState.loading) {
    loadLocalAudioCatalog();
  }
}

function formatAudioBytes(bytes) {
  const b = Number(bytes || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

async function playLocalAudioTrack(item) {
  if (!ytMusicOnlyPlayer || !item) return;
  try {
    const prep = await api("/api/audio/local/prepare", {
      method: "POST",
      body: JSON.stringify({ source_id: item.source_id, rel_path: item.rel_path }),
    });
    const srcUrl = prep?.url || item.url;
    if (!srcUrl) throw new Error("No se obtuvo ruta de reproducción");
    ytAudioState.id = `local:${item.key || `${item.source_id}:${item.rel_path}`}`;
    ytAudioState.title = prep.title || item.title || item.name;
    ytAudioState.source = "local";
    ytMusicOnlyPlayer.src = srcUrl;
    ytMusicOnlyPlayer.loop = Boolean(ytAudioState.loop);
    ytMusicOnlyPlayer.volume = ytAudioState.volume;
    ytMusicOnlyPlayer.muted = Boolean(liveState.appMuted);
    await ytMusicOnlyPlayer.play();
    syncYtAudioUi();
    renderLocalAudioList();
    reportHostAudioToServer(true);
    if (liveState.appMuted) {
      promptUnmuteToast("«Silenciar todo» está activo: la pista no sonará hasta activar sonido.", () => {
        showToast(`🔊 Reproduciendo audio local: ${ytAudioState.title}`);
      });
    } else {
      showToast(`🎧 Reproduciendo audio local: ${ytAudioState.title}`);
    }
  } catch (err) {
    showToast(err.message || "No se pudo reproducir el archivo de audio local", true);
  }
}

function renderLocalAudioSources() {
  const row = document.getElementById("localAudioSourcesRow");
  if (!row) return;
  const srcs = localAudioState.sources || [];
  row.innerHTML = "";
  srcs.forEach(s => {
    const chip = document.createElement("span");
    chip.className = "audio-src-chip";
    chip.title = s.root || s.label;
    chip.innerHTML = `<span>📁 ${escapeHtmlLite(s.label)}</span>`;
    if (s.removable && s.root) {
      const del = document.createElement("button");
      del.type = "button";
      del.textContent = "✕";
      del.title = `Desvincular carpeta ${s.root}`;
      del.addEventListener("click", async () => {
        try {
          await api(`/api/audio/local/source?path=${encodeURIComponent(s.root)}`, { method: "DELETE" });
          await loadLocalAudioCatalog();
          showToast("Carpeta de audio desvinculada");
        } catch (err) {
          showToast(err.message || "Error al desvincular carpeta", true);
        }
      });
      chip.appendChild(del);
    }
    row.appendChild(chip);
  });
}

function renderLocalAudioList() {
  const listEl = document.getElementById("localAudioList");
  const clrBtn = document.getElementById("btnClearLocalAudioSearch");
  const qRaw = (document.getElementById("localAudioSearchInput")?.value || "").trim();
  if (clrBtn) clrBtn.hidden = !Boolean(qRaw.length);
  if (!listEl) return;

  const qLow = qRaw.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const allItems = localAudioState.items || [];
  const filtered = qLow
    ? allItems.filter(it => {
        const hay = `${it.name || ""} ${it.folder || ""} ${it.source_label || ""} ${it.ext || ""}`
          .toLowerCase()
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "");
        return hay.includes(qLow);
      })
    : allItems;

  if (!filtered.length) {
    listEl.innerHTML = qRaw
      ? `<p style="margin:6px 0;font-size:11.5px;color:var(--text-muted);text-align:center;">Sin audios locales que coincidan con «${escapeHtmlLite(qRaw)}».</p>`
      : `<p style="margin:6px 0;font-size:11.5px;color:var(--text-muted);text-align:center;">Sin archivos agregados. Pulsa <strong>+ Agregar archivo(s)</strong> o arrástralos aquí; quedarán listos esperando tu clic en ▶ Audio.</p>`;
    return;
  }

  const hasAddedFiles = allItems.some(it => it.source_id === "audio_local");
  listEl.innerHTML = `
    <div class="audio-hist-head">
      <span>${filtered.length} pista${filtered.length === 1 ? "" : "s"} en espera / equipo</span>
      ${hasAddedFiles ? `<button type="button" class="btn btn-xs btn-danger" id="btnClearLocalAddedAudio" title="Limpiar todos los audios agregados manualmente">🗑 Limpiar agregados</button>` : `<span>Consola</span>`}
    </div>`;
  document.getElementById("btnClearLocalAddedAudio")?.addEventListener("click", async () => {
    try {
      await api("/api/audio/local/clear", { method: "DELETE" });
      if (ytAudioState.id && ytAudioState.id.startsWith("local:audio_local:")) {
        stopYoutubeAudioOnly({ forceLocal: true });
      }
      await loadLocalAudioCatalog();
      showToast("Lista de audios agregados limpiada");
    } catch (err) {
      showToast(err.message || "No se pudo limpiar la lista local", true);
    }
  });

  const activeKey = ytAudioState.id && ytAudioState.id.startsWith("local:") ? ytAudioState.id.slice(6) : "";
  filtered.forEach(item => {
    const isNow = activeKey && activeKey === item.key;
    const isPlayingNow = isNow && ytMusicOnlyPlayer && !ytMusicOnlyPlayer.paused;
    const row = document.createElement("div");
    row.className = "yt-audio-res-row";
    row.innerHTML = `
      <span class="audio-fmt-badge${item.needs_convert ? " audio-fmt-badge--conv" : ""}" title="${item.needs_convert ? "Se convierte automáticamente a MP3 al reproducir" : "Reproducción directa"}">${escapeHtmlLite(item.ext || "AUD")}</span>
      <div style="flex:1;min-width:0;">
        <div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtmlLite(item.name)}">${escapeHtmlLite(item.title || item.name)}</div>
        <div style="font-size:10.5px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtmlLite(item.source_label || "audio_local")}${item.folder && item.folder !== "General" ? " / " + escapeHtmlLite(item.folder) : ""} · ${formatAudioBytes(item.size_bytes)}</div>
      </div>
      <button type="button" class="btn ${isPlayingNow ? "btn-live-quit" : "btn-brand"} btn-sm" data-play-local-audio="1">${isPlayingNow ? "⏸ Pausar" : "▶ Audio"}</button>
      ${item.source_id === "audio_local" ? `<button type="button" class="btn btn-xs" data-del-local-audio="1" title="Quitar archivo de la lista">✕</button>` : ""}`;
    row.querySelector("[data-play-local-audio]")?.addEventListener("click", () => {
      if (isNow && ytMusicOnlyPlayer) {
        if (ytMusicOnlyPlayer.paused) {
          ytMusicOnlyPlayer.muted = Boolean(liveState.appMuted);
          ytMusicOnlyPlayer.play().catch(() => {});
        } else {
          ytMusicOnlyPlayer.pause();
        }
        syncYtAudioUi();
        renderLocalAudioList();
        return;
      }
      playLocalAudioTrack(item);
    });
    row.querySelector("[data-del-local-audio]")?.addEventListener("click", async () => {
      try {
        await api(`/api/audio/local/item?source=${encodeURIComponent(item.source_id)}&rel=${encodeURIComponent(item.rel_path)}`, { method: "DELETE" });
        if (ytAudioState.id === `local:${item.key}`) {
          stopYoutubeAudioOnly({ forceLocal: true });
        }
        await loadLocalAudioCatalog();
        showToast(`Quitado: ${item.title || item.name}`);
      } catch (err) {
        showToast(err.message || "Error al quitar audio", true);
      }
    });
    listEl.appendChild(row);
  });
}

async function loadLocalAudioCatalog() {
  if (localAudioState.loading) return;
  localAudioState.loading = true;
  try {
    const data = await api("/api/audio/local/list");
    localAudioState.sources = Array.isArray(data?.sources) ? data.sources : [];
    localAudioState.items = Array.isArray(data?.items) ? data.items : [];
    localAudioState.loaded = true;
    renderLocalAudioSources();
    renderLocalAudioList();
  } catch (err) {
    showToast(err.message || "No se pudo escanear audio local", true);
  } finally {
    localAudioState.loading = false;
  }
}

async function uploadLocalAudioFiles(fileList, autoPlayFirst = false) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  let uploadedCount = 0;
  let firstItem = null;
  for (const f of files) {
    try {
      const qs = `?filename=${encodeURIComponent(f.name || "audio.mp3")}`;
      const resp = await fetch(`/api/audio/local/upload${qs}`, {
        method: "POST",
        headers: lanAuthHeaders({ "Content-Type": "application/octet-stream" }),
        body: f,
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || data.error) {
        throw new Error(data.error || `Error subiendo ${f.name}`);
      }
      uploadedCount += 1;
      if (!firstItem && data.item) firstItem = data.item;
    } catch (err) {
      showToast(err.message || `No se pudo cargar ${f.name}`, true);
    }
  }
  if (uploadedCount > 0) {
    await loadLocalAudioCatalog();
    if (autoPlayFirst && firstItem) {
      await playLocalAudioTrack(firstItem);
    } else {
      showToast(`${uploadedCount} audio${uploadedCount === 1 ? "" : "s"} agregado${uploadedCount === 1 ? "" : "s"} y listo${uploadedCount === 1 ? "" : "s"} para reproducir`);
    }
  }
}

function syncYtAudioSearchClearBtn() {
  const inp = document.getElementById("ytAudioSearchInput");
  const clr = document.getElementById("btnClearYtAudioSearch");
  if (clr && inp) clr.hidden = !Boolean((inp.value || "").length);
}

btnTopYtAudio?.addEventListener("click", () => {
  if (!ytAudioPopover) return;
  if (ytAudioPopover.matches(":popover-open")) {
    ytAudioPopover.hidePopover();
  } else {
    renderYtAudioRecentSearches();
    renderYtAudioHistoryList();
    setAudioPopoverTab(localAudioState.tab || "youtube");
    syncYtAudioSearchClearBtn();
    syncYtAudioUi();
    const btnRect = btnTopYtAudio.getBoundingClientRect();
    const popW = Math.min(440, Math.max(260, window.innerWidth - 24));
    const clampedLeft = Math.max(12, Math.min(Math.round(btnRect.left), window.innerWidth - popW - 12));
    ytAudioPopover.style.left = `${clampedLeft}px`;
    ytAudioPopover.style.right = "auto";
    ytAudioPopover.showPopover();
    if (liveState.appMuted) {
      promptUnmuteToast("«Silenciar todo» está activo: activa el sonido para escuchar la música.");
    }
  }
  syncYtAudioUi();
});
document.getElementById("btnAudioTabLocal")?.addEventListener("click", () => setAudioPopoverTab("local"));
document.getElementById("btnAudioTabYoutube")?.addEventListener("click", () => setAudioPopoverTab("youtube"));
document.getElementById("btnAudioLocalPickFiles")?.addEventListener("click", async () => {
  if (isLocalConsole()) {
    try {
      const res = await api("/api/audio/local/pick-files", { method: "POST", body: JSON.stringify({}) });
      if (res && res.supported === false) {
        document.getElementById("audioLocalFileInput")?.click();
        return;
      }
      if (res && !res.cancelled && Array.isArray(res.imported) && res.imported.length > 0) {
        await loadLocalAudioCatalog();
        showToast(`${res.imported.length} audio${res.imported.length === 1 ? "" : "s"} en espera · Pulsa ▶ Audio cuando corresponda`);
      }
      return;
    } catch (err) {
      // Fallback a selector HTML únicamente si falla el puente local
    }
  }
  document.getElementById("audioLocalFileInput")?.click();
});
document.getElementById("audioLocalFileInput")?.addEventListener("change", async e => {
  const inpEl = e.currentTarget;
  const files = inpEl?.files;
  await uploadLocalAudioFiles(files, false);
  if (inpEl) inpEl.value = "";
});
document.getElementById("btnAudioLocalPickFolder")?.addEventListener("click", async () => {
  try {
    const res = await api("/api/audio/local/pick-folder", { method: "POST", body: JSON.stringify({ auto_add: true }) });
    if (res?.path && !res.cancelled) {
      await loadLocalAudioCatalog();
      showToast(`Carpeta de audio vinculada: ${res.path}`);
    }
  } catch (err) {
    showToast(err.message || "No se pudo vincular carpeta de audio", true);
  }
});
document.getElementById("btnAudioLocalReload")?.addEventListener("click", () => loadLocalAudioCatalog());
document.getElementById("localAudioSearchInput")?.addEventListener("input", renderLocalAudioList);
document.getElementById("btnClearLocalAudioSearch")?.addEventListener("click", () => {
  const inp = document.getElementById("localAudioSearchInput");
  if (inp) {
    inp.value = "";
    renderLocalAudioList();
    inp.focus();
  }
});
(function initLocalAudioDropzone() {
  const dz = document.getElementById("localAudioList");
  if (!dz) return;
  dz.addEventListener("dragover", e => {
    e.preventDefault();
    dz.classList.add("is-drag-over");
  });
  dz.addEventListener("dragleave", () => dz.classList.remove("is-drag-over"));
  dz.addEventListener("drop", async e => {
    e.preventDefault();
    dz.classList.remove("is-drag-over");
    if (e.dataTransfer?.files?.length) {
      await uploadLocalAudioFiles(e.dataTransfer.files, false);
    }
  });
})();

document.getElementById("btnCloseYtAudioPop")?.addEventListener("click", () => {
  try { ytAudioPopover?.hidePopover(); } catch (e) {}
  syncYtAudioUi();
});
ytAudioPopover?.addEventListener("toggle", syncYtAudioUi);
document.getElementById("btnYtAudioPlayPause")?.addEventListener("click", () => {
  if (isRemoteUsingHostAudio()) {
    const hostYt = (hostAudioSnapshot && hostAudioSnapshot.yt) || {};
    if (!hostYt.id) return;
    sendHostAudioCommand({ action: hostYt.playing ? "yt_pause" : "yt_resume" });
    return;
  }
  if (!ytMusicOnlyPlayer || !ytAudioState.id) return;
  if (ytMusicOnlyPlayer.paused) {
    ytMusicOnlyPlayer.muted = Boolean(liveState.appMuted);
    ytMusicOnlyPlayer.play().catch(() => {});
  } else {
    ytMusicOnlyPlayer.pause();
  }
  syncYtAudioUi();
  if (ytAudioState.source === "local") renderLocalAudioList();
});
document.getElementById("btnYtAudioLoop")?.addEventListener("click", () => {
  if (isRemoteUsingHostAudio()) {
    const cur = Boolean(hostAudioSnapshot?.yt?.loop);
    sendHostAudioCommand({ action: "yt_loop", loop: !cur });
    return;
  }
  ytAudioState.loop = !ytAudioState.loop;
  if (ytMusicOnlyPlayer) ytMusicOnlyPlayer.loop = ytAudioState.loop;
  syncYtAudioUi();
  reportHostAudioToServer(true);
});
document.getElementById("btnYtAudioStop")?.addEventListener("click", () => {
  stopYoutubeAudioOnly();
  renderLocalAudioList();
  showToast(isRemoteUsingHostAudio() ? "Deteniendo audio en PC Principal" : "Reproducción de audio detenida");
});
document.getElementById("ytAudioVolRange")?.addEventListener("input", e => {
  const pct = Math.max(0, Math.min(100, Number(e.target.value || 80)));
  const vol = pct / 100;
  const lbl = document.getElementById("ytAudioVolVal");
  if (lbl) lbl.textContent = `${pct}%`;
  if (isRemoteUsingHostAudio()) {
    sendHostAudioCommand({ action: "yt_volume", volume: vol });
    return;
  }
  ytAudioState.volume = vol;
  if (ytMusicOnlyPlayer) ytMusicOnlyPlayer.volume = ytAudioState.volume;
});
document.getElementById("btnYtAudioLoadUrl")?.addEventListener("click", () => {
  const inp = document.getElementById("ytAudioUrlInput");
  if (inp) playYoutubeAudioOnly(inp.value);
});
document.getElementById("ytAudioUrlInput")?.addEventListener("keydown", e => {
  if (e.key === "Enter") {
    e.preventDefault();
    playYoutubeAudioOnly(e.currentTarget.value);
  }
});
document.getElementById("ytAudioSearchInput")?.addEventListener("input", () => {
  syncYtAudioSearchClearBtn();
  const q = (document.getElementById("ytAudioSearchInput")?.value || "").trim();
  if (!q) renderYtAudioHistoryList();
});
document.getElementById("btnClearYtAudioSearch")?.addEventListener("click", () => {
  const inp = document.getElementById("ytAudioSearchInput");
  if (inp) {
    inp.value = "";
    syncYtAudioSearchClearBtn();
    renderYtAudioHistoryList();
    inp.focus();
  }
});

async function runYtAudioPopoverSearch() {
  const q = (document.getElementById("ytAudioSearchInput")?.value || "").trim();
  const listEl = document.getElementById("ytAudioResultsList");
  syncYtAudioSearchClearBtn();
  if (!listEl) return;
  if (!q) {
    renderYtAudioHistoryList();
    return;
  }
  ytAudioState.searchHistory = [
    q,
    ...(ytAudioState.searchHistory || []).filter(s => s.toLowerCase() !== q.toLowerCase()),
  ].slice(0, 8);
  saveYtAudioSearchesStorage();
  renderYtAudioRecentSearches();
  listEl.innerHTML = `<div style="font-size:12px;color:var(--text-muted);padding:6px;">Buscando pistas en YouTube…</div>`;
  try {
    const res = await api(`/api/youtube/search?q=${encodeURIComponent(q)}`);
    const items = (res.results || []).slice(0, 8);
    listEl.innerHTML = "";
    if (!items.length) {
      listEl.innerHTML = `<div style="font-size:12px;color:var(--text-muted);padding:6px;">Sin resultados para "${escapeHtmlLite(q)}".</div>`;
      return;
    }
    items.forEach(it => {
      const row = document.createElement("div");
      row.className = "yt-audio-res-row";
      row.innerHTML = `
        <img src="${it.thumb}" alt="" loading="lazy" />
        <div style="flex:1;min-width:0;">
          <div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtmlLite(it.title)}</div>
          <div style="font-size:10.5px;color:var(--text-muted);">${escapeHtmlLite(it.channel || "YouTube")}${it.duration ? " · " + escapeHtmlLite(it.duration) : ""}</div>
        </div>
        <button type="button" class="btn btn-brand btn-sm">▶ Audio</button>`;
      row.querySelector("button").addEventListener("click", () => playYoutubeAudioOnly(it.id, it.title));
      listEl.appendChild(row);
    });
  } catch (err) {
    listEl.innerHTML = `<div style="font-size:12px;color:#dc2626;padding:6px;">Error buscando en YouTube (${escapeHtmlLite(err.message)}).</div>`;
  }
}
document.getElementById("btnYtAudioSearch")?.addEventListener("click", runYtAudioPopoverSearch);
document.getElementById("ytAudioSearchInput")?.addEventListener("keydown", e => {
  if (e.key === "Enter") {
    e.preventDefault();
    runYtAudioPopoverSearch();
  }
});

function pickRandomBackground(sourceContext = "dock") {
  const compatible = (mediosState.items || []).filter(i => i.compatible !== false);
  let pool = [];
  if (sourceContext === "fondos") {
    const f = filterMediaItems(
      fondosState.currentDir || "__all__",
      document.getElementById("fondosTypeFilter")?.value || "all",
      (document.getElementById("fondosSearchInput")?.value || "").trim().toLowerCase()
    ).filter(i => i.compatible !== false);
    pool = f.length ? f : compatible;
  } else {
    const f = filterMediaItems(
      document.getElementById("mediosCatFilter")?.value || "__all__",
      document.getElementById("mediosTypeFilter")?.value || "all",
      (document.getElementById("mediosSearch")?.value || "").trim().toLowerCase()
    ).filter(i => i.compatible !== false);
    pool = f.length ? f : compatible;
  }

  if (pool.length) {
    const filtered = pool.length > 1 ? pool.filter(i => i.url !== liveState.bgUrl) : pool;
    const choice = filtered[Math.floor(Math.random() * filtered.length)] || pool[0];
    selectBackground(choice.url, choice.type === "video" ? "v" : "i", choice.name);
    syncActiveBackgroundCards(choice.url);
    showToast(`🎲 Fondo al azar: ${choice.name}`);
    return;
  }

  const ytPool = ytBgState.items || [];
  if (ytPool.length) {
    const filteredYt = ytPool.length > 1
      ? ytPool.filter(y => ytBgProxyUrl(y.video_id) !== liveState.bgUrl)
      : ytPool;
    const ytChoice = filteredYt[Math.floor(Math.random() * filteredYt.length)] || ytPool[0];
    projectYtBgItem(ytChoice);
    return;
  }

  showToast("Agrega videos, imágenes o un enlace de YouTube Loop para usar Fondo al azar", true);
}

document.getElementById("btnRandomFondo")?.addEventListener("click", () => pickRandomBackground("fondos"));
document.getElementById("btnRandomFondoDock")?.addEventListener("click", () => pickRandomBackground("dock"));

// ============================================================
// MONITOR 16:9 INTEGRADO EN COLUMNA 1 (BIBLIA / CANCIONES / FONDOS / PRESENTAR)
// ============================================================
const miniVisorFloat = document.getElementById("miniVisorFloat");
const footerBarEl = document.querySelector(".footer-bar");
let creatorBrowserWin = null;

function positionMiniVisorOverCol1() {
  if (footerBarEl) {
    const fh = Math.ceil(footerBarEl.getBoundingClientRect().height || 84);
    document.documentElement.style.setProperty("--footer-h", `${fh}px`);
  }
  if (!miniVisorFloat || miniVisorFloat.hidden) return;
  const activeView = document.querySelector(`.view-section[data-view="${currentScreenId}"]`);
  const slot = activeView ? activeView.querySelector(".col1-monitor-slot") : null;
  if (!slot || !slot.parentElement) {
    miniVisorFloat.hidden = true;
    return;
  }
  const stackRect = slot.parentElement.getBoundingClientRect();
  if (!stackRect.width || !stackRect.height) return;

  const collapsed = miniVisorFloat.classList.contains("is-collapsed");
  const barH = 26;
  const availW = Math.floor(slot.parentElement.clientWidth || stackRect.width);
  const maxTotalH = Math.max(120, Math.floor(stackRect.height * 0.44));
  let targetW = availW;
  if (!collapsed) {
    const naturalH = barH + Math.round(availW * 9 / 16);
    if (naturalH > maxTotalH && maxTotalH > barH + 72) {
      targetW = Math.max(180, Math.floor(((maxTotalH - barH) * 16) / 9));
      targetW = Math.min(availW, targetW);
    }
  }
  const slotH = collapsed ? barH : (barH + Math.round(targetW * 9 / 16));
  slot.style.height = `${slotH}px`;

  const r = slot.getBoundingClientRect();
  if (!r.width) return;
  const leftOffset = Math.round(r.left + Math.max(0, (r.width - targetW) / 2));
  miniVisorFloat.style.left = `${collapsed ? Math.round(r.left) : leftOffset}px`;
  miniVisorFloat.style.top = `${Math.round(r.top)}px`;
  miniVisorFloat.style.width = `${collapsed ? Math.round(r.width) : targetW}px`;
}

function syncMiniVisorReserve() {
  positionMiniVisorOverCol1();
}

if (typeof ResizeObserver !== "undefined") {
  const ro = new ResizeObserver(() => requestAnimationFrame(positionMiniVisorOverCol1));
  if (footerBarEl) ro.observe(footerBarEl);
  const centroEl = document.querySelector("main.centro");
  if (centroEl) ro.observe(centroEl);
  document.querySelectorAll(".col1-monitor-slot").forEach(slot => ro.observe(slot));
}
window.addEventListener("resize", () => requestAnimationFrame(positionMiniVisorOverCol1));
positionMiniVisorOverCol1();

document.getElementById("btnMiniVisorMin").addEventListener("click", () => {
  const btn = document.getElementById("btnMiniVisorMin");
  const collapsed = miniVisorFloat.classList.toggle("is-collapsed");
  btn.textContent = collapsed ? "▢" : "_";
  btn.title = collapsed ? "Expandir Monitor 16:9" : "Minimizar Monitor";
  requestAnimationFrame(positionMiniVisorOverCol1);
});

// ============================================================
// HERRAMIENTAS IA (SUGERENCIAS DE USO + APERTURA EXTERNA)
// ============================================================
const iaGuideState = { activeId: "flow" };
const IA_TOOL_GUIDE = {
  flow: {
    name: "Google Flow",
    url: "https://flow.google.com/",
    summary: "Estudio cinematográfico de Google con IA (Veo / Imagen) para crear escenas visuales de alta calidad sin copyright.",
    uses: [
      "Generar fondos animados suaves en 16:9 (nubes, luz solar, olas, bosques, escenarios bíblicos) para colocar detrás de letras y versículos.",
      "Crear clips breves y cortinillas cinematográficas de apertura para series de mensajes o vigilias.",
      "Mantener consistencia visual creando varias tomas del mismo ambiente para todo un servicio."
    ],
    workflow: "Sugerencia para ProyekMedIA: descarga tus clips en formato <code>.mp4</code> horizontal (16:9) e impórtalos aquí a la izquierda en <strong>Fondos de video</strong> para proyectarlos en bucle sin marca de agua."
  },
  vids: {
    name: "Google Vids",
    url: "https://docs.google.com/videos/",
    summary: "Editor y generador de video asistido por IA integrado con tu cuenta de Google Workspace o personal.",
    uses: [
      "Armar videos completos de anuncios semanales de la iglesia con música, locución y escenas en minutos.",
      "Crear intros visuales de bienvenida, despedida, campamentos, congresos o actividades juveniles.",
      "Combinar tus imágenes, diapositivas y textos en un video listo para reproducir antes o después del culto."
    ],
    workflow: "Sugerencia para ProyekMedIA: exporta el proyecto en <code>.mp4</code> y cárgalo en <strong>Fondos de video</strong> o preséntalo desde <strong>Presentar</strong> con el control de reproducción."
  },
  pics: {
    name: "Google Pics",
    url: "https://docs.google.com/images/",
    summary: "Herramienta creativa de Google para generar e ilustrar imágenes personalizadas en alta resolución.",
    uses: [
      "Diseñar fondos estáticos limpios en 16:9 para versículos clave, promesas bíblicas o tiempos de oración.",
      "Crear portadas temáticas para series de prédicas, Santa Cena, Semana Santa, Navidad o aniversario.",
      "Preparar gráficos nítidos sin depender de búsquedas genéricas de internet con baja resolución."
    ],
    workflow: "Sugerencia para ProyekMedIA: guarda la imagen en <code>.png</code> o <code>.jpg</code> y cárgala desde el recuadro inferior izquierdo directo hacia <strong>Galería de Fondos</strong>."
  },
  flowmusic: {
    name: "Flow Music",
    url: "https://www.flowmusic.app/",
    summary: "Generador de pistas instrumentales y atmósferas sonoras con IA pensado para ambientación continua.",
    uses: [
      "Ambientar los minutos previos de bienvenida antes de iniciar la reunión sin usar pistas con letra que distraigan.",
      "Crear pads suaves o música instrumental tranquila para momentos de oración, lectura bíblica o llamado.",
      "Acompañar la proyección de anuncios visuales mientras la congregación ingresa o sale del templo."
    ],
    workflow: "Sugerencia para ProyekMedIA: ábrela en una pestaña externa del navegador mientras operas los versículos, notas y fondos en vivo desde esta consola."
  },
  gemini: {
    name: "Google Gemini",
    url: "https://gemini.google.com/",
    summary: "Asistente multimodal de Google para redactar, estructurar contenido ministerial y generar recursos gráficos rápidos.",
    uses: [
      "Redactar y estructurar bosquejos de prédica divididos en puntos claros para pegarlos directo en <strong>Presentar → Bosquejo</strong>.",
      "Crear textos breves y llamativos para la barra de anuncios en movimiento o prompts optimizados para Google Flow / Pics.",
      "Generar ilustraciones o imágenes rápidas de apoyo descargables cuando necesites un fondo de último momento."
    ],
    workflow: "Sugerencia para ProyekMedIA: copia tu bosquejo generado con una línea en blanco entre puntos y pégalo en <strong>Presentar → Bosquejo</strong> para proyectarlo punto por punto como si fuera una alabanza."
  }
};

function renderIaToolGuide(toolId) {
  const info = IA_TOOL_GUIDE[toolId] || IA_TOOL_GUIDE.flow;
  iaGuideState.activeId = toolId;
  document.querySelectorAll("#iaToolList .ia-tool-item").forEach(b => {
    b.classList.toggle("active", b.dataset.iaId === toolId);
  });
  const titleEl = document.getElementById("iaGuideTitle");
  const sumEl = document.getElementById("iaGuideSummary");
  const usesEl = document.getElementById("iaGuideUses");
  const wfEl = document.getElementById("iaGuideWorkflow");
  const urlEl = document.getElementById("iaGuideUrl");
  const openBtn = document.getElementById("btnIaOpenExternal");
  if (titleEl) titleEl.textContent = info.name;
  if (sumEl) sumEl.textContent = info.summary;
  if (usesEl) usesEl.innerHTML = info.uses.map(u => `<li>${u}</li>`).join("");
  if (wfEl) wfEl.innerHTML = info.workflow;
  if (urlEl) urlEl.value = info.url;
  if (openBtn) openBtn.textContent = `Abrir ${info.name} afuera`;
}

document.querySelectorAll("#iaToolList .ia-tool-item").forEach(btn => {
  btn.addEventListener("click", () => renderIaToolGuide(btn.dataset.iaId));
});

document.getElementById("btnIaOpenExternal").addEventListener("click", () => {
  const raw = (document.getElementById("iaGuideUrl").value || "").trim();
  const url = /^https?:\/\//i.test(raw) ? raw : "https://" + raw;
  creatorBrowserWin = window.open(url, "_blank", "noopener,noreferrer");
  if (!creatorBrowserWin) showToast("Permite ventanas emergentes para abrir el enlace en tu navegador", true);
});

document.getElementById("btnIaCopyUrl").addEventListener("click", async () => {
  const url = (document.getElementById("iaGuideUrl").value || "").trim();
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
    showToast("Enlace copiado al portapapeles");
  } catch (e) {
    showToast("Selecciona el enlace arriba para copiarlo");
  }
});

renderIaToolGuide("flow");

function uploadCreatorMediaFile(file) {
  if (!file) return;
  const target = document.getElementById("creatorUploadTarget").value || "medios";
  const folder = target === "medios" ? "General" : "Favoritos";
  handleMediaFilesUpload([file], folder);
}

const creatorDrop = document.getElementById("creatorUploadDrop");
const creatorInput = document.getElementById("creatorUploadInput");
document.getElementById("btnCreatorUploadPick").addEventListener("click", () => creatorInput.click());
creatorInput.addEventListener("change", e => {
  if (e.target.files[0]) uploadCreatorMediaFile(e.target.files[0]);
  e.target.value = "";
});
creatorDrop.addEventListener("dragover", e => { e.preventDefault(); creatorDrop.classList.add("is-dragover"); });
creatorDrop.addEventListener("dragleave", () => creatorDrop.classList.remove("is-dragover"));
creatorDrop.addEventListener("drop", e => {
  e.preventDefault();
  creatorDrop.classList.remove("is-dragover");
  if (e.dataTransfer.files && e.dataTransfer.files[0]) uploadCreatorMediaFile(e.dataTransfer.files[0]);
});

// ============================================================
// PRESENTAR (YOUTUBE, PDF/PPTX, GOOGLE SLIDES, CANVA, URL Y VIDEO LOCAL)
// ============================================================
const presState = {
  loaded: false,
  activeTab: "youtube",
  decks: [],
  activeDeckId: "",
  activeSlides: [],
  activeSlideIdx: -1
};

const outlineState = {
  loaded: false,
  items: [],
  activeOutline: null,
  points: [],
  activePointIdx: -1,
  editingId: null
};

function switchPresentarTab(tabName) {
  presState.activeTab = tabName;
  document.querySelectorAll(".pres-tab-btn").forEach(b => {
    const active = b.dataset.presTab === tabName;
    b.classList.toggle("active", active);
    b.setAttribute("aria-selected", active ? "true" : "false");
  });
  document.querySelectorAll(".pres-pane").forEach(p => {
    p.hidden = p.dataset.presPane !== tabName;
  });
  const ytRight = document.getElementById("ytRightPane");
  const presRight = document.getElementById("presDeckRightPane");
  const outRight = document.getElementById("outlinesRightPane");
  const titleEl = document.getElementById("presRightTitle");
  const countBadge = document.getElementById("ytResultsCount");
  if (tabName === "youtube") {
    if (ytRight) ytRight.hidden = false;
    if (presRight) presRight.hidden = true;
    if (outRight) outRight.hidden = true;
    if (titleEl) titleEl.textContent = "Buscador de YouTube";
    if (countBadge) countBadge.hidden = false;
  } else if (tabName === "outlines") {
    if (ytRight) ytRight.hidden = true;
    if (presRight) presRight.hidden = true;
    if (outRight) outRight.hidden = false;
    if (titleEl) titleEl.textContent = "Bosquejos y Puntos de Prédica";
    if (countBadge) countBadge.hidden = true;
    if (!outlineState.loaded) loadOutlinesList();
  } else {
    if (ytRight) ytRight.hidden = true;
    if (presRight) presRight.hidden = false;
    if (outRight) outRight.hidden = true;
    if (titleEl) titleEl.textContent = "Diapositivas y Presentación Activa";
    if (countBadge) countBadge.hidden = true;
    if (tabName === "files" && presState.loaded) {
      renderPresSlides();
      const badge = document.getElementById("presActiveBadge");
      if (badge && liveState.presType !== "slide" && liveState.presType !== "url") {
        badge.textContent = "Sin presentación activa";
      }
    }
  }
}

document.querySelectorAll(".pres-tab-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    switchPresentarTab(btn.dataset.presTab);
    if (btn.dataset.presTab === "files" && !presState.loaded) loadPresentations();
  });
});

function normalizePresentationUrl(rawUrl) {
  let s = String(rawUrl || "").trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) s = "https://" + s;

  const slidesPubMatch = s.match(/^https?:\/\/docs\.google\.com\/presentation\/d\/e\/([a-zA-Z0-9_-]+)/i);
  if (slidesPubMatch) {
    return `https://docs.google.com/presentation/d/e/${slidesPubMatch[1]}/embed?start=false&loop=false&delayms=3000`;
  }

  const slidesMatch = s.match(/^https?:\/\/docs\.google\.com\/presentation\/d\/(?!e\/)([a-zA-Z0-9_-]+)/i);
  if (slidesMatch) {
    return `https://docs.google.com/presentation/d/${slidesMatch[1]}/embed?start=false&loop=false&delayms=3000`;
  }

  const canvaMatch = s.match(/^(https?:\/\/(?:www\.)?canva\.com\/design\/[a-zA-Z0-9_-]+(?:\/(?!(?:view|edit|watch)(?:[/?#]|$))[a-zA-Z0-9_-]+)?)/i);
  if (canvaMatch) {
    return `${canvaMatch[1]}/view?embed`;
  }
  return "";
}

function syncPresZoomUi() {
  const dock = document.getElementById("presZoomDock");
  const guide = document.getElementById("presZoomGuide");
  const active = Boolean(liveState.presUrl && (liveState.presType === "slide" || liveState.presType === "url"));
  if (guide) guide.hidden = active;
  if (!dock) return;
  dock.hidden = !active;
  if (!active) return;

  const scale = Math.max(1, Math.min(4, Number(liveState.presZoomScale || 1)));
  const zx = Math.max(0, Math.min(100, Number(liveState.presZoomX ?? 50)));
  const zy = Math.max(0, Math.min(100, Number(liveState.presZoomY ?? 50)));

  const badge = document.getElementById("presZoomBadge");
  if (badge) badge.textContent = `${scale.toFixed(1)}×`;

  document.querySelectorAll("#presZoomScales [data-zoom-scale]").forEach(btn => {
    const bv = Number(btn.dataset.zoomScale || 1);
    btn.classList.toggle("is-active", Math.abs(bv - scale) < 0.05);
  });

  const ret = document.getElementById("presZoomReticle");
  if (ret) {
    ret.style.left = `${zx}%`;
    ret.style.top = `${zy}%`;
  }

  let bestBtn = null;
  let bestDist = Infinity;
  document.querySelectorAll("#presZoomGrid9 .pres-zoom-quad").forEach(btn => {
    const dx = Number(btn.dataset.zx || 50) - zx;
    const dy = Number(btn.dataset.zy || 50) - zy;
    const d = dx * dx + dy * dy;
    if (d < bestDist) {
      bestDist = d;
      bestBtn = btn;
    }
    btn.classList.remove("is-active");
  });
  if (bestBtn) bestBtn.classList.add("is-active");

  const padImg = document.getElementById("presZoomPadImg");
  const padLbl = document.getElementById("presZoomPadLabel");
  if (padImg && padLbl) {
    if (liveState.presType === "slide" && liveState.presUrl) {
      if (padImg.getAttribute("src") !== liveState.presUrl) padImg.src = liveState.presUrl;
      padImg.hidden = false;
      padLbl.hidden = true;
    } else {
      padImg.hidden = true;
      padImg.removeAttribute("src");
      padLbl.hidden = false;
      padLbl.textContent = "Canva / Google Slides activo\nClic o arrastra la zona";
    }
  }
}

function resetPresZoom(shouldBroadcast = false) {
  liveState.presZoomScale = 1;
  liveState.presZoomX = 50;
  liveState.presZoomY = 50;
  syncPresZoomUi();
  if (shouldBroadcast) broadcastState();
}

function setPresZoom(scale, zx = null, zy = null, shouldBroadcast = true) {
  liveState.presZoomScale = Math.max(1, Math.min(4, Number(scale || 1)));
  if (zx !== null && !Number.isNaN(Number(zx))) {
    liveState.presZoomX = Math.round(Math.max(0, Math.min(100, Number(zx))));
  }
  if (zy !== null && !Number.isNaN(Number(zy))) {
    liveState.presZoomY = Math.round(Math.max(0, Math.min(100, Number(zy))));
  }
  syncPresZoomUi();
  if (shouldBroadcast) broadcastState();
}

(function initPresZoomControls() {
  document.querySelectorAll("#presZoomScales [data-zoom-scale]").forEach(btn => {
    btn.addEventListener("click", () => {
      const targetScale = Number(btn.dataset.zoomScale || 1);
      if (targetScale <= 1.01) {
        resetPresZoom(true);
      } else {
        setPresZoom(targetScale, null, null, true);
      }
    });
  });

  document.getElementById("btnPresZoomReset")?.addEventListener("click", () => resetPresZoom(true));

  document.querySelectorAll("#presZoomGrid9 .pres-zoom-quad").forEach(btn => {
    btn.addEventListener("click", () => {
      const zx = Number(btn.dataset.zx ?? 50);
      const zy = Number(btn.dataset.zy ?? 50);
      const curScale = Number(liveState.presZoomScale || 1);
      const nextScale = curScale <= 1.01 ? 2 : curScale;
      setPresZoom(nextScale, zx, zy, true);
    });
  });

  const pad = document.getElementById("presZoomPad");
  if (pad) {
    let dragging = false;
    const applyFromPointer = (ev) => {
      const rect = pad.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const pctX = ((ev.clientX - rect.left) / rect.width) * 100;
      const pctY = ((ev.clientY - rect.top) / rect.height) * 100;
      const curScale = Number(liveState.presZoomScale || 1);
      setPresZoom(curScale <= 1.01 ? 2 : curScale, pctX, pctY, true);
    };
    pad.addEventListener("pointerdown", (ev) => {
      dragging = true;
      try { pad.setPointerCapture(ev.pointerId); } catch (e) {}
      applyFromPointer(ev);
    });
    pad.addEventListener("pointermove", (ev) => {
      if (!dragging) return;
      applyFromPointer(ev);
    });
    const endDrag = () => { dragging = false; };
    pad.addEventListener("pointerup", endDrag);
    pad.addEventListener("pointercancel", endDrag);
  }
})();

let savedBeforePresText = null;

function captureTextSnapshotBeforePres() {
  if ((liveState.text || "").trim() && !isPresentingVisual()) {
    savedBeforePresText = {
      text: liveState.text,
      ref: liveState.ref || "",
      stageKind: liveState.stageKind || "",
      stageTitle: liveState.stageTitle || "",
      nextText: liveState.nextText || "",
      nextRef: liveState.nextRef || "",
      nextSlideUrl: liveState.nextSlideUrl || "",
      ctx: liveState.ctx ? { ...liveState.ctx } : {},
      notaSlot: activeLiveNotaSlotId || ""
    };
  }
}

function projectPresentation(type, url, title = "") {
  if (!url) return showToast("Selecciona o ingresa una presentación válida", true);
  const wasPres = isPresentingVisual();
  const changedSource = liveState.presType !== type || liveState.presUrl !== url;
  const shouldReset100 = !wasPres || liveState.presType !== type || (type === "url" && liveState.presUrl !== url);
  captureTextSnapshotBeforePres();
  enterVisualPresentationMode(shouldReset100);
  if (changedSource) resetPresZoom(false);
  liveState.presType = type;
  liveState.presUrl = url;
  liveState.presTitle = title;
  liveState.ytId = "";
  liveState.text = "";
  liveState.ref = "";
  syncReturnBgButton();
  syncPresZoomUi();
  broadcastState();
  const badge = document.getElementById("presActiveBadge");
  if (badge) badge.textContent = title ? `En Visor: ${title}` : "En Visor externo";
}

function clearPresentationAndYoutube() {
  const wasPres = isPresentingVisual();
  liveState.ytId = "";
  liveState.presType = "";
  liveState.presUrl = "";
  liveState.presTitle = "";
  liveState.nextSlideUrl = "";
  resetPresZoom(false);
  if (liveState.stageKind === "slide" || liveState.stageKind === "url") clearStageNextMeta();
  presState.activeSlideIdx = -1;
  let restoredText = false;
  if (savedBeforePresText && !(liveState.text || "").trim()) {
    liveState.text = savedBeforePresText.text || "";
    liveState.ref = savedBeforePresText.ref || "";
    liveState.stageKind = savedBeforePresText.stageKind || "";
    liveState.stageTitle = savedBeforePresText.stageTitle || "";
    liveState.nextText = savedBeforePresText.nextText || "";
    liveState.nextRef = savedBeforePresText.nextRef || "";
    liveState.nextSlideUrl = savedBeforePresText.nextSlideUrl || "";
    liveState.ctx = savedBeforePresText.ctx || {};
    activeLiveNotaSlotId = savedBeforePresText.notaSlot || "";
    restoredText = Boolean(liveState.text);
  }
  savedBeforePresText = null;
  if (wasPres) exitVisualPresentationMode();
  syncReturnBgButton();
  syncPresZoomUi();
  broadcastState();

  const ytUrlInput = document.getElementById("ytUrlInput");
  if (ytUrlInput) ytUrlInput.value = "";
  const ytPrev = document.getElementById("ytPreviewArea");
  if (ytPrev) ytPrev.textContent = "Busca o pega un enlace de YouTube para previsualizarlo o enviarlo al Visor externo.";
  const badge = document.getElementById("presActiveBadge");
  if (badge) badge.textContent = "Sin presentación activa";
  document.querySelectorAll(".pres-slide-card.active").forEach(el => el.classList.remove("active"));
  if (presState.activeTab === "urls") renderPresSlides();
  syncUrlPresHelpers();
  showToast(restoredText ? "Presentación retirada · texto anterior restaurado" : "Contenido retirado del Visor");
}

function selectPresSlide(idx) {
  if (!presState.activeSlides.length || idx < 0 || idx >= presState.activeSlides.length) return;
  presState.activeSlideIdx = idx;
  const deck = presState.decks.find(d => d.id === presState.activeDeckId);
  const deckName = deck ? deck.title : "Presentación";
  const nextUrl = idx + 1 < presState.activeSlides.length ? presState.activeSlides[idx + 1] : "";
  liveState.stageKind = "slide";
  liveState.stageTitle = `${deckName} (${idx + 1}/${presState.activeSlides.length})`;
  liveState.nextText = "";
  liveState.nextRef = nextUrl ? `Diapositiva ${idx + 2}/${presState.activeSlides.length}` : "";
  liveState.nextSlideUrl = nextUrl;
  liveState.ctx = {
    kind: "slide",
    deckId: String(presState.activeDeckId || ""),
    deckTitle: deckName,
    slideIdx: idx,
    slidesCount: presState.activeSlides.length
  };
  resetPresZoom(false);
  projectPresentation("slide", presState.activeSlides[idx], `${deckName} (${idx + 1}/${presState.activeSlides.length})`);
  document.querySelectorAll("#presSlideGrid .pres-slide-card").forEach((el, i) => {
    el.classList.toggle("active", i === idx);
    if (i === idx) el.scrollIntoView({ block: "nearest" });
  });
  [idx - 1, idx + 1, idx + 2].forEach(n => {
    if (n >= 0 && n < presState.activeSlides.length) {
      const preload = new Image();
      preload.src = presState.activeSlides[n];
    }
  });
}

function renderPresSlides() {
  const grid = document.getElementById("presSlideGrid");
  if (!grid) return;
  grid.innerHTML = "";
  if (!presState.activeSlides.length) {
    grid.innerHTML = `
      <p style="grid-column:1/-1;color:var(--text-muted);font-size:13px;text-align:center;margin:24px auto;">
        Sube un archivo <strong>PDF</strong> o <strong>PowerPoint</strong> a la izquierda o proyecta una URL de <strong>Google Slides</strong>, <strong>Canva</strong> o web.
      </p>`;
    return;
  }
  presState.activeSlides.forEach((slideUrl, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pres-slide-card" + (i === presState.activeSlideIdx ? " active" : "");
    btn.innerHTML = `<img src="${slideUrl}" alt="Diapositiva ${i + 1}" loading="lazy" /><span>Diapositiva ${i + 1}</span>`;
    btn.addEventListener("click", () => selectPresSlide(i));
    grid.appendChild(btn);
  });
}

async function loadPresentations(selectId = "") {
  presState.loaded = true;
  try {
    const data = await api("/api/presentaciones");
    presState.decks = Array.isArray(data) ? data : (data.presentations || data.decks || []);
    const sel = document.getElementById("presDeckSelect");
    if (sel) {
      if (!presState.decks.length) {
        sel.innerHTML = `<option value="">Ninguna presentación subida</option>`;
        presState.activeDeckId = "";
        presState.activeSlides = [];
      } else {
        sel.innerHTML = presState.decks.map(d => {
          const cnt = d.slide_count ?? (d.slides ? d.slides.length : 0);
          return `<option value="${d.id}">${d.title} (${cnt} diaps.)</option>`;
        }).join("");
        const chosen = presState.decks.find(d => d.id === selectId) || presState.decks.find(d => d.id === presState.activeDeckId) || presState.decks[0];
        sel.value = chosen.id;
        presState.activeDeckId = chosen.id;
        presState.activeSlides = chosen.slides || [];
        presState.activeSlideIdx = -1;
      }
      renderPresSlides();
    }
  } catch (err) {
    showToast("Error cargando presentaciones: " + err.message, true);
  }
}

let consoleFsBeforePick = false;

function uploadPresentationFile(file) {
  if (!file) return;
  const pickBtn = document.getElementById("btnPresUploadPick");
  const prevBtnText = pickBtn ? pickBtn.textContent : "Seleccionar archivo PDF / PPTX";
  if (pickBtn) {
    pickBtn.disabled = true;
    pickBtn.textContent = "Procesando archivo…";
  }
  const reader = new FileReader();
  showToast(`Procesando "${file.name}"...`);
  reader.onerror = () => {
    if (pickBtn) {
      pickBtn.disabled = false;
      pickBtn.textContent = prevBtnText;
    }
    showToast("No se pudo leer el archivo seleccionado", true);
  };
  reader.onload = async () => {
    try {
      const b64 = reader.result.split(",")[1];
      const res = await api("/api/presentaciones/upload", {
        method: "POST",
        body: JSON.stringify({ filename: file.name, content_b64: b64 })
      });
      const deck = res.deck || res;
      const cnt = deck.slide_count ?? (deck.slides ? deck.slides.length : 0);
      await loadPresentations(deck.id);
      switchPresentarTab("files");
      showToast(`"${deck.title}" listo (${cnt} diapositivas)`);
    } catch (err) {
      showToast("Error al procesar presentación: " + err.message, true);
    } finally {
      if (pickBtn) {
        pickBtn.disabled = false;
        pickBtn.textContent = prevBtnText;
      }
    }
  };
  reader.readAsDataURL(file);
}

const presFileDrop = document.getElementById("presFileDrop");
const presFileInput = document.getElementById("presFileInput");
document.getElementById("btnPresUploadPick").addEventListener("click", () => {
  consoleFsBeforePick = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  presFileInput.click();
});
presFileInput.addEventListener("change", e => {
  if (consoleFsBeforePick && !(document.fullscreenElement || document.webkitFullscreenElement)) {
    const req = document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen;
    if (req) Promise.resolve(req.call(document.documentElement)).catch(() => {});
  }
  consoleFsBeforePick = false;
  if (e.target.files[0]) uploadPresentationFile(e.target.files[0]);
  e.target.value = "";
});
presFileDrop.addEventListener("dragover", e => { e.preventDefault(); presFileDrop.classList.add("is-dragover"); });
presFileDrop.addEventListener("dragleave", () => presFileDrop.classList.remove("is-dragover"));
presFileDrop.addEventListener("drop", e => {
  e.preventDefault();
  presFileDrop.classList.remove("is-dragover");
  if (e.dataTransfer.files && e.dataTransfer.files[0]) uploadPresentationFile(e.dataTransfer.files[0]);
});

document.getElementById("presDeckSelect").addEventListener("change", e => {
  const deck = presState.decks.find(d => d.id === e.target.value);
  presState.activeDeckId = deck ? deck.id : "";
  presState.activeSlides = deck ? (deck.slides || []) : [];
  presState.activeSlideIdx = -1;
  renderPresSlides();
  e.target.blur();
});

document.getElementById("btnPresDeckDelete").addEventListener("click", async () => {
  if (!presState.activeDeckId) return showToast("Selecciona una presentación primero", true);
  try {
    await api(`/api/presentaciones/${encodeURIComponent(presState.activeDeckId)}`, { method: "DELETE" });
    if (liveState.presType === "slide" && liveState.presUrl.includes(presState.activeDeckId)) {
      clearPresentationAndYoutube();
    }
    presState.activeDeckId = "";
    presState.activeSlides = [];
    await loadPresentations();
    showToast("Presentación eliminada");
  } catch (err) {
    showToast("Error al eliminar: " + err.message, true);
  }
});

document.getElementById("btnPresPrevSlide").addEventListener("click", () => {
  const next = presState.activeSlideIdx <= 0 ? 0 : presState.activeSlideIdx - 1;
  selectPresSlide(next);
});
document.getElementById("btnPresNextSlide").addEventListener("click", () => {
  const next = presState.activeSlideIdx < 0 ? 0 : Math.min(presState.activeSlides.length - 1, presState.activeSlideIdx + 1);
  selectPresSlide(next);
});

let lastExternalPresSourceUrl = "";
function getExternalEditUrl(rawUrl) {
  let s = String(rawUrl || "").trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) s = "https://" + s;
  const cm = s.match(/^(https?:\/\/(?:www\.)?canva\.com\/design\/[a-zA-Z0-9_-]+(?:\/(?!(?:view|edit|watch)(?:[/?#]|$))[a-zA-Z0-9_-]+)?)/i);
  if (cm) return `${cm[1]}/edit`;
  return s;
}

function syncUrlPresHelpers() {
  const raw = (document.getElementById("presExtUrlInput")?.value || lastExternalPresSourceUrl || "").trim();
  const isCanvaOrSlides = /canva\.com|docs\.google\.com\/presentation/i.test(raw);
  const btnEdit = document.getElementById("btnPresOpenCanvaEdit");
  const btnReload = document.getElementById("btnPresReloadUrl");
  if (btnEdit) {
    btnEdit.hidden = !raw || !isCanvaOrSlides;
    btnEdit.textContent = /canva\.com/i.test(raw) ? "✎ Abrir en Canva" : "✎ Abrir editor";
  }
  if (btnReload) {
    btnReload.hidden = !(liveState.presType === "url" && liveState.presUrl);
  }
}

document.getElementById("presExtUrlInput")?.addEventListener("input", syncUrlPresHelpers);

document.getElementById("btnPresOpenCanvaEdit")?.addEventListener("click", () => {
  const raw = (document.getElementById("presExtUrlInput")?.value || lastExternalPresSourceUrl || "").trim();
  if (!raw) return;
  const editUrl = getExternalEditUrl(raw);
  window.open(editUrl, "_blank", "noopener,noreferrer");
});

document.getElementById("btnPresReloadUrl")?.addEventListener("click", () => {
  if (liveState.presType !== "url" || !liveState.presUrl) return;
  try { stageChannel.postMessage({ type: "RELOAD_URL_PRES" }); } catch (e) {}
  showToast("Recargando presentación en Visor…");
});

document.getElementById("btnPresUrlProject").addEventListener("click", () => {
  const raw = document.getElementById("presExtUrlInput").value.trim();
  if (!raw) return showToast("Pega un enlace de Google Slides o Canva", true);
  const normalized = normalizePresentationUrl(raw);
  if (!normalized) {
    return showToast("Solo se admiten enlaces públicos de Google Slides o Canva (otros sitios web bloquean su inserción)", true);
  }
  lastExternalPresSourceUrl = raw;
  const title = document.getElementById("presExtTitleInput").value.trim() || normalized;
  switchPresentarTab("urls");
  projectPresentation("url", normalized, title);
  syncUrlPresHelpers();
  const grid = document.getElementById("presSlideGrid");
  if (grid) {
    const card = document.createElement("div");
    card.style.cssText = "grid-column:1/-1;border:1px solid var(--border);border-radius:10px;padding:16px;background:var(--bg-subtle);display:flex;flex-direction:column;gap:8px;";
    const b = document.createElement("span");
    b.className = "badge badge-brand";
    b.style.alignSelf = "flex-start";
    b.textContent = "Proyectando enlace público";
    const strong = document.createElement("strong");
    strong.style.fontSize = "14px";
    strong.textContent = title;
    const urlDiv = document.createElement("div");
    urlDiv.style.cssText = "font-family:var(--font-mono);font-size:12px;color:var(--text-muted);word-break:break-all;";
    urlDiv.textContent = normalized;
    const actionRow = document.createElement("div");
    actionRow.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;margin-top:4px;";
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "btn btn-sm";
    editBtn.textContent = /canva\.com/i.test(raw) ? "✎ Editar en Canva" : "✎ Abrir editor";
    editBtn.addEventListener("click", () => window.open(getExternalEditUrl(raw), "_blank", "noopener,noreferrer"));
    const relBtn = document.createElement("button");
    relBtn.type = "button";
    relBtn.className = "btn btn-brand btn-sm";
    relBtn.textContent = "↻ Recargar en Visor";
    relBtn.addEventListener("click", () => {
      try { stageChannel.postMessage({ type: "RELOAD_URL_PRES" }); } catch (e) {}
      showToast("Recargando presentación en Visor…");
    });
    actionRow.append(editBtn, relBtn);
    card.append(b, strong, urlDiv, actionRow);
    grid.replaceChildren(card);
  }
  showToast("Presentación enviada al Visor");
});

document.getElementById("btnPresClearUrlInput").addEventListener("click", () => {
  const urlEl = document.getElementById("presExtUrlInput");
  const titleEl = document.getElementById("presExtTitleInput");
  if (urlEl) {
    urlEl.value = "";
    urlEl.focus();
  }
  if (titleEl) titleEl.value = "";
  syncUrlPresHelpers();
});

document.getElementById("btnPresClearDeck")?.addEventListener("click", clearPresentationAndYoutube);
document.getElementById("btnPresUrlClear")?.addEventListener("click", clearPresentationAndYoutube);
document.getElementById("btnPresGlobalClear")?.addEventListener("click", () => {
  if (presState.activeTab === "outlines" || outlineState.activePointIdx >= 0) {
    outlineState.activePointIdx = -1;
    document.querySelectorAll("#outlinePointsContainer .stanza-card.active").forEach(el => el.classList.remove("active"));
    clearTextStage({ allowUndo: true });
  }
  if (liveState.ytId || liveState.presUrl) {
    clearPresentationAndYoutube();
  }
});

// Bosquejos y Puntos de Prédica
function parseOutlinePoints(rawContent) {
  return String(rawContent || "")
    .replace(/\r\n/g, "\n")
    .split(/\n\s*(?:---+|===+)\s*\n|\n\s*\n/)
    .map(p => p.trim())
    .filter(Boolean);
}

async function deleteOutlineItem(outline) {
  if (!outline) return;
  const accepted = await openConfirmModal({
    title: "Eliminar bosquejo",
    message: `¿Eliminar el bosquejo "${outline.title}"? Esta acción no se puede deshacer.`,
    confirmLabel: "Eliminar"
  });
  if (!accepted) return;
  try {
    const deletingActive = outlineState.activeOutline && outlineState.activeOutline.id === outline.id;
    await api(`/api/outlines/${outline.id}`, { method: "DELETE" });
    if (deletingActive) {
      outlineState.activeOutline = null;
      outlineState.points = [];
      outlineState.activePointIdx = -1;
      clearTextStage();
    }
    await loadOutlinesList(deletingActive ? null : (outlineState.activeOutline ? outlineState.activeOutline.id : null));
    showToast("Bosquejo eliminado");
  } catch (err) {
    showToast(err.message, true);
  }
}

async function loadOutlinesList(selectId = null) {
  outlineState.loaded = true;
  const qEl = document.getElementById("outlineSearchInput");
  const q = encodeURIComponent(qEl ? qEl.value.trim() : "");
  outlineState.items = await api(`/api/outlines?q=${q}`);
  const box = document.getElementById("outlinesListContainer");
  if (!box) return;
  box.innerHTML = "";
  if (!outlineState.items.length) {
    box.innerHTML = `<p style="color:var(--text-muted);font-size:12.5px;margin:auto;text-align:center;">No hay bosquejos todavía.<br/>Presiona <strong>+</strong> para crear uno.</p>`;
    if (!outlineState.activeOutline || !outlineState.items.some(i => i.id === outlineState.activeOutline.id)) {
      selectOutline(null);
    }
    return;
  }
  const activeId = selectId ?? (outlineState.activeOutline ? outlineState.activeOutline.id : outlineState.items[0].id);
  outlineState.items.forEach(item => {
    const pts = parseOutlinePoints(item.content);
    const row = document.createElement("div");
    row.className = "outline-row" + (item.id === activeId ? " active" : "");

    const mainBtn = document.createElement("button");
    mainBtn.type = "button";
    mainBtn.className = "outline-main";
    const tEl = document.createElement("strong");
    tEl.style.fontSize = "13px";
    tEl.textContent = item.title;
    const sEl = document.createElement("span");
    sEl.style.fontSize = "11.5px";
    sEl.style.color = "var(--text-muted)";
    sEl.textContent = (item.preacher ? `${item.preacher} · ` : "") + `${pts.length} punto${pts.length === 1 ? "" : "s"}`;
    mainBtn.append(tEl, sEl);
    mainBtn.addEventListener("click", () => selectOutline(item));

    const actions = document.createElement("div");
    actions.className = "outline-actions";

    const editIconBtn = document.createElement("button");
    editIconBtn.type = "button";
    editIconBtn.className = "outline-icon-btn outline-inline-edit";
    editIconBtn.title = "Editar bosquejo";
    editIconBtn.setAttribute("aria-label", `Editar bosquejo ${item.title}`);
    editIconBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`;
    editIconBtn.addEventListener("click", e => {
      e.stopPropagation();
      selectOutline(item);
      openOutlineModal(item, false);
    });

    const delIconBtn = document.createElement("button");
    delIconBtn.type = "button";
    delIconBtn.className = "outline-icon-btn danger outline-inline-del";
    delIconBtn.title = "Eliminar bosquejo";
    delIconBtn.setAttribute("aria-label", `Eliminar bosquejo ${item.title}`);
    delIconBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>`;
    delIconBtn.addEventListener("click", e => {
      e.stopPropagation();
      deleteOutlineItem(item);
    });

    actions.append(editIconBtn, delIconBtn);
    row.append(mainBtn, actions);
    box.appendChild(row);
  });
  const chosen = outlineState.items.find(i => i.id === activeId) || outlineState.items[0];
  selectOutline(chosen);
}

function selectOutline(outline) {
  outlineState.activeOutline = outline || null;
  outlineState.points = outline ? parseOutlinePoints(outline.content) : [];
  outlineState.activePointIdx = -1;

  const titleEl = document.getElementById("currentOutlineTitle");
  const badgeEl = document.getElementById("outlinePointsBadge");
  const editBtn = document.getElementById("btnEditOutline");
  const delBtn = document.getElementById("btnDeleteOutline");
  const box = document.getElementById("outlinePointsContainer");

  document.querySelectorAll("#outlinesListContainer .outline-row").forEach((el, idx) => {
    el.classList.toggle("active", Boolean(outline && outlineState.items[idx] && outlineState.items[idx].id === outline.id));
  });

  if (!outline) {
    if (titleEl) titleEl.textContent = "Escoge o crea un bosquejo";
    if (badgeEl) badgeEl.textContent = "0 puntos";
    if (editBtn) editBtn.style.display = "none";
    if (delBtn) delBtn.style.display = "none";
    if (box) {
      box.innerHTML = `<p style="color:var(--text-muted);font-size:13px;margin:24px auto;text-align:center;">Selecciona un bosquejo a la izquierda o crea uno nuevo con <strong>+</strong> para proyectar sus puntos uno a uno en el Visor.</p>`;
    }
    return;
  }

  if (titleEl) titleEl.textContent = outline.title + (outline.preacher ? ` (${outline.preacher})` : "");
  if (badgeEl) badgeEl.textContent = `${outlineState.points.length} punto${outlineState.points.length === 1 ? "" : "s"}`;
  if (editBtn) editBtn.style.display = "inline-flex";
  if (delBtn) delBtn.style.display = "inline-flex";

  if (!box) return;
  box.innerHTML = "";
  outlineState.points.forEach((txt, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "stanza-card";
    const lbl = document.createElement("div");
    lbl.className = "stanza-label";
    lbl.innerHTML = `<span>Punto ${idx + 1}</span><span>Clic para proyectar</span>`;
    const body = document.createElement("div");
    body.textContent = txt;
    btn.appendChild(lbl);
    btn.appendChild(body);
    btn.addEventListener("click", () => projectOutlinePoint(idx));
    box.appendChild(btn);
  });
}

function projectOutlinePoint(idx) {
  if (idx < 0 || idx >= outlineState.points.length) return;
  outlineState.activePointIdx = idx;
  const nextPt = idx + 1 < outlineState.points.length ? outlineState.points[idx + 1] : "";
  liveState.text = outlineState.points[idx];
  liveState.ref = "";
  liveState.stageKind = "outline";
  liveState.stageTitle = (document.getElementById("outlineTitle")?.value || "").trim() || `Bosquejo (${idx + 1}/${outlineState.points.length})`;
  liveState.nextText = nextPt;
  liveState.nextRef = nextPt ? `Punto ${idx + 2}/${outlineState.points.length}` : "";
  liveState.nextSlideUrl = "";
  liveState.ctx = outlineState.activeOutline ? {
    kind: "outline",
    outlineId: Number(outlineState.activeOutline.id || 0),
    outlineTitle: outlineState.activeOutline.title || "",
    pointIdx: idx,
    pointsCount: outlineState.points.length
  } : {};
  broadcastState();
  const badgeEl = document.getElementById("outlinePointsBadge");
  if (badgeEl) badgeEl.textContent = `Punto ${idx + 1} / ${outlineState.points.length}`;
  document.querySelectorAll("#outlinePointsContainer .stanza-card").forEach((el, i) => {
    el.classList.toggle("active", i === idx);
    if (i === idx) el.scrollIntoView({ block: "nearest" });
  });
}

function stepOutlinePoint(dir) {
  if (!outlineState.points.length) return;
  const next = outlineState.activePointIdx < 0
    ? 0
    : Math.max(0, Math.min(outlineState.points.length - 1, outlineState.activePointIdx + dir));
  projectOutlinePoint(next);
}

const outlineModal = document.getElementById("outlineModal");
function openOutlineModal(outline = null, appendNewPoint = false) {
  outlineState.editingId = outline ? outline.id : null;
  document.getElementById("outlineModalTitle").textContent = outline ? "Editar Bosquejo" : "Nuevo Bosquejo";
  document.getElementById("omTitle").value = outline ? outline.title : "";
  document.getElementById("omPreacher").value = outline ? (outline.preacher || "") : "";
  const ta = document.getElementById("omContent");
  let baseText = outline ? (outline.content || "") : "";
  if (outline && appendNewPoint && baseText.trim()) {
    const nextNum = parseOutlinePoints(baseText).length + 1;
    baseText = baseText.replace(/\s+$/, "") + `\n\n${nextNum}. `;
  }
  ta.value = baseText;
  outlineModal.showModal();
  if (appendNewPoint) {
    setTimeout(() => {
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }, 30);
  }
}

let outlineSearchTimer = null;
document.getElementById("outlineSearchInput").addEventListener("input", () => {
  clearTimeout(outlineSearchTimer);
  outlineSearchTimer = setTimeout(() => loadOutlinesList(), 180);
});
document.getElementById("btnNewOutline").addEventListener("click", () => openOutlineModal(null));
document.getElementById("btnOutlineQuickAdd").addEventListener("click", () => {
  openOutlineModal(outlineState.activeOutline, Boolean(outlineState.activeOutline));
});
document.getElementById("btnEditOutline").addEventListener("click", () => {
  if (outlineState.activeOutline) openOutlineModal(outlineState.activeOutline, false);
});
document.getElementById("closeOutlineModalBtn").addEventListener("click", () => outlineModal.close());
document.getElementById("btnInsertOutlinePoint").addEventListener("click", () => {
  const ta = document.getElementById("omContent");
  const cur = ta.value.replace(/\s+$/, "");
  const nextNum = parseOutlinePoints(cur).length + 1;
  ta.value = cur ? `${cur}\n\n${nextNum}. ` : "1. ";
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
});
document.getElementById("btnAutoSplitOutline").addEventListener("click", () => {
  const ta = document.getElementById("omContent");
  ta.value = ta.value.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
});
document.getElementById("btnSaveOutline").addEventListener("click", async () => {
  const title = document.getElementById("omTitle").value.trim();
  const preacher = document.getElementById("omPreacher").value.trim();
  const content = document.getElementById("omContent").value.trim();
  if (!title || !content) return showToast("Escribe el título y al menos un punto del bosquejo", true);
  try {
    let savedId = outlineState.editingId;
    if (savedId) {
      await api(`/api/outlines/${savedId}`, { method: "PUT", body: JSON.stringify({ title, preacher, content }) });
      showToast("Bosquejo actualizado");
    } else {
      const res = await api("/api/outlines", { method: "POST", body: JSON.stringify({ title, preacher, content }) });
      savedId = res.id;
      showToast("Bosquejo guardado en SQLite");
    }
    outlineModal.close();
    await loadOutlinesList(savedId);
  } catch (err) {
    showToast(err.message, true);
  }
});

const outlineImportDialog = document.getElementById("outlineImportDialog");
const outlineImportState = { cards: [], filename: "", refs: [] };

function renderOutlineImportCards() {
  const list = document.getElementById("oiCardsList");
  const badge = document.getElementById("oiCardsBadge");
  if (!list) return;
  list.innerHTML = "";
  const cards = outlineImportState.cards || [];
  if (badge) badge.textContent = `${cards.length} tarjeta${cards.length === 1 ? "" : "s"}`;

  cards.forEach((txt, idx) => {
    const wrap = document.createElement("div");
    wrap.style.cssText = "border:1px solid var(--border);border-radius:8px;padding:8px;background:var(--bg-subtle);display:flex;flex-direction:column;gap:6px;";

    const top = document.createElement("div");
    top.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;";
    const tag = document.createElement("span");
    tag.style.cssText = "font-size:11.5px;font-weight:700;color:var(--brand);";
    tag.textContent = `Tarjeta ${idx + 1}`;

    const btns = document.createElement("div");
    btns.style.cssText = "display:flex;gap:4px;flex-wrap:wrap;";
    if (idx > 0) {
      const mergeBtn = document.createElement("button");
      mergeBtn.type = "button";
      mergeBtn.className = "btn btn-sm";
      mergeBtn.textContent = "↑ Unir con anterior";
      mergeBtn.addEventListener("click", () => {
        outlineImportState.cards[idx - 1] = `${outlineImportState.cards[idx - 1].trim()}\n\n${outlineImportState.cards[idx].trim()}`.trim();
        outlineImportState.cards.splice(idx, 1);
        renderOutlineImportCards();
      });
      btns.appendChild(mergeBtn);
    }
    const splitBtn = document.createElement("button");
    splitBtn.type = "button";
    splitBtn.className = "btn btn-sm";
    splitBtn.textContent = "✂ Dividir en dos";
    splitBtn.addEventListener("click", () => {
      const raw = String(outlineImportState.cards[idx] || "").trim();
      const lines = raw.split("\n");
      let first = "";
      let second = "";
      if (lines.length >= 2) {
        const mid = Math.ceil(lines.length / 2);
        first = lines.slice(0, mid).join("\n").trim();
        second = lines.slice(mid).join("\n").trim();
      } else {
        const half = Math.ceil(raw.length / 2);
        const cut = raw.indexOf(" ", half);
        const pos = cut > 0 ? cut : half;
        first = raw.slice(0, pos).trim();
        second = raw.slice(pos).trim();
      }
      if (!second) return showToast("Esta tarjeta ya es demasiado corta para dividir", true);
      outlineImportState.cards.splice(idx, 1, first, second);
      renderOutlineImportCards();
    });
    btns.appendChild(splitBtn);

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-danger btn-sm";
    delBtn.textContent = "✕";
    delBtn.title = "Quitar tarjeta";
    delBtn.addEventListener("click", () => {
      outlineImportState.cards.splice(idx, 1);
      renderOutlineImportCards();
    });
    btns.appendChild(delBtn);

    top.append(tag, btns);

    const ta = document.createElement("textarea");
    ta.className = "textarea";
    ta.style.minHeight = "68px";
    ta.value = txt;
    ta.addEventListener("input", e => {
      outlineImportState.cards[idx] = e.target.value;
    });

    wrap.append(top, ta);
    list.appendChild(wrap);
  });
}

function openOutlineImportProposal(proposal) {
  outlineImportState.cards = Array.isArray(proposal.points) ? [...proposal.points] : [];
  outlineImportState.filename = proposal.filename || "";
  outlineImportState.refs = Array.isArray(proposal.detected_refs) ? proposal.detected_refs : [];

  const titleEl = document.getElementById("oiTitle");
  const preachEl = document.getElementById("oiPreacher");
  const noteEl = document.getElementById("oiMetaNote");
  const refsBox = document.getElementById("oiDetectedRefs");
  if (titleEl) titleEl.value = proposal.title || "Bosquejo importado";
  if (preachEl) preachEl.value = outlineImportState.refs.slice(0, 3).join(", ");
  if (noteEl) {
    noteEl.textContent = `Archivo analizado: ${proposal.filename || "documento"} · Revisa, edita, divide o combina cada tarjeta antes de guardar en SQLite.`;
  }
  if (refsBox) {
    refsBox.innerHTML = "";
    refsBox.hidden = outlineImportState.refs.length === 0;
    outlineImportState.refs.forEach(r => {
      const chip = document.createElement("span");
      chip.className = "badge";
      chip.textContent = `📖 ${r}`;
      refsBox.appendChild(chip);
    });
  }
  renderOutlineImportCards();
  outlineImportDialog?.showModal();
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("No se pudo leer el archivo seleccionado"));
    reader.onload = () => resolve(String(reader.result || "").split(",")[1] || "");
    reader.readAsDataURL(file);
  });
}

const outlineFileInput = document.getElementById("outlineFileInput");
document.getElementById("btnImportOutlineFile")?.addEventListener("click", () => outlineFileInput?.click());
outlineFileInput?.addEventListener("change", async e => {
  const file = e.target.files && e.target.files[0];
  e.target.value = "";
  if (!file) return;
  const btn = document.getElementById("btnImportOutlineFile");
  const orig = btn ? btn.textContent : "";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Analizando…";
  }
  try {
    const b64 = await readFileAsBase64(file);
    const proposal = await api("/api/outlines/parse", {
      method: "POST",
      body: JSON.stringify({ filename: file.name, content_b64: b64 }),
    });
    if (!proposal || !proposal.ok) throw new Error((proposal && proposal.error) || "No se pudo analizar el archivo");
    openOutlineImportProposal(proposal);
  } catch (err) {
    showToast(err.message || "Error al importar bosquejo", true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = orig;
    }
  }
});

document.getElementById("closeOutlineImportBtn")?.addEventListener("click", () => outlineImportDialog?.close());
document.getElementById("btnOiAddCard")?.addEventListener("click", () => {
  outlineImportState.cards.push("");
  renderOutlineImportCards();
  const list = document.getElementById("oiCardsList");
  if (list) list.scrollTop = list.scrollHeight;
});
document.getElementById("btnOiOpenRaw")?.addEventListener("click", () => {
  const title = (document.getElementById("oiTitle")?.value || "").trim();
  const preacher = (document.getElementById("oiPreacher")?.value || "").trim();
  const content = (outlineImportState.cards || []).map(c => c.trim()).filter(Boolean).join("\n\n");
  outlineImportDialog?.close();
  openOutlineModal({ id: null, title, preacher, content }, false);
});
document.getElementById("btnOiSaveOutline")?.addEventListener("click", async () => {
  const title = (document.getElementById("oiTitle")?.value || "").trim();
  const preacher = (document.getElementById("oiPreacher")?.value || "").trim();
  const cards = (outlineImportState.cards || []).map(c => c.trim()).filter(Boolean);
  if (!title || !cards.length) return showToast("Escribe un título y deja al menos una tarjeta con texto", true);
  try {
    const res = await api("/api/outlines", {
      method: "POST",
      body: JSON.stringify({ title, preacher, content: cards.join("\n\n") }),
    });
    outlineImportDialog?.close();
    switchPresentarTab("outlines");
    await loadOutlinesList(res.id);
    showToast(`Bosquejo guardado (${cards.length} tarjetas listas para proyectar)`);
  } catch (err) {
    showToast(err.message || "Error al guardar bosquejo", true);
  }
});
document.getElementById("btnDeleteOutline").addEventListener("click", () => {
  deleteOutlineItem(outlineState.activeOutline);
});
document.getElementById("btnOutlinePrev").addEventListener("click", () => stepOutlinePoint(-1));
document.getElementById("btnOutlineNext").addEventListener("click", () => stepOutlinePoint(1));

document.getElementById("vpPlayBtn")?.addEventListener("click", () => {
  if (!liveState.bgUrl) return showToast("Haz clic primero en un video para reproducir", true);
  localBgVideoPaused = false;
  const st = document.getElementById("vpStateBadge");
  if (st) st.textContent = "En reproducción";
  syncLocalVideoLiveBar();
  broadcastState("play");
});
document.getElementById("vpPauseBtn")?.addEventListener("click", () => {
  if (!liveState.bgUrl) return;
  localBgVideoPaused = true;
  const st = document.getElementById("vpStateBadge");
  if (st) st.textContent = "Pausado";
  syncLocalVideoLiveBar();
  broadcastState("pause");
});
document.getElementById("vpRestartBtn")?.addEventListener("click", () => {
  if (!liveState.bgUrl) return;
  localBgVideoPaused = false;
  const st = document.getElementById("vpStateBadge");
  if (st) st.textContent = "En reproducción";
  syncLocalVideoLiveBar();
  broadcastState("restart");
});
document.getElementById("btnDockVideoPlayPause")?.addEventListener("click", () => {
  if (!liveState.bgUrl || liveState.bgType !== "v") return;
  localBgVideoPaused = !localBgVideoPaused;
  const st = document.getElementById("vpStateBadge");
  if (st) st.textContent = localBgVideoPaused ? "Pausado" : "En reproducción";
  syncLocalVideoLiveBar();
  broadcastState(localBgVideoPaused ? "pause" : "play");
});
document.getElementById("vpMuteBtn")?.addEventListener("click", () => {
  liveState.videoMuted = !liveState.videoMuted;
  if (!liveState.videoMuted && liveState.appMuted) liveState.appMuted = false;
  if (liveState.bgUrl) {
    const ytMatch = String(liveState.bgUrl).match(/[?&]v=([a-zA-Z0-9_-]{6,20})/);
    setVideoUrlMuted(liveState.bgUrl, liveState.videoMuted, { ytVideoId: ytMatch ? ytMatch[1] : "" });
    return;
  }
  syncMuteChrome();
  broadcastState();
});
document.getElementById("vpSeekRange")?.addEventListener("input", e => {
  const sv = document.getElementById("vpSeekVal");
  if (sv) sv.textContent = e.target.value + "%";
  stageChannel.postMessage({ type: "VIDEO_SEEK", pct: e.target.value });
});

function parseYoutubeId(raw) {
  if (!raw) return "";
  const s = raw.trim();
  const m = s.match(/(?:v=|youtu\.be\/|\/embed\/|\/shorts\/|\/live\/)([a-zA-Z0-9_-]{6,})/);
  if (m) return m[1];
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
  return "";
}

function projectYoutubeVideo(vid, title = "") {
  if (!vid) return showToast("URL o ID de YouTube no válido", true);
  captureTextSnapshotBeforePres();
  enterVisualPresentationMode(true);
  liveState.ytId = vid;
  liveState.presType = "";
  liveState.presUrl = "";
  liveState.presTitle = "";
  liveState.text = "";
  liveState.ref = "";
  syncReturnBgButton();
  broadcastState();
  document.getElementById("ytUrlInput").value = `https://www.youtube.com/watch?v=${vid}`;
  document.getElementById("ytPreviewArea").innerHTML = `
    <div style="display:flex;align-items:center;gap:12px;width:100%;text-align:left;">
      <img src="https://i.ytimg.com/vi/${vid}/hqdefault.jpg" alt="" style="width:128px;aspect-ratio:16/9;object-fit:cover;border-radius:6px;background:#000;" />
      <div style="min-width:0;flex:1;">
        <div class="badge badge-brand" style="margin-bottom:4px;">En Visor externo</div>
        <div style="font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${title || vid}</div>
      </div>
    </div>`;
  showToast("Proyectando YouTube en Visor");
}

async function previewYoutubeAdFree(vid) {
  const area = document.getElementById("ytPreviewArea");
  if (!area || !vid) return;
  area.innerHTML = `<div style="font-size:12.5px;color:var(--text-muted);padding:18px;">Cargando previsualización sin anuncios…</div>`;
  try {
    const info = await api(`/api/youtube/resolve?v=${encodeURIComponent(vid)}`);
    if (info && info.ok && info.mode === "direct") {
      const aSrc = info.audio_proxy_url || "";
      area.innerHTML = `
        <div style="width:100%;display:flex;flex-direction:column;gap:4px;">
          <video id="ytPrevVideo" controls playsinline ${aSrc ? "muted" : ""} style="width:100%;height:200px;background:#000;border-radius:6px;"></video>
          ${aSrc ? '<audio id="ytPrevAudio" preload="auto" hidden></audio>' : ''}
          <div style="font-size:11px;color:var(--brand);font-weight:600;text-align:right;">✓ Sin anuncios (${info.height || 720}p)</div>
        </div>`;
      const pVid = document.getElementById("ytPrevVideo");
      const pAud = document.getElementById("ytPrevAudio");
      pVid.src = info.video_proxy_url;
      if (pAud && aSrc) {
        pAud.src = aSrc;
        pAud.muted = Boolean(liveState.appMuted);
        pVid.muted = true;
        const syncPrevAud = () => {
          if (Math.abs((pAud.currentTime || 0) - (pVid.currentTime || 0)) > 0.22) {
            try { pAud.currentTime = pVid.currentTime || 0; } catch (e) {}
          }
        };
        pVid.addEventListener("play", () => { syncPrevAud(); if (!pAud.muted) pAud.play().catch(() => {}); });
        pVid.addEventListener("pause", () => pAud.pause());
        pVid.addEventListener("seeked", () => { syncPrevAud(); if (!pVid.paused && !pAud.muted) pAud.play().catch(() => {}); });
        pVid.addEventListener("timeupdate", syncPrevAud);
      } else {
        pVid.muted = Boolean(liveState.appMuted);
      }
      return;
    }
  } catch (e) {}
  area.innerHTML = `<iframe width="100%" height="200" src="https://www.youtube.com/embed/${vid}?enablejsapi=1&mute=${liveState.appMuted ? 1 : 0}" frameborder="0" allowfullscreen></iframe>`;
}

document.getElementById("btnYtLoad").addEventListener("click", () => {
  const vid = parseYoutubeId(document.getElementById("ytUrlInput").value);
  projectYoutubeVideo(vid);
});
document.getElementById("btnYtAudioOnly")?.addEventListener("click", () => {
  const raw = document.getElementById("ytUrlInput")?.value || "";
  playYoutubeAudioOnly(raw);
});
document.getElementById("btnYtPreview").addEventListener("click", () => {
  const vid = parseYoutubeId(document.getElementById("ytUrlInput").value);
  if (!vid) return showToast("URL de YouTube no válida", true);
  previewYoutubeAdFree(vid);
});
document.getElementById("btnYtClear")?.addEventListener("click", clearPresentationAndYoutube);

async function runYoutubeSearch() {
  const q = document.getElementById("ytSearchInput").value.trim();
  if (!q) return;
  const box = document.getElementById("ytSearchResults");
  const badge = document.getElementById("ytResultsCount");
  box.innerHTML = `<p style="color:var(--text-muted);font-size:12.5px;">Buscando en YouTube…</p>`;
  try {
    const data = await api(`/api/youtube/search?q=${encodeURIComponent(q)}`);
    const results = data.results || [];
    badge.textContent = `${results.length} resultados`;
    box.innerHTML = "";
    if (!results.length) {
      box.innerHTML = `<p style="color:var(--text-muted);font-size:12.5px;">No se encontraron videos para "${q}".</p>`;
      return;
    }
    results.forEach(item => {
      const card = document.createElement("div");
      card.className = "yt-result-card";
      card.innerHTML = `
        <img src="${item.thumb}" alt="" loading="lazy" />
        <div style="min-width:0;display:flex;flex-direction:column;gap:4px;">
          <strong style="font-size:12.5px;line-height:1.25;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">${item.title}</strong>
          <div style="font-size:11px;color:var(--text-muted);">${item.channel || "YouTube"}${item.duration ? " · " + item.duration : ""}</div>
          <div style="display:flex;gap:5px;margin-top:2px;flex-wrap:wrap;">
            <button type="button" class="btn btn-brand btn-sm yt-proj-btn">Proyectar</button>
            <button type="button" class="btn btn-sm yt-prev-btn">Previsualizar</button>
            <button type="button" class="btn btn-sm yt-audio-btn" title="Reproducir solo el audio en este equipo sin quitar letras ni fondos">🎧 Audio</button>
            <button type="button" class="btn btn-sm yt-bg-loop-btn" title="Usar como fondo infinito silenciado que hereda iluminación">♾ Fondo Loop</button>
          </div>
        </div>`;
      card.querySelector(".yt-proj-btn").addEventListener("click", () => projectYoutubeVideo(item.id, item.title));
      card.querySelector(".yt-prev-btn").addEventListener("click", () => {
        document.getElementById("ytUrlInput").value = item.url;
        previewYoutubeAdFree(item.id);
      });
      card.querySelector(".yt-audio-btn").addEventListener("click", () => {
        playYoutubeAudioOnly(item.id, item.title);
      });
      card.querySelector(".yt-bg-loop-btn").addEventListener("click", e => {
        addAndProjectYtBg(item.url || item.id, e.currentTarget);
      });
      box.appendChild(card);
    });
  } catch (err) {
    badge.textContent = "Error";
    box.innerHTML = `<p style="color:#ef4444;font-size:12.5px;">No se pudo buscar en YouTube (${err.message}).</p>`;
  }
}
document.getElementById("btnYtSearch").addEventListener("click", runYoutubeSearch);
document.getElementById("btnYtSearchClear")?.addEventListener("click", () => {
  const inp = document.getElementById("ytSearchInput");
  const box = document.getElementById("ytSearchResults");
  const badge = document.getElementById("ytResultsCount");
  if (inp) {
    inp.value = "";
    inp.focus();
  }
  if (badge) badge.textContent = "En línea";
  if (box) {
    box.innerHTML = `<p style="color:var(--text-muted);font-size:13px;margin:18px auto;text-align:center;">Escribe una búsqueda arriba y presiona <strong>Buscar</strong> o <strong>Enter</strong> para proyectar al instante en el Visor.</p>`;
  }
});
document.getElementById("ytSearchInput").addEventListener("keydown", e => {
  if (e.key === "Enter") {
    e.preventDefault();
    runYoutubeSearch();
  }
});

// Notas (vista progresiva 3..8) y Anuncios (vista progresiva 3..8) + Indicador Verde EN VIVO + Deshacer
const NOTE_IDS = ["nota1", "nota2", "nota3", "nota4", "nota5", "nota6", "nota7", "nota8"];
const MARQUEE_IDS = ["anuncio1", "anuncio2", "anuncio3", "anuncio4", "anuncio5", "anuncio6", "anuncio7", "anuncio8"];
const visibleNoteSlots = { anuncio: 3, nota: 3 };
let activeLiveNotaSlotId = "";
let activeLiveAnuncioSlotId = "";

function syncNoteSlotVisibility(kind) {
  const ids = kind === "anuncio" ? MARQUEE_IDS : NOTE_IDS;
  let shownCount = 0;
  ids.forEach((id, idx) => {
    const row = document.querySelector(`.note-slot-row[data-slot-id="${id}"]`);
    const inp = document.getElementById(id);
    if (!row) return;
    const hasVal = Boolean(inp && inp.value.trim());
    const shouldShow = (idx + 1) <= visibleNoteSlots[kind] || hasVal;
    row.hidden = !shouldShow;
    if (shouldShow) shownCount += 1;
  });
  const addBtn = document.getElementById(kind === "anuncio" ? "btnAddAnuncioSlot" : "btnAddNotaSlot");
  if (addBtn) {
    const remaining = ids.length - shownCount;
    addBtn.hidden = remaining <= 0;
    if (remaining > 0) {
      addBtn.textContent = `+ Agregar espacio (${shownCount}/${ids.length})`;
    }
  }
}

document.getElementById("btnAddAnuncioSlot")?.addEventListener("click", () => {
  const firstHidden = MARQUEE_IDS.findIndex(id => {
    const row = document.querySelector(`.note-slot-row[data-slot-id="${id}"]`);
    return row && row.hidden;
  });
  if (firstHidden >= 0) {
    visibleNoteSlots.anuncio = Math.max(visibleNoteSlots.anuncio, firstHidden + 1);
    syncNoteSlotVisibility("anuncio");
    document.getElementById(MARQUEE_IDS[firstHidden])?.focus();
  }
});

document.getElementById("btnAddNotaSlot")?.addEventListener("click", () => {
  const firstHidden = NOTE_IDS.findIndex(id => {
    const row = document.querySelector(`.note-slot-row[data-slot-id="${id}"]`);
    return row && row.hidden;
  });
  if (firstHidden >= 0) {
    visibleNoteSlots.nota = Math.max(visibleNoteSlots.nota, firstHidden + 1);
    syncNoteSlotVisibility("nota");
    document.getElementById(NOTE_IDS[firstHidden])?.focus();
  }
});

function syncNotesAnunciosLiveUi() {
  const liveMarquee = String(liveState.anuncio || "").trim();
  if (!liveMarquee) {
    activeLiveAnuncioSlotId = "";
  } else {
    const curEl = activeLiveAnuncioSlotId ? document.getElementById(activeLiveAnuncioSlotId) : null;
    if (!curEl || curEl.value.trim() !== liveMarquee) {
      activeLiveAnuncioSlotId = MARQUEE_IDS.find(id => {
        const el = document.getElementById(id);
        return el && el.value.trim() === liveMarquee;
      }) || "";
    }
  }

  const liveNoteTxt = (liveState.stageKind === "note" ? String(liveState.text || "").trim() : "");
  if (!liveNoteTxt) {
    activeLiveNotaSlotId = "";
  } else {
    const curEl = activeLiveNotaSlotId ? document.getElementById(activeLiveNotaSlotId) : null;
    if (!curEl || curEl.value.trim() !== liveNoteTxt) {
      activeLiveNotaSlotId = NOTE_IDS.find(id => {
        const el = document.getElementById(id);
        return el && el.value.trim() === liveNoteTxt;
      }) || "";
    }
  }

  MARQUEE_IDS.forEach(id => {
    const isLive = Boolean(activeLiveAnuncioSlotId && activeLiveAnuncioSlotId === id);
    const row = document.querySelector(`.note-slot-row[data-slot-id="${id}"]`);
    const btn = document.querySelector(`[data-send-marquee="${id}"]`);
    if (row) row.classList.toggle("is-live-slot", isLive);
    if (btn) {
      btn.classList.toggle("btn-brand", !isLive);
      btn.classList.toggle("btn-live-quit", isLive);
      btn.classList.remove("btn-live-active");
      btn.setAttribute("aria-pressed", isLive ? "true" : "false");
      btn.textContent = isLive ? "Quitar del Visor" : "Proyectar";
      btn.title = isLive
        ? "Quitar este anuncio de la cinta inferior del Visor"
        : "Proyectar este anuncio en la cinta inferior del Visor";
    }
  });

  NOTE_IDS.forEach(id => {
    const isLive = Boolean(activeLiveNotaSlotId && activeLiveNotaSlotId === id);
    const row = document.querySelector(`.note-slot-row[data-slot-id="${id}"]`);
    const btn = document.querySelector(`[data-send-note="${id}"]`);
    if (row) row.classList.toggle("is-live-slot", isLive);
    if (btn) {
      btn.classList.toggle("btn-brand", !isLive);
      btn.classList.toggle("btn-live-quit", isLive);
      btn.classList.remove("btn-live-active");
      btn.setAttribute("aria-pressed", isLive ? "true" : "false");
      btn.textContent = isLive ? "Quitar del Visor" : "Proyectar";
      btn.title = isLive
        ? "Quitar esta nota del centro del Visor"
        : "Proyectar esta nota en el centro del Visor";
    }
  });
}

[...NOTE_IDS, ...MARQUEE_IDS].forEach(id => {
  const el = document.getElementById(id);
  if (el) {
    el.addEventListener("input", e => {
      saveSettings({ [id]: e.target.value });
      syncNotesAnunciosLiveUi();
    });
  }
});
document.querySelectorAll("[data-send-note]").forEach(btn => {
  btn.addEventListener("click", () => {
    const slotId = btn.dataset.sendNote;
    if (activeLiveNotaSlotId === slotId && liveState.stageKind === "note" && liveState.text) {
      clearTextStage({ allowUndo: true });
      return;
    }
    const val = (document.getElementById(slotId)?.value || "").trim();
    if (!val) return showToast("Escribe un texto en la nota antes de proyectar");
    activeLiveNotaSlotId = slotId;
    liveState.text = val;
    liveState.ref = "";
    clearStageNextMeta();
    liveState.stageKind = "note";
    liveState.stageTitle = "Nota en vivo";
    broadcastState();
  });
});
document.querySelectorAll("[data-send-marquee]").forEach(btn => {
  btn.addEventListener("click", () => {
    const slotId = btn.dataset.sendMarquee;
    if (activeLiveAnuncioSlotId === slotId && liveState.anuncio) {
      clearMarquee({ allowUndo: true });
      return;
    }
    const val = (document.getElementById(slotId)?.value || "").trim();
    if (!val) return showToast("Escribe un anuncio antes de proyectar");
    activeLiveAnuncioSlotId = slotId;
    liveState.anuncio = val;
    broadcastState();
  });
});
function clearTextStage(opts = {}) {
  const allowUndo = Boolean(opts && opts.allowUndo);
  const hadText = Boolean((liveState.text || "").trim());
  const prevSnap = hadText ? {
    text: liveState.text,
    ref: liveState.ref,
    stageKind: liveState.stageKind,
    stageTitle: liveState.stageTitle,
    nextText: liveState.nextText,
    nextRef: liveState.nextRef,
    nextSlideUrl: liveState.nextSlideUrl,
    ctx: liveState.ctx ? { ...liveState.ctx } : {},
    notaSlot: activeLiveNotaSlotId
  } : null;

  liveState.text = "";
  liveState.ref = "";
  activeLiveNotaSlotId = "";
  savedBeforePresText = null;
  clearStageNextMeta();
  if (typeof stopBibleVerseAudio === "function") stopBibleVerseAudio();
  if (typeof outlineState !== "undefined") {
    outlineState.activePointIdx = -1;
    document.querySelectorAll("#outlinePointsContainer .stanza-card.active").forEach(el => el.classList.remove("active"));
  }
  broadcastState();
  if (allowUndo && prevSnap) {
    showToast("Texto quitado del Visor", false, {
      actionLabel: "Deshacer",
      duration: 5500,
      onAction: () => {
        liveState.text = prevSnap.text;
        liveState.ref = prevSnap.ref;
        liveState.stageKind = prevSnap.stageKind;
        liveState.stageTitle = prevSnap.stageTitle;
        liveState.nextText = prevSnap.nextText;
        liveState.nextRef = prevSnap.nextRef;
        liveState.nextSlideUrl = prevSnap.nextSlideUrl;
        liveState.ctx = prevSnap.ctx;
        activeLiveNotaSlotId = prevSnap.notaSlot || "";
        broadcastState();
        showToast("Texto restaurado en el Visor");
      }
    });
  }
}
function clearMarquee(opts = {}) {
  const allowUndo = opts !== false && Boolean(!opts || opts.allowUndo !== false);
  const prevAnuncio = String(liveState.anuncio || "").trim();
  const prevSlot = activeLiveAnuncioSlotId;
  liveState.anuncio = "";
  activeLiveAnuncioSlotId = "";
  broadcastState();
  if (allowUndo && prevAnuncio) {
    showToast("Anuncio ocultado del Visor", false, {
      actionLabel: "Deshacer",
      duration: 5500,
      onAction: () => {
        liveState.anuncio = prevAnuncio;
        activeLiveAnuncioSlotId = prevSlot || "";
        broadcastState();
        showToast("Anuncio restaurado en el Visor");
      }
    });
  } else {
    showToast("Anuncios ocultados");
  }
}
document.querySelectorAll("[data-clear-marquee]").forEach(btn => btn.addEventListener("click", () => clearMarquee({ allowUndo: true })));
document.getElementById("btnClearAllMarquee")?.addEventListener("click", () => clearMarquee({ allowUndo: true }));
document.getElementById("btnClearActiveNote")?.addEventListener("click", () => clearTextStage({ allowUndo: true }));
document.querySelectorAll("[data-clear-field]").forEach(btn => {
  btn.addEventListener("click", async () => {
    const id = btn.dataset.clearField;
    const el = document.getElementById(id);
    if (!el) return;
    const prevVal = el.value;
    if (!prevVal) return;
    el.value = "";
    await saveSettings({ [id]: "" }, true);
    showToast("Texto borrado", false, {
      actionLabel: "Deshacer",
      duration: 5500,
      onAction: async () => {
        el.value = prevVal;
        await saveSettings({ [id]: prevVal }, true);
        showToast("Texto restaurado");
      }
    });
  });
});
document.getElementById("btnEmptyAllNotes")?.addEventListener("click", async () => {
  const prev = {};
  let hadAny = false;
  const patch = {};
  NOTE_IDS.forEach(id => {
    const el = document.getElementById(id);
    const val = el ? el.value : "";
    if (val) hadAny = true;
    prev[id] = val;
    if (el) el.value = "";
    patch[id] = "";
  });
  await saveSettings(patch, true);
  showToast(
    "Todos los cuadros de notas fueron vaciados",
    false,
    hadAny
      ? {
          actionLabel: "Deshacer",
          duration: 6000,
          onAction: async () => {
            NOTE_IDS.forEach(id => {
              const el = document.getElementById(id);
              if (el) el.value = prev[id] || "";
            });
            syncNoteSlotVisibility("nota");
            await saveSettings(prev, true);
            showToast("Notas restauradas");
          }
        }
      : null
  );
});
document.getElementById("btnEmptyAllAnuncios")?.addEventListener("click", async () => {
  const prev = {};
  let hadAny = false;
  const patch = {};
  MARQUEE_IDS.forEach(id => {
    const el = document.getElementById(id);
    const val = el ? el.value : "";
    if (val) hadAny = true;
    prev[id] = val;
    if (el) el.value = "";
    patch[id] = "";
  });
  await saveSettings(patch, true);
  showToast(
    "Todos los cuadros de anuncios fueron vaciados",
    false,
    hadAny
      ? {
          actionLabel: "Deshacer",
          duration: 6000,
          onAction: async () => {
            MARQUEE_IDS.forEach(id => {
              const el = document.getElementById(id);
              if (el) el.value = prev[id] || "";
            });
            syncNoteSlotVisibility("anuncio");
            await saveSettings(prev, true);
            showToast("Anuncios restaurados");
          }
        }
      : null
  );
});
document.getElementById("marqueeSpeedRange").addEventListener("input", e => {
  liveState.anuncioSpeed = e.target.value;
  document.getElementById("marqueeSpeedVal").textContent = e.target.value + "s";
  broadcastState();
});

// ============================================================
// RELOJ EN VIVO, CUENTA REGRESIVA Y CRONÓMETRO (MODO NOTAS Y ANUNCIOS)
// ============================================================
let timerUiTab = "clock";

function formatTimerConsoleMs(totalMs, ceilMode = true) {
  const secs = ceilMode ? Math.max(0, Math.ceil(totalMs / 1000)) : Math.max(0, Math.floor(totalMs / 1000));
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  const pad = n => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function getCountdownConfiguredMs() {
  const m = Math.max(0, Number(document.getElementById("timerMinInput")?.value || 0));
  const s = Math.max(0, Math.min(59, Number(document.getElementById("timerSecInput")?.value || 0)));
  return (m * 60 + s) * 1000;
}

function setTimerUiTab(tab) {
  timerUiTab = tab || "clock";
  document.querySelectorAll("#timerModeGroup [data-timer-tab]").forEach(btn => {
    const active = btn.dataset.timerTab === timerUiTab;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  const pClock = document.getElementById("timerClockPane");
  const pDown = document.getElementById("timerCountdownPane");
  const pStop = document.getElementById("timerStopwatchPane");
  if (pClock) pClock.hidden = timerUiTab !== "clock";
  if (pDown) pDown.hidden = timerUiTab !== "countdown";
  if (pStop) pStop.hidden = timerUiTab !== "stopwatch";
  updateConsoleTimerPreview();
}

function getTimerTargetLabel(target) {
  return target === "letrador" ? "Letrador (Púlpito)" : "Pantalla Principal";
}

function stopActiveTimerFromControl() {
  const wasTarget = liveState.timerTarget === "letrador" ? "Letrador" : "Visor";
  liveState.timerMode = "off";
  liveState.timerRunning = false;
  liveState.timerTargetTs = 0;
  liveState.timerStartTs = 0;
  liveState.timerPausedMs = 0;
  syncTimerModuleUi();
  broadcastState();
  showToast(`Reloj / Temporizador quitado del ${wasTarget}`);
}

function syncTimerModuleUi() {
  const mode = String(liveState.timerMode || "off");
  const isActive = mode && mode !== "off";
  const target = liveState.timerTarget === "letrador" ? "letrador" : "visor";
  const quitLabel = target === "letrador" ? "Quitar del Letrador" : "Quitar del Visor";
  const badge = document.getElementById("timerLiveBadge");
  if (badge) {
    badge.textContent = isActive
      ? (target === "letrador" ? "● Solo Letrador" : "● En Visor")
      : "Inactivo";
    badge.classList.toggle("badge-live-emerald", isActive);
  }
  const btnClock = document.getElementById("btnTimerProjectClock");
  if (btnClock) {
    const clockLive = mode === "clock";
    btnClock.classList.toggle("btn-brand", !clockLive);
    btnClock.classList.toggle("btn-live-quit", clockLive);
    btnClock.setAttribute("aria-pressed", clockLive ? "true" : "false");
    btnClock.textContent = clockLive ? quitLabel : "🕒 Proyectar Reloj";
    btnClock.title = clockLive ? quitLabel : "Proyectar reloj en vivo";
  }
  const btnCdStart = document.getElementById("btnTimerCountdownStart");
  if (btnCdStart) {
    const cdLive = mode === "countdown";
    btnCdStart.classList.toggle("btn-brand", !cdLive);
    btnCdStart.classList.toggle("btn-live-quit", cdLive);
    btnCdStart.setAttribute("aria-pressed", cdLive ? "true" : "false");
    btnCdStart.textContent = cdLive ? quitLabel : "▶ Iniciar y Proyectar";
    btnCdStart.title = cdLive ? quitLabel : "Iniciar cuenta atrás y proyectar";
  }
  const btnCdPause = document.getElementById("btnTimerCountdownPause");
  if (btnCdPause) {
    const cdLive = mode === "countdown";
    const cdPaused = cdLive && !liveState.timerRunning && Number(liveState.timerPausedMs || 0) > 0;
    btnCdPause.disabled = !cdLive;
    btnCdPause.textContent = cdPaused ? "▶ Reanudar" : "⏸ Pausar";
  }
  const btnSwStart = document.getElementById("btnStopwatchStart");
  if (btnSwStart) {
    const swLive = mode === "stopwatch";
    btnSwStart.classList.toggle("btn-brand", !swLive);
    btnSwStart.classList.toggle("btn-live-quit", swLive);
    btnSwStart.setAttribute("aria-pressed", swLive ? "true" : "false");
    btnSwStart.textContent = swLive ? quitLabel : "▶ Iniciar y Proyectar";
    btnSwStart.title = swLive ? quitLabel : "Iniciar cronómetro y proyectar";
  }
  const btnSwPause = document.getElementById("btnStopwatchPause");
  if (btnSwPause) {
    const swLive = mode === "stopwatch";
    const swPaused = swLive && !liveState.timerRunning && Number(liveState.timerPausedMs || 0) > 0;
    btnSwPause.disabled = !swLive;
    btnSwPause.textContent = swPaused ? "▶ Reanudar" : "⏸ Pausar";
  }
  const place = liveState.timerPlacement === "center" ? "center" : "corner";
  document.querySelectorAll("#timerPlacementGroup [data-timer-place]").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.timerPlace === place);
  });
  const cornerVal = ["top-left", "top-right", "bottom-left", "bottom-right"].includes(liveState.timerCorner)
    ? liveState.timerCorner
    : "top-right";
  const cornerGroup = document.getElementById("timerCornerGroup");
  if (cornerGroup) cornerGroup.hidden = place !== "corner";
  document.querySelectorAll("#timerCornerGroup [data-timer-corner]").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.timerCorner === cornerVal);
  });
  const lblEl = document.getElementById("timerLabelInput");
  if (lblEl && document.activeElement !== lblEl) lblEl.value = liveState.timerLabel || "";
  const t24 = document.getElementById("timerClock24hToggle");
  if (t24) t24.checked = liveState.timerClock24h === "1" || liveState.timerClock24h === true;
  const tSize = document.getElementById("timerSizeRange");
  const tSizeVal = document.getElementById("timerSizeVal");
  const pct = String(liveState.timerSizePct || "100");
  if (tSize) tSize.value = pct;
  if (tSizeVal) tSizeVal.textContent = `${pct}%`;
  updateConsoleTimerPreview();
}

document.getElementById("timerSizeRange")?.addEventListener("input", e => {
  const val = String(e.target.value || "100");
  liveState.timerSizePct = val;
  const lbl = document.getElementById("timerSizeVal");
  if (lbl) lbl.textContent = `${val}%`;
  broadcastState();
  saveSettings({ timerSizePct: val });
});

function updateConsoleTimerPreview() {
  if (document.hidden || (typeof currentScreenId === "string" && currentScreenId !== "not")) return;
  const out = document.getElementById("timerConsoleReadout");
  const lbl = document.getElementById("timerReadoutModeLabel");
  if (!out || !lbl) return;
  const activeMode = String(liveState.timerMode || "off");
  const effectiveMode = activeMode !== "off" ? activeMode : timerUiTab;
  const targetTxt = liveState.timerTarget === "letrador" ? "Letrador" : "Visor";

  if (effectiveMode === "clock") {
    const now = new Date();
    const use24 = liveState.timerClock24h === "1" || liveState.timerClock24h === true;
    out.textContent = use24
      ? now.toLocaleTimeString("es-SV", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })
      : now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true });
    lbl.textContent = activeMode === "clock" ? `Reloj proyectándose en ${targetTxt}` : "Vista previa · Reloj";
  } else if (effectiveMode === "countdown") {
    const remMs = activeMode === "countdown"
      ? (liveState.timerRunning && Number(liveState.timerTargetTs || 0) > 0
          ? Math.max(0, Number(liveState.timerTargetTs) - Date.now())
          : Math.max(0, Number(liveState.timerPausedMs || 0)))
      : getCountdownConfiguredMs();
    out.textContent = formatTimerConsoleMs(remMs, true);
    lbl.textContent = activeMode === "countdown"
      ? (liveState.timerRunning ? `Cuenta regresiva activa en ${targetTxt}` : `Cuenta regresiva en pausa (${targetTxt})`)
      : "Vista previa · Cuenta regresiva";
  } else {
    const elMs = activeMode === "stopwatch"
      ? (liveState.timerRunning && Number(liveState.timerStartTs || 0) > 0
          ? Math.max(0, Date.now() - Number(liveState.timerStartTs))
          : Math.max(0, Number(liveState.timerPausedMs || 0)))
      : 0;
    out.textContent = formatTimerConsoleMs(elMs, false);
    lbl.textContent = activeMode === "stopwatch"
      ? (liveState.timerRunning ? `Cronómetro en marcha en ${targetTxt}` : `Cronómetro en pausa (${targetTxt})`)
      : "Vista previa · Cronómetro";
  }
}

setInterval(updateConsoleTimerPreview, 250);

let timerTargetCallback = null;
const timerTargetDialogEl = document.getElementById("timerTargetDialog");
if (timerTargetDialogEl) {
  const finishTimerTargetChoice = choice => {
    timerTargetDialogEl.close(choice);
  };
  document.getElementById("btnTimerPickLetrador")?.addEventListener("click", () => finishTimerTargetChoice("letrador"));
  document.getElementById("btnTimerPickVisor")?.addEventListener("click", () => finishTimerTargetChoice("visor"));
  document.getElementById("btnTimerTargetCancel")?.addEventListener("click", () => finishTimerTargetChoice("cancel"));
  if (!("closedBy" in HTMLDialogElement.prototype)) {
    const outsideDlg = (e, dlg) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    timerTargetDialogEl.addEventListener("pointerdown", e => { pressedOutside = outsideDlg(e, timerTargetDialogEl); });
    timerTargetDialogEl.addEventListener("pointerup", e => { if (pressedOutside && outsideDlg(e, timerTargetDialogEl)) timerTargetDialogEl.close("cancel"); });
  }
  timerTargetDialogEl.addEventListener("close", () => {
    const chosen = timerTargetDialogEl.returnValue;
    timerTargetDialogEl.returnValue = "";
    const cb = timerTargetCallback;
    timerTargetCallback = null;
    if ((chosen === "letrador" || chosen === "visor") && typeof cb === "function") {
      cb(chosen);
    }
  });
}

function promptTimerTarget(modeName, onChosen) {
  if (!timerTargetDialogEl || typeof timerTargetDialogEl.showModal !== "function") {
    onChosen(liveState.timerTarget === "letrador" ? "letrador" : "visor");
    return;
  }
  const titleEl = document.getElementById("timerTargetDialogTitle");
  const descEl = document.getElementById("timerTargetDialogDesc");
  if (titleEl) titleEl.textContent = `¿A dónde deseas enviar ${modeName}?`;
  if (descEl) {
    descEl.textContent = `Elige una sola pantalla para mostrar ${modeName} en vivo (luego puedes cambiar entre Letrador y Visor sin reiniciar):`;
  }
  timerTargetCallback = onChosen;
  timerTargetDialogEl.returnValue = "";
  if (!timerTargetDialogEl.open) timerTargetDialogEl.showModal();
}

document.querySelectorAll("#timerModeGroup [data-timer-tab]").forEach(btn => {
  btn.addEventListener("click", () => setTimerUiTab(btn.dataset.timerTab));
});

document.querySelectorAll("#timerPlacementGroup [data-timer-place]").forEach(btn => {
  btn.addEventListener("click", () => {
    liveState.timerPlacement = btn.dataset.timerPlace === "center" ? "center" : "corner";
    syncTimerModuleUi();
    if (liveState.timerMode && liveState.timerMode !== "off") broadcastState();
  });
});

document.querySelectorAll("#timerCornerGroup [data-timer-corner]").forEach(btn => {
  btn.addEventListener("click", () => {
    const c = btn.dataset.timerCorner;
    liveState.timerCorner = ["top-left", "top-right", "bottom-left", "bottom-right"].includes(c) ? c : "top-right";
    syncTimerModuleUi();
    saveSettings({ timerCorner: liveState.timerCorner });
    if (liveState.timerMode && liveState.timerMode !== "off") broadcastState();
  });
});

let timerLabelDebounce = null;
document.getElementById("timerLabelInput")?.addEventListener("input", e => {
  liveState.timerLabel = e.target.value || "";
  clearTimeout(timerLabelDebounce);
  timerLabelDebounce = setTimeout(() => {
    if (liveState.timerMode && liveState.timerMode !== "off") broadcastState();
  }, 180);
});

document.getElementById("timerClock24hToggle")?.addEventListener("change", e => {
  liveState.timerClock24h = e.target.checked ? "1" : "0";
  updateConsoleTimerPreview();
  if (liveState.timerMode === "clock") broadcastState();
});

document.getElementById("btnTimerProjectClock")?.addEventListener("click", () => {
  if (liveState.timerMode === "clock") {
    stopActiveTimerFromControl();
    return;
  }
  const applyClock = target => {
    liveState.timerTarget = target === "letrador" ? "letrador" : "visor";
    liveState.timerMode = "clock";
    liveState.timerRunning = true;
    liveState.timerTargetTs = 0;
    liveState.timerStartTs = 0;
    liveState.timerPausedMs = 0;
    liveState.timerLabel = (document.getElementById("timerLabelInput")?.value || "").trim();
    syncTimerModuleUi();
    broadcastState();
    showToast(`Reloj proyectado en ${getTimerTargetLabel(liveState.timerTarget)}`);
  };
  promptTimerTarget("el Reloj", applyClock);
});

document.querySelectorAll("#timerPresetsGroup [data-timer-preset]").forEach(btn => {
  btn.addEventListener("click", () => {
    const secs = Math.max(10, Number(btn.dataset.timerPreset || 300));
    const minEl = document.getElementById("timerMinInput");
    const secEl = document.getElementById("timerSecInput");
    if (minEl) minEl.value = String(Math.floor(secs / 60));
    if (secEl) secEl.value = String(secs % 60);
    if (liveState.timerMode === "countdown") {
      liveState.timerRunning = false;
      liveState.timerTargetTs = 0;
      liveState.timerPausedMs = secs * 1000;
      broadcastState();
      syncTimerModuleUi();
    }
    updateConsoleTimerPreview();
  });
});

document.getElementById("btnTimerCountdownStart")?.addEventListener("click", () => {
  if (liveState.timerMode === "countdown") {
    stopActiveTimerFromControl();
    return;
  }
  const applyCountdown = target => {
    const ms = Math.max(1000, getCountdownConfiguredMs());
    liveState.timerTarget = target === "letrador" ? "letrador" : "visor";
    liveState.timerMode = "countdown";
    liveState.timerRunning = true;
    liveState.timerTargetTs = Date.now() + ms;
    liveState.timerStartTs = 0;
    liveState.timerPausedMs = ms;
    liveState.timerLabel = (document.getElementById("timerLabelInput")?.value || "").trim();
    syncTimerModuleUi();
    broadcastState();
    showToast(`Cuenta atrás iniciada en ${getTimerTargetLabel(liveState.timerTarget)}`);
  };
  promptTimerTarget("la Cuenta atrás", applyCountdown);
});

document.getElementById("btnTimerCountdownPause")?.addEventListener("click", () => {
  if (liveState.timerMode !== "countdown") return;
  if (liveState.timerRunning) {
    const rem = Number(liveState.timerTargetTs || 0) > 0
      ? Math.max(0, Number(liveState.timerTargetTs) - Date.now())
      : Math.max(0, Number(liveState.timerPausedMs || 0));
    liveState.timerRunning = false;
    liveState.timerTargetTs = 0;
    liveState.timerPausedMs = rem;
  } else {
    const rem = Math.max(1000, Number(liveState.timerPausedMs || getCountdownConfiguredMs()));
    liveState.timerRunning = true;
    liveState.timerTargetTs = Date.now() + rem;
    liveState.timerPausedMs = rem;
  }
  syncTimerModuleUi();
  broadcastState();
});

document.getElementById("btnTimerCountdownReset")?.addEventListener("click", () => {
  const ms = Math.max(0, getCountdownConfiguredMs());
  liveState.timerRunning = false;
  liveState.timerTargetTs = 0;
  liveState.timerPausedMs = ms;
  if (liveState.timerMode === "countdown") broadcastState();
  syncTimerModuleUi();
});

document.getElementById("btnStopwatchStart")?.addEventListener("click", () => {
  if (liveState.timerMode === "stopwatch") {
    stopActiveTimerFromControl();
    return;
  }
  const applyStopwatch = target => {
    liveState.timerTarget = target === "letrador" ? "letrador" : "visor";
    liveState.timerMode = "stopwatch";
    liveState.timerRunning = true;
    liveState.timerStartTs = Date.now();
    liveState.timerTargetTs = 0;
    liveState.timerPausedMs = 0;
    liveState.timerLabel = (document.getElementById("timerLabelInput")?.value || "").trim();
    syncTimerModuleUi();
    broadcastState();
    showToast(`Cronómetro iniciado en ${getTimerTargetLabel(liveState.timerTarget)}`);
  };
  promptTimerTarget("el Cronómetro", applyStopwatch);
});

document.getElementById("btnStopwatchPause")?.addEventListener("click", () => {
  if (liveState.timerMode !== "stopwatch") return;
  if (liveState.timerRunning) {
    const elapsed = Number(liveState.timerStartTs || 0) > 0
      ? Math.max(0, Date.now() - Number(liveState.timerStartTs))
      : Math.max(0, Number(liveState.timerPausedMs || 0));
    liveState.timerRunning = false;
    liveState.timerStartTs = 0;
    liveState.timerPausedMs = elapsed;
  } else {
    const elapsed = Math.max(0, Number(liveState.timerPausedMs || 0));
    liveState.timerRunning = true;
    liveState.timerStartTs = Date.now() - elapsed;
    liveState.timerTargetTs = 0;
  }
  syncTimerModuleUi();
  broadcastState();
});

document.getElementById("btnStopwatchReset")?.addEventListener("click", () => {
  liveState.timerRunning = false;
  liveState.timerStartTs = 0;
  liveState.timerPausedMs = 0;
  if (liveState.timerMode === "stopwatch") broadcastState();
  syncTimerModuleUi();
});

document.getElementById("btnTimerHide")?.addEventListener("click", stopActiveTimerFromControl);

// ============================================================
// BIBLIAS EN LÍNEA (CONSULTA AL VUELO CON CACHÉ + DESCARGA OFFLINE)
// ============================================================
const onlineBibleDialog = document.getElementById("onlineBibleDialog");
const onlineLookupVersion = document.getElementById("onlineLookupVersion");
const onlineLookupQuery = document.getElementById("onlineLookupQuery");
const btnClearOnlineLookup = document.getElementById("btnClearOnlineLookup");
const onlineLookupResults = document.getElementById("onlineLookupResults");
const onlineLookupStatus = document.getElementById("onlineLookupStatus");
const onlineVersionFilter = document.getElementById("onlineVersionFilter");
const dbOnlineSearchInput = document.getElementById("dbOnlineSearchInput");
const btnClearDbOnlineSearch = document.getElementById("btnClearDbOnlineSearch");
const dbOnlineSearchNotice = document.getElementById("dbOnlineSearchNotice");
let cachedOnlineCatalog = [];
let onlineDlgTradition = "open";
let dbOnlineTradition = "open";
let apiBibleState = { configured: false, key_hint: "", bibles: [], error: "" };
let yvpState = { configured: false, key_hint: "", bibles: [], error: "" };

function _runApiBibleFums(fums) {
  if (!fums) return;
  if (fums.fumsJsInclude && !document.querySelector(`script[src="${fums.fumsJsInclude}"]`)) {
    const sc = document.createElement("script");
    sc.src = fums.fumsJsInclude;
    sc.async = true;
    document.head.appendChild(sc);
  }
  if (fums.fumsId && window.fumsData && Array.isArray(window.fumsData)) {
    window.fumsData.push(["trackView", fums.fumsId]);
  }
}

function updateApiBibleUiBadges() {
  const badge = document.getElementById("dbApiBibleStatusBadge");
  const cfgBtn = document.getElementById("btnDbApiBibleConfig");
  const dlgBtn = document.getElementById("btnDlgApiBibleConfig");
  const discApiBtn = document.getElementById("btnDisconnectApiBibleKey");
  const discYvpBtn = document.getElementById("btnDisconnectYvpKey");
  const yvpCount = (yvpState.bibles || []).length;
  const apiCount = (apiBibleState.bibles || []).length;
  const anyConf = Boolean(yvpState.configured || apiBibleState.configured);
  if (anyConf) {
    const parts = [];
    if (yvpState.configured) parts.push(`✨ YVP (${yvpCount})`);
    if (apiBibleState.configured) parts.push(`🔑 API.Bible (${apiCount})`);
    const label = parts.join(" · ");
    if (badge) {
      badge.textContent = label;
      badge.className = "badge badge-brand";
    }
    if (cfgBtn) cfgBtn.textContent = "🔑 Configurar llaves";
    if (dlgBtn) dlgBtn.textContent = label;
  } else {
    if (badge) {
      badge.textContent = "Llaves: Sin conectar";
      badge.className = "badge";
    }
    if (cfgBtn) cfgBtn.textContent = "🔑 Conectar Biblias gratis";
    if (dlgBtn) dlgBtn.textContent = "🔑 Conectar Biblias gratis";
  }
  if (discApiBtn) discApiBtn.hidden = !apiBibleState.configured;
  if (discYvpBtn) discYvpBtn.hidden = !yvpState.configured;
}

async function loadApiBibleStatus(refresh = false) {
  const qs = refresh ? "?refresh=1" : "";
  try {
    const [yvpRes, apiRes] = await Promise.all([
      api(`/api/bibles/yvp/status${qs}`).catch(() => yvpState),
      api(`/api/bibles/apibible/status${qs}`).catch(() => apiBibleState)
    ]);
    yvpState = yvpRes || { configured: false, key_hint: "", bibles: [], error: "" };
    apiBibleState = apiRes || { configured: false, key_hint: "", bibles: [], error: "" };
    updateApiBibleUiBadges();
  } catch (err) {}
  return apiBibleState;
}

function switchWizardProviderTab(provider = "yvp") {
  const isApi = provider === "apibible";
  const tabYvp = document.getElementById("tabYvpWizard");
  const tabApi = document.getElementById("tabApiBibleWizard");
  const panYvp = document.getElementById("panelYvpWizard");
  const panApi = document.getElementById("panelApiBibleWizard");
  if (tabYvp) {
    tabYvp.classList.toggle("active", !isApi);
    tabYvp.setAttribute("aria-selected", !isApi ? "true" : "false");
  }
  if (tabApi) {
    tabApi.classList.toggle("active", isApi);
    tabApi.setAttribute("aria-selected", isApi ? "true" : "false");
  }
  if (panYvp) panYvp.hidden = isApi;
  if (panApi) panApi.hidden = !isApi;
}

function renderWizardProviderStatus(st, statusBox, providerLabel, emptyMsg) {
  if (!statusBox) return;
  if (st.configured) {
    const listTxt = (st.bibles || []).map(b => `${b.abbr || b.name}`).join(", ");
    statusBox.className = st.error ? "api-wizard-status is-err" : "api-wizard-status is-ok";
    statusBox.textContent = st.error
      ? `Llave guardada (${st.key_hint}), aviso al consultar ${providerLabel}: ${st.error}`
      : `✅ Conectada con tu llave (${st.key_hint}). Traducciones listas (${(st.bibles || []).length}): ${listTxt || `revisa tus licencias en ${providerLabel}`}.`;
  } else {
    statusBox.className = "api-wizard-status";
    statusBox.textContent = emptyMsg;
  }
}

async function openApiBibleWizardDialog(preferredTab = "yvp") {
  const dlg = document.getElementById("apiBibleWizardDialog");
  if (!dlg) return;
  switchWizardProviderTab(preferredTab === "apibible" ? "apibible" : "yvp");
  dlg.showModal();
  [
    ["yvpKeyInput", "btnToggleYvpKeyVis"],
    ["apiBibleKeyInput", "btnToggleApiBibleKeyVis"]
  ].forEach(([inId, btnId]) => {
    const inp = document.getElementById(inId);
    const btn = document.getElementById(btnId);
    if (inp) { inp.value = ""; inp.type = "password"; }
    if (btn) { btn.textContent = "Mostrar"; btn.setAttribute("aria-pressed", "false"); }
  });
  await loadApiBibleStatus(true);
  renderWizardProviderStatus(
    yvpState,
    document.getElementById("yvpWizardStatus"),
    "YouVersion Platform",
    "Aún no has conectado una App Key de YouVersion Platform en este equipo."
  );
  renderWizardProviderStatus(
    apiBibleState,
    document.getElementById("apiBibleWizardStatus"),
    "API.Bible",
    "Aún no has conectado una llave de API.Bible en este equipo. Sigue los 3 pasos arriba para obtenerla gratis ($0)."
  );
}

async function loadOnlineBiblesCatalogData(force = false) {
  if (!force && cachedOnlineCatalog.length) return cachedOnlineCatalog;
  cachedOnlineCatalog = await api("/api/bibles/online/catalog");
  return cachedOnlineCatalog;
}

async function searchOnlineBibles(q = "", tradition = "open") {
  const qClean = String(q || "").trim();
  const mode = (tradition === "open" && qClean.length > 0) ? "all" : (tradition || "open");
  try {
    return await api(`/api/bibles/online/search?q=${encodeURIComponent(qClean)}&mode=${encodeURIComponent(mode)}`);
  } catch (err) {
    const fallback = await loadOnlineBiblesCatalogData(false);
    return { items: fallback, total: fallback.length, notice: "" };
  }
}

function syncInstallLookupButton() {
  const btn = document.getElementById("btnInstallFromLookupDialog");
  const note = document.getElementById("onlineEditionRestrictionNote");
  if (!onlineLookupVersion) return;
  const opt = onlineLookupVersion.options[onlineLookupVersion.selectedIndex];
  const hasVal = Boolean(opt && opt.value);
  const fullDl = opt ? opt.dataset.fullDownload !== "0" : true;
  const tier = opt ? (opt.dataset.licenseTier || "open") : "open";
  const holder = opt ? (opt.dataset.holder || "") : "";
  if (btn) btn.hidden = !hasVal || !fullDl;
  if (note) {
    if (!fullDl && hasVal) {
      if (tier === "yvp") {
        note.textContent = `✨ YouVersion Oficial (${holder || "Licenciada"}) · Solo por capítulo (caché 14 días)`;
      } else if (tier === "apibible") {
        note.textContent = `🔑 API.Bible (${holder || "Licenciada"}) · Solo por capítulo (caché 14 días)`;
      } else {
        note.textContent = `${holder || "© Derechos reservados"} · Solo por capítulo (caché 14 días)`;
      }
      note.hidden = false;
    } else {
      note.textContent = "";
      note.hidden = true;
    }
  }
  if (!fullDl && hasVal && onlineLookupStatus && onlineLookupStatus.textContent.includes("capítulo completo")) {
    onlineLookupStatus.textContent = `${holder || "Edición editorial"}: se muestra el capítulo completo y se guarda temporalmente 14 días (sin descarga completa).`;
  }
}

async function loadOnlineCachedChaptersChips() {
  const wrap = document.getElementById("onlineCachedChipsWrap");
  const bar = document.getElementById("onlineCachedChipsBar");
  if (!wrap || !bar) return;
  try {
    const res = await api("/api/bibles/online/cached");
    const items = res.items || [];
    bar.innerHTML = "";
    if (!items.length) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    items.slice(0, 12).forEach(it => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "btn btn-sm";
      chip.textContent = `${it.abbr} · ${it.book_name} ${it.chapter}`;
      chip.title = `${it.name} (${it.verse_count} versículos · expira en ${it.expires_in_days || 14} días)`;
      chip.setAttribute("aria-label", `Abrir ${it.book_name} ${it.chapter} (${it.abbr}) desde caché temporal`);
      chip.addEventListener("click", async () => {
        if (onlineVersionFilter) onlineVersionFilter.value = "";
        onlineDlgTradition = "all";
        document.querySelectorAll("#onlineDlgTraditionBar [data-dlg-tradition]").forEach(b => {
          b.classList.toggle("active", b.dataset.dlgTradition === "all");
        });
        await populateOnlineDialogVersions(it.source_ref);
        if (onlineLookupVersion && onlineLookupVersion.value !== it.source_ref) {
          const opt = document.createElement("option");
          opt.value = it.source_ref;
          opt.textContent = `${it.name} (${it.abbr}) · Solo capítulo`;
          opt.dataset.fullDownload = it.full_download ? "1" : "0";
          opt.dataset.licenseTier = it.full_download ? "open" : (it.provider === "yvp" ? "yvp" : "copyright_temp");
          opt.dataset.holder = it.copyright_holder || "";
          onlineLookupVersion.prepend(opt);
          onlineLookupVersion.value = it.source_ref;
          syncInstallLookupButton();
        }
        if (onlineLookupQuery) {
          onlineLookupQuery.value = `${it.book_name} ${it.chapter}`;
          syncOnlineClearBtn();
        }
        await runOnlineBibleLookup();
      });
      bar.appendChild(chip);
    });
  } catch (err) {
    wrap.hidden = true;
  }
}

async function populateOnlineDialogVersions(preferredRef = "") {
  if (!onlineLookupVersion) return;
  const q = onlineVersionFilter ? onlineVersionFilter.value.trim() : "";
  const prev = preferredRef || onlineLookupVersion.value;
  onlineLookupVersion.disabled = true;
  onlineLookupVersion.innerHTML = '<option value="">Cargando versiones...</option>';
  try {
    const res = await searchOnlineBibles(q, onlineDlgTradition);
    const list = res.items || [];
    if (!list.length) {
      const noKeys = onlineDlgTradition === "apibible" && !yvpState.configured && !apiBibleState.configured;
      onlineLookupVersion.innerHTML = `<option value="">${noKeys ? "Conecta primero YouVersion o API.Bible ↑" : "Sin versiones para ese filtro"}</option>`;
      syncInstallLookupButton();
      if (res.notice) onlineLookupStatus.textContent = res.notice;
      return;
    }
    onlineLookupVersion.innerHTML = list.map(item => {
      const tier = item.license_tier || (item.full_download === false ? "copyright_temp" : "open");
      const modeTag = item.installed
        ? " · ✓ Offline"
        : (tier === "yvp"
          ? " · ✨ YVP"
          : (tier === "apibible" ? " · 🔑 API" : (item.full_download === false ? ` · ${item.copyright_holder || "© Capítulo"}` : " · 🟢 Libre")));
      const abbrTxt = String(item.abbr || "").trim();
      const rawName = String(item.name || abbrTxt || "").trim();
      const shortName = rawName.length > 30
        ? `${rawName.slice(0, 29).replace(/\s+\S*$/, "") || rawName.slice(0, 28)}…`
        : rawName;
      const baseTitle = abbrTxt && !shortName.toUpperCase().includes(abbrTxt.toUpperCase())
        ? `${abbrTxt} — ${shortName}`
        : `${shortName}${abbrTxt && shortName.length <= 20 ? ` (${abbrTxt})` : ""}`;
      const holderAttr = escapeHtmlLite(item.copyright_holder || "");
      return `<option value="${escapeHtmlLite(item.ref_id)}" data-full-download="${item.full_download === false ? "0" : "1"}" data-license-tier="${escapeHtmlLite(tier)}" data-holder="${holderAttr}">${escapeHtmlLite(baseTitle)}${escapeHtmlLite(modeTag)}</option>`;
    }).join("");
    if (preferredRef && list.some(i => i.ref_id === preferredRef)) {
      onlineLookupVersion.value = preferredRef;
    } else if (prev && list.some(i => i.ref_id === prev)) {
      onlineLookupVersion.value = prev;
    }
    syncInstallLookupButton();
    if (res.notice) onlineLookupStatus.textContent = res.notice;
  } catch (err) {
    onlineLookupVersion.innerHTML = '<option value="">Error al cargar catálogo</option>';
    onlineLookupStatus.textContent = "No se pudo cargar el catálogo en línea.";
  } finally {
    onlineLookupVersion.disabled = false;
  }
}

async function openOnlineBibleDialog(preferredRef = "", preferredQuery = "") {
  if (!onlineBibleDialog) return;
  onlineBibleDialog.showModal();
  onlineLookupStatus.textContent = "Se muestra el capítulo completo resaltando tu cita. En ediciones © se guarda en caché temporal (14 días).";
  const cpBar = document.getElementById("onlineLookupCopyrightBar");
  if (cpBar) { cpBar.hidden = true; cpBar.textContent = ""; }
  if (preferredRef) {
    if (onlineVersionFilter) onlineVersionFilter.value = "";
    onlineDlgTradition = "all";
    document.querySelectorAll("#onlineDlgTraditionBar [data-dlg-tradition]").forEach(b => {
      b.classList.toggle("active", b.dataset.dlgTradition === "all");
    });
  }
  loadApiBibleStatus().catch(() => {});
  await Promise.all([
    populateOnlineDialogVersions(preferredRef),
    loadOnlineCachedChaptersChips()
  ]);
  if (preferredRef && onlineLookupVersion && onlineLookupVersion.value !== preferredRef) {
    try {
      const cRes = await api("/api/bibles/online/cached");
      const found = (cRes.items || []).find(it => it.source_ref === preferredRef);
      if (found) {
        const opt = document.createElement("option");
        opt.value = found.source_ref;
        opt.textContent = `${found.name} (${found.abbr}) · Solo capítulo`;
        opt.dataset.fullDownload = found.full_download ? "1" : "0";
        opt.dataset.licenseTier = found.full_download ? "open" : "copyright_temp";
        opt.dataset.holder = found.copyright_holder || "";
        onlineLookupVersion.prepend(opt);
        onlineLookupVersion.value = found.source_ref;
        syncInstallLookupButton();
      }
    } catch (e) {}
  }
  if (preferredQuery && onlineLookupQuery) {
    onlineLookupQuery.value = preferredQuery;
    syncOnlineClearBtn();
    await runOnlineBibleLookup();
    return;
  }
  onlineLookupQuery.focus();
}

let dlgVersionFilterTimer = null;
if (onlineVersionFilter) {
  onlineVersionFilter.addEventListener("input", () => {
    clearTimeout(dlgVersionFilterTimer);
    dlgVersionFilterTimer = setTimeout(() => populateOnlineDialogVersions(), 180);
  });
  onlineVersionFilter.addEventListener("keydown", e => {
    if (e.key === "Enter") {
      e.preventDefault();
      populateOnlineDialogVersions();
    }
  });
}
if (onlineLookupVersion) {
  onlineLookupVersion.addEventListener("change", syncInstallLookupButton);
}
document.querySelectorAll("#onlineDlgTraditionBar [data-dlg-tradition]").forEach(btn => {
  btn.addEventListener("click", () => {
    onlineDlgTradition = btn.dataset.dlgTradition || "open";
    document.querySelectorAll("#onlineDlgTraditionBar [data-dlg-tradition]").forEach(b => b.classList.toggle("active", b === btn));
    populateOnlineDialogVersions();
  });
});
document.getElementById("btnDlgApiBibleConfig")?.addEventListener("click", () => openApiBibleWizardDialog());

function syncOnlineClearBtn() {
  if (btnClearOnlineLookup) btnClearOnlineLookup.hidden = !onlineLookupQuery.value.length;
}
if (onlineLookupQuery) {
  onlineLookupQuery.addEventListener("input", syncOnlineClearBtn);
  onlineLookupQuery.addEventListener("keydown", e => {
    if (e.key === "Enter") {
      e.preventDefault();
      runOnlineBibleLookup();
    }
  });
}
if (btnClearOnlineLookup) {
  btnClearOnlineLookup.addEventListener("click", () => {
    onlineLookupQuery.value = "";
    syncOnlineClearBtn();
    onlineLookupQuery.focus();
  });
}
if (document.getElementById("closeOnlineBibleBtn")) {
  document.getElementById("closeOnlineBibleBtn").addEventListener("click", () => onlineBibleDialog.close());
}

async function runOnlineBibleLookup() {
  const refId = onlineLookupVersion.value;
  const q = onlineLookupQuery.value.trim();
  const cpBar = document.getElementById("onlineLookupCopyrightBar");
  if (!refId || !q) return showToast("Elige versión y escribe una cita (ej. Juan 3:16)", true);
  onlineLookupStatus.textContent = "Consultando capítulo completo (caché temporal o en línea)...";
  onlineLookupResults.innerHTML = `<p style="margin:auto;color:var(--text-muted);">Cargando capítulo completo...</p>`;
  if (cpBar) { cpBar.hidden = true; cpBar.textContent = ""; }
  try {
    const data = await api(`/api/bibles/online/lookup?ref=${encodeURIComponent(refId)}&q=${encodeURIComponent(q)}`);
    if (data.mode === "search_refs") {
      const matches = data.matches || [];
      onlineLookupResults.innerHTML = "";
      if (!matches.length) {
        onlineLookupStatus.textContent = `Sin coincidencias para "${q}" en ${data.abbr}.`;
        onlineLookupResults.innerHTML = `<p style="margin:auto;color:var(--text-muted);">No se encontraron versículos con "${escapeHtmlLite(q)}" en ${escapeHtmlLite(data.name)}.</p>`;
        return;
      }
      onlineLookupStatus.textContent = `${data.name} (${data.abbr}) · ${matches.length} coincidencias encontradas para "${q}". Haz clic para abrir el capítulo completo:`;
      matches.forEach(m => {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "stanza-card";
        card.style.textAlign = "left";
        card.innerHTML = `<div class="stanza-label"><span>${escapeHtmlLite(m.label)} (${escapeHtmlLite(data.abbr)})</span><span>Abrir capítulo completo →</span></div><div>Haz clic para cargar ${escapeHtmlLite(m.label)} resaltando el versículo en contexto</div>`;
        card.addEventListener("click", () => {
          onlineLookupQuery.value = m.query || m.label;
          syncOnlineClearBtn();
          runOnlineBibleLookup();
        });
        onlineLookupResults.appendChild(card);
      });
      return;
    }
    const verses = data.verses || [];
    const fStart = Number(data.focus_start || 0);
    const fEnd = Number(data.focus_end || fStart || 0);
    const daysLeft = Number(data.expires_in_days || 14);
    const isOpen = data.license_tier === "open" || Boolean(data.full_download);
    const srcLabel = data.from_cache
      ? (isOpen ? "Caché offline SQLite." : `Caché temporal de culto (expira en ${daysLeft} días · <500 versículos).`)
      : (isOpen ? "Consultado en línea y guardado offline." : `Consultado por capítulo único (caché temporal de ${daysLeft} días).`);
    onlineLookupStatus.textContent = `${data.name} (${data.abbr}) · ${data.book_name} ${data.chapter} (${verses.length} versículos) — ${srcLabel}`;
    if (cpBar) {
      const cpTxt = data.copyright || (!isOpen && data.copyright_holder ? `${data.copyright_holder} · Uso ministerial sin fines de lucro (atribución obligatoria en proyección).` : "");
      if (cpTxt) {
        cpBar.textContent = `⚖️ Atribución editorial: ${cpTxt}`;
        cpBar.hidden = false;
      } else {
        cpBar.hidden = true;
      }
    }
    if (data.provider === "apibible" && data.fums) {
      _runApiBibleFums(data.fums);
    }
    onlineLookupResults.innerHTML = "";
    if (!verses.length) {
      onlineLookupResults.innerHTML = `<p style="margin:auto;color:var(--text-muted);">No se encontraron versículos para esa cita.</p>`;
      return;
    }
    let firstFocusCard = null;
    verses.forEach((v, vIdx) => {
      const isFocus = Boolean(fStart && Number(v.verse) >= fStart && Number(v.verse) <= fEnd);
      const card = document.createElement("button");
      card.type = "button";
      card.className = "stanza-card" + (isFocus ? " is-focus-verse" : "");
      card.style.textAlign = "left";
      const focusBadge = isFocus ? ` <span class="badge badge-brand">Cita buscada</span>` : "";
      card.innerHTML = `<div class="stanza-label"><span>${escapeHtmlLite(v.book_name)} ${v.chapter}:${v.verse} (${escapeHtmlLite(data.abbr)})${focusBadge}</span><span>Clic para proyectar</span></div><div>${escapeHtmlLite(v.text)}</div>`;
      if (isFocus && !firstFocusCard) firstFocusCard = card;
      card.addEventListener("click", () => {
        onlineLookupResults.querySelectorAll(".stanza-card").forEach(el => el.classList.remove("active"));
        card.classList.add("active");
        const nextV = verses[vIdx + 1] || null;
        liveState.text = v.text;
        liveState.ref = `${v.book_name} ${v.chapter}:${v.verse} (${data.abbr})`;
        liveState.stageKind = "bible";
        liveState.stageTitle = `${v.book_name} ${v.chapter} (${data.abbr})`;
        liveState.nextText = nextV ? nextV.text : "";
        liveState.nextRef = nextV ? `v. ${nextV.verse}` : "";
        liveState.nextSlideUrl = "";
        broadcastState();
        showToast(`Proyectando ${liveState.ref}`);
        if (bibleAudioState.enabled) {
          speakBibleVerseOnClick({
            source_ref: data.source_ref || `online:${refId}`,
            book_id: Number(v.book_id || 0),
            book_name: v.book_name || data.book_name || "",
            chapter: Number(v.chapter || data.chapter || 0),
            verse: Number(v.verse || 0),
            text: v.text,
          }, -1);
        }
      });
      onlineLookupResults.appendChild(card);
    });
    if (firstFocusCard) {
      requestAnimationFrame(() => firstFocusCard.scrollIntoView({ block: "center", behavior: "smooth" }));
    }
    if (!data.from_cache) {
      loadOnlineCachedChaptersChips();
    }
  } catch (err) {
    onlineLookupStatus.textContent = err.message || "Sin conexión a internet.";
    onlineLookupResults.innerHTML = `<p style="margin:auto;color:#dc2626;text-align:center;">${escapeHtmlLite(err.message || "No se pudo consultar en línea. Tus Biblias locales siguen disponibles sin internet.")}</p>`;
  }
}
if (document.getElementById("btnRunOnlineLookup")) {
  document.getElementById("btnRunOnlineLookup").addEventListener("click", runOnlineBibleLookup);
}
if (document.getElementById("btnInstallFromLookupDialog")) {
  document.getElementById("btnInstallFromLookupDialog").addEventListener("click", async () => {
    const refId = onlineLookupVersion.value;
    if (!refId) return;
    const btn = document.getElementById("btnInstallFromLookupDialog");
    btn.disabled = true;
    btn.textContent = "Descargando Biblia completa...";
    try {
      const res = await api("/api/bibles/online/install", { method: "POST", body: JSON.stringify({ ref_id: refId }) });
      showToast(`Biblia "${res.bible.name}" instalada para uso 100% sin internet (${res.bible.verse_count} versículos)`);
      await loadBiblesList();
      setActiveBible(res.bible.id);
      if (bibleState.booksLoaded) await loadBibleBooks();
      onlineBibleDialog.close();
    } catch (err) {
      showToast(err.message, true);
      onlineLookupStatus.textContent = err.message;
    } finally {
      btn.disabled = false;
      btn.textContent = "Descargar versión completa offline";
    }
  });
}

// ============================================================
// GESTIÓN BD: BIBLIAS, ONLINE OFFLINE, CANCIONEROS, BIBLIOTECA Y PLANTILLAS
// ============================================================
document.querySelectorAll(".db-tab-btn").forEach(btn => {
  btn.addEventListener("click", () => openDbTab(btn.dataset.dbTab));
});

let pendingBibleUpload = null;
let pendingSongbookUpload = null;

async function renderOnlineBiblesCatalog() {
  const grid = document.getElementById("dbOnlineCatalogList");
  if (!grid) return;
  const q = dbOnlineSearchInput ? dbOnlineSearchInput.value.trim() : "";
  if (btnClearDbOnlineSearch) btnClearDbOnlineSearch.hidden = !q.length;
  grid.innerHTML = `<p style="color:var(--text-muted);font-size:12.5px;">Cargando catálogo...</p>`;
  try {
    const res = await searchOnlineBibles(q, dbOnlineTradition);
    const catalog = res.items || [];
    if (dbOnlineSearchNotice) {
      const hasCopyrightResults = catalog.some(it => it.license_tier === "copyright_temp");
      const noticeMsg = res.notice || (hasCopyrightResults
        ? "ℹ️ Las ediciones con etiqueta © tienen derechos reservados: no permiten descarga completa offline, pero puedes proyectar capítulo por capítulo (caché temporal de 14 días) o conectar gratis API.Bible Starter."
        : "");
      if (noticeMsg) {
        dbOnlineSearchNotice.textContent = noticeMsg;
        dbOnlineSearchNotice.hidden = false;
      } else {
        dbOnlineSearchNotice.textContent = "";
        dbOnlineSearchNotice.hidden = true;
      }
    }
    grid.innerHTML = "";
    if (!catalog.length) {
      if (dbOnlineTradition === "apibible" && !yvpState.configured && !apiBibleState.configured) {
        const emptyBox = document.createElement("div");
        emptyBox.className = "online-catalog-empty";
        emptyBox.innerHTML = `<strong>✨ Conecta gratis YouVersion Platform o API.Bible Starter</strong>
          <span style="font-size:12.5px;color:var(--text-muted);">Habilita oficialmente <strong>NVI</strong>, <strong>NBLA</strong>, <strong>LBLA</strong> y <strong>AMP</strong> con <code>platform.youversion.com</code> ($0) o <strong>NTV</strong> con <code>api.bible/sign-up/starter</code> ($0) para proyectar capítulo por capítulo con atribución automática.</span>`;
        const wizBtn = document.createElement("button");
        wizBtn.type = "button";
        wizBtn.className = "btn btn-brand btn-sm";
        wizBtn.textContent = "🔑 Abrir asistente guiado (YouVersion / API.Bible)";
        wizBtn.addEventListener("click", () => openApiBibleWizardDialog("yvp"));
        emptyBox.appendChild(wizBtn);
        grid.appendChild(emptyBox);
        return;
      }
      grid.innerHTML = `<p style="color:var(--text-muted);font-size:12.5px;grid-column:1/-1;">No se encontraron versiones con "${escapeHtmlLite(q || dbOnlineTradition)}". Prueba buscando otra sigla (ej. <strong>NVI</strong>, <strong>NBLA</strong>, <strong>LBLA</strong>, <strong>RVR1977</strong>, <strong>RV1909</strong>) o pega un enlace de <code>bible.com</code>.</p>`;
      return;
    }
    catalog.forEach(item => {
      const card = document.createElement("div");
      card.className = "online-catalog-card";
      const tier = item.license_tier || (item.full_download === false ? "copyright_temp" : "open");
      let pillClass = "license-pill license-pill--open";
      let pillText = "🟢 Libre distribución · 66 libros offline";
      if (tier === "yvp") {
        pillClass = "license-pill license-pill--yvp";
        pillText = `✨ YouVersion Platform · ${item.copyright_holder || "Oficial (capítulos)"}`;
      } else if (tier === "apibible") {
        pillClass = "license-pill license-pill--apibible";
        pillText = `🔑 Tu API.Bible · ${item.copyright_holder || "Licenciada (capítulos)"}`;
      } else if (tier !== "open" || item.full_download === false) {
        pillClass = "license-pill license-pill--copyright";
        pillText = `${item.copyright_holder || "© Derechos reservados"} · Solo por capítulo`;
      }

      const top = document.createElement("div");
      top.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:6px;">
        <strong style="font-size:13px;">${escapeHtmlLite(item.name)}</strong>
        <span class="badge ${item.installed ? "badge-brand" : ""}">${item.installed ? "Offline lista" : escapeHtmlLite(item.abbr)}</span>
      </div>
      <div><span class="${pillClass}">${escapeHtmlLite(pillText)}</span></div>
      <div style="font-size:11.5px;color:var(--text-muted);margin-top:5px;">${escapeHtmlLite(item.notes || "")}</div>`;

      const foot = document.createElement("div");
      foot.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:4px;";
      const srcSpan = document.createElement("span");
      srcSpan.style.cssText = "font-size:11px;color:var(--text-soft);";
      srcSpan.textContent = item.provider === "yvp"
        ? "Fuente: YouVersion API oficial"
        : (item.provider === "apibible" ? "Fuente: API.Bible oficial" : `Fuente: ${item.provider}`);

      const actBtn = document.createElement("button");
      actBtn.type = "button";
      if (item.full_download !== false) {
        actBtn.className = item.installed ? "btn btn-sm" : "btn btn-brand btn-sm";
        actBtn.textContent = item.installed ? "Actualizar copia offline" : "Descargar offline";
        actBtn.setAttribute("aria-label", `${item.installed ? "Actualizar" : "Descargar"} ${item.name} (${item.abbr}) offline`);
        actBtn.addEventListener("click", async () => {
          actBtn.disabled = true;
          actBtn.textContent = "Descargando...";
          try {
            const dlRes = await api("/api/bibles/online/install", {
              method: "POST",
              body: JSON.stringify({ ref_id: item.ref_id })
            });
            showToast(`Biblia "${dlRes.bible.name}" lista sin internet (${dlRes.bible.verse_count} versículos)`);
            await loadBiblesList();
            if (bibleState.booksLoaded) await loadBibleBooks();
            await refreshDbManagement();
            await renderOnlineBiblesCatalog();
          } catch (err) {
            showToast(err.message, true);
            actBtn.disabled = false;
            actBtn.textContent = item.installed ? "Actualizar copia offline" : "Descargar offline";
          }
        });
      } else {
        actBtn.className = "btn btn-sm";
        actBtn.textContent = "Consultar capítulo";
        actBtn.setAttribute("aria-label", `Consultar capítulo en ${item.name} (${item.abbr})`);
        actBtn.addEventListener("click", () => openOnlineBibleDialog(item.ref_id));
      }

      foot.append(srcSpan, actBtn);
      card.append(top, foot);
      grid.appendChild(card);
    });
  } catch (err) {
    grid.innerHTML = `<p style="color:#dc2626;">Error cargando catálogo: ${escapeHtmlLite(err.message)}</p>`;
  }
}

let dbOnlineSearchTimer = null;
if (dbOnlineSearchInput) {
  dbOnlineSearchInput.addEventListener("input", () => {
    if (btnClearDbOnlineSearch) btnClearDbOnlineSearch.hidden = !dbOnlineSearchInput.value.length;
    clearTimeout(dbOnlineSearchTimer);
    dbOnlineSearchTimer = setTimeout(() => renderOnlineBiblesCatalog(), 200);
  });
  dbOnlineSearchInput.addEventListener("keydown", e => {
    if (e.key === "Enter") {
      e.preventDefault();
      renderOnlineBiblesCatalog();
    }
  });
}
if (btnClearDbOnlineSearch) {
  btnClearDbOnlineSearch.addEventListener("click", () => {
    dbOnlineSearchInput.value = "";
    btnClearDbOnlineSearch.hidden = true;
    renderOnlineBiblesCatalog();
    dbOnlineSearchInput.focus();
  });
}
document.querySelectorAll("#dbOnlineTraditionBar [data-db-tradition]").forEach(btn => {
  btn.addEventListener("click", () => {
    dbOnlineTradition = btn.dataset.dbTradition || "open";
    document.querySelectorAll("#dbOnlineTraditionBar [data-db-tradition]").forEach(b => b.classList.toggle("active", b === btn));
    renderOnlineBiblesCatalog();
  });
});

document.getElementById("btnDbApiBibleConfig")?.addEventListener("click", () => openApiBibleWizardDialog("yvp"));
document.getElementById("closeApiBibleWizardBtn")?.addEventListener("click", () => document.getElementById("apiBibleWizardDialog")?.close());
document.getElementById("tabYvpWizard")?.addEventListener("click", () => switchWizardProviderTab("yvp"));
document.getElementById("tabApiBibleWizard")?.addEventListener("click", () => switchWizardProviderTab("apibible"));

function setupCopyBtn(btnId, textId) {
  document.getElementById(btnId)?.addEventListener("click", async () => {
    const txt = document.getElementById(textId)?.textContent?.trim() || "";
    if (!txt) return;
    try {
      await navigator.clipboard.writeText(txt);
      showToast("Descripción copiada para pegar en el formulario");
    } catch (err) {
      showToast("Copia manualmente el texto del recuadro", true);
    }
  });
}
function setupKeyVisToggle(inputId, btnId) {
  document.getElementById(btnId)?.addEventListener("click", () => {
    const inp = document.getElementById(inputId);
    const btn = document.getElementById(btnId);
    if (!inp || !btn) return;
    const show = inp.type === "password";
    inp.type = show ? "text" : "password";
    btn.textContent = show ? "Ocultar" : "Mostrar";
    btn.setAttribute("aria-pressed", show ? "true" : "false");
  });
}
function bindBibleKeyForm(cfg) {
  document.getElementById(cfg.formId)?.addEventListener("submit", async e => {
    e.preventDefault();
    const inp = document.getElementById(cfg.inputId);
    const saveBtn = document.getElementById(cfg.saveBtnId);
    const statusBox = document.getElementById(cfg.statusId);
    const rawKey = (inp?.value || "").trim();
    if (!rawKey) {
      if (statusBox) {
        statusBox.className = "api-wizard-status is-err";
        statusBox.textContent = `Pega tu clave de ${cfg.label} primero antes de conectar.`;
      }
      inp?.focus();
      return;
    }
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = `Validando con ${cfg.label}...`; }
    try {
      const res = await api(cfg.endpoint, {
        method: "POST",
        body: JSON.stringify({ [cfg.payloadKey]: rawKey })
      });
      const st = {
        configured: Boolean(res.configured),
        key_hint: res.key_hint || "",
        bibles: res.bibles || [],
        error: res.error || ""
      };
      cfg.setState(st);
      updateApiBibleUiBadges();
      renderWizardProviderStatus(st, statusBox, cfg.label, "");
      if (inp) inp.value = "";
      showToast(`${cfg.label} conectada (${st.bibles.length} traducciones)`);
      await renderOnlineBiblesCatalog();
      if (onlineBibleDialog?.open) await populateOnlineDialogVersions();
    } catch (err) {
      if (statusBox) {
        statusBox.className = "api-wizard-status is-err";
        statusBox.textContent = `❌ ${err.message || `No se pudo validar tu clave con ${cfg.label}.`}`;
      }
      showToast(err.message || `Clave de ${cfg.label} inválida`, true);
    } finally {
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = "Probar y Conectar"; }
    }
  });
  document.getElementById(cfg.disconnectBtnId)?.addEventListener("click", async () => {
    const statusBox = document.getElementById(cfg.statusId);
    try {
      await api(cfg.endpoint, { method: "POST", body: JSON.stringify({ clear: true }) });
      cfg.setState({ configured: false, key_hint: "", bibles: [], error: "" });
      updateApiBibleUiBadges();
      if (statusBox) {
        statusBox.className = "api-wizard-status";
        statusBox.textContent = `Llave de ${cfg.label} desconectada y eliminada de config.json.`;
      }
      showToast(`Llave de ${cfg.label} desconectada`);
      await renderOnlineBiblesCatalog();
      if (onlineBibleDialog?.open) await populateOnlineDialogVersions();
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

setupCopyBtn("btnCopyYvpDesc", "yvpSuggestedDescText");
setupCopyBtn("btnCopyApiBibleDesc", "apiBibleSuggestedDescText");
setupKeyVisToggle("yvpKeyInput", "btnToggleYvpKeyVis");
setupKeyVisToggle("apiBibleKeyInput", "btnToggleApiBibleKeyVis");
bindBibleKeyForm({
  formId: "yvpWizardForm",
  inputId: "yvpKeyInput",
  saveBtnId: "btnSaveYvpKey",
  disconnectBtnId: "btnDisconnectYvpKey",
  statusId: "yvpWizardStatus",
  endpoint: "/api/bibles/yvp/config",
  payloadKey: "app_key",
  label: "YouVersion Platform",
  setState: s => { yvpState = s; }
});
bindBibleKeyForm({
  formId: "apiBibleWizardForm",
  inputId: "apiBibleKeyInput",
  saveBtnId: "btnSaveApiBibleKey",
  disconnectBtnId: "btnDisconnectApiBibleKey",
  statusId: "apiBibleWizardStatus",
  endpoint: "/api/bibles/apibible/config",
  payloadKey: "api_key",
  label: "API.Bible",
  setState: s => { apiBibleState = s; }
});

document.getElementById("btnRefreshOnlineCatalog").addEventListener("click", async () => {
  await loadApiBibleStatus(true);
  await renderOnlineBiblesCatalog();
});

document.getElementById("btnGoDbOnlineBibles")?.addEventListener("click", () => {
  openDbTab("online");
});
document.getElementById("btnOpenOnlineFromDb")?.addEventListener("click", () => {
  openScreen("marco");
  openOnlineBibleDialog();
});
document.getElementById("btnClearOnlineBibleCache")?.addEventListener("click", async () => {
  const ok = await openConfirmModal({
    title: "Vaciar caché de Biblias en Línea",
    message: "¿Eliminar todos los capítulos guardados temporalmente en caché offline? Podrás volver a descargarlos al consultar cada pasaje con Internet.",
    confirmLabel: "Vaciar caché"
  });
  if (!ok) return;
  try {
    await api("/api/bibles/online/cached?all=1", { method: "DELETE" });
    showToast("Caché de capítulos en línea vaciada");
    refreshDbManagement();
    if (onlineBibleDialog?.open) loadOnlineCachedChaptersChips();
  } catch (err) {
    showToast(err.message, true);
  }
});

async function refreshDbManagement() {
  const [bibles, sbs, status, libFiles, onlineCacheRes] = await Promise.all([
    api("/api/bibles?include_hidden=1"),
    api("/api/songbooks?include_hidden=1"),
    api("/api/db/status"),
    api("/api/library/files"),
    api("/api/bibles/online/cached").catch(() => ({ items: [] }))
  ]);

  const bBox = document.getElementById("dbBiblesList");
  bBox.innerHTML = "";
  bibles.forEach(b => {
    const isVis = b.is_visible !== 0;
    const row = document.createElement("div");
    row.className = "db-item-row" + (isVis ? "" : " is-hidden-item");

    const info = document.createElement("div");
    info.innerHTML = `<div><strong>${b.name} (${b.abbr})</strong> ${b.is_default ? '<span class="badge badge-brand">Principal</span>' : ""}</div>
      <div style="font-size:11.5px;color:var(--text-muted);">${Number(b.verse_count || 0).toLocaleString()} versículos · ${b.source_kind === "online-full" ? "En línea (Offline)" : "Local"}</div>`;

    const acts = document.createElement("div");
    acts.style.cssText = "display:flex;gap:6px;align-items:center;flex-wrap:wrap;";

    const visBtn = document.createElement("button");
    visBtn.type = "button";
    visBtn.className = "switch-pill";
    visBtn.setAttribute("role", "switch");
    visBtn.setAttribute("aria-checked", isVis ? "true" : "false");
    visBtn.innerHTML = `<span class="switch-dot"></span><span>${isVis ? "Visible" : "Oculta"}</span>`;
    visBtn.title = isVis ? "Ocultar de la vista de la app sin borrar del disco ni la BD" : "Mostrar nuevamente en la app";
    visBtn.addEventListener("click", async () => {
      try {
        await api(`/api/bibles/${b.id}/visibility`, {
          method: "POST",
          body: JSON.stringify({ is_visible: !isVis })
        });
        await loadBiblesList();
        if (bibleState.booksLoaded) await loadBibleBooks();
        refreshDbManagement();
        showToast(isVis ? `"${b.abbr}" ocultada de la app` : `"${b.abbr}" visible nuevamente`);
      } catch (err) {
        showToast(err.message, true);
      }
    });
    acts.appendChild(visBtn);

    if (!b.is_default && isVis) {
      const defBtn = document.createElement("button");
      defBtn.type = "button";
      defBtn.className = "btn btn-sm";
      defBtn.textContent = "Usar principal";
      defBtn.addEventListener("click", async () => {
        await api("/api/bibles/default", { method: "POST", body: JSON.stringify({ id: b.id }) });
        await loadBiblesList();
        refreshDbManagement();
      });
      acts.appendChild(defBtn);
    }

    const expJson = document.createElement("a");
    expJson.className = "btn btn-sm";
    expJson.href = `/api/bibles/${b.id}/export?format=json`;
    expJson.textContent = "JSON";
    expJson.title = "Descargar copia portable .json";
    acts.appendChild(expJson);

    const expCsv = document.createElement("a");
    expCsv.className = "btn btn-sm";
    expCsv.href = `/api/bibles/${b.id}/export?format=csv`;
    expCsv.textContent = "CSV";
    expCsv.title = "Descargar copia en hoja de cálculo .csv";
    acts.appendChild(expCsv);

    if (!b.is_default) {
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn btn-danger btn-sm";
      delBtn.textContent = "Eliminar BD";
      delBtn.addEventListener("click", async () => {
        const accepted = await openConfirmModal({
          title: "Eliminar Biblia de la BD",
          message: `¿Quitar "${b.name}" de SQLite? (Se guardará respaldo portátil previo en biblioteca/biblias/ para re-importarla cuando quieras).`,
          confirmLabel: "Eliminar BD"
        });
        if (!accepted) return;
        try {
          await api(`/api/bibles/${b.id}`, { method: "DELETE" });
          await loadBiblesList();
          if (bibleState.booksLoaded) await loadBibleBooks();
          refreshDbManagement();
          showToast(`Biblia "${b.name}" eliminada de SQLite (copia guardada en biblioteca/biblias/)`);
        } catch (err) {
          showToast(err.message, true);
        }
      });
      acts.appendChild(delBtn);
    }

    row.append(info, acts);
    bBox.appendChild(row);
  });

  // Capítulos cacheados en Biblias en Línea (online_bible_cache)
  const cacheBox = document.getElementById("dbOnlineCacheList");
  const clearCacheBtn = document.getElementById("btnClearOnlineBibleCache");
  const cachedItems = (onlineCacheRes && onlineCacheRes.items) || [];
  if (cacheBox) {
    cacheBox.innerHTML = "";
    if (clearCacheBtn) clearCacheBtn.hidden = cachedItems.length === 0;
    if (!cachedItems.length) {
      cacheBox.innerHTML = `<span style="font-size:12px;color:var(--text-soft);">Aún no hay capítulos en caché offline. Al consultar cualquier capítulo desde <em>Biblia → Buscar en Biblias En Línea</em> quedará aquí para reabrirlo sin Internet.</span>`;
    } else {
      cachedItems.forEach(it => {
        const row = document.createElement("div");
        row.className = "db-item-row";

        const info = document.createElement("div");
        const expDays = Number(it.expires_in_days || 14);
        const holderNote = it.full_download ? "Libre (sin expiración)" : `Expira en ${expDays} días · ${it.copyright_holder || "Solo lectura"}`;
        info.innerHTML = `<div><strong>${escapeHtmlLite(it.book_name)} ${it.chapter}</strong> <span class="badge">${escapeHtmlLite(it.abbr)}</span></div>
          <div style="font-size:11.5px;color:var(--text-muted);">${escapeHtmlLite(it.name)} · ${it.verse_count} versículos · ${escapeHtmlLite(holderNote)}</div>`;

        const acts = document.createElement("div");
        acts.style.cssText = "display:flex;gap:6px;align-items:center;flex-wrap:wrap;";

        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "btn btn-brand btn-sm";
        openBtn.textContent = "Abrir / Proyectar";
        openBtn.setAttribute("aria-label", `Abrir ${it.book_name} ${it.chapter} (${it.abbr}) desde caché`);
        openBtn.addEventListener("click", () => {
          openScreen("marco");
          openOnlineBibleDialog(it.source_ref, `${it.book_name} ${it.chapter}`);
        });
        acts.appendChild(openBtn);

        const rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.className = "btn btn-sm";
        rmBtn.textContent = "Quitar";
        rmBtn.setAttribute("aria-label", `Quitar ${it.book_name} ${it.chapter} (${it.abbr}) del caché`);
        rmBtn.addEventListener("click", async () => {
          try {
            await api(
              `/api/bibles/online/cached?source_ref=${encodeURIComponent(it.source_ref)}&book_id=${it.book_id}&chapter=${it.chapter}`,
              { method: "DELETE" }
            );
            showToast(`Capítulo "${it.book_name} ${it.chapter} (${it.abbr})" quitado de caché`);
            refreshDbManagement();
          } catch (err) {
            showToast(err.message, true);
          }
        });
        acts.appendChild(rmBtn);

        row.append(info, acts);
        cacheBox.appendChild(row);
      });
    }
  }

  // Cancioneros en Gestor BD
  const sbBox = document.getElementById("dbSongbooksList");
  sbBox.innerHTML = "";
  const existingSel = document.getElementById("impSbExistingSelect");
  const prevExisting = existingSel.value;
  existingSel.innerHTML = sbs.map(s => `<option value="${s.id}">${s.name} (${s.song_count})</option>`).join("");
  if (prevExisting && sbs.some(s => String(s.id) === prevExisting)) existingSel.value = prevExisting;

  sbs.forEach(s => {
    const isVis = s.is_visible !== 0;
    const row = document.createElement("div");
    row.className = "db-item-row" + (isVis ? "" : " is-hidden-item");

    const info = document.createElement("div");
    info.innerHTML = `<strong>${s.name}</strong> <span class="badge">${s.song_count} canciones</span>`;

    const acts = document.createElement("div");
    acts.style.cssText = "display:flex;gap:6px;align-items:center;flex-wrap:wrap;";

    const visBtn = document.createElement("button");
    visBtn.type = "button";
    visBtn.className = "switch-pill";
    visBtn.setAttribute("role", "switch");
    visBtn.setAttribute("aria-checked", isVis ? "true" : "false");
    visBtn.innerHTML = `<span class="switch-dot"></span><span>${isVis ? "Visible" : "Oculto"}</span>`;
    visBtn.addEventListener("click", async () => {
      try {
        await api(`/api/songbooks/${s.id}/visibility`, {
          method: "POST",
          body: JSON.stringify({ is_visible: !isVis })
        });
        if (songState.loaded) {
          await refreshSongbooksDropdown();
          await loadSongsList();
          await loadFavorites();
        }
        refreshDbManagement();
        showToast(isVis ? `Cancionero "${s.name}" oculto` : `Cancionero "${s.name}" visible`);
      } catch (err) {
        showToast(err.message, true);
      }
    });
    acts.appendChild(visBtn);

    const expCsv = document.createElement("a");
    expCsv.className = "btn btn-sm";
    expCsv.href = `/api/songbooks/${s.id}/export?format=csv`;
    expCsv.textContent = "CSV";
    acts.appendChild(expCsv);

    const expTxt = document.createElement("a");
    expTxt.className = "btn btn-sm";
    expTxt.href = `/api/songbooks/${s.id}/export?format=txt`;
    expTxt.textContent = "TXT";
    acts.appendChild(expTxt);

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-danger btn-sm";
    delBtn.textContent = "Eliminar BD";
    delBtn.addEventListener("click", async () => {
      const accepted = await openConfirmModal({
        title: "Eliminar Cancionero",
        message: `¿Eliminar "${s.name}" (${s.song_count} canciones) de la base de datos? (Se conservará respaldo en biblioteca/cancioneros/ para re-importarlo).`,
        confirmLabel: "Eliminar BD"
      });
      if (!accepted) return;
      try {
        await api(`/api/songbooks/${s.id}`, { method: "DELETE" });
        if (songState.loaded) {
          songState.activeSong = null;
          await refreshSongbooksDropdown();
          await loadSongsList();
          await loadFavorites();
        }
        refreshDbManagement();
        showToast(`Cancionero "${s.name}" eliminado (copia guardada en biblioteca/)`);
      } catch (err) {
        showToast(err.message, true);
      }
    });
    acts.appendChild(delBtn);

    row.append(info, acts);
    sbBox.appendChild(row);
  });

  // Archivos portátiles en biblioteca/biblias/ y biblioteca/cancioneros/
  const formatLibDisplay = rawName => {
    const extMatch = String(rawName || "").match(/\.([a-z0-9]+)$/i);
    const ext = extMatch ? extMatch[1].toUpperCase() : "";
    const stem = String(rawName || "").replace(/\.[a-z0-9]+$/i, "")
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    let pretty = stem
      .split(" ")
      .map((w, i) => {
        if (/^(rv\d+|rvr\d*|rva\d*|nvi|ntv|lbla|dhh\w*|tla\w*|btx|pdt|nbla|amp|nbv|nlt|niv|kjv|esv)$/i.test(w)) return w.toUpperCase();
        if (i > 0 && /^(de|del|la|las|el|los|y|en|para)$/i.test(w)) return w.toLowerCase();
        return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
      })
      .join(" ");
    pretty = pretty
      .replace(/\bAm Ricas\b/gi, "Américas")
      .replace(/\bAmericas\b/gi, "Américas")
      .replace(/\bTraducci N\b/gi, "Traducción")
      .replace(/\bCat Lica\b/gi, "Católica")
      .replace(/\bEspa Ol\b/gi, "Español")
      .replace(/\bB Blica\b/gi, "Bíblica")
      .replace(/\bContempor Nea\b/gi, "Contemporánea")
      .replace(/\bRevisi N\b/gi, "Revisión")
      .replace(/\bEdici N\b/gi, "Edición");
    return { pretty: pretty || rawName, ext };
  };

  const instAbbrSet = new Set(bibles.map(b => String(b.abbr || "").trim().toUpperCase()).filter(Boolean));
  const instFileSet = new Set(bibles.flatMap(b => [b.filename, b.local_file]).filter(Boolean).map(p => String(p).split(/[\\/]/).pop()));

  const libBBox = document.getElementById("libBiblesFilesList");
  const libBibles = libFiles.bibles || [];
  libBBox.innerHTML = "";
  if (!libBibles.length) {
    libBBox.innerHTML = `<span style="font-size:12px;color:var(--text-soft);">Aún no hay archivos en <code>biblioteca/biblias/</code>. Usa <em>Guardar copia en biblioteca/</em> arriba o importa una Biblia.</span>`;
  } else {
    libBibles.forEach(f => {
      const { pretty, ext } = formatLibDisplay(f.name);
      const abbrKey = String(f.abbr || "").trim().toUpperCase();
      const isInstalled = Boolean(f.installed) || (abbrKey && instAbbrSet.has(abbrKey)) || instFileSet.has(f.name);
      const item = document.createElement("div");
      item.className = "db-item-row";
      const lbl = document.createElement("span");
      lbl.title = f.name;
      lbl.innerHTML = `<strong>${pretty}</strong> ${ext ? `<span class="badge">${ext}</span> ` : ""}${isInstalled ? `<span class="badge badge-brand">Instalada</span> ` : ""}<small style="color:var(--text-muted);">(${f.size_kb} KB)</small>`;
      item.appendChild(lbl);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = isInstalled ? "btn btn-sm" : "btn btn-brand btn-sm";
      btn.textContent = isInstalled ? "Re-importar" : "Instalar";
      btn.setAttribute("aria-label", `${isInstalled ? "Re-importar" : "Instalar"} ${pretty}`);
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        btn.textContent = isInstalled ? "Re-importando..." : "Instalando...";
        try {
          const res = await api("/api/bibles/import", {
            method: "POST",
            body: JSON.stringify({ library_file: f.name })
          });
          showToast(`Biblia "${res.bible.name}" instalada (${res.bible.verse_count} versículos)`);
          await loadBiblesList();
          if (bibleState.booksLoaded) await loadBibleBooks();
          refreshDbManagement();
        } catch (err) {
          showToast(err.message, true);
          btn.disabled = false;
          btn.textContent = isInstalled ? "Re-importar" : "Instalar";
        }
      });
      item.appendChild(btn);
      libBBox.appendChild(item);
    });
  }

  const libSBox = document.getElementById("libSongbooksFilesList");
  const libSbs = libFiles.songbooks || [];
  libSBox.innerHTML = "";
  if (!libSbs.length) {
    libSBox.innerHTML = `<span style="font-size:12px;color:var(--text-soft);">Aún no hay archivos en <code>biblioteca/cancioneros/</code>. Usa <em>Guardar copia en biblioteca/</em> arriba o importa un cancionero.</span>`;
  } else {
    libSbs.forEach(f => {
      const { pretty, ext } = formatLibDisplay(f.name);
      const item = document.createElement("div");
      item.className = "db-item-row";
      const lbl = document.createElement("span");
      lbl.title = f.name;
      lbl.innerHTML = `<strong>${pretty}</strong> ${ext ? `<span class="badge">${ext}</span> ` : ""}<small style="color:var(--text-muted);">(${f.size_kb} KB)</small>`;
      item.appendChild(lbl);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm";
      btn.textContent = "Re-importar";
      btn.addEventListener("click", async () => {
        try {
          const targetMode = document.getElementById("impSbTargetMode").value;
          const targetSbId = Number(document.getElementById("impSbExistingSelect").value || 0);
          const res = await api("/api/songbooks/import", {
            method: "POST",
            body: JSON.stringify({
              library_file: f.name,
              target_mode: targetMode,
              target_songbook_id: targetSbId
            })
          });
          const info = res.result;
          showToast(`Importadas ${info.added} canciones en "${info.songbook_name}" (${info.skipped_duplicates} duplicadas omitidas)`);
          if (songState.loaded) {
            await refreshSongbooksDropdown();
            await loadSongsList();
          }
          refreshDbManagement();
        } catch (err) {
          showToast(err.message, true);
        }
      });
      item.appendChild(btn);
      libSBox.appendChild(item);
    });
  }

  const bCnt = status.visible_bibles ?? status.bibles;
  const sCnt = status.songs;
  document.getElementById("dbStatsLine").textContent =
    `${status.db_size_mb} MB · ${bCnt}/${status.bibles} ${status.bibles === 1 ? "Biblia" : "Biblias"} · ${status.visible_songbooks ?? status.songbooks}/${status.songbooks} cancioneros · ${sCnt.toLocaleString()} canciones`;
  const homeSum = document.getElementById("homeDbSummary");
  if (homeSum) {
    homeSum.textContent = formatHomeLibrarySummary(status);
  }
}

function formatHomeLibrarySummary(status) {
  const bCnt = Number(status.visible_bibles ?? status.bibles ?? 0);
  const sCnt = Number(status.songs ?? 0);
  const vCnt = Number(status.videos ?? status.medios ?? 0);
  const iCnt = Number(status.images ?? 0);
  const parts = [
    `${bCnt} ${bCnt === 1 ? "Biblia" : "Biblias"}`,
    `${sCnt.toLocaleString()} ${sCnt === 1 ? "canción" : "canciones"}`,
    `${vCnt.toLocaleString()} ${vCnt === 1 ? "video" : "videos"}`,
  ];
  if (iCnt > 0) {
    parts.push(`${iCnt.toLocaleString()} ${iCnt === 1 ? "imagen" : "imágenes"}`);
  }
  return parts.join(" · ");
}

document.getElementById("btnSyncLibrary").addEventListener("click", async () => {
  const btn = document.getElementById("btnSyncLibrary");
  btn.disabled = true;
  btn.textContent = "Respaldando...";
  try {
    const res = await api("/api/library/sync", { method: "POST", body: "{}" });
    showToast(`Respaldadas ${res.bibles_synced} Biblias y ${res.songbooks_synced} cancioneros en biblioteca/`);
    refreshDbManagement();
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Guardar copia en biblioteca/";
  }
});

// Pre-validación e importación de Biblia (.csv, .json, .xml, .bi)
document.getElementById("importBiFile").addEventListener("change", e => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const b64 = reader.result.split(",")[1];
      const res = await api("/api/bibles/import", {
        method: "POST",
        body: JSON.stringify({ filename: file.name, content_b64: b64, dry_run: true })
      });
      const pv = res.preview;
      pendingBibleUpload = { filename: file.name, content_b64: b64 };
      document.getElementById("impBiblePreviewTitle").textContent = `Pre-validación: ${pv.filename}`;
      document.getElementById("impBiblePreviewCount").textContent = `${pv.books_count} libros · ${pv.verse_count} versículos`;
      document.getElementById("impBibleNameInput").value = pv.name || "";
      document.getElementById("impBibleAbbrInput").value = pv.abbr || "";
      const sampleEl = document.getElementById("impBibleSample");
      sampleEl.innerHTML = (pv.sample || []).map(s => `<div>${s}</div>`).join("") +
        ((pv.warnings || []).length ? `<div style="color:#b45309;margin-top:4px;">${pv.warnings.join(" · ")}</div>` : "");
      document.getElementById("bibleImportPreview").hidden = false;
    } catch (err) {
      pendingBibleUpload = null;
      showToast(err.message, true);
    }
  };
  reader.readAsDataURL(file);
  e.target.value = "";
});

document.getElementById("btnCancelBibleImport").addEventListener("click", () => {
  pendingBibleUpload = null;
  document.getElementById("bibleImportPreview").hidden = true;
});

document.getElementById("btnConfirmBibleImport").addEventListener("click", async () => {
  if (!pendingBibleUpload) return;
  try {
    const res = await api("/api/bibles/import", {
      method: "POST",
      body: JSON.stringify({
        ...pendingBibleUpload,
        name: document.getElementById("impBibleNameInput").value.trim(),
        abbr: document.getElementById("impBibleAbbrInput").value.trim()
      })
    });
    pendingBibleUpload = null;
    document.getElementById("bibleImportPreview").hidden = true;
    showToast(`Biblia "${res.bible.name}" importada (${res.bible.verse_count} versículos)`);
    await loadBiblesList();
    if (bibleState.booksLoaded) await loadBibleBooks();
    refreshDbManagement();
  } catch (err) {
    showToast(err.message, true);
  }
});

// Importación masiva de Cancioneros (.csv, .txt, .json, .js)
document.getElementById("impSbTargetMode").addEventListener("change", e => {
  const isExist = e.target.value === "existing";
  document.getElementById("impSbNewNameWrap").hidden = isExist;
  document.getElementById("impSbExistingWrap").hidden = !isExist;
});

document.getElementById("importSongbookFile").addEventListener("change", e => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const b64 = reader.result.split(",")[1];
      const res = await api("/api/songbooks/import", {
        method: "POST",
        body: JSON.stringify({ filename: file.name, content_b64: b64, dry_run: true })
      });
      const pv = res.preview;
      pendingSongbookUpload = { filename: file.name, content_b64: b64 };
      document.getElementById("impSbPreviewTitle").textContent = `Archivo válido: ${pv.filename}`;
      document.getElementById("impSbPreviewCount").textContent = `${pv.total_parsed} canciones detectadas`;
      if (!document.getElementById("impSbNewNameInput").value.trim()) {
        document.getElementById("impSbNewNameInput").value = pv.suggested_name || "";
      }
      document.getElementById("impSbSample").innerHTML =
        (pv.sample || []).map((t, i) => `<div>${i + 1}. ${t}</div>`).join("") +
        ((pv.warnings || []).length ? `<div style="color:#b45309;margin-top:4px;">${pv.warnings.join(" · ")}</div>` : "");
      document.getElementById("songbookImportPreview").hidden = false;
    } catch (err) {
      pendingSongbookUpload = null;
      showToast(err.message, true);
    }
  };
  reader.readAsDataURL(file);
  e.target.value = "";
});

document.getElementById("btnCancelSbImport").addEventListener("click", () => {
  pendingSongbookUpload = null;
  document.getElementById("songbookImportPreview").hidden = true;
});

document.getElementById("btnConfirmSbImport").addEventListener("click", async () => {
  if (!pendingSongbookUpload) return;
  try {
    const targetMode = document.getElementById("impSbTargetMode").value;
    const res = await api("/api/songbooks/import", {
      method: "POST",
      body: JSON.stringify({
        ...pendingSongbookUpload,
        target_mode: targetMode,
        new_name: document.getElementById("impSbNewNameInput").value.trim(),
        target_songbook_id: Number(document.getElementById("impSbExistingSelect").value || 0)
      })
    });
    const info = res.result;
    pendingSongbookUpload = null;
    document.getElementById("songbookImportPreview").hidden = true;
    showToast(`Agregadas ${info.added} canciones en "${info.songbook_name}" (${info.skipped_duplicates} duplicadas omitidas)`);
    if (songState.loaded) {
      await refreshSongbooksDropdown();
      await loadSongsList();
    }
    refreshDbManagement();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("btnCreateSongbook").addEventListener("click", async () => {
  const name = document.getElementById("newSongbookName").value.trim();
  if (!name) return;
  await api("/api/songbooks", { method: "POST", body: JSON.stringify({ name }) });
  document.getElementById("newSongbookName").value = "";
  showToast("Cancionero creado");
  if (songState.loaded) await refreshSongbooksDropdown();
  refreshDbManagement();
});

const excludedDialog = document.getElementById("excludedDialog");
document.getElementById("closeExcludedBtn")?.addEventListener("click", () => excludedDialog?.close());
document.getElementById("btnShowExcluded")?.addEventListener("click", async () => {
  const items = await api("/api/db/excluded");
  const body = document.getElementById("excludedListBody");
  body.innerHTML = "";
  items.forEach(item => {
    const div = document.createElement("div");
    div.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid var(--border);gap:10px;";
    div.innerHTML = `<div style="min-width:0;"><strong>${item.title}</strong><div style="font-size:11.5px;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${item.lyrics || "(Vacía)"}</div></div>`;
    if (item.lyrics) {
      const btn = document.createElement("button");
      btn.className = "btn btn-sm";
      btn.textContent = "Restaurar";
      btn.addEventListener("click", async () => {
        const sbId = songState.songbooks[0] ? songState.songbooks[0].id : 1;
        await api("/api/songs", { method: "POST", body: JSON.stringify({ songbook_id: sbId, title: item.title, tone: item.tone || "", style: "0", lyrics: item.lyrics }) });
        showToast(`"${item.title}" restaurada`);
        btn.disabled = true;
        btn.textContent = "Restaurada";
      });
      div.appendChild(btn);
    }
    body.appendChild(div);
  });
  excludedDialog.showModal();
});

// ============================================================
// FOOTER, VISOR, DRAWERS Y APAGADO LIMPIO
// ============================================================
const displayState = {
  displays: [],
  consoleDisplay: null,
  secondary: null,
  consolePref: "auto",
  visorPref: "auto",
};
let lastTrackedScreenX = Math.round(window.screenX || 0);
let lastTrackedScreenY = Math.round(window.screenY || 0);

async function refreshDisplayInfo() {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), 1500);
  try {
    const cx = Math.round(window.screenX || 0);
    const cy = Math.round(window.screenY || 0);
    lastTrackedScreenX = cx;
    lastTrackedScreenY = cy;
    const res = await fetch(`/api/displays?cx=${cx}&cy=${cy}`, { signal: ctrl.signal });
    if (res.ok) {
      const data = await res.json();
      displayState.displays = Array.isArray(data.displays) ? data.displays : [];
      displayState.consoleDisplay = data.consoleDisplay || null;
      displayState.secondary = data.visorDisplay || data.secondary || null;
      displayState.consolePref = data.consolePref || "auto";
      displayState.visorPref = data.visorPref || "auto";
      syncVisorStatusUi();
    }
  } catch (e) {
    // Respaldo seguro: continuar siempre en pantalla principal si no se pueden leer pantallas
  } finally {
    clearTimeout(tid);
  }
}

function syncDisplaysIfMoved() {
  if (!isLocalConsole()) return;
  const cx = Math.round(window.screenX || 0);
  const cy = Math.round(window.screenY || 0);
  if (Math.abs(cx - lastTrackedScreenX) > 12 || Math.abs(cy - lastTrackedScreenY) > 12 || displayState.displays.length <= 1) {
    refreshDisplayInfo().catch(() => {});
  }
}

window.addEventListener("focus", syncDisplaysIfMoved, { passive: true });
window.addEventListener("resize", syncDisplaysIfMoved, { passive: true });
if (window.screen && typeof window.screen.addEventListener === "function") {
  window.screen.addEventListener("change", () => {
    refreshDisplayInfo().catch(() => {});
  });
}

async function tryPlaceVisorOnSecondaryDisplay({ forcePlace = false, quiet = false } = {}) {
  try {
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), 2200);
    let backendRes = null;
    try {
      const res = await fetch("/api/visor/place", {
        method: "POST",
        headers: lanAuthHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          consoleX: Math.round(window.screenX || 0),
          consoleY: Math.round(window.screenY || 0),
          forcePlace: Boolean(forcePlace)
        }),
        signal: ctrl.signal
      });
      if (res.ok) backendRes = await res.json().catch(() => null);
    } finally {
      clearTimeout(tid);
    }

    if (backendRes && backendRes.display) {
      displayState.secondary = backendRes.display;
      if (backendRes.placed) {
        if (!quiet) showToast("Visor abierto en la pantalla secundaria");
        return true;
      }
    }

    const hasExtended = Boolean(
      (backendRes && Number(backendRes.displaysCount || 0) > 1) ||
      (window.screen && window.screen.isExtended) ||
      displayState.displays.length > 1
    );
    if (hasExtended && "getScreenDetails" in window && visorWin && !visorWin.closed) {
      let permState = "prompt";
      try {
        if (navigator.permissions && navigator.permissions.query) {
          const perm = await navigator.permissions.query({ name: "window-management" });
          permState = perm.state;
        }
      } catch (e) {}
      if (permState !== "denied") {
        const details = await Promise.race([
          window.getScreenDetails(),
          new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 2500))
        ]).catch(() => null);
        if (details && Array.isArray(details.screens) && details.screens.length > 1) {
          const target = details.screens.find(s => s !== details.currentScreen) || details.screens.find(s => !s.isPrimary);
          if (target && visorWin && !visorWin.closed) {
            visorWin.moveTo(Math.round(target.left), Math.round(target.top));
            visorWin.resizeTo(Math.round(target.width), Math.round(target.height));
            if (!quiet) showToast("Visor abierto en la pantalla secundaria");
            return true;
          }
        }
      }
    }
    return false;
  } catch (e) {
    // Nunca congelar la consola si no hay pantalla secundaria o permiso
    return false;
  }
}

function openVisorWindow() {
  let staleSameOrigin = false;
  if (visorWin && !visorWin.closed) {
    try {
      if (visorWin.document && visorWin.document.readyState === "complete" && visorWin.__PROYEKMEDIA_VISOR_VER !== APP_VERSION) {
        staleSameOrigin = true;
      }
    } catch (e) {}
  }
  if (isVisorAliveSync() && !visorVersionMismatch && !staleSameOrigin) {
    broadcastState();
    try { stageChannel.postMessage({ type: "VISOR_PING" }); } catch (e) {}
    try { stageChannel.postMessage({ type: "VISOR_SHOW_FS_HINT" }); } catch (e) {}
    if (visorWin && !visorWin.closed) {
      try { visorWin.postMessage({ type: "VISOR_SHOW_FS_HINT" }, "*"); } catch (e) {}
      try { visorWin.focus(); } catch (e) {}
    }
    if (!isVisorFullscreenSync()) {
      tryPlaceVisorOnSecondaryDisplay({ forcePlace: false });
    }
    showToast("El Visor ya está abierto y sincronizado");
    return;
  }
  if (visorVersionMismatch || staleSameOrigin) {
    visorVersionMismatch = false;
    visorMismatchWarned = false;
    try { stageChannel.postMessage({ type: "VISOR_RELOAD" }); } catch (e) {}
    try {
      if (visorWin && !visorWin.closed) {
        visorWin.location.reload();
        visorWin.focus();
        setTimeout(() => broadcastState(), 350);
        showToast("Actualizando Visor externo a v" + APP_VERSION);
        return;
      }
    } catch (e) {}
  }
  if (!isLocalConsole()) {
    window.open("/visor", "_blank", "noopener,width=1280,height=720,menubar=no,toolbar=no,location=no,status=no");
    setTimeout(() => syncVisorStatusUi(), 220);
    return;
  }
  try { localStorage.removeItem(VISOR_FS_KEY); } catch (e) {}
  const sec = displayState.secondary;
  const features = sec
    ? `left=${Math.round(sec.left)},top=${Math.round(sec.top)},width=${Math.max(800, Math.round(sec.width))},height=${Math.max(600, Math.round(sec.height))},menubar=no,toolbar=no,location=no,status=no`
    : "width=1280,height=720,menubar=no,toolbar=no,location=no,status=no";
  visorWin = window.open("/visor", "visor", features);
  if (!visorWin) {
    showToast("El navegador bloqueó la ventana del Visor. Permite ventanas emergentes para localhost.", true);
    return;
  }
  setTimeout(() => { broadcastState(); syncVisorStatusUi(); }, 180);
  setTimeout(() => { broadcastState(); syncVisorStatusUi(); }, 500);
  setTimeout(() => {
    try { stageChannel.postMessage({ type: "VISOR_SHOW_FS_HINT" }); } catch (e) {}
    if (visorWin && !visorWin.closed) {
      try { visorWin.postMessage({ type: "VISOR_SHOW_FS_HINT" }, "*"); } catch (e) {}
    }
  }, 380);
  syncVisorStatusUi();
  setTimeout(async () => {
    const ok = await tryPlaceVisorOnSecondaryDisplay({ forcePlace: true });
    if (!ok) {
      setTimeout(() => { tryPlaceVisorOnSecondaryDisplay({ forcePlace: true }); }, 420);
    }
  }, 140);
}
["#btnOpenVisor", "#btnAbrirVisorHome", "#btnHomeStepVisor", "#btnOpenVisorFondos"].forEach(sel => {
  const el = document.querySelector(sel);
  if (!el) return;
  el.addEventListener("pointerenter", syncDisplaysIfMoved, { passive: true });
  el.addEventListener("focus", syncDisplaysIfMoved, { passive: true });
  el.addEventListener("click", openVisorWindow);
});
document.getElementById("btnHomeLanCard")?.addEventListener("click", () => {
  const dlg = document.getElementById("lanInfoDialog");
  if (dlg && !dlg.open) dlg.showModal();
});

function flashInAppScreenBadge(labelNum, subText) {
  let el = document.getElementById("inAppScreenIdToast");
  if (!el) {
    el = document.createElement("div");
    el.id = "inAppScreenIdToast";
    el.className = "screen-id-hud-flash";
    document.body.appendChild(el);
  }
  el.innerHTML = `<strong>${labelNum}</strong><span>${subText}</span>`;
  el.hidden = false;
  clearTimeout(el.__hideTimer);
  el.__hideTimer = setTimeout(() => { el.hidden = true; }, 2500);
}

function renderDisplayManagerDialog() {
  const grid = document.getElementById("displayDetectedGrid");
  const cChoices = document.getElementById("displayConsoleChoices");
  const vChoices = document.getElementById("displayVisorChoices");
  const summary = document.getElementById("displayRoutingSummary");
  if (!grid || !cChoices || !vChoices) return;

  const list = displayState.displays.length
    ? displayState.displays
    : [{ num: 1, width: window.screen?.width || 1920, height: window.screen?.height || 1080, isPrimary: true, shortLabel: "Pantalla 1" }];

  const cNum = displayState.consoleDisplay ? Number(displayState.consoleDisplay.num) : 1;
  const vNum = displayState.secondary ? Number(displayState.secondary.num) : null;

  grid.innerHTML = list.map(d => {
    const roles = [];
    if (Number(d.num) === cNum) roles.push("Consola");
    if (vNum && Number(d.num) === vNum) roles.push("Visor");
    const cls = [
      "display-card-preview",
      Number(d.num) === cNum ? "is-console" : "",
      vNum && Number(d.num) === vNum ? "is-visor" : "",
    ].filter(Boolean).join(" ");
    return `<div class="${cls}" role="listitem">
      <div class="display-card-num">${d.num}</div>
      <strong>Pantalla ${d.num}${d.isPrimary ? " (Principal)" : ""}</strong>
      <span class="display-card-meta">${d.width}×${d.height}</span>
      ${roles.length ? `<span class="display-card-role">${roles.join(" · ")}</span>` : ""}
    </div>`;
  }).join("");

  const mkBtn = (val, text, active, onClick) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn btn-sm" + (active ? " btn-brand" : "");
    b.textContent = text;
    b.addEventListener("click", onClick);
    return b;
  };

  cChoices.innerHTML = "";
  cChoices.appendChild(mkBtn("auto", "Automática (donde esté abierta)", displayState.consolePref === "auto", () => saveDisplayPrefs({ consolePref: "auto" })));
  list.forEach(d => {
    cChoices.appendChild(mkBtn(String(d.num), `Pantalla ${d.num}`, displayState.consolePref === String(d.num), () => saveDisplayPrefs({ consolePref: String(d.num), moveConsole: true })));
  });

  vChoices.innerHTML = "";
  vChoices.appendChild(mkBtn("auto", "Automática (pantalla siguiente / contraria)", displayState.visorPref === "auto", () => saveDisplayPrefs({ visorPref: "auto", moveVisor: isVisorAliveSync() })));
  if (list.length >= 2) {
    list.forEach(d => {
      vChoices.appendChild(mkBtn(String(d.num), `Pantalla ${d.num}`, displayState.visorPref === String(d.num), () => saveDisplayPrefs({ visorPref: String(d.num), moveVisor: isVisorAliveSync() })));
    });
  }

  if (summary) {
    if (list.length < 2) {
      summary.innerHTML = "Solo se detecta <strong>1 pantalla</strong> en este equipo. Conecta un proyector o TV (HDMI / USB-C) y pulsa <em>Actualizar pantallas</em>, o usa una pantalla por Red Local (LAN).";
    } else {
      summary.innerHTML = `Configuración activa: <strong>Consola en Pantalla ${cNum}</strong> → al abrir el Visor se proyectará en <strong>Pantalla ${vNum || ((cNum % list.length) + 1)}</strong>.`;
    }
  }
}

async function saveDisplayPrefs(patch) {
  try {
    const data = await api("/api/displays/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...patch,
        consoleX: Math.round(window.screenX || 0),
        consoleY: Math.round(window.screenY || 0),
      }),
    });
    displayState.displays = Array.isArray(data.displays) ? data.displays : displayState.displays;
    displayState.consoleDisplay = data.consoleDisplay || null;
    displayState.secondary = data.visorDisplay || data.secondary || null;
    displayState.consolePref = data.consolePref || "auto";
    displayState.visorPref = data.visorPref || "auto";
    if (patch.moveConsole && displayState.consoleDisplay) {
      try {
        window.moveTo(Math.round(displayState.consoleDisplay.left + 30), Math.round(displayState.consoleDisplay.top + 30));
      } catch (e) {}
    }
    if (patch.moveVisor && displayState.secondary && visorWin && !visorWin.closed) {
      try {
        visorWin.moveTo(Math.round(displayState.secondary.left), Math.round(displayState.secondary.top));
        visorWin.resizeTo(Math.round(displayState.secondary.width), Math.round(displayState.secondary.height));
      } catch (e) {}
    }
    syncVisorStatusUi();
    renderDisplayManagerDialog();
    showToast("Preferencia de pantallas actualizada");
  } catch (err) {
    showToast(err.message || "No se pudo actualizar la preferencia de pantallas", true);
  }
}

document.getElementById("btnHomeDisplayCard")?.addEventListener("click", async () => {
  await refreshDisplayInfo();
  renderDisplayManagerDialog();
  const dlg = document.getElementById("displayManagerDialog");
  if (dlg && !dlg.open) dlg.showModal();
});
document.getElementById("btnCloseDisplayManager")?.addEventListener("click", () => {
  document.getElementById("displayManagerDialog")?.close();
});
document.getElementById("btnDisplayRefreshList")?.addEventListener("click", async () => {
  await refreshDisplayInfo();
  renderDisplayManagerDialog();
  showToast(`Pantallas detectadas: ${displayState.displays.length || 1}`);
});
document.getElementById("btnIdentifyDisplays")?.addEventListener("click", async () => {
  try {
    const res = await api("/api/displays/identify", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    if (Array.isArray(res.displays) && res.displays.length) {
      displayState.displays = res.displays;
      renderDisplayManagerDialog();
    }
  } catch (e) {}
  const cNum = displayState.consoleDisplay ? displayState.consoleDisplay.num : 1;
  flashInAppScreenBadge(String(cNum), `Pantalla ${cNum} · Consola`);
  const vNum = displayState.secondary ? displayState.secondary.num : null;
  try { stageChannel.postMessage({ type: "VISOR_IDENTIFY_SCREEN", num: vNum || 2 }); } catch (e) {}
});
document.getElementById("btnDisplayOpenVisorNow")?.addEventListener("click", () => {
  document.getElementById("displayManagerDialog")?.close();
  openVisorWindow();
});

function openAiSongPromptModal() {
  const dlg = document.getElementById("aiSongPromptDialog");
  if (dlg && !dlg.open) dlg.showModal();
}
document.getElementById("btnOpenAiSongHelperSongs")?.addEventListener("click", openAiSongPromptModal);
document.getElementById("btnOpenAiSongHelperDb")?.addEventListener("click", openAiSongPromptModal);
document.getElementById("btnCloseAiSongPrompt")?.addEventListener("click", () => {
  document.getElementById("aiSongPromptDialog")?.close();
});
document.getElementById("btnCopyAiSongPrompt")?.addEventListener("click", async () => {
  const ta = document.getElementById("aiSongPromptTextarea");
  if (!ta) return;
  try {
    await navigator.clipboard.writeText(ta.value);
    showToast("Prompt Maestro copiado al portapapeles");
  } catch (e) {
    ta.select();
    document.execCommand("copy");
    showToast("Prompt Maestro copiado");
  }
});
document.getElementById("btnJumpToImportSongbooks")?.addEventListener("click", () => {
  document.getElementById("aiSongPromptDialog")?.close();
  openScreen("updates");
  document.getElementById("tabDbSongbooks")?.click();
});
document.getElementById("btnInfoChangelog")?.addEventListener("click", () => {
  changelogDialog?.showModal();
});
document.getElementById("btnInfoCopyPaypal")?.addEventListener("click", async e => {
  const url = e.currentTarget?.dataset?.copyUrl || "https://paypal.me/jonncrack";
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(url);
    } else {
      const ta = document.createElement("textarea");
      ta.value = url;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    showToast("Enlace de PayPal copiado");
  } catch (err) {
    showToast("No se pudo copiar el enlace", true);
  }
});

document.getElementById("btnOpenLetrador").addEventListener("click", () => {
  if (isLetradorAliveSync()) {
    try { stageChannel.postMessage({ type: "LETRADOR_PING" }); } catch (e) {}
    broadcastState();
    syncLetradorStatusUi();
    showToast("Monitor de Púlpito ya activo y sincronizado");
    return;
  }
  const cLeft = Math.max(20, Math.round((window.screenX || 0) + 40));
  const cTop = Math.max(40, Math.round((window.screenY || 0) + Math.max(80, (window.outerHeight || 720) - 245)));
  const cWidth = Math.min(980, Math.max(720, Math.round((window.outerWidth || 1000) - 80)));
  letradorWin = window.open(
    "/letrador",
    "_blank",
    `noopener,left=${cLeft},top=${cTop},width=${cWidth},height=210,menubar=no,toolbar=no,location=no,status=no`
  );
  setTimeout(() => {
    broadcastState();
    pollServerLetradorDiagnostics();
  }, 450);
});

const OBS_PRESETS = {
  cintillo_oscuro: {
    preset: "cintillo_oscuro",
    bgMode: "transparent",
    boxColor: "#0a0f1c",
    boxOpacity: 82,
    textColor: "#ffffff",
    refBgColor: "#093B80",
    position: "bottom",
    align: "center",
    maxWidthPct: 90,
    shadow: true,
    borderRadius: 14,
  },
  barra_cobalto: {
    preset: "barra_cobalto",
    bgMode: "transparent",
    boxColor: "#093B80",
    boxOpacity: 90,
    textColor: "#ffffff",
    refBgColor: "#008686",
    position: "bottom",
    align: "center",
    maxWidthPct: 94,
    shadow: true,
    borderRadius: 10,
  },
  solo_texto: {
    preset: "solo_texto",
    bgMode: "transparent",
    boxColor: "#000000",
    boxOpacity: 0,
    textColor: "#ffffff",
    refBgColor: "#093B80",
    position: "bottom",
    align: "center",
    maxWidthPct: 88,
    shadow: true,
    borderRadius: 0,
  },
  caja_compacta: {
    preset: "caja_compacta",
    bgMode: "transparent",
    boxColor: "#111827",
    boxOpacity: 88,
    textColor: "#f8fafc",
    refBgColor: "#15803d",
    position: "bottom",
    align: "left",
    maxWidthPct: 72,
    shadow: true,
    borderRadius: 16,
  },
  chroma_verde: {
    preset: "chroma_verde",
    bgMode: "chroma",
    boxColor: "#0a0f1c",
    boxOpacity: 84,
    textColor: "#ffffff",
    refBgColor: "#093B80",
    position: "bottom",
    align: "center",
    maxWidthPct: 90,
    shadow: true,
    borderRadius: 14,
  },
  reunion_ponente: {
    preset: "reunion_ponente",
    bgMode: "transparent",
    fontSize: 28,
    boxColor: "#0a0f1c",
    boxOpacity: 88,
    textColor: "#ffffff",
    refBgColor: "#093B80",
    position: "bottom",
    align: "left",
    maxWidthPct: 60,
    shadow: true,
    borderRadius: 12,
  },
};

let obsSaveTimer = null;
function syncObsConfigUi() {
  const cfg = liveState.obsConfig || {};
  const setChecked = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };
  const setVal = (id, v) => { const el = document.getElementById(id); if (el && v != null) el.value = String(v); };
  setChecked("obsVisibleToggle", cfg.visible !== false);
  setVal("obsFontFamily", cfg.fontFamily || "Inter");
  setVal("obsFontSize", cfg.fontSize || 34);
  const fzLbl = document.getElementById("obsFontSizeVal");
  if (fzLbl) fzLbl.textContent = `${cfg.fontSize || 34}px`;
  setVal("obsPos", cfg.position || "bottom");
  setVal("obsAlign", cfg.align || "center");
  setVal("obsBgMode", cfg.bgMode || "transparent");
  setVal("obsBoxOpacity", cfg.boxOpacity ?? 82);
  const opLbl = document.getElementById("obsBoxOpacityVal");
  if (opLbl) opLbl.textContent = `${cfg.boxOpacity ?? 82}%`;
  setVal("obsBoxColor", cfg.boxColor || "#0a0f1c");
  setVal("obsTextColor", cfg.textColor || "#ffffff");
  setVal("obsRefBgColor", cfg.refBgColor || "#093B80");
  setChecked("obsBoldToggle", cfg.bold !== false);
  setChecked("obsShowRefToggle", cfg.showRef !== false);
  setChecked("obsShadowToggle", cfg.shadow !== false);
  setChecked("obsShowMarqueeToggle", cfg.showMarquee !== false);
  setChecked("obsMirrorToggle", Boolean(cfg.mirror));
  document.querySelectorAll("#obsPresetBar [data-obs-preset]").forEach(btn => {
    btn.classList.toggle("btn-brand", btn.dataset.obsPreset === cfg.preset);
  });
  const urlInp = document.getElementById("obsSourceUrl");
  if (urlInp) {
    const lanObs = (lanNetworkInfo && lanNetworkInfo.enabled && lanNetworkInfo.urls && lanNetworkInfo.urls.obs && lanNetworkInfo.urls.obs[0]) || "";
    urlInp.value = lanObs || `${location.origin}/obs`;
  }
}

function pushObsConfigUpdate(patch = {}) {
  liveState.obsConfig = Object.assign({}, liveState.obsConfig || {}, patch);
  syncObsConfigUi();
  broadcastState();
  clearTimeout(obsSaveTimer);
  obsSaveTimer = setTimeout(() => {
    saveSettings({ obs_config: JSON.stringify(liveState.obsConfig) });
  }, 280);
}

const obsConfigDialog = document.getElementById("obsConfigDialog");
document.getElementById("btnOpenObsConfig")?.addEventListener("click", () => {
  const obsFrame = document.getElementById("obsPreviewFrame");
  if (obsFrame && !obsFrame.getAttribute("src") && obsFrame.dataset.src) {
    obsFrame.src = obsFrame.dataset.src;
  }
  syncObsConfigUi();
  obsConfigDialog?.showModal();
  setTimeout(() => broadcastState(), 120);
});
document.getElementById("btnCloseObsConfig")?.addEventListener("click", () => obsConfigDialog?.close());
document.getElementById("btnObsOpenWindow")?.addEventListener("click", () => {
  window.open("/obs", "_blank", "noopener,width=1280,height=720,menubar=no,toolbar=no,location=no,status=no");
  setTimeout(() => broadcastState(), 300);
});
document.getElementById("btnObsCopyUrl")?.addEventListener("click", async () => {
  const u = document.getElementById("obsSourceUrl")?.value || `${location.origin}/obs`;
  try {
    await navigator.clipboard.writeText(u);
    showToast("Enlace /obs copiado para pegar en OBS Browser Source");
  } catch (e) {
    showToast("Copia el enlace desde el cuadro");
  }
});
document.querySelectorAll("#obsPresetBar [data-obs-preset]").forEach(btn => {
  btn.addEventListener("click", () => {
    const p = OBS_PRESETS[btn.dataset.obsPreset];
    if (p) pushObsConfigUpdate(p);
  });
});
[
  ["obsVisibleToggle", "visible", "checked"],
  ["obsFontFamily", "fontFamily", "value"],
  ["obsFontSize", "fontSize", "number"],
  ["obsPos", "position", "value"],
  ["obsAlign", "align", "value"],
  ["obsBgMode", "bgMode", "value"],
  ["obsBoxOpacity", "boxOpacity", "number"],
  ["obsBoxColor", "boxColor", "value"],
  ["obsTextColor", "textColor", "value"],
  ["obsRefBgColor", "refBgColor", "value"],
  ["obsBoldToggle", "bold", "checked"],
  ["obsShowRefToggle", "showRef", "checked"],
  ["obsShadowToggle", "shadow", "checked"],
  ["obsShowMarqueeToggle", "showMarquee", "checked"],
  ["obsMirrorToggle", "mirror", "checked"],
].forEach(([elId, key, kind]) => {
  const el = document.getElementById(elId);
  if (!el) return;
  const evName = (el.type === "range" || el.type === "color") ? "input" : "change";
  el.addEventListener(evName, () => {
    const val = kind === "checked" ? el.checked : (kind === "number" ? Number(el.value) : el.value);
    const patch = { [key]: val };
    if (key === "boxOpacity" && Number(val) > 0 && liveState.obsConfig?.preset === "solo_texto") {
      patch.preset = "cintillo_oscuro";
    }
    pushObsConfigUpdate(patch);
  });
});

document.getElementById("btnFooterBlackout")?.addEventListener("click", () => {
  liveState.blackout = !liveState.blackout;
  syncBlackoutChrome();
  broadcastState();
  showToast(liveState.blackout ? "Pantalla Negra activada — el Visor está en negro" : "Pantalla Negra desactivada");
});
document.getElementById("btnFooterClear")?.addEventListener("click", () => clearTextStage({ allowUndo: true }));
document.getElementById("btnFooterClearMarquee")?.addEventListener("click", () => clearMarquee({ allowUndo: true }));

document.getElementById("btnReturnBg")?.addEventListener("click", clearPresentationAndYoutube);

document.getElementById("ilumRange").addEventListener("input", e => {
  liveState.iluminacion = e.target.value;
  document.getElementById("ilumVal").textContent = e.target.value + "%";
  broadcastState();
  if (!isPresentingVisual()) {
    savedBgIluminacion = e.target.value;
    saveSettings({ iluminacion: e.target.value });
  }
});

function normalizeTextScalePct(raw, fallback = 100) {
  const num = Number(raw);
  if (Number.isNaN(num) || raw == null || String(raw).trim() === "") return fallback;
  return Math.max(40, Math.min(100, Math.round(num)));
}
function applyTextScaleUi(rawPct) {
  const pct = normalizeTextScalePct(rawPct, 100);
  const fRng = document.getElementById("textSizeRange");
  const fVal = document.getElementById("textSizeVal");
  const oRng = document.getElementById("optTextSizeRange");
  const oVal = document.getElementById("optTextSizeVal");
  const chk = document.getElementById("optMaxTam");
  if (fRng) fRng.value = String(pct);
  if (fVal) fVal.textContent = `${pct}%`;
  if (oRng) oRng.value = String(pct);
  if (oVal) oVal.textContent = pct >= 100 ? "100% (Máx.)" : `${pct}%`;
  if (chk) chk.checked = pct >= 100 && liveState.maxtam !== "0";
}
function setTextScalePct(rawPct, { persist = true } = {}) {
  const pct = normalizeTextScalePct(rawPct, 100);
  liveState.textScalePct = String(pct);
  liveState.maxtam = pct >= 100 ? "1" : "0";
  applyTextScaleUi(pct);
  broadcastState();
  if (persist) saveSettings({ textScalePct: String(pct), maxtam: liveState.maxtam });
}
document.getElementById("textSizeRange")?.addEventListener("input", e => {
  setTextScalePct(e.target.value);
});
document.getElementById("textSizeRange")?.addEventListener("dblclick", () => {
  setTextScalePct(100);
  showToast("Tamaño de texto al máximo posible (100%)");
});
document.getElementById("textSizeVal")?.addEventListener("click", () => {
  setTextScalePct(100);
  showToast("Tamaño de texto al máximo posible (100%)");
});
document.getElementById("optTextSizeRange")?.addEventListener("input", e => {
  setTextScalePct(e.target.value);
});
document.getElementById("btnOptTextSizeMax")?.addEventListener("click", () => {
  setTextScalePct(100);
  showToast("Tamaño de texto al máximo posible (100%)");
});

// Modals & Drawers
const modal2Sheet = document.getElementById("modal2Sheet");
const changelogDialog = document.getElementById("changelogDialog");
const shutdownDialog = document.getElementById("shutdownDialog");

document.getElementById("btnOpenModal2").addEventListener("click", () => {
  modal2Sheet.showModal();
  syncLetradorStatusUi();
  pollServerLetradorDiagnostics();
});
document.getElementById("closeModal2Btn").addEventListener("click", () => modal2Sheet.close());
modal2Sheet?.addEventListener("click", e => {
  if (e.target !== modal2Sheet) return;
  const r = modal2Sheet.getBoundingClientRect();
  if (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right) {
    modal2Sheet.close();
  }
});
document.getElementById("openChangelogBtn").addEventListener("click", () => changelogDialog.showModal());
document.getElementById("openChangelogSideBtn").addEventListener("click", () => changelogDialog.showModal());
document.getElementById("closeChangelogBtn").addEventListener("click", () => changelogDialog.close());

// Binding de ajustes de proyección
const styleBindings = [
  ["optAnim", "anim", "value"],
  ["optAnimSpeed", "animSpeed", "value"],
  ["optFuente", "fuente", "value"],
  ["optNegrilla", "negrilla", "checked"],
  ["optMostrarVer", "mostrarver", "checked"],
  ["optMayus", "mayus", "checked"],
  ["optRefSizeScale", "refSizePct", "value"],
  ["optBorrarTexto", "borrartexto", "checked"],
  ["optColorLet", "colorlet", "value"],
  ["optColorSom", "colorsom", "value"],
  ["optMargArr", "marg_arr", "value"],
  ["optMargAba", "marg_aba", "value"],
  ["optMargIzq", "marg_izq", "value"],
  ["optMargDer", "marg_der", "value"]
];
function syncRefSizeUi() {
  const inp = document.getElementById("optRefSizeScale");
  const lbl = document.getElementById("optRefSizeVal");
  const chk = document.getElementById("optMostrarVer");
  const v = Math.max(80, Math.min(200, Math.round(Number(inp ? inp.value : (liveState.refSizePct ?? 100)))));
  if (lbl) lbl.textContent = v === 100 ? "100% (Base)" : `${v}%`;
  if (inp && chk) inp.disabled = !chk.checked;
  const wrap = document.getElementById("optRefSizeWrap");
  if (wrap && chk) wrap.style.opacity = chk.checked ? "1" : "0.52";
}
function applyUiTextScale(scaleVal) {
  let num = Number(scaleVal || 1);
  if (Number.isNaN(num) || num <= 0) num = 1;
  if (num > 2) num = num / 100; // admite porcentaje 100..124 o factor 1.00..1.24
  num = Math.max(1.0, Math.min(1.24, Math.round(num * 100) / 100));
  document.documentElement.style.setProperty("--ui-scale", String(num));
  const pct = Math.round(num * 100);
  const rng = document.getElementById("optUiScaleRange");
  const valLbl = document.getElementById("optUiScaleVal");
  if (rng) rng.value = String(pct);
  if (valLbl) valLbl.textContent = `${pct}%`;
  if (typeof positionMiniVisorOverCol1 === "function") {
    requestAnimationFrame(positionMiniVisorOverCol1);
  }
}
document.getElementById("optUiScaleRange")?.addEventListener("input", e => {
  const pct = Math.max(100, Math.min(124, Number(e.target.value || 100)));
  const factor = (pct / 100).toFixed(2).replace(/\.00$/, "");
  applyUiTextScale(factor);
  if (isLocalConsole()) {
    saveSettings({ ui_text_scale: String(factor) });
  } else {
    try { localStorage.setItem("proyekmedia_remote_ui_scale", String(factor)); } catch (err) {}
  }
});
function updateFontPreviewSample(fam) {
  const sample = document.getElementById("fontPreviewSample");
  if (sample) sample.style.fontFamily = `"${fam || "Inter"}", "Inter", sans-serif`;
}
function syncMarginLabels() {
  const map = [
    ["optMargArr", "optMargArrVal", "marg_arr"],
    ["optMargAba", "optMargAbaVal", "marg_aba"],
    ["optMargIzq", "optMargIzqVal", "marg_izq"],
    ["optMargDer", "optMargDerVal", "marg_der"]
  ];
  map.forEach(([inId, lblId, key]) => {
    const lbl = document.getElementById(lblId);
    const inp = document.getElementById(inId);
    const val = inp ? inp.value : (liveState[key] ?? "1.5");
    if (lbl) lbl.textContent = `${val}%`;
  });
}

function detectAutoLowSpec() {
  const isWin = /Windows/i.test(navigator.userAgent || "");
  const mem = Number(navigator.deviceMemory || 0);
  const cores = Number(navigator.hardwareConcurrency || 0);
  if (isWin && ((mem > 0 && mem <= 8) || (cores > 0 && cores <= 4))) return true;
  if (mem > 0 && mem <= 4) return true;
  return false;
}

function applyLowSpecMode(settingVal) {
  let active = false;
  if (settingVal === "1" || settingVal === true) active = true;
  else if (settingVal === "0" || settingVal === false) active = false;
  else active = detectAutoLowSpec();
  document.documentElement.setAttribute("data-low-spec", active ? "1" : "0");
  liveState.lowSpec = active;
  const chk = document.getElementById("optLowSpecMode");
  if (chk) chk.checked = active;
  return active;
}

document.getElementById("optLowSpecMode")?.addEventListener("change", e => {
  const on = Boolean(e.target.checked);
  applyLowSpecMode(on ? "1" : "0");
  saveSettings({ low_spec_mode: on ? "1" : "0" });
  broadcastState();
  showToast(on ? "Modo ligero activado (menos carga gráfica en consola)" : "Modo visual estándar activado");
});

styleBindings.forEach(([elId, key, prop]) => {
  const el = document.getElementById(elId);
  const handler = e => {
    const val = prop === "checked" ? (e.target.checked ? "1" : "0") : e.target.value;
    liveState[key] = val;
    if (key === "fuente") updateFontPreviewSample(val);
    if (key === "mostrarver" || key === "refSizePct") syncRefSizeUi();
    if (key.startsWith("marg_")) syncMarginLabels();
    broadcastState();
    saveSettings({ [key]: val });
  };
  el.addEventListener("input", handler);
  if (el.tagName === "SELECT") el.addEventListener("change", handler);
});
document.getElementById("optMaxTam")?.addEventListener("change", e => {
  const checked = Boolean(e.target.checked);
  if (checked) {
    setTextScalePct(100);
  } else {
    const cur = normalizeTextScalePct(liveState.textScalePct, 100);
    setTextScalePct(cur >= 100 ? 75 : cur);
  }
});
const btnResetMarginsMin = document.getElementById("btnResetMarginsMin");
if (btnResetMarginsMin) {
  btnResetMarginsMin.addEventListener("click", () => {
    const mins = { marg_arr: "1.5", marg_aba: "1.5", marg_izq: "2.5", marg_der: "2.5" };
    Object.assign(liveState, mins);
    document.getElementById("optMargArr").value = mins.marg_arr;
    document.getElementById("optMargAba").value = mins.marg_aba;
    document.getElementById("optMargIzq").value = mins.marg_izq;
    document.getElementById("optMargDer").value = mins.marg_der;
    syncMarginLabels();
    broadcastState();
    saveSettings(mins);
    showToast("Márgenes optimizados al mínimo (1.5% / 2.5%)");
  });
}

// Apagado limpio
document.getElementById("btnRailClose").addEventListener("click", () => shutdownDialog.showModal());
document.getElementById("btnCancelShutdown").addEventListener("click", () => shutdownDialog.close());
document.getElementById("btnConfirmShutdown").addEventListener("click", async () => {
  markCleanConsoleExit();
  try { stageChannel.postMessage({ type: "APP_SHUTDOWN" }); } catch (e) {}
  try { localStorage.setItem("proyekmedia_shutdown", String(Date.now())); } catch (e) {}
  try {
    if (visorWin && !visorWin.closed) {
      visorWin.postMessage({ type: "APP_SHUTDOWN" }, "*");
      visorWin.close();
    }
  } catch (e) {}
  try {
    if (letradorWin && !letradorWin.closed) {
      letradorWin.postMessage({ type: "APP_SHUTDOWN" }, "*");
      letradorWin.close();
    }
  } catch (e) {}
  try { await fetch("/api/shutdown", { method: "POST", keepalive: true, headers: lanAuthHeaders() }); } catch (e) {}
  setTimeout(() => { try { window.close(); } catch (e) {} }, 250);
});

function handleEscapeOverlayInCapture(e) {
  if (e.key !== "Escape") return;
  const appPop = document.getElementById("appearancePopover");
  const hasPopoverApi = Object.hasOwn(HTMLElement.prototype, "popover");
  const appPopOpen = Boolean(appPop && (hasPopoverApi ? appPop.matches(":popover-open") : !appPop.hidden));
  if (appPopOpen) {
    e.preventDefault();
    e.stopPropagation();
    if (hasPopoverApi) {
      try { appPop.hidePopover(); } catch (err) {}
    } else {
      appPop.hidden = true;
      appPop.classList.remove(":popover-open");
    }
    document.getElementById("btnTopAppearance")?.focus();
    return true;
  }
  const ytAudPop = document.getElementById("ytAudioPopover");
  if (ytAudPop && typeof ytAudPop.matches === "function" && ytAudPop.matches(":popover-open")) {
    e.preventDefault();
    e.stopPropagation();
    try { ytAudPop.hidePopover(); } catch (err) {}
    syncYtAudioUi();
    document.getElementById("btnTopYtAudio")?.focus();
    return true;
  }
  if (mediosPanel && typeof mediosPanel.matches === "function" && mediosPanel.matches(":popover-open")) {
    e.preventDefault();
    e.stopPropagation();
    const focusInside = mediosPanel.contains(document.activeElement);
    try { mediosPanel.hidePopover(); } catch (err) {}
    syncMediosChrome();
    if (focusInside && btnTopMedios) btnTopMedios.focus();
    return true;
  }
  const openDlgs = Array.from(document.querySelectorAll("dialog[open]"));
  if (openDlgs.length) {
    const topDlg = openDlgs[openDlgs.length - 1];
    e.preventDefault();
    e.stopPropagation();
    try { topDlg.close("cancel"); } catch (err) {}
    return true;
  }
  const activeEl = document.activeElement;
  if (activeEl && ["INPUT", "TEXTAREA", "SELECT"].includes(activeEl.tagName)) {
    e.preventDefault();
    e.stopPropagation();
    try { activeEl.blur(); } catch (err) {}
    return true;
  }
  if (document.fullscreenElement || document.webkitFullscreenElement) {
    e.preventDefault();
    e.stopPropagation();
    userExitedFullscreenManually = true;
    userWantsFullscreen = false;
    const ex = document.exitFullscreen || document.webkitExitFullscreen;
    if (ex) Promise.resolve(ex.call(document)).then(syncTopFullscreenButton).catch(() => {});
    return true;
  }
  return false;
}

window.addEventListener("keydown", e => {
  if (e.key === "Escape") {
    handleEscapeOverlayInCapture(e);
  }
}, { capture: true });

// F1 abre el Manual contextual + atajos seguros de cabina (Alt/Option+Shift) + navegación con flechas
document.addEventListener("keydown", e => {
  if (e.key === "F1") {
    e.preventDefault();
    const ctx = currentScreenId === "ayuda" ? lastNonHelpScreenId : currentScreenId;
    openScreen("ayuda", { contextScreen: ctx });
    return;
  }
  if (document.querySelector("dialog[open]")) return;
  if (e.key === "Escape") return;
  const activeEl = document.activeElement;
  const isTypingField = Boolean(
    activeEl && (
      ["INPUT", "TEXTAREA", "SELECT"].includes(activeEl.tagName) ||
      activeEl.isContentEditable
    )
  );
  // Atajos seguros multiplataforma (macOS Option+Shift / Windows Alt+Shift, sin colisión con OS/navegador/AltGr)
  if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey) {
    const code = e.code || "";
    if (code === "KeyF") {
      e.preventDefault();
      if (btnTopMedios) btnTopMedios.click();
      return;
    }
    if (!isTypingField) {
      if (code === "KeyN") {
        e.preventDefault();
        document.getElementById("btnFooterBlackout")?.click();
        return;
      }
      if (code === "KeyX") {
        e.preventDefault();
        document.getElementById("btnFooterClear")?.click();
        return;
      }
      if (code === "KeyA") {
        e.preventDefault();
        document.getElementById("btnFooterClearMarquee")?.click();
        return;
      }
    }
  }
  if (isTypingField) return;
  if (e.key === "ArrowDown" || e.key === "ArrowRight" || e.key === "PageDown") {
    if (!document.querySelector('[data-view="marco"]').hidden) {
      e.preventDefault();
      selectBibleVerse(bibleState.selectedVerseIdx + 1);
    } else if (!document.querySelector('[data-view="canciones"]').hidden && songState.stanzas.length) {
      e.preventDefault();
      stepSongStanza(1);
    } else if (!document.querySelector('[data-view="videoplayer"]').hidden) {
      if (presState.activeTab === "outlines" && outlineState.points.length) {
        e.preventDefault();
        stepOutlinePoint(1);
      } else if ((presState.activeTab === "files" || liveState.presType === "slide") && presState.activeSlides.length) {
        e.preventDefault();
        selectPresSlide(Math.min(presState.activeSlides.length - 1, Math.max(0, presState.activeSlideIdx + 1)));
      }
    }
  } else if (e.key === "ArrowUp" || e.key === "ArrowLeft" || e.key === "PageUp") {
    if (!document.querySelector('[data-view="marco"]').hidden) {
      e.preventDefault();
      selectBibleVerse(bibleState.selectedVerseIdx - 1);
    } else if (!document.querySelector('[data-view="canciones"]').hidden && songState.stanzas.length) {
      e.preventDefault();
      stepSongStanza(-1);
    } else if (!document.querySelector('[data-view="videoplayer"]').hidden) {
      if (presState.activeTab === "outlines" && outlineState.points.length) {
        e.preventDefault();
        stepOutlinePoint(-1);
      } else if ((presState.activeTab === "files" || liveState.presType === "slide") && presState.activeSlides.length) {
        e.preventDefault();
        selectPresSlide(Math.max(0, presState.activeSlideIdx - 1));
      }
    }
  }
});

let consoleGuardChannel = null;
function initConsoleDuplicateGuard() {
  if (!isLocalConsole() || typeof BroadcastChannel === "undefined") return;
  try {
    consoleGuardChannel = new BroadcastChannel("proyekmedia_console_guard");
    consoleGuardChannel.onmessage = ev => {
      const data = ev.data || {};
      if (data.bootId === LIVE_BOOT_ID) return;
      if (data.type === "CONSOLE_PING") {
        try {
          consoleGuardChannel.postMessage({ type: "CONSOLE_PONG", bootId: LIVE_BOOT_ID, ts: Date.now() });
        } catch (err) {}
      } else if (data.type === "CONSOLE_PONG") {
        showToast("⚠️ Ya existe otra ventana de Consola abierta para evitar duplicados.", false);
      } else if (data.type === "CONSOLE_FOCUS_REQ") {
        try { window.focus(); } catch (err) {}
        showToast("Ventana principal de ProyekMedIA activa.", false);
      }
    };
    consoleGuardChannel.postMessage({ type: "CONSOLE_PING", bootId: LIVE_BOOT_ID, ts: Date.now() });
  } catch (e) {}
}

async function checkAppUpdateInBackground() {
  try {
    const res = await fetch("/api/app/update-check", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    if (!data || !data.available) return;
    const btn = document.getElementById("btnTopUpdate");
    const lbl = document.getElementById("btnTopUpdateLabel");
    if (lbl) lbl.textContent = data.date ? `Actualización (${data.date})` : "Actualización";
    if (btn) {
      btn.hidden = false;
      btn.onclick = () => {
        const dlg = document.getElementById("updateNoticeDialog");
        const rMeta = document.getElementById("updateRemoteMeta");
        const lMeta = document.getElementById("updateLocalMeta");
        const notesEl = document.getElementById("updateNotesText");
        const linkEl = document.getElementById("updateDownloadLink");
        if (rMeta) rMeta.textContent = `v${data.remote_version || APP_VERSION}${data.date ? ` · ${data.date}` : ""}`;
        if (lMeta) lMeta.textContent = `Actual: v${data.local_version || APP_VERSION} (${data.local_build || ""})`;
        if (notesEl) notesEl.textContent = data.notes || "Hay mejoras y correcciones nuevas disponibles.";
        if (linkEl && data.download_url) linkEl.href = data.download_url;
        if (dlg && typeof dlg.showModal === "function") dlg.showModal();
      };
    }
  } catch (e) {}
}

document.getElementById("btnCloseUpdateNotice")?.addEventListener("click", () => {
  document.getElementById("updateNoticeDialog")?.close();
});
document.getElementById("btnDismissUpdateNotice")?.addEventListener("click", () => {
  document.getElementById("updateNoticeDialog")?.close();
});

// ============================================================
// ARRANQUE INICIAL
// ============================================================
(async function bootstrap() {
  try { localStorage.removeItem("proyekmedia_shutdown"); } catch (e) {}
  await initLanAuth();
  if (isLocalConsole()) {
    initConsoleDuplicateGuard();
    refreshDisplayInfo().catch(() => {});
  }
  syncAudioTargetChrome();
  syncViewportScrollFallback();
  refreshLanNetworkState();
  setTimeout(checkAppUpdateInBackground, 2200);
  const [settings, status] = await Promise.all([api("/api/settings"), api("/api/db/status")]);
  currentUiColor = settings.uicolor || DEFAULT_UI_COLOR;
  applyTheme(settings.theme || "light");
  applyLowSpecMode(settings.low_spec_mode ?? "auto");
  if (isLocalConsole()) {
    applyUiTextScale(settings.ui_text_scale || "1");
  } else {
    let remScale = "1";
    try { remScale = localStorage.getItem("proyekmedia_remote_ui_scale") || "1"; } catch (e) {}
    applyUiTextScale(remScale);
  }
  const normalizedAnim = settings.anim === "fadeIn" || !settings.anim ? "crossfade" : settings.anim;
  Object.assign(liveState, {
    bgUrl: "",
    bgType: "v",
    ajuste: settings.ajuste || "fill",
    iluminacion: settings.iluminacion || "51",
    tamano: settings.tamano || "20",
    maxtam: settings.maxtam ?? "1",
    textScalePct: settings.textScalePct || (settings.maxtam === "0" ? "75" : "100"),
    fuente: settings.fuente || "Inter",
    anim: normalizedAnim,
    animSpeed: settings.animSpeed || "smooth",
    negrilla: settings.negrilla ?? "1",
    mostrarver: settings.mostrarver ?? "1",
    mayus: settings.mayus ?? "0",
    borrartexto: settings.borrartexto ?? "0",
    colorlet: settings.colorlet || "#FFFFFF",
    colorsom: settings.colorsom || "rgba(0,0,0,1)",
    marg_arr: settings.marg_arr || "1.5",
    marg_aba: settings.marg_aba || "1.5",
    marg_izq: settings.marg_izq || "2.5",
    marg_der: settings.marg_der || "2.5",
    refSizePct: settings.refSizePct || "100",
    timerSizePct: settings.timerSizePct || "100",
    timerCorner: ["top-left", "top-right", "bottom-left", "bottom-right"].includes(settings.timerCorner) ? settings.timerCorner : "top-right"
  });
  if (settings.obs_config) {
    try {
      const parsedObs = JSON.parse(settings.obs_config);
      if (parsedObs && typeof parsedObs === "object") {
        liveState.obsConfig = Object.assign({}, liveState.obsConfig, parsedObs);
      }
    } catch (e) {}
  }
  syncObsConfigUi();

  savedBgIluminacion = String(liveState.iluminacion || "51");
  syncReturnBgButton();

  document.getElementById("ilumRange").value = liveState.iluminacion;
  document.getElementById("ilumVal").textContent = liveState.iluminacion + "%";
  [...NOTE_IDS, ...MARQUEE_IDS].forEach(k => {
    const el = document.getElementById(k);
    if (el && settings[k]) el.value = settings[k];
  });
  styleBindings.forEach(([elId, key, prop]) => {
    const el = document.getElementById(elId);
    if (!el) return;
    if (prop === "checked") el.checked = liveState[key] === "1";
    else if (liveState[key]) el.value = liveState[key];
  });
  syncMarginLabels();
  applyTextScaleUi(liveState.textScalePct ?? (liveState.maxtam === "0" ? "75" : "100"));
  syncRefSizeUi();
  syncMuteChrome();
  syncFitButtonLabel();
  syncBlackoutChrome();
  syncVisorStatusUi();
  syncLetradorStatusUi();
  pollServerLetradorDiagnostics();
  syncNoteSlotVisibility("anuncio");
  syncNoteSlotVisibility("nota");
  syncNotesAnunciosLiveUi();
  syncTimerModuleUi();
  syncLocalVideoLiveBar();
  const fuenteEl = document.getElementById("optFuente");
  if (fuenteEl && ![...fuenteEl.options].some(o => o.value === liveState.fuente)) {
    liveState.fuente = "Inter";
    fuenteEl.value = "Inter";
  }
  updateFontPreviewSample(liveState.fuente);

  document.getElementById("homeDbSummary").textContent = formatHomeLibrarySummary(status);

  await loadBiblesList();
  if (isLocalConsole()) {
    refreshDisplayInfo().catch(() => {});
  }
  let hasActiveServerStage = false;
  try {
    const roleParam = isLocalConsole() ? "console" : "remote_console";
    const srvSt = await api(`/api/live_state?role=${roleParam}&t=${Date.now()}`);
    if (srvSt && typeof srvSt === "object") {
      if (srvSt.hostAudio) handleIncomingHostAudio(srvSt.hostAudio);
      hasActiveServerStage = Boolean(
        Number(srvSt._seq || 0) > 0 ||
        srvSt.bgUrl || srvSt.text || srvSt.ytId || srvSt.presUrl || srvSt.anuncio ||
        (srvSt.timerMode && srvSt.timerMode !== "off")
      );
      if (hasActiveServerStage) {
        liveSeq = Math.max(liveSeq, Number(srvSt._seq || 0));
        applyRemoteStageSnapshot(srvSt);
      }
    }
  } catch (e) {}
  initDesktopStageSync();
  if (!hasActiveServerStage && isLocalConsole()) {
    broadcastState();
  } else {
    try {
      const localSnap = { ...liveState, appVersion: APP_VERSION, _bootId: LIVE_BOOT_ID, _seq: liveSeq };
      if (dobleFrame && dobleFrame.contentWindow) dobleFrame.contentWindow.postMessage({ type: "STATE", payload: localSnap }, "*");
    } catch (e) {}
  }

  try { localStorage.removeItem("proyekmedia_minivisor_pos"); } catch (e) {}
  syncMiniVisorReserve();
  restoreMediosPosition();
  syncMediosChrome();
  syncViewportScrollFallback();
  setTimeout(() => {
    loadLocalMediosCatalog().catch(err => pushClientError("catalog_boot", err && err.message ? err.message : String(err || "Error catalog")));
  }, 80);
  if (isLocalConsole()) {
    setTimeout(() => { try { stageChannel.postMessage({ type: "VISOR_PING" }); } catch (e) {} }, 250);
    reportHostAudioToServer(true);
  } else {
    promptRemoteAudioTargetIfNeeded(false);
  }
})().catch(err => {
  pushClientError("bootstrap_fatal", err && err.message ? err.message : String(err || "Bootstrap error"));
});
