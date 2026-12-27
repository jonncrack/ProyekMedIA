(() => {
  "use strict";

  const LAN_TOKEN_KEY = "proyekmedia_lan_token";
  const MANDO_AUDIO_TARGET_KEY = "proyekmedia_mando_audio_target";
  const NOTE_IDS = ["nota1", "nota2", "nota3", "nota4", "nota5", "nota6", "nota7", "nota8"];
  const MARQUEE_IDS = ["anuncio1", "anuncio2", "anuncio3", "anuncio4", "anuncio5", "anuncio6", "anuncio7", "anuncio8"];

  let stageState = {};
  let biblesList = [];
  let booksList = [];
  let allBooksRaw = [];
  let activeBibleTestament = "all";
  let activeVerses = [];
  let mandoBibleHistory = [];
  let mandoAntifonal = false;
  let songsList = [];
  let favoritesList = [];
  let songsViewMode = "all";
  let activeSong = null;
  let activeStanzas = [];
  let activeTags = [];
  let mediaCatalog = null;
  let decksList = [];
  let activeDeck = null;
  let outlinesList = [];
  let activeOutline = null;
  let activeOutlinePoints = [];
  let savedSettings = {};
  let liveTtsAudio = null;
  let localYtAudioEl = null;
  let localYtAudioState = { id: "", title: "", playing: false, loop: true, volume: 0.8 };
  let hostAudioState = { yt: { id: "", title: "", playing: false, loop: true, volume: 0.8 }, tts: { speaking: false, verse: 0 } };
  let sseConn = null;
  let mandoSavedBeforePres = null;
  let mandoTimerTab = "clock";
  let mandoTimerPlace = "corner";
  let mandoTimerCorner = "top-right";
  let mandoTimerTarget = "visor";

  function isLocalhostClient() {
    const h = (location.hostname || "").toLowerCase();
    return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
  }
  let mandoAudioTarget = "host";
  let mandoAudioChosen = false;
  try {
    const savedAt = sessionStorage.getItem(MANDO_AUDIO_TARGET_KEY);
    if (savedAt === "host" || savedAt === "local") {
      mandoAudioTarget = savedAt;
      mandoAudioChosen = true;
    }
  } catch (e) {}

  function isMandoUsingHostAudio() {
    return isLocalhostClient() ? true : mandoAudioTarget === "host";
  }
  function syncMandoAudioTargetUi() {
    const btn = document.getElementById("btnHudAudioTarget");
    if (!btn) return;
    if (isLocalhostClient()) {
      btn.hidden = true;
      return;
    }
    btn.hidden = false;
    const toHost = mandoAudioTarget === "host";
    btn.classList.toggle("green-active", toHost);
    btn.classList.toggle("gold-active", !toHost);
    btn.textContent = toHost ? "🖥️ Principal" : "📱 Aquí";
    btn.title = toHost ? "Audio sonará en Computadora Principal (clic para cambiar)" : "Audio sonará en este dispositivo (clic para cambiar)";
  }
  function setMandoAudioTarget(target, announce = true) {
    mandoAudioTarget = target === "local" ? "local" : "host";
    mandoAudioChosen = true;
    try { sessionStorage.setItem(MANDO_AUDIO_TARGET_KEY, mandoAudioTarget); } catch (e) {}
    syncMandoAudioTargetUi();
    syncMandoYtAudioUi();
    if (announce) {
      showToast(mandoAudioTarget === "host" ? "Audio dirigido a la PC Principal" : "Audio dirigido a este dispositivo");
    }
  }
  function promptMandoAudioTargetIfNeeded(forceOpen = false) {
    if (isLocalhostClient()) return;
    if (!forceOpen && mandoAudioChosen) return;
    const ov = document.getElementById("mandoAudioTargetOverlay");
    if (ov) ov.hidden = false;
  }
  async function sendHostAudio(cmd) {
    const res = await api("/api/audio/host", { method: "POST", body: JSON.stringify(cmd || {}) });
    if (res && res.hostAudio) {
      hostAudioState = res.hostAudio;
      syncMandoYtAudioUi();
    }
    return res;
  }

  function getLanToken() {
    try { return (localStorage.getItem(LAN_TOKEN_KEY) || "").trim(); } catch (e) { return ""; }
  }
  function setLanToken(tok) {
    try {
      if (tok) localStorage.setItem(LAN_TOKEN_KEY, tok.trim());
      else localStorage.removeItem(LAN_TOKEN_KEY);
    } catch (e) {}
  }
  function authHeaders(extra = {}) {
    const h = { ...extra };
    const tok = getLanToken();
    if (tok) h["X-ProyekMedia-Token"] = tok;
    return h;
  }

  function showToast(msg, isError = false) {
    const wrap = document.getElementById("mandoToastWrap");
    if (!wrap) return;
    const el = document.createElement("div");
    el.className = "toast-pill" + (isError ? " err" : "");
    el.textContent = msg;
    wrap.appendChild(el);
    setTimeout(() => el.remove(), 2800);
  }

  function promptAuthOverlay(errMsg = "") {
    const ov = document.getElementById("mandoAuthOverlay");
    const errEl = document.getElementById("mandoAuthErr");
    const inp = document.getElementById("mandoTokenInput");
    if (!ov) return;
    ov.hidden = false;
    if (errEl) {
      errEl.textContent = errMsg;
      errEl.hidden = !errMsg;
    }
    if (inp) setTimeout(() => inp.focus(), 50);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      ...opts,
      headers: authHeaders({ "Content-Type": "application/json", ...(opts.headers || {}) }),
    });
    if (res.status === 401) {
      setLanToken("");
      promptAuthOverlay("Token requerido o expirado. Escanea el QR en la Computadora Principal.");
      throw new Error("Autorización requerida");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    return data;
  }

  async function patchStage(patch, toastMsg = "") {
    try {
      const res = await api("/api/live_state/patch", {
        method: "POST",
        body: JSON.stringify({ ...patch, _lastActor: "remote" }),
      });
      if (res && res.state) applyStageUi(res.state);
      if (toastMsg) showToast(toastMsg);
      return res;
    } catch (err) {
      showToast(err.message || "Error al proyectar", true);
      throw err;
    }
  }

  async function stepRemote(dir) {
    try {
      const res = await api("/api/remote/step", {
        method: "POST",
        body: JSON.stringify({ dir }),
      });
      if (res && res.state) applyStageUi(res.state);
    } catch (err) {
      showToast(err.message || "Nada para avanzar", true);
    }
  }

  function applyStageUi(st) {
    if (!st || typeof st !== "object") return;
    stageState = st;

    const titleEl = document.getElementById("hudStageTitle");
    const nowTextEl = document.getElementById("hudNowText");
    const nowRefEl = document.getElementById("hudNowRef");
    const nextHintEl = document.getElementById("hudNextHint");
    const retBgBtn = document.getElementById("btnReturnBg");
    const blackoutBtn = document.getElementById("btnBlackout");
    const muteBtn = document.getElementById("btnMute");

    const hasYt = Boolean((st.ytId || "").trim());
    const hasPres = Boolean((st.presUrl || "").trim());
    const isVisual = hasYt || hasPres;
    if (retBgBtn) retBgBtn.hidden = !isVisual;

    if (titleEl) {
      const kindLabels = {
        bible: "Biblia en vivo",
        song: "Canto en vivo",
        slide: "Diapositiva",
        outline: "Bosquejo",
        note: "Aviso en vivo",
      };
      titleEl.textContent = st.stageTitle || kindLabels[st.stageKind] || (hasYt ? "YouTube en vivo" : "ProyekMedIA Mando");
    }

    if (nowTextEl) {
      if (hasYt) nowTextEl.textContent = "▶ Video de YouTube en Visor";
      else if (hasPres) nowTextEl.textContent = st.presTitle || "🖼️ Diapositiva en Visor";
      else if ((st.text || "").trim()) nowTextEl.textContent = st.text.trim();
      else if ((st.anuncio || "").trim()) nowTextEl.textContent = `📜 Cintillo: ${st.anuncio.trim()}`;
      else nowTextEl.textContent = "Sin texto en pantalla";
    }

    if (nowRefEl) {
      const rawBg = String(st.bgUrl || "").trim();
      let bgLabel = "Sin fondo";
      if (rawBg) {
        if (/^data:/i.test(rawBg)) {
          bgLabel = "Fondo activo";
        } else {
          try {
            bgLabel = decodeURIComponent(rawBg.split("?")[0].split("#")[0].split("/").pop() || "") || "Fondo activo";
          } catch (e) {
            bgLabel = "Fondo activo";
          }
        }
      }
      nowRefEl.textContent = st.ref || (st.anuncio ? "Cintillo activo" : `Fondo: ${bgLabel}`);
    }
    if (nextHintEl) {
      nextHintEl.textContent = st.nextRef ? `Sig: ${st.nextRef}` : "";
    }

    const isBlack = Boolean(st.blackout) || Number(st.iluminacion ?? 51) === 0;
    if (blackoutBtn) {
      blackoutBtn.setAttribute("aria-pressed", isBlack ? "true" : "false");
      blackoutBtn.classList.toggle("active", isBlack);
      blackoutBtn.textContent = isBlack ? "☀️ Restaurar" : "⬛ Negro";
    }

    const isMuted = Boolean(st.appMuted);
    if (muteBtn) {
      muteBtn.setAttribute("aria-pressed", isMuted ? "true" : "false");
      muteBtn.classList.toggle("active", isMuted);
      muteBtn.textContent = isMuted ? "🔇 Mute ON" : "🔊 Audio";
    }

    const ilumR = document.getElementById("mandoIlumRange");
    const ilumV = document.getElementById("mandoIlumVal");
    if (ilumR && st.iluminacion != null) ilumR.value = st.iluminacion;
    if (ilumV && st.iluminacion != null) ilumV.textContent = `${st.iluminacion}%`;

    const txtRng = document.getElementById("mandoTextSizeRange");
    const txtVal = document.getElementById("mandoTextSizeVal");
    const resolvedTxtPct = st.textScalePct != null && String(st.textScalePct).trim() !== ""
      ? Math.max(40, Math.min(100, Math.round(Number(st.textScalePct))))
      : (st.maxtam === "0" ? 75 : 100);
    if (txtRng) txtRng.value = String(resolvedTxtPct);
    if (txtVal) txtVal.textContent = `${resolvedTxtPct}%`;

    const animSel = document.getElementById("mandoAnimSelect");
    const speedSel = document.getElementById("mandoAnimSpeedSelect");
    if (animSel && st.anim) animSel.value = st.anim === "fadeIn" ? "crossfade" : st.anim;
    if (speedSel && st.animSpeed) speedSel.value = st.animSpeed;

    const mvChk = document.getElementById("mandoMostrarVer");
    const refRng = document.getElementById("mandoRefSizeRange");
    const refVal = document.getElementById("mandoRefSizeVal");
    const refWrap = document.getElementById("mandoRefSizeWrap");
    const showVer = st.mostrarver !== "0";
    if (mvChk) mvChk.checked = showVer;
    if (refRng) {
      if (st.refSizePct != null) refRng.value = String(st.refSizePct);
      refRng.disabled = !showVer;
    }
    if (refVal && st.refSizePct != null) refVal.textContent = `${st.refSizePct}%`;
    if (refWrap) refWrap.style.opacity = showVer ? "1" : "0.45";

    const maxBtn = document.getElementById("btnToggleMaxTam");
    if (maxBtn) maxBtn.textContent = st.maxtam === "0" ? "Auto Máx: No" : "Auto Máx: Sí";
    const ajBtn = document.getElementById("btnToggleAjuste");
    if (ajBtn) ajBtn.textContent = st.ajuste === "contain" ? "Fondo: Ajustar" : "Fondo: Llenar";
    const borChk = document.getElementById("mandoBorrarTexto");
    if (borChk) borChk.checked = st.borrartexto === "1";

    const mqSpeed = document.getElementById("mMarqueeSpeedRange");
    const mqVal = document.getElementById("mMarqueeSpeedVal");
    if (mqSpeed && st.anuncioSpeed != null) mqSpeed.value = st.anuncioSpeed;
    if (mqVal && st.anuncioSpeed != null) mqVal.textContent = `${st.anuncioSpeed}s`;

    const tTarget = st.timerTarget === "letrador" ? "letrador" : "visor";
    mandoTimerTarget = tTarget;
    const tHideBtn = document.getElementById("btnMTimerHide");
    if (tHideBtn) tHideBtn.textContent = (st.timerMode && st.timerMode !== "off" && tTarget === "letrador") ? "Quitar del Letrador" : "Quitar del Visor";

    const tPlace = st.timerPlacement === "center" ? "center" : "corner";
    mandoTimerPlace = tPlace;
    document.querySelectorAll("[data-mtimer-place]").forEach(b => b.classList.toggle("active", b.dataset.mtimerPlace === tPlace));
    const tCorner = ["top-left", "top-right", "bottom-left", "bottom-right"].includes(st.timerCorner) ? st.timerCorner : "top-right";
    mandoTimerCorner = tCorner;
    const mCornerGrp = document.getElementById("mandoTimerCornerGroup");
    if (mCornerGrp) mCornerGrp.hidden = tPlace !== "corner";
    document.querySelectorAll("[data-mtimer-corner]").forEach(b => b.classList.toggle("active", b.dataset.mtimerCorner === tCorner));
    const tRng = document.getElementById("mTimerSizeRange");
    const tVal = document.getElementById("mTimerSizeVal");
    if (tRng && st.timerSizePct != null) tRng.value = String(st.timerSizePct);
    if (tVal && st.timerSizePct != null) tVal.textContent = `${st.timerSizePct}%`;
    const zScale = Number(st.presZoomScale || 1);
    document.querySelectorAll("[data-mzoom]").forEach(b => b.classList.toggle("active", Math.abs(Number(b.dataset.mzoom) - zScale) < 0.05));

    if (st.hostAudio && typeof st.hostAudio === "object") {
      hostAudioState = st.hostAudio;
      syncMandoYtAudioUi();
    }

    // Resaltar ítem activo en listas abiertas
    const ctx = st.ctx || {};
    document.querySelectorAll("#mBibleList .tap-card").forEach((card, i) => {
      const sameCh = ctx.kind === "bible" && Number(card.dataset.bookId) === Number(ctx.bookId) && Number(card.dataset.chapter) === Number(ctx.chapter);
      card.classList.toggle("active", Boolean(sameCh && Number(card.dataset.verseIdx) === Number(ctx.verseIdx)));
    });
    document.querySelectorAll("#mSongStanzas .tap-card").forEach((card, i) => {
      const sameSong = ctx.kind === "song" && activeSong && Number(activeSong.id) === Number(ctx.songId);
      card.classList.toggle("active", Boolean(sameSong && i === Number(ctx.stanzaIdx)));
    });
    document.querySelectorAll("#mMediaGrid .m-thumb").forEach(btn => {
      btn.classList.toggle("active", Boolean(st.bgUrl && btn.dataset.bgUrl === st.bgUrl));
    });
    document.querySelectorAll("#mSlidesGrid .m-thumb").forEach((btn, i) => {
      const sameDeck = ctx.kind === "slide" && activeDeck && String(activeDeck.id) === String(ctx.deckId);
      btn.classList.toggle("active", Boolean(sameDeck && i === Number(ctx.slideIdx)));
    });
    document.querySelectorAll("#mOutlinePoints .tap-card").forEach((btn, i) => {
      const sameOut = ctx.kind === "outline" && activeOutline && Number(activeOutline.id) === Number(ctx.outlineId);
      btn.classList.toggle("active", Boolean(sameOut && i === Number(ctx.pointIdx)));
    });
  }

  let sseReconnectTimer = null;
  let lastSseAt = 0;
  let lastMandoSig = "";
  let mandoPollStarted = false;

  function applyStageIfFresh(st) {
    if (!st || typeof st !== "object") return;
    const sig = `${st._bootId || ""}:${st._seq || 0}`;
    if (sig !== ":" && sig === lastMandoSig) return;
    lastMandoSig = sig;
    applyStageUi(st);
  }

  function pollStageOnce() {
    fetch(`/api/live_state?ts=${Date.now()}`, { cache: "no-store" })
      .then(r => r.json())
      .then(st => {
        const dot = document.getElementById("hudConnDot");
        if (dot) dot.classList.add("ok");
        applyStageIfFresh(st);
      })
      .catch(() => {
        const dot = document.getElementById("hudConnDot");
        if (dot) dot.classList.remove("ok");
      });
  }

  function startSse() {
    if (sseReconnectTimer) {
      clearTimeout(sseReconnectTimer);
      sseReconnectTimer = null;
    }
    if (sseConn) {
      try { sseConn.close(); } catch (e) {}
      sseConn = null;
    }
    const dot = document.getElementById("hudConnDot");
    sseConn = new EventSource("/api/stage/stream");
    lastSseAt = Date.now();
    sseConn.onopen = () => {
      lastSseAt = Date.now();
      if (dot) dot.classList.add("ok");
      pollStageOnce();
    };
    sseConn.onerror = () => {
      if (dot) dot.classList.remove("ok");
      try { sseConn.close(); } catch (e) {}
      sseConn = null;
      if (!sseReconnectTimer) {
        sseReconnectTimer = setTimeout(startSse, 1400);
      }
    };
    sseConn.onmessage = ev => {
      lastSseAt = Date.now();
      if (dot) dot.classList.add("ok");
      try {
        const st = JSON.parse(ev.data || "{}");
        applyStageIfFresh(st);
      } catch (e) {}
    };

    if (!mandoPollStarted) {
      mandoPollStarted = true;
      let tick = 0;
      setInterval(() => {
        tick += 1;
        const open = Boolean(sseConn && sseConn.readyState === 1);
        const stale = open && (Date.now() - lastSseAt > 8500);
        if (stale) startSse();
        if (!open || stale || (tick % 3 === 0)) pollStageOnce();
      }, 1500);
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
          pollStageOnce();
          if (!sseConn || sseConn.readyState !== 1) startSse();
        }
      });
      window.addEventListener("online", () => {
        pollStageOnce();
        startSse();
      });
    }
  }

  // -------------------- AUTH BOOT --------------------
  async function initAuth() {
    const sp = new URLSearchParams(location.search);
    const urlTok = (sp.get("token") || "").trim();
    if (urlTok) {
      setLanToken(urlTok);
      sp.delete("token");
      const cleanQs = sp.toString();
      const cleanUrl = location.pathname + (cleanQs ? `?${cleanQs}` : "") + location.hash;
      try { history.replaceState(null, "", cleanUrl); } catch (e) {}
    }

    const res = await fetch("/api/auth/status", { headers: authHeaders() });
    const st = await res.json().catch(() => ({}));
    if (st.requires_token && !st.authenticated) {
      if (st.is_local) {
        const b = await fetch("/api/auth/bootstrap").then(r => r.json()).catch(() => ({}));
        if (b && b.token) {
          setLanToken(b.token);
          return true;
        }
      }
      promptAuthOverlay();
      return false;
    }
    return true;
  }

  document.getElementById("mandoAuthForm")?.addEventListener("submit", async e => {
    e.preventDefault();
    const inp = document.getElementById("mandoTokenInput");
    const tok = (inp?.value || "").trim();
    if (!tok) return;
    setLanToken(tok);
    const st = await fetch("/api/auth/status", { headers: authHeaders() }).then(r => r.json()).catch(() => ({}));
    if (!st.requires_token || st.authenticated) {
      document.getElementById("mandoAuthOverlay").hidden = true;
      await loadAllInitialData();
      showToast("Dispositivo autorizado");
    } else {
      setLanToken("");
      promptAuthOverlay("Token incorrecto. Vuelve a escanear el código QR en la Computadora Principal.");
    }
  });

  // -------------------- HUD CONTROLS --------------------
  document.getElementById("btnHudSettings")?.addEventListener("click", e => {
    const box = document.getElementById("hudSlidersBox");
    if (!box) return;
    box.hidden = !box.hidden;
    e.currentTarget.setAttribute("aria-pressed", !box.hidden ? "true" : "false");
  });
  document.getElementById("btnStepPrev")?.addEventListener("click", () => stepRemote(-1));
  document.getElementById("btnStepNext")?.addEventListener("click", () => stepRemote(1));

  document.getElementById("btnHudAudioTarget")?.addEventListener("click", () => promptMandoAudioTargetIfNeeded(true));
  document.getElementById("btnMandoChooseHostAudio")?.addEventListener("click", () => {
    setMandoAudioTarget("host", true);
    document.getElementById("mandoAudioTargetOverlay").hidden = true;
  });
  document.getElementById("btnMandoChooseLocalAudio")?.addEventListener("click", () => {
    setMandoAudioTarget("local", true);
    document.getElementById("mandoAudioTargetOverlay").hidden = true;
  });

  document.getElementById("btnClearText")?.addEventListener("click", () => {
    mandoSavedBeforePres = null;
    if (liveTtsAudio) {
      try { liveTtsAudio.pause(); } catch (e) {}
    }
    patchStage({
      text: "",
      ref: "",
      stageKind: "",
      stageTitle: "",
      nextText: "",
      nextRef: "",
      nextSlideUrl: "",
      ctx: {}
    }, "Texto limpiado");
  });

  document.getElementById("btnClearMarquee")?.addEventListener("click", () => {
    patchStage({ anuncio: "" }, "Anuncio ocultado");
  });

  document.getElementById("btnBlackout")?.addEventListener("click", () => {
    const isBlack = Boolean(stageState.blackout) || Number(stageState.iluminacion ?? 51) === 0;
    if (!isBlack) {
      const saved = Number(stageState.iluminacion || 51) > 0 ? String(stageState.iluminacion) : "51";
      patchStage({ blackout: true, savedBgIluminacion: saved, iluminacion: "0" }, "Pantalla en negro");
    } else {
      const restore = String(stageState.savedBgIluminacion || "51");
      patchStage({ blackout: false, iluminacion: restore === "0" ? "51" : restore }, "Iluminación restaurada");
    }
  });

  document.getElementById("btnMute")?.addEventListener("click", () => {
    const nextMuted = !Boolean(stageState.appMuted);
    if (liveTtsAudio) liveTtsAudio.muted = nextMuted;
    if (localYtAudioEl) localYtAudioEl.muted = nextMuted;
    patchStage({ appMuted: nextMuted, videoMuted: nextMuted }, nextMuted ? "Todo silenciado" : "Audio activado");
  });

  document.getElementById("btnReturnBg")?.addEventListener("click", () => {
    const restore = String(stageState.savedBgIluminacion || "51");
    const restorePatch = mandoSavedBeforePres
      ? {
          text: mandoSavedBeforePres.text || "",
          ref: mandoSavedBeforePres.ref || "",
          stageKind: mandoSavedBeforePres.stageKind || "",
          stageTitle: mandoSavedBeforePres.stageTitle || "",
          nextText: mandoSavedBeforePres.nextText || "",
          nextRef: mandoSavedBeforePres.nextRef || "",
          ctx: mandoSavedBeforePres.ctx || {},
        }
      : { stageKind: "", stageTitle: "", nextText: "", nextRef: "", ctx: {} };
    mandoSavedBeforePres = null;
    patchStage({
      ytId: "",
      presType: "",
      presUrl: "",
      presTitle: "",
      presZoomScale: 1,
      presZoomX: 50,
      presZoomY: 50,
      nextSlideUrl: "",
      iluminacion: restore === "0" ? "51" : restore,
      ...restorePatch,
    }, restorePatch.text ? "De vuelta al fondo y texto anterior" : "De vuelta al fondo");
  });

  let ilumTimer = null;
  document.getElementById("mandoIlumRange")?.addEventListener("input", e => {
    const val = e.target.value;
    document.getElementById("mandoIlumVal").textContent = `${val}%`;
    clearTimeout(ilumTimer);
    ilumTimer = setTimeout(() => {
      patchStage({ iluminacion: val, blackout: Number(val) === 0, ...(Number(val) > 0 ? { savedBgIluminacion: val } : {}) });
    }, 60);
  });

  document.getElementById("mandoAnimSelect")?.addEventListener("change", e => {
    patchStage({ anim: e.target.value });
    saveSettingPatch({ anim: e.target.value });
  });
  document.getElementById("mandoAnimSpeedSelect")?.addEventListener("change", e => {
    patchStage({ animSpeed: e.target.value });
    saveSettingPatch({ animSpeed: e.target.value });
  });
  document.getElementById("mandoMostrarVer")?.addEventListener("change", e => {
    const on = Boolean(e.target.checked);
    const val = on ? "1" : "0";
    const refRng = document.getElementById("mandoRefSizeRange");
    const refWrap = document.getElementById("mandoRefSizeWrap");
    if (refRng) refRng.disabled = !on;
    if (refWrap) refWrap.style.opacity = on ? "1" : "0.45";
    patchStage({ mostrarver: val });
    saveSettingPatch({ mostrarver: val });
  });
  let textSizeTimer = null;
  document.getElementById("mandoTextSizeRange")?.addEventListener("input", e => {
    const val = Math.max(40, Math.min(100, Math.round(Number(e.target.value || 100))));
    const maxtamVal = val >= 100 ? "1" : "0";
    const lbl = document.getElementById("mandoTextSizeVal");
    if (lbl) lbl.textContent = `${val}%`;
    const maxBtn = document.getElementById("btnToggleMaxTam");
    if (maxBtn) maxBtn.textContent = maxtamVal === "0" ? "Auto Máx: No" : "Auto Máx: Sí";
    clearTimeout(textSizeTimer);
    textSizeTimer = setTimeout(() => {
      patchStage({ textScalePct: String(val), maxtam: maxtamVal });
      saveSettingPatch({ textScalePct: String(val), maxtam: maxtamVal });
    }, 60);
  });
  let refSizeTimer = null;
  document.getElementById("mandoRefSizeRange")?.addEventListener("input", e => {
    const val = String(e.target.value || "100");
    const lbl = document.getElementById("mandoRefSizeVal");
    if (lbl) lbl.textContent = `${val}%`;
    clearTimeout(refSizeTimer);
    refSizeTimer = setTimeout(() => {
      patchStage({ refSizePct: val });
      saveSettingPatch({ refSizePct: val });
    }, 60);
  });
  document.getElementById("mandoTtsVoiceSelect")?.addEventListener("change", async e => {
    try { await api("/api/tts/config", { method: "POST", body: JSON.stringify({ tts_voice_preset: e.target.value }) }); } catch (err) {}
    showToast("Voz bíblica actualizada");
  });
  document.getElementById("mandoTtsSpeed")?.addEventListener("change", async e => {
    try { await api("/api/tts/config", { method: "POST", body: JSON.stringify({ tts_speed: e.target.value }) }); } catch (err) {}
  });
  document.getElementById("btnMandoOpenLetrador")?.addEventListener("click", () => window.open("/letrador", "_blank", "noopener"));
  document.getElementById("btnMandoOpenVisor")?.addEventListener("click", () => window.open("/visor", "_blank", "noopener"));

  document.getElementById("btnToggleMaxTam")?.addEventListener("click", () => {
    const nextVal = stageState.maxtam === "0" ? "1" : "0";
    const nextPct = nextVal === "1" ? "100" : String(Math.min(96, Math.max(40, Number(stageState.textScalePct || 75) >= 100 ? 75 : Number(stageState.textScalePct || 75))));
    patchStage({ maxtam: nextVal, textScalePct: nextPct });
    saveSettingPatch({ maxtam: nextVal, textScalePct: nextPct });
  });

  document.getElementById("btnToggleAjuste")?.addEventListener("click", () => {
    const nextVal = stageState.ajuste === "contain" ? "fill" : "contain";
    patchStage({ ajuste: nextVal });
    saveSettingPatch({ ajuste: nextVal });
  });

  document.getElementById("mandoBorrarTexto")?.addEventListener("change", e => {
    const nextVal = e.target.checked ? "1" : "0";
    patchStage({ borrartexto: nextVal });
    saveSettingPatch({ borrartexto: nextVal });
  });

  async function saveSettingPatch(patch) {
    try {
      await api("/api/settings", { method: "PUT", body: JSON.stringify(patch) });
      Object.assign(savedSettings, patch);
    } catch (e) {}
  }

  // -------------------- NAVIGATION TABS --------------------
  const tabPanes = {
    bible: "paneBible",
    songs: "paneSongs",
    media: "paneMedia",
    present: "panePresent",
    avisos: "paneAvisos",
  };
  function switchTab(tab) {
    Object.entries(tabPanes).forEach(([k, id]) => {
      const el = document.getElementById(id);
      if (el) el.hidden = k !== tab;
    });
    document.querySelectorAll(".tab-btn").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.tab === tab);
    });
    if (tab === "songs" && !songsList.length) loadSongs();
    if (tab === "media" && !mediaCatalog) loadMediaCatalog();
    if (tab === "present") {
      if (!decksList.length) loadPresentations();
      if (!outlinesList.length) loadOutlines();
    }
    if (tab === "avisos" && !Object.keys(savedSettings).length) loadSettingsAndAvisos();
  }
  document.querySelectorAll(".tab-btn").forEach(btn => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // -------------------- TAB 1: BIBLIA --------------------
  function activeBibleAbbr() {
    const sel = document.getElementById("mBibleVersion");
    const bid = Number(sel?.value || 0);
    const b = biblesList.find(x => Number(x.id) === bid);
    return b ? (b.abbr || b.name) : "RV1960";
  }

  async function loadBibles() {
    const rows = await api("/api/bibles");
    biblesList = Array.isArray(rows) ? rows : [];
    const sel = document.getElementById("mBibleVersion");
    if (!sel) return;
    sel.innerHTML = "";
    biblesList.forEach(b => {
      const opt = document.createElement("option");
      opt.value = b.id;
      opt.textContent = `${b.abbr ? `${b.abbr} · ` : ""}${b.name}`;
      if (b.is_default) opt.selected = true;
      sel.appendChild(opt);
    });
    await loadBooks();
  }

  function renderFilteredBooks(keepSelected = true) {
    const bSel = document.getElementById("mBibleBook");
    if (!bSel) return;
    const prevVal = keepSelected ? bSel.value : "";
    booksList = allBooksRaw.filter(bk => {
      const id = Number(bk.book_id || 0);
      if (activeBibleTestament === "AT") return id >= 1 && id <= 39;
      if (activeBibleTestament === "NT") return id >= 40;
      return true;
    });
    bSel.innerHTML = "";
    booksList.forEach(bk => {
      const opt = document.createElement("option");
      opt.value = bk.book_id;
      opt.textContent = bk.book_name;
      bSel.appendChild(opt);
    });
    if (booksList.length) {
      const targetBk = booksList.find(b => String(b.book_id) === String(prevVal)) || booksList[0];
      bSel.value = String(targetBk.book_id);
      populateChapters(targetBk, 1);
      loadChapter(targetBk.book_id, 1);
    }
  }

  async function loadBooks() {
    const bid = document.getElementById("mBibleVersion")?.value || "";
    const res = await api(`/api/bibles/books?bible_id=${encodeURIComponent(bid)}`);
    allBooksRaw = res.books || [];
    renderFilteredBooks(false);
  }

  document.querySelectorAll("#mBibleTestamentFilter [data-testament]").forEach(btn => {
    btn.addEventListener("click", () => {
      activeBibleTestament = btn.dataset.testament || "all";
      document.querySelectorAll("#mBibleTestamentFilter [data-testament]").forEach(b => b.classList.toggle("active", b === btn));
      renderFilteredBooks(false);
    });
  });

  function populateChapters(bk, chosen = 1) {
    const cSel = document.getElementById("mBibleChapter");
    if (!cSel || !bk) return;
    cSel.innerHTML = "";
    const total = Number(bk.chapters || 1);
    for (let ch = 1; ch <= total; ch++) {
      const opt = document.createElement("option");
      opt.value = String(ch);
      opt.textContent = `Cap. ${ch}`;
      if (ch === Number(chosen)) opt.selected = true;
      cSel.appendChild(opt);
    }
  }

  async function loadChapter(bookId, chapter, highlightVerse = -1) {
    const bid = document.getElementById("mBibleVersion")?.value || "1";
    const rows = await api(`/api/bibles/chapter?bible_id=${bid}&book_id=${bookId}&chapter=${chapter}`);
    activeVerses = Array.isArray(rows) ? rows : [];
    renderBibleList(activeVerses, false, highlightVerse);
  }

  function renderBibleList(rows, isSearchMode = false, highlightVerse = -1) {
    const box = document.getElementById("mBibleList");
    if (!box) return;
    box.innerHTML = "";
    if (!rows.length) {
      box.innerHTML = '<div class="empty-msg">Sin versículos encontrados.</div>';
      return;
    }
    const bibleId = Number(document.getElementById("mBibleVersion")?.value || 0);
    const abbr = activeBibleAbbr();
    const ctx = stageState.ctx || {};

    rows.forEach((v, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tap-card";
      btn.dataset.bookId = String(v.book_id);
      btn.dataset.chapter = String(v.chapter);
      btn.dataset.verseIdx = String(idx);
      const isLive = ctx.kind === "bible" && Number(ctx.bookId) === Number(v.book_id) && Number(ctx.chapter) === Number(v.chapter) && Number(ctx.verse) === Number(v.verse);
      if (isLive) btn.classList.add("active");

      const top = document.createElement("div");
      top.className = "tap-card-top";
      top.innerHTML = `<span>${v.book_name} ${v.chapter}:${v.verse}</span><span>${isSearchMode ? "Abrir y proyectar" : "Proyectar"}</span>`;
      const body = document.createElement("div");
      body.className = "tap-card-body";
      body.textContent = v.text;
      btn.append(top, body);

      btn.addEventListener("click", async () => {
        if (isSearchMode) {
          // Sincronizar selectores al capítulo completo para poder avanzar con Anterior/Siguiente
          const bSel = document.getElementById("mBibleBook");
          const matched = booksList.find(b => Number(b.book_id) === Number(v.book_id));
          if (bSel && matched) {
            bSel.value = String(matched.book_id);
            populateChapters(matched, v.chapter);
          }
          await loadChapter(v.book_id, v.chapter, v.verse);
          const vIdx = activeVerses.findIndex(x => Number(x.verse) === Number(v.verse));
          const selIdx = vIdx >= 0 ? vIdx : 0;
          await projectBibleVerse(bibleId, abbr, activeVerses, selIdx);
        } else {
          await projectBibleVerse(bibleId, abbr, rows, idx);
        }
      });
      box.appendChild(btn);
      if (highlightVerse > 0 && Number(v.verse) === Number(highlightVerse)) {
        setTimeout(() => btn.scrollIntoView({ block: "center" }), 30);
      }
    });
  }

  function renderMandoBibleHistory() {
    const row = document.getElementById("mBibleHistoryRow");
    if (!row) return;
    row.hidden = !mandoBibleHistory.length;
    row.innerHTML = "";
    mandoBibleHistory.forEach(item => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "hist-chip";
      chip.textContent = item.label;
      chip.addEventListener("click", async () => {
        const bSel = document.getElementById("mBibleBook");
        const matched = allBooksRaw.find(b => Number(b.book_id) === Number(item.v.book_id));
        if (matched && bSel) {
          if (activeBibleTestament !== "all") {
            activeBibleTestament = "all";
            document.querySelectorAll("#mBibleTestamentFilter [data-testament]").forEach(b => b.classList.toggle("active", b.dataset.testament === "all"));
            renderFilteredBooks(false);
          }
          bSel.value = String(matched.book_id);
          populateChapters(matched, item.v.chapter);
        }
        await loadChapter(item.v.book_id, item.v.chapter, item.v.verse);
        const idx = activeVerses.findIndex(x => Number(x.verse) === Number(item.v.verse));
        if (idx >= 0) await projectBibleVerse(item.bibleId, item.abbr, activeVerses, idx);
      });
      row.appendChild(chip);
    });
  }

  async function projectBibleVerse(bibleId, abbr, list, idx) {
    const v = list[idx];
    if (!v) return;
    mandoSavedBeforePres = null;
    const nxt = list[idx + 1] || null;
    const label = `${v.book_name} ${v.chapter}:${v.verse}`;
    mandoBibleHistory = [
      { label, bibleId, abbr, v },
      ...mandoBibleHistory.filter(x => x.label !== label),
    ].slice(0, 10);
    renderMandoBibleHistory();
    await patchStage({
      text: v.text,
      ref: `${label} (${abbr})`,
      stageKind: "bible",
      stageTitle: `${v.book_name} ${v.chapter}`,
      nextText: nxt ? nxt.text : "",
      nextRef: nxt ? `v. ${nxt.verse}` : "",
      nextSlideUrl: "",
      ytId: "",
      presType: "",
      presUrl: "",
      presTitle: "",
      ctx: {
        kind: "bible",
        bibleId: Number(bibleId),
        bookId: Number(v.book_id),
        bookName: v.book_name,
        chapter: Number(v.chapter),
        verseIdx: idx,
        verse: Number(v.verse),
        versesCount: list.length
      }
    });
    if (mandoAntifonal) {
      const tot = list.length;
      const vn = Number(v.verse);
      const isSpoken = vn % 2 === 0 || vn === tot;
      if (isSpoken) triggerMandoVerseTts(v, { bibleId, bookName: v.book_name });
    }
  }

  async function runBibleSearch() {
    const q = (document.getElementById("mBibleSearch")?.value || "").trim();
    const bid = document.getElementById("mBibleVersion")?.value || "1";
    if (!q) {
      const bId = document.getElementById("mBibleBook")?.value;
      const ch = document.getElementById("mBibleChapter")?.value || "1";
      if (bId) await loadChapter(bId, ch);
      return;
    }
    const rows = await api(`/api/bibles/search?bible_id=${bid}&q=${encodeURIComponent(q)}`);
    renderBibleList(Array.isArray(rows) ? rows : [], true);
  }

  document.getElementById("mBibleVersion")?.addEventListener("change", loadBooks);
  document.getElementById("mBibleBook")?.addEventListener("change", e => {
    const bk = booksList.find(b => String(b.book_id) === String(e.target.value));
    if (bk) {
      populateChapters(bk, 1);
      loadChapter(bk.book_id, 1);
    }
  });
  document.getElementById("mBibleChapter")?.addEventListener("change", e => {
    const bId = document.getElementById("mBibleBook")?.value;
    if (bId) loadChapter(bId, e.target.value);
  });
  document.getElementById("btnBibleSearch")?.addEventListener("click", runBibleSearch);
  document.getElementById("mBibleSearch")?.addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); runBibleSearch(); }
  });

  async function triggerMandoVerseTts(verseObj, meta = {}) {
    if (!verseObj || !verseObj.text) return;
    if (stageState.appMuted) return showToast("App silenciada (🔇)", true);
    if (isMandoUsingHostAudio()) {
      await sendHostAudio({
        action: "tts_play",
        verse: {
          source_ref: meta.source_ref || (meta.bibleId ? `local:${meta.bibleId}` : (stageState.ref || "")),
          book_id: Number(verseObj.book_id || 0),
          book_name: meta.bookName || verseObj.book_name || "",
          chapter: Number(verseObj.chapter || 0),
          verse: Number(verseObj.verse || 0),
          text: verseObj.text,
        },
      });
      showToast(`🖥️ Leyendo v.${verseObj.verse || ""} en PC Principal`);
      return;
    }
    try {
      showToast("Generando voz...");
      const res = await api("/api/tts/verse", {
        method: "POST",
        body: JSON.stringify({
          text: verseObj.text,
          source_ref: meta.source_ref || stageState.ref || "",
          book_id: Number(verseObj.book_id || 0),
          book_name: meta.bookName || verseObj.book_name || "",
          chapter: Number(verseObj.chapter || 0),
          verse: Number(verseObj.verse || 0),
        }),
      });
      if (res && res.audio_url) {
        if (liveTtsAudio) {
          try { liveTtsAudio.pause(); } catch (e) {}
        }
        liveTtsAudio = new Audio(res.audio_url);
        liveTtsAudio.muted = Boolean(stageState.appMuted);
        await liveTtsAudio.play();
      }
    } catch (err) {
      showToast(err.message || "No se pudo reproducir voz TTS", true);
    }
  }

  document.getElementById("btnBibleTts")?.addEventListener("click", async () => {
    const ctx = stageState.ctx || {};
    const txt = (stageState.text || "").trim();
    if (!txt || ctx.kind !== "bible") return showToast("Proyecta primero un versículo", true);
    await triggerMandoVerseTts({
      text: txt,
      book_id: ctx.bookId || 0,
      book_name: ctx.bookName || "",
      chapter: ctx.chapter || 0,
      verse: ctx.verse || 0,
    }, { bibleId: ctx.bibleId || 0, bookName: ctx.bookName || "" });
  });

  document.getElementById("btnBibleTtsStop")?.addEventListener("click", async () => {
    if (liveTtsAudio) {
      try { liveTtsAudio.pause(); liveTtsAudio.currentTime = 0; } catch (e) {}
    }
    if (isMandoUsingHostAudio()) {
      await sendHostAudio({ action: "tts_stop" });
    }
    showToast("Voz detenida");
  });

  document.getElementById("btnBibleAntifonal")?.addEventListener("click", e => {
    mandoAntifonal = !mandoAntifonal;
    e.currentTarget.setAttribute("aria-pressed", String(mandoAntifonal));
    e.currentTarget.classList.toggle("gold-active", mandoAntifonal);
    showToast(mandoAntifonal ? "⚡ Modo Antifonal activado (pares y final)" : "Modo Antifonal desactivado");
  });

  // -------------------- TAB 2: CANTOS --------------------
  function parseSongTags(stanzas, rawMeta) {
    let parsed = [];
    if (rawMeta) {
      try {
        const tmp = JSON.parse(rawMeta);
        if (Array.isArray(tmp)) parsed = tmp;
      } catch (e) {}
    }
    return stanzas.map((_, i) => {
      const m = parsed[i];
      if (typeof m === "string") return m || "verse";
      if (m && typeof m === "object") return m.tag || "verse";
      return "verse";
    });
  }

  async function loadSongs() {
    const q = (document.getElementById("mSongSearch")?.value || "").trim();
    if (songsViewMode === "culto") {
      const favs = await api("/api/favorites");
      favoritesList = Array.isArray(favs) ? favs : [];
      songsList = q
        ? favoritesList.filter(f => (f.title || "").toLowerCase().includes(q.toLowerCase()))
        : favoritesList;
    } else {
      const rows = await api(`/api/songs?q=${encodeURIComponent(q)}&limit=250`);
      songsList = Array.isArray(rows) ? rows : [];
    }
    renderSongsList();
  }

  function renderSongsList() {
    const listEl = document.getElementById("mSongsList");
    const stanzasEl = document.getElementById("mSongStanzas");
    const backBtn = document.getElementById("btnSongBack");
    const addFavBtn = document.getElementById("btnSongAddCulto");
    if (listEl) listEl.hidden = false;
    if (stanzasEl) stanzasEl.hidden = true;
    if (backBtn) backBtn.hidden = true;
    if (addFavBtn) addFavBtn.hidden = true;
    if (!listEl) return;
    listEl.innerHTML = "";
    if (!songsList.length) {
      listEl.innerHTML = `<div class="empty-msg">${songsViewMode === "culto" ? "La Lista del Culto está vacía." : "No se encontraron cantos."}</div>`;
      return;
    }
    songsList.forEach(s => {
      const sid = s.song_id || s.id;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tap-card";
      if (activeSong && Number(activeSong.id) === Number(sid)) btn.classList.add("active");
      const top = document.createElement("div");
      top.className = "tap-card-top";
      top.innerHTML = `<span>${s.title || "Canto"}</span><span>${s.tone || s.songbook_name || ""}</span>`;
      const prev = document.createElement("div");
      prev.className = "tap-card-body";
      prev.style.color = "var(--muted)";
      prev.style.fontSize = "12px";
      prev.textContent = (s.lyrics || "").replace(/\s+/g, " ").slice(0, 90);
      btn.append(top, prev);
      btn.addEventListener("click", async () => {
        if (!s.lyrics && sid) {
          try {
            const full = await api(`/api/songs/${sid}`);
            if (full) return openSongStanzas(full);
          } catch (e) {}
        }
        openSongStanzas({ ...s, id: sid });
      });
      listEl.appendChild(btn);
    });
  }

  function openSongStanzas(song) {
    activeSong = song;
    activeStanzas = (song.lyrics || "").split(/\n\s*\n/).map(x => x.trim()).filter(Boolean);
    activeTags = parseSongTags(activeStanzas, song.stanza_meta);

    document.getElementById("mSongsList").hidden = true;
    const box = document.getElementById("mSongStanzas");
    const backBtn = document.getElementById("btnSongBack");
    if (backBtn) backBtn.hidden = false;
    const addFavBtn = document.getElementById("btnSongAddCulto");
    if (addFavBtn) addFavBtn.hidden = false;
    if (!box) return;
    box.hidden = false;
    box.innerHTML = "";
    box.scrollTop = 0;
    if (box.parentElement) box.parentElement.scrollTop = 0;

    const tagMap = { verse: "Estrofa", chorus: "Coro", prechorus: "Pre-Coro", bridge: "Puente", intro: "Intro", outro: "Final", hidden: "Oculta" };
    const ctx = stageState.ctx || {};

    activeStanzas.forEach((txt, idx) => {
      const tag = activeTags[idx] || "verse";
      const isHidden = tag === "hidden";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tap-card" + (isHidden ? " hidden-tag" : "");
      if (ctx.kind === "song" && Number(ctx.songId) === Number(song.id) && Number(ctx.stanzaIdx) === idx) {
        btn.classList.add("active");
      }
      const top = document.createElement("div");
      top.className = "tap-card-top";
      top.innerHTML = `<span>${tagMap[tag] || "Estrofa"} ${idx + 1}/${activeStanzas.length}</span><span>${isHidden ? "Oculta" : "Proyectar"}</span>`;
      const body = document.createElement("div");
      body.className = "tap-card-body";
      body.textContent = txt;
      btn.append(top, body);
      btn.addEventListener("click", () => {
        if (isHidden) return showToast("Estrofa marcada como oculta", true);
        mandoSavedBeforePres = null;
        let nextIdx = -1;
        for (let i = idx + 1; i < activeStanzas.length; i++) {
          if ((activeTags[i] || "verse") !== "hidden") { nextIdx = i; break; }
        }
        patchStage({
          text: txt,
          ref: "",
          stageKind: "song",
          stageTitle: `${song.title}${song.tone ? ` (${song.tone})` : ""}`,
          nextText: nextIdx >= 0 ? activeStanzas[nextIdx] : "",
          nextRef: nextIdx >= 0 ? `${tagMap[activeTags[nextIdx]] || "Estrofa"} (${nextIdx + 1}/${activeStanzas.length})` : "",
          nextSlideUrl: "",
          ytId: "",
          presType: "",
          presUrl: "",
          presTitle: "",
          ctx: {
            kind: "song",
            songId: Number(song.id),
            songTitle: song.title,
            stanzaIdx: idx,
            stanzasCount: activeStanzas.length
          }
        });
      });
      box.appendChild(btn);
    });
  }

  document.getElementById("btnMandoSongsAll")?.addEventListener("click", () => {
    songsViewMode = "all";
    document.getElementById("btnMandoSongsAll")?.classList.add("active");
    document.getElementById("btnMandoSongsCulto")?.classList.remove("active");
    loadSongs();
  });
  document.getElementById("btnMandoSongsCulto")?.addEventListener("click", () => {
    songsViewMode = "culto";
    document.getElementById("btnMandoSongsCulto")?.classList.add("active");
    document.getElementById("btnMandoSongsAll")?.classList.remove("active");
    loadSongs();
  });
  document.getElementById("btnSongAddCulto")?.addEventListener("click", async () => {
    if (!activeSong || !activeSong.id) return;
    try {
      await api("/api/favorites", { method: "POST", body: JSON.stringify({ song_id: activeSong.id }) });
      showToast(`⭐ Agregado a Lista del Culto: ${activeSong.title}`);
    } catch (e) { showToast(e.message || "Error al agregar", true); }
  });

  let songTimer = null;
  document.getElementById("mSongSearch")?.addEventListener("input", () => {
    clearTimeout(songTimer);
    songTimer = setTimeout(loadSongs, 180);
  });
  document.getElementById("btnSongBack")?.addEventListener("click", renderSongsList);

  // -------------------- TAB 3: FONDOS Y VIDEOS --------------------
  async function loadMediaCatalog() {
    mediaCatalog = await api("/api/media/catalog");
    const catSel = document.getElementById("mMediaCat");
    if (catSel) {
      const prev = catSel.value;
      catSel.innerHTML = '<option value="all">Todas las carpetas</option>';
      (mediaCatalog.categories || []).forEach(c => {
        const opt = document.createElement("option");
        opt.value = c;
        opt.textContent = c;
        if (c === prev) opt.selected = true;
        catSel.appendChild(opt);
      });
    }
    renderMediaGrid();
  }

  function renderMediaGrid() {
    const grid = document.getElementById("mMediaGrid");
    if (!grid || !mediaCatalog) return;
    const cat = document.getElementById("mMediaCat")?.value || "all";
    const typ = document.getElementById("mMediaType")?.value || "all";
    const q = (document.getElementById("mMediaSearch")?.value || "").trim().toLowerCase();

    const items = (mediaCatalog.items || []).filter(it => {
      if (cat !== "all" && it.category !== cat) return false;
      if (typ !== "all" && it.type !== typ) return false;
      if (q && !(it.name || "").toLowerCase().includes(q) && !(it.category || "").toLowerCase().includes(q)) return false;
      return true;
    });

    grid.innerHTML = "";
    if (!items.length) {
      grid.innerHTML = '<div class="empty-msg" style="grid-column:1/-1;">No hay fondos en este filtro.</div>';
      return;
    }

    items.slice(0, 120).forEach(it => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "m-thumb" + (stageState.bgUrl === it.url ? " active" : "");
      btn.dataset.bgUrl = it.url;

      const wrap = document.createElement("div");
      wrap.className = "m-thumb-img-wrap";
      const img = document.createElement("img");
      img.loading = "lazy";
      img.src = it.thumb_url || it.url;
      img.alt = it.name || "Fondo";
      const badge = document.createElement("span");
      badge.className = "m-thumb-badge";
      badge.textContent = it.type === "video" ? "VIDEO" : "IMG";
      wrap.append(img, badge);

      const title = document.createElement("div");
      title.className = "m-thumb-name";
      title.textContent = it.name;

      btn.append(wrap, title);
      btn.addEventListener("click", () => {
        const bgType = it.type === "video" ? "v" : "i";
        const wasVisual = Boolean((stageState.ytId || "").trim() || (stageState.presUrl || "").trim());
        const patch = {
          bgUrl: it.url,
          bgType,
          ytId: "",
          presType: "",
          presUrl: "",
          presTitle: "",
          nextSlideUrl: "",
          videoCommand: bgType === "v" ? "play" : "",
        };
        if (wasVisual && stageState.savedBgIluminacion) {
          patch.iluminacion = String(stageState.savedBgIluminacion);
        }
        if (stageState.borrartexto === "1") {
          patch.text = "";
          patch.ref = "";
          patch.stageKind = "";
          patch.stageTitle = "";
          patch.nextText = "";
          patch.nextRef = "";
          patch.ctx = {};
        }
        patchStage(patch, `Fondo: ${it.name}`);
      });
      grid.appendChild(btn);
    });
  }

  document.getElementById("mMediaCat")?.addEventListener("change", renderMediaGrid);
  document.getElementById("mMediaType")?.addEventListener("change", renderMediaGrid);
  document.getElementById("mMediaSearch")?.addEventListener("input", renderMediaGrid);
  document.getElementById("btnMediaRefresh")?.addEventListener("click", loadMediaCatalog);

  document.getElementById("btnMediaRandom")?.addEventListener("click", () => {
    const items = (mediaCatalog && mediaCatalog.items) || [];
    if (!items.length) return showToast("No hay fondos disponibles", true);
    const pool = items.filter(it => it.url !== stageState.bgUrl);
    const pickList = pool.length ? pool : items;
    const chosen = pickList[Math.floor(Math.random() * pickList.length)];
    if (!chosen) return;
    const bgType = chosen.type === "video" ? "v" : "i";
    patchStage({
      bgUrl: chosen.url,
      bgType,
      ytId: "",
      presType: "",
      presUrl: "",
      presTitle: "",
      videoCommand: bgType === "v" ? "play" : "",
      ...(stageState.borrartexto === "1" ? { text: "", ref: "", stageKind: "", stageTitle: "", nextText: "", nextRef: "", ctx: {} } : {}),
    }, `🎲 Fondo al azar: ${chosen.name}`);
  });

  document.getElementById("btnMediaYtLoopAdd")?.addEventListener("click", async () => {
    const inp = document.getElementById("mMediaYtLoopInput");
    const raw = (inp?.value || "").trim();
    if (!raw) return showToast("Pega un enlace de YouTube Loop", true);
    try {
      showToast("Preparando YouTube Loop...");
      const res = await api("/api/youtube/bg-links", { method: "POST", body: JSON.stringify({ url: raw, is_muted: true }) });
      const item = res && res.item;
      if (item && item.video_id) {
        const bgUrl = item.local_url || `/api/youtube/stream?v=${encodeURIComponent(item.video_id)}&kind=video`;
        await patchStage({
          bgUrl,
          bgType: "v",
          ytId: "",
          presType: "",
          presUrl: "",
          presTitle: "",
          videoCommand: "play",
        }, `♾ YouTube Loop: ${item.title || item.video_id}`);
        if (inp) inp.value = "";
      }
    } catch (e) {
      showToast(e.message || "Error al cargar YouTube Loop", true);
    }
  });

  document.getElementById("btnVidPlay")?.addEventListener("click", () => patchStage({ videoCommand: "play" }));
  document.getElementById("btnVidPause")?.addEventListener("click", () => patchStage({ videoCommand: "pause" }));
  document.getElementById("btnVidStop")?.addEventListener("click", () => patchStage({ videoCommand: "stop" }));

  // -------------------- TAB 4: PRESENTAR (YT / SOLO AUDIO / SLIDES / BOSQUEJOS) --------------------
  document.querySelectorAll("[data-pres-sub]").forEach(btn => {
    btn.addEventListener("click", () => {
      const sub = btn.dataset.presSub;
      document.querySelectorAll("[data-pres-sub]").forEach(b => b.classList.toggle("active", b === btn));
      document.getElementById("subYt").hidden = sub !== "yt";
      const sAud = document.getElementById("subYtAudio");
      if (sAud) sAud.hidden = sub !== "ytaudio";
      document.getElementById("subSlides").hidden = sub !== "slides";
      document.getElementById("subOutlines").hidden = sub !== "outlines";
    });
  });

  function snapshotTextBeforePres() {
    const alreadyVisual = Boolean((stageState.ytId || "").trim() || (stageState.presUrl || "").trim());
    if (!alreadyVisual && (stageState.text || "").trim()) {
      mandoSavedBeforePres = {
        text: stageState.text || "",
        ref: stageState.ref || "",
        stageKind: stageState.stageKind || "",
        stageTitle: stageState.stageTitle || "",
        nextText: stageState.nextText || "",
        nextRef: stageState.nextRef || "",
        ctx: stageState.ctx || {},
      };
    }
  }

  function parseYoutubeId(raw) {
    if (!raw) return "";
    const s = raw.trim();
    const m = s.match(/(?:v=|youtu\.be\/|\/embed\/|\/shorts\/|\/live\/)([a-zA-Z0-9_-]{6,})/);
    if (m) return m[1];
    if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
    return "";
  }

  async function projectYoutube(vid, title = "") {
    if (!vid) return showToast("URL o ID de YouTube no válido", true);
    snapshotTextBeforePres();
    const alreadyVisual = Boolean((stageState.ytId || "").trim() || (stageState.presUrl || "").trim());
    const savedIlum = alreadyVisual ? String(stageState.savedBgIluminacion || "51") : String(stageState.iluminacion || "51");
    await patchStage({
      ytId: vid,
      presType: "",
      presUrl: "",
      presTitle: "",
      text: "",
      ref: "",
      stageKind: "yt",
      stageTitle: title || `YouTube: ${vid}`,
      nextText: "",
      nextRef: "",
      nextSlideUrl: "",
      savedBgIluminacion: savedIlum,
      iluminacion: "100",
      blackout: false,
      ctx: {}
    }, "Video enviado al Visor");
  }

  // Solo Audio YT desde /mando
  function syncMandoYtAudioUi() {
    const useHost = isMandoUsingHostAudio();
    const st = useHost ? ((hostAudioState && hostAudioState.yt) || {}) : localYtAudioState;
    const tEl = document.getElementById("mYtAudioNowTitle");
    const pBtn = document.getElementById("btnMYtAudioPlayPause");
    const lBtn = document.getElementById("btnMYtAudioLoop");
    if (tEl) {
      tEl.textContent = st.id ? `${useHost ? "🖥️ " : "📱 "}${st.title || st.id}` : "Sin pista de audio activa";
    }
    if (pBtn) pBtn.textContent = st.playing ? "⏸ Pausar" : "▶ Reproducir";
    if (lBtn) {
      lBtn.setAttribute("aria-pressed", String(Boolean(st.loop)));
      lBtn.textContent = st.loop !== false ? "♾ Loop: Sí" : "♾ Loop: No";
    }
  }

  async function playMandoYtAudio(rawOrId, titleHint = "") {
    const vid = parseYoutubeId(rawOrId);
    if (!vid) return showToast("Enlace o ID inválido", true);
    if (isMandoUsingHostAudio()) {
      await sendHostAudio({ action: "yt_play", id: vid, title: titleHint || "" });
      showToast(`🖥️ Solo audio enviado a PC Principal: ${titleHint || vid}`);
      return;
    }
    try {
      const info = await api(`/api/youtube/resolve?v=${encodeURIComponent(vid)}`);
      const src = info && (info.audio_proxy_url || info.video_proxy_url);
      if (!src) return showToast("No se pudo extraer pista de audio", true);
      if (!localYtAudioEl) {
        localYtAudioEl = new Audio();
        localYtAudioEl.addEventListener("play", () => { localYtAudioState.playing = true; syncMandoYtAudioUi(); });
        localYtAudioEl.addEventListener("pause", () => { localYtAudioState.playing = false; syncMandoYtAudioUi(); });
        localYtAudioEl.addEventListener("ended", () => { localYtAudioState.playing = false; syncMandoYtAudioUi(); });
      }
      localYtAudioState.id = info.id;
      localYtAudioState.title = titleHint || info.title || info.id;
      localYtAudioEl.src = src;
      localYtAudioEl.loop = localYtAudioState.loop;
      localYtAudioEl.volume = localYtAudioState.volume;
      localYtAudioEl.muted = Boolean(stageState.appMuted);
      await localYtAudioEl.play();
      syncMandoYtAudioUi();
      showToast(`📱 Reproduciendo audio aquí: ${localYtAudioState.title}`);
    } catch (e) { showToast(e.message || "Error al reproducir audio", true); }
  }

  document.getElementById("btnMYtAudioPlayPause")?.addEventListener("click", async () => {
    if (isMandoUsingHostAudio()) {
      const st = (hostAudioState && hostAudioState.yt) || {};
      if (!st.id) return showToast("No hay pista activa en Principal", true);
      await sendHostAudio({ action: st.playing ? "yt_pause" : "yt_resume" });
      return;
    }
    if (!localYtAudioEl || !localYtAudioState.id) return;
    if (localYtAudioEl.paused) localYtAudioEl.play().catch(() => {});
    else localYtAudioEl.pause();
  });
  document.getElementById("btnMYtAudioLoop")?.addEventListener("click", async () => {
    if (isMandoUsingHostAudio()) {
      const cur = (hostAudioState && hostAudioState.yt && hostAudioState.yt.loop) !== false;
      await sendHostAudio({ action: "yt_loop", loop: !cur });
      return;
    }
    localYtAudioState.loop = !localYtAudioState.loop;
    if (localYtAudioEl) localYtAudioEl.loop = localYtAudioState.loop;
    syncMandoYtAudioUi();
  });
  document.getElementById("btnMYtAudioStop")?.addEventListener("click", async () => {
    if (isMandoUsingHostAudio()) {
      await sendHostAudio({ action: "yt_stop" });
      return showToast("Audio detenido en PC Principal");
    }
    if (localYtAudioEl) {
      localYtAudioEl.pause();
      localYtAudioEl.removeAttribute("src");
    }
    localYtAudioState.id = "";
    localYtAudioState.title = "";
    localYtAudioState.playing = false;
    syncMandoYtAudioUi();
  });
  document.getElementById("mYtAudioVolRange")?.addEventListener("input", e => {
    const pct = Math.max(0, Math.min(100, Number(e.target.value || 80)));
    const vol = pct / 100;
    const lbl = document.getElementById("mYtAudioVolVal");
    if (lbl) lbl.textContent = `${pct}%`;
    if (isMandoUsingHostAudio()) {
      sendHostAudio({ action: "yt_volume", volume: vol });
    } else {
      localYtAudioState.volume = vol;
      if (localYtAudioEl) localYtAudioEl.volume = vol;
    }
  });
  document.getElementById("btnMYtAudioGo")?.addEventListener("click", async () => {
    const raw = (document.getElementById("mYtAudioUrlInput")?.value || "").trim();
    if (!raw) return;
    const vid = parseYoutubeId(raw);
    if (vid) return playMandoYtAudio(vid);
    const box = document.getElementById("mYtAudioResults");
    if (box) box.innerHTML = '<div class="empty-msg">Buscando audio en YouTube...</div>';
    try {
      const res = await api(`/api/youtube/search?q=${encodeURIComponent(raw)}`);
      const items = (res.results || []).slice(0, 6);
      if (!box) return;
      box.innerHTML = "";
      if (!items.length) return (box.innerHTML = '<div class="empty-msg">Sin resultados.</div>');
      items.forEach(item => {
        const row = document.createElement("div");
        row.className = "tap-card";
        row.innerHTML = `<div class="tap-card-top"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${item.title}</span><span>🎧</span></div>`;
        row.addEventListener("click", () => playMandoYtAudio(item.id, item.title));
        box.appendChild(row);
      });
    } catch (e) { if (box) box.innerHTML = `<div class="empty-msg">Error: ${e.message}</div>`; }
  });

  async function runYtSearch() {
    const q = (document.getElementById("mYtSearch")?.value || "").trim();
    if (!q) return;
    const box = document.getElementById("mYtResults");
    if (box) box.innerHTML = '<div class="empty-msg">Buscando en YouTube...</div>';
    try {
      const res = await api(`/api/youtube/search?q=${encodeURIComponent(q)}`);
      const items = res.results || [];
      if (!box) return;
      box.innerHTML = "";
      if (!items.length) {
        box.innerHTML = '<div class="empty-msg">Sin resultados en YouTube.</div>';
        return;
      }
      items.forEach(item => {
        const card = document.createElement("div");
        card.className = "tap-card";
        card.style.flexDirection = "row";
        card.style.alignItems = "center";
        card.style.gap = "10px";
        const img = document.createElement("img");
        img.src = item.thumb || `https://i.ytimg.com/vi/${item.id}/mqdefault.jpg`;
        img.alt = "";
        img.style.cssText = "width:96px;aspect-ratio:16/9;object-fit:cover;border-radius:6px;flex-shrink:0;background:#000;";
        const meta = document.createElement("div");
        meta.style.cssText = "min-width:0;flex:1;display:flex;flex-direction:column;gap:4px;";
        const t = document.createElement("div");
        t.style.cssText = "font-size:12.5px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
        t.textContent = item.title || item.id;
        const sub = document.createElement("div");
        sub.style.cssText = "font-size:11px;color:var(--muted);";
        sub.textContent = `${item.channel || "YouTube"} ${item.duration ? "· " + item.duration : ""}`;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "m-btn sm brand";
        btn.style.alignSelf = "flex-start";
        btn.textContent = "Proyectar";
        btn.addEventListener("click", () => projectYoutube(item.id, item.title));
        meta.append(t, sub, btn);
        card.append(img, meta);
        box.appendChild(card);
      });
    } catch (err) {
      if (box) box.innerHTML = `<div class="empty-msg">Error: ${err.message}</div>`;
    }
  }

  document.getElementById("btnYtSearch")?.addEventListener("click", runYtSearch);
  document.getElementById("btnYtSearchClear")?.addEventListener("click", () => {
    const inp = document.getElementById("mYtSearch");
    const box = document.getElementById("mYtResults");
    if (inp) inp.value = "";
    if (box) box.innerHTML = "";
  });
  document.getElementById("mYtSearch")?.addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); runYtSearch(); }
  });
  document.getElementById("btnYtSendUrl")?.addEventListener("click", () => {
    const vid = parseYoutubeId(document.getElementById("mYtUrl")?.value || "");
    projectYoutube(vid);
  });

  async function loadPresentations() {
    const rows = await api("/api/presentaciones");
    decksList = Array.isArray(rows) ? rows : [];
    const sel = document.getElementById("mDeckSelect");
    if (!sel) return;
    sel.innerHTML = "";
    if (!decksList.length) {
      sel.innerHTML = '<option value="">Sin presentaciones PDF/PPTX cargadas</option>';
      document.getElementById("mSlidesGrid").innerHTML = '<div class="empty-msg" style="grid-column:1/-1;">Sube un PDF o PPTX desde la Computadora Principal para proyectarlo aquí.</div>';
      return;
    }
    decksList.forEach(d => {
      const opt = document.createElement("option");
      opt.value = d.id;
      opt.textContent = `${d.title} (${(d.slides || []).length} diap.)`;
      sel.appendChild(opt);
    });
    selectDeck(decksList[0]);
  }

  function selectDeck(deck) {
    activeDeck = deck;
    const grid = document.getElementById("mSlidesGrid");
    if (!grid || !deck) return;
    const slides = deck.slides || [];
    const ctx = stageState.ctx || {};
    grid.innerHTML = "";
    slides.forEach((url, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "m-thumb";
      if (ctx.kind === "slide" && String(ctx.deckId) === String(deck.id) && Number(ctx.slideIdx) === idx) {
        btn.classList.add("active");
      }
      btn.innerHTML = `
        <div class="m-thumb-img-wrap">
          <img src="${url}" loading="lazy" alt="Diapositiva ${idx + 1}" />
          <span class="m-thumb-badge">#${idx + 1}</span>
        </div>
        <div class="m-thumb-name">Diapositiva ${idx + 1} de ${slides.length}</div>
      `;
      btn.addEventListener("click", () => {
        snapshotTextBeforePres();
        const nextUrl = idx + 1 < slides.length ? slides[idx + 1] : "";
        const alreadyVisual = Boolean((stageState.ytId || "").trim() || (stageState.presUrl || "").trim());
        const savedIlum = alreadyVisual ? String(stageState.savedBgIluminacion || "51") : String(stageState.iluminacion || "51");
        patchStage({
          text: "",
          ref: "",
          ytId: "",
          presType: "slide",
          presUrl: url,
          presTitle: `${deck.title} (${idx + 1}/${slides.length})`,
          presZoomScale: 1,
          presZoomX: 50,
          presZoomY: 50,
          stageKind: "slide",
          stageTitle: `${deck.title} (${idx + 1}/${slides.length})`,
          nextText: "",
          nextRef: nextUrl ? `Diapositiva ${idx + 2}/${slides.length}` : "",
          nextSlideUrl: nextUrl,
          savedBgIluminacion: savedIlum,
          iluminacion: "100",
          blackout: false,
          ctx: {
            kind: "slide",
            deckId: String(deck.id),
            deckTitle: deck.title,
            slideIdx: idx,
            slidesCount: slides.length
          }
        });
      });
      grid.appendChild(btn);
    });
  }

  document.getElementById("mDeckSelect")?.addEventListener("change", e => {
    const found = decksList.find(d => String(d.id) === String(e.target.value));
    if (found) selectDeck(found);
  });

  async function loadOutlines() {
    const rows = await api("/api/outlines");
    outlinesList = Array.isArray(rows) ? rows : [];
    const sel = document.getElementById("mOutlineSelect");
    if (!sel) return;
    sel.innerHTML = "";
    if (!outlinesList.length) {
      sel.innerHTML = '<option value="">Sin bosquejos guardados</option>';
      document.getElementById("mOutlinePoints").innerHTML = '<div class="empty-msg">Crea un bosquejo desde la Computadora Principal para proyectarlo aquí.</div>';
      return;
    }
    outlinesList.forEach(o => {
      const opt = document.createElement("option");
      opt.value = o.id;
      opt.textContent = o.title;
      sel.appendChild(opt);
    });
    selectOutline(outlinesList[0]);
  }

  function selectOutline(outline) {
    activeOutline = outline;
    activeOutlinePoints = outline ? (outline.content || "").split(/\n\s*\n/).map(p => p.trim()).filter(Boolean) : [];
    const box = document.getElementById("mOutlinePoints");
    if (!box) return;
    box.innerHTML = "";
    const ctx = stageState.ctx || {};
    activeOutlinePoints.forEach((pt, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tap-card";
      if (ctx.kind === "outline" && Number(ctx.outlineId) === Number(outline.id) && Number(ctx.pointIdx) === idx) {
        btn.classList.add("active");
      }
      const nextPt = idx + 1 < activeOutlinePoints.length ? activeOutlinePoints[idx + 1] : "";
      btn.innerHTML = `<div class="tap-card-top"><span>Punto ${idx + 1}</span><span>Proyectar</span></div>`;
      const body = document.createElement("div");
      body.className = "tap-card-body";
      body.textContent = pt;
      btn.appendChild(body);
      btn.addEventListener("click", () => {
        patchStage({
          text: pt,
          ref: `${outline.title} (${idx + 1}/${activeOutlinePoints.length})`,
          stageKind: "outline",
          stageTitle: outline.title,
          nextText: nextPt,
          nextRef: nextPt ? `Punto ${idx + 2}/${activeOutlinePoints.length}` : "",
          nextSlideUrl: "",
          ytId: "",
          presType: "",
          presUrl: "",
          presTitle: "",
          ctx: {
            kind: "outline",
            outlineId: Number(outline.id),
            outlineTitle: outline.title,
            pointIdx: idx,
            pointsCount: activeOutlinePoints.length
          }
        });
      });
      box.appendChild(btn);
    });
  }

  document.getElementById("mOutlineSelect")?.addEventListener("change", e => {
    const found = outlinesList.find(o => String(o.id) === String(e.target.value));
    if (found) selectOutline(found);
  });

  document.querySelectorAll("[data-mzoom]").forEach(btn => {
    btn.addEventListener("click", () => {
      const s = Number(btn.dataset.mzoom || 1);
      patchStage({ presZoomScale: s });
    });
  });
  document.querySelectorAll("[data-mzx]").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-mzx]").forEach(b => b.classList.toggle("active", b === btn));
      const zx = Number(btn.dataset.mzx ?? 50);
      const zy = Number(btn.dataset.mzy ?? 50);
      const curScale = Number(stageState.presZoomScale || 1);
      patchStage({
        presZoomX: zx,
        presZoomY: zy,
        ...(curScale <= 1.01 ? { presZoomScale: 2 } : {}),
      });
    });
  });

  // -------------------- TAB 5: AVISOS, NOTAS Y RELOJ --------------------
  document.querySelectorAll("[data-aviso-sub]").forEach(btn => {
    btn.addEventListener("click", () => {
      const sub = btn.dataset.avisoSub;
      document.querySelectorAll("[data-aviso-sub]").forEach(b => b.classList.toggle("active", b === btn));
      document.getElementById("mSavedMarquees").hidden = sub !== "marquees";
      document.getElementById("mSavedNotes").hidden = sub !== "notes";
      const quickBox = document.getElementById("mAvisoQuickBox");
      if (quickBox) quickBox.hidden = sub === "timer";
      const tPane = document.getElementById("subMandoTimer");
      if (tPane) tPane.hidden = sub !== "timer";
    });
  });

  document.querySelectorAll("[data-mtimer-tab]").forEach(btn => {
    btn.addEventListener("click", () => {
      mandoTimerTab = btn.dataset.mtimerTab || "clock";
      document.querySelectorAll("[data-mtimer-tab]").forEach(b => b.classList.toggle("active", b === btn));
      document.getElementById("mTimerClockPane").hidden = mandoTimerTab !== "clock";
      document.getElementById("mTimerCountdownPane").hidden = mandoTimerTab !== "countdown";
      document.getElementById("mTimerStopwatchPane").hidden = mandoTimerTab !== "stopwatch";
    });
  });
  let mandoTimerTargetCb = null;
  const mandoTimerOverlayEl = document.getElementById("mandoTimerTargetOverlay");
  function closeMandoTimerOverlay() {
    if (mandoTimerOverlayEl) mandoTimerOverlayEl.hidden = true;
    mandoTimerTargetCb = null;
  }
  document.getElementById("btnMTimerPickLetrador")?.addEventListener("click", () => {
    const cb = mandoTimerTargetCb;
    closeMandoTimerOverlay();
    if (typeof cb === "function") cb("letrador");
  });
  document.getElementById("btnMTimerPickVisor")?.addEventListener("click", () => {
    const cb = mandoTimerTargetCb;
    closeMandoTimerOverlay();
    if (typeof cb === "function") cb("visor");
  });
  document.getElementById("btnMTimerPickCancel")?.addEventListener("click", closeMandoTimerOverlay);
  mandoTimerOverlayEl?.addEventListener("click", e => {
    if (e.target === mandoTimerOverlayEl) closeMandoTimerOverlay();
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && mandoTimerOverlayEl && !mandoTimerOverlayEl.hidden) closeMandoTimerOverlay();
  });
  function promptMandoTimerTarget(modeName, onChosen) {
    if (!mandoTimerOverlayEl) {
      onChosen(mandoTimerTarget === "letrador" ? "letrador" : "visor");
      return;
    }
    const descEl = document.getElementById("mandoTimerTargetDesc");
    if (descEl) descEl.textContent = `Elige dónde se verá ${modeName} (luego puedes cambiar entre Letrador y Visor sin reiniciar):`;
    mandoTimerTargetCb = onChosen;
    mandoTimerOverlayEl.hidden = false;
  }

  function syncMandoTimerUiLocal(isActive) {
    const tHideBtn = document.getElementById("btnMTimerHide");
    if (tHideBtn) tHideBtn.textContent = (isActive && mandoTimerTarget === "letrador") ? "Quitar del Letrador" : "Quitar del Visor";
  }

  document.querySelectorAll("[data-mtimer-place]").forEach(btn => {
    btn.addEventListener("click", () => {
      mandoTimerPlace = btn.dataset.mtimerPlace === "center" ? "center" : "corner";
      document.querySelectorAll("[data-mtimer-place]").forEach(b => b.classList.toggle("active", b === btn));
      const mCornerGrp = document.getElementById("mandoTimerCornerGroup");
      if (mCornerGrp) mCornerGrp.hidden = mandoTimerPlace !== "corner";
      if (stageState.timerMode && stageState.timerMode !== "off") patchStage({ timerPlacement: mandoTimerPlace });
    });
  });
  document.querySelectorAll("[data-mtimer-corner]").forEach(btn => {
    btn.addEventListener("click", () => {
      const c = btn.dataset.mtimerCorner;
      mandoTimerCorner = ["top-left", "top-right", "bottom-left", "bottom-right"].includes(c) ? c : "top-right";
      document.querySelectorAll("[data-mtimer-corner]").forEach(b => b.classList.toggle("active", b === btn));
      saveSettingPatch({ timerCorner: mandoTimerCorner });
      if (stageState.timerMode && stageState.timerMode !== "off") patchStage({ timerCorner: mandoTimerCorner });
    });
  });
  let mTimerSizeDebounce = null;
  document.getElementById("mTimerSizeRange")?.addEventListener("input", e => {
    const val = String(e.target.value || "100");
    document.getElementById("mTimerSizeVal").textContent = `${val}%`;
    clearTimeout(mTimerSizeDebounce);
    mTimerSizeDebounce = setTimeout(() => {
      patchStage({ timerSizePct: val });
      saveSettingPatch({ timerSizePct: val });
    }, 60);
  });
  document.getElementById("btnMTimerProjectClock")?.addEventListener("click", () => {
    const applyClock = target => {
      mandoTimerTarget = target === "letrador" ? "letrador" : "visor";
      syncMandoTimerUiLocal(true);
      const lbl = (document.getElementById("mTimerLabelInput")?.value || "").trim();
      const h24 = Boolean(document.getElementById("mTimer24hChk")?.checked);
      patchStage({
        timerMode: "clock",
        timerLabel: lbl,
        timerPlacement: mandoTimerPlace,
        timerCorner: mandoTimerCorner,
        timerTarget: mandoTimerTarget,
        timerClock24h: h24 ? "1" : "0",
        timerRunning: true,
      }, mandoTimerTarget === "letrador" ? "Reloj enviado solo al Letrador" : "Reloj proyectado en Visor");
    };
    if (stageState.timerMode !== "clock") {
      promptMandoTimerTarget("el Reloj", applyClock);
    } else {
      applyClock(mandoTimerTarget);
    }
  });
  document.querySelectorAll("[data-mtimer-preset]").forEach(btn => {
    btn.addEventListener("click", () => {
      const sec = Number(btn.dataset.mtimerPreset || 300);
      document.getElementById("mTimerMinInput").value = String(Math.floor(sec / 60));
      document.getElementById("mTimerSecInput").value = String(sec % 60);
    });
  });
  function getMandoCountdownMs() {
    const m = Math.max(0, Number(document.getElementById("mTimerMinInput")?.value || 0));
    const s = Math.max(0, Math.min(59, Number(document.getElementById("mTimerSecInput")?.value || 0)));
    return (m * 60 + s) * 1000;
  }
  document.getElementById("btnMTimerCdStart")?.addEventListener("click", () => {
    const isResuming = stageState.timerMode === "countdown" && !stageState.timerRunning && Number(stageState.timerPausedMs || 0) > 0;
    const ms = isResuming ? Number(stageState.timerPausedMs) : getMandoCountdownMs();
    if (ms <= 0) return showToast("Elige minutos o segundos > 0", true);
    const applyCd = target => {
      mandoTimerTarget = target === "letrador" ? "letrador" : "visor";
      syncMandoTimerUiLocal(true);
      const lbl = (document.getElementById("mTimerLabelInput")?.value || "").trim();
      patchStage({
        timerMode: "countdown",
        timerLabel: lbl,
        timerPlacement: mandoTimerPlace,
        timerCorner: mandoTimerCorner,
        timerTarget: mandoTimerTarget,
        timerRunning: true,
        timerTargetTs: Date.now() + ms,
        timerPausedMs: ms,
      }, mandoTimerTarget === "letrador" ? "Cuenta atrás en Letrador" : "Cuenta atrás iniciada en Visor");
    };
    if (!isResuming) {
      promptMandoTimerTarget("la Cuenta atrás", applyCd);
    } else {
      applyCd(mandoTimerTarget);
    }
  });
  document.getElementById("btnMTimerCdPause")?.addEventListener("click", () => {
    if (stageState.timerMode !== "countdown" || !stageState.timerRunning) return;
    const rem = Math.max(0, Number(stageState.timerTargetTs || 0) - Date.now());
    patchStage({ timerRunning: false, timerTargetTs: 0, timerPausedMs: rem }, "Cuenta atrás pausada");
  });
  document.getElementById("btnMTimerCdReset")?.addEventListener("click", () => {
    const ms = getMandoCountdownMs();
    patchStage({ timerMode: "countdown", timerRunning: false, timerTargetTs: 0, timerPausedMs: ms }, "Cuenta atrás reiniciada");
  });
  document.getElementById("btnMTimerSwStart")?.addEventListener("click", () => {
    const isResuming = stageState.timerMode === "stopwatch" && !stageState.timerRunning && Number(stageState.timerPausedMs || 0) > 0;
    const applySw = target => {
      mandoTimerTarget = target === "letrador" ? "letrador" : "visor";
      syncMandoTimerUiLocal(true);
      const lbl = (document.getElementById("mTimerLabelInput")?.value || "").trim();
      const baseMs = isResuming ? Number(stageState.timerPausedMs || 0) : 0;
      patchStage({
        timerMode: "stopwatch",
        timerLabel: lbl,
        timerPlacement: mandoTimerPlace,
        timerCorner: mandoTimerCorner,
        timerTarget: mandoTimerTarget,
        timerRunning: true,
        timerStartTs: Date.now() - baseMs,
        timerPausedMs: baseMs,
      }, mandoTimerTarget === "letrador" ? "Cronómetro en Letrador" : "Cronómetro iniciado en Visor");
    };
    if (!isResuming) {
      promptMandoTimerTarget("el Cronómetro", applySw);
    } else {
      applySw(mandoTimerTarget);
    }
  });
  document.getElementById("btnMTimerSwPause")?.addEventListener("click", () => {
    if (stageState.timerMode !== "stopwatch" || !stageState.timerRunning) return;
    const el = Math.max(0, Date.now() - Number(stageState.timerStartTs || Date.now()));
    patchStage({ timerRunning: false, timerPausedMs: el }, "Cronómetro pausado");
  });
  document.getElementById("btnMTimerSwReset")?.addEventListener("click", () => {
    patchStage({ timerMode: "stopwatch", timerRunning: false, timerStartTs: 0, timerPausedMs: 0 }, "Cronómetro en cero");
  });
  document.getElementById("btnMTimerHide")?.addEventListener("click", () => {
    const wasTarget = mandoTimerTarget === "letrador" ? "Letrador" : "Visor";
    patchStage({ timerMode: "off", timerRunning: false, timerTargetTs: 0, timerPausedMs: 0 }, `Reloj quitado del ${wasTarget}`);
  });

  document.getElementById("btnSendQuickMarquee")?.addEventListener("click", () => {
    const val = (document.getElementById("mQuickAvisoText")?.value || "").trim();
    if (!val) return showToast("Escribe el texto del cintillo", true);
    patchStage({ anuncio: val }, "Cintillo enviado al Visor");
  });

  document.getElementById("btnSendQuickNote")?.addEventListener("click", () => {
    const val = (document.getElementById("mQuickAvisoText")?.value || "").trim();
    if (!val) return showToast("Escribe el texto del aviso", true);
    patchStage({
      text: val,
      ref: "",
      ytId: "",
      presType: "",
      presUrl: "",
      presTitle: "",
      stageKind: "note",
      stageTitle: "Aviso en vivo",
      nextText: "",
      nextRef: "",
      nextSlideUrl: "",
      ctx: {}
    }, "Aviso proyectado en el centro");
  });

  let mqSpeedTimer = null;
  document.getElementById("mMarqueeSpeedRange")?.addEventListener("input", e => {
    const val = e.target.value;
    document.getElementById("mMarqueeSpeedVal").textContent = `${val}s`;
    clearTimeout(mqSpeedTimer);
    mqSpeedTimer = setTimeout(() => patchStage({ anuncioSpeed: val }), 60);
  });

  async function loadSettingsAndAvisos() {
    savedSettings = await api("/api/settings");
    renderSavedSlots("mSavedMarquees", MARQUEE_IDS, "Anuncio", "marquee");
    renderSavedSlots("mSavedNotes", NOTE_IDS, "Nota / Aviso", "note");
  }

  function renderSavedSlots(containerId, keys, labelPrefix, mode) {
    const box = document.getElementById(containerId);
    if (!box) return;
    box.innerHTML = "";
    keys.forEach((key, idx) => {
      const card = document.createElement("div");
      card.className = "panel-box";
      const header = document.createElement("div");
      header.className = "row-flex";
      header.style.justifyContent = "space-between";
      header.innerHTML = `<strong style="font-size:12.5px;">${labelPrefix} ${idx + 1}</strong>`;

      const ta = document.createElement("textarea");
      ta.className = "m-textarea";
      ta.style.minHeight = "52px";
      ta.value = savedSettings[key] || "";
      ta.placeholder = `${labelPrefix} ${idx + 1}...`;
      let saveT = null;
      ta.addEventListener("input", () => {
        clearTimeout(saveT);
        saveT = setTimeout(() => saveSettingPatch({ [key]: ta.value }), 350);
      });

      const sendBtn = document.createElement("button");
      sendBtn.type = "button";
      sendBtn.className = "m-btn sm brand";
      sendBtn.textContent = mode === "marquee" ? "📜 Enviar cintillo" : "📺 Proyectar";
      sendBtn.addEventListener("click", () => {
        const val = ta.value.trim();
        if (!val) return showToast("El cuadro está vacío", true);
        if (mode === "marquee") {
          patchStage({ anuncio: val }, "Anuncio enviado");
        } else {
          patchStage({
            text: val,
            ref: "",
            ytId: "",
            presType: "",
            presUrl: "",
            presTitle: "",
            stageKind: "note",
            stageTitle: `${labelPrefix} ${idx + 1}`,
            nextText: "",
            nextRef: "",
            nextSlideUrl: "",
            ctx: {}
          }, "Nota proyectada");
        }
      });

      header.appendChild(sendBtn);
      card.append(header, ta);
      box.appendChild(card);
    });
  }

  // -------------------- BOOT --------------------
  async function loadAllInitialData() {
    syncMandoAudioTargetUi();
    startSse();
    await Promise.allSettled([
      loadBibles(),
      loadSettingsAndAvisos(),
      api("/api/live_state").then(applyStageUi),
      api("/api/tts/config").then(cfg => {
        if (!cfg) return;
        const vSel = document.getElementById("mandoTtsVoiceSelect");
        const sInp = document.getElementById("mandoTtsSpeed");
        if (vSel && cfg.tts_voice_preset) vSel.value = cfg.tts_voice_preset;
        if (sInp && cfg.tts_speed) sInp.value = cfg.tts_speed;
      }).catch(() => {}),
    ]);
    promptMandoAudioTargetIfNeeded(false);
  }

  (async function boot() {
    const ok = await initAuth();
    if (ok) await loadAllInitialData();
  })();
})();
