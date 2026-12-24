/* ==========================================================================
   PROYEKMEDIA — MOTOR INTERACTIVO DEL MANUAL Y FEEDBACK (v1.0.0)
   ========================================================================== */
(function () {
  "use strict";

  const state = {
    initialized: false,
    mode: "manual", // "manual" | "feedback"
    activeChapterId: "mapa-general",
    lockedSpotId: null,
    hoverSpotId: null,
    showSpots: true,
    searchQuery: "",
    feedbackConfig: null,
    feedbackReports: [],
    pendingScreenshot: null, // { name, dataUrl }
  };

  function getActiveSpotId() {
    return state.lockedSpotId || state.hoverSpotId;
  }

  let flatChapters = [];
  let announcerEl = null;
  let announceTimer = null;
  let announcedField = null;
  const flaggedFields = new WeakSet();
  const announcedFields = new WeakSet();

  function bridge() {
    return window.ProyekMediaAppBridge || {
      version: "1.0.0",
      api: async (url, opts = {}) => {
        const res = await fetch(url, opts);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        return data;
      },
      showToast: (msg) => console.log("[Manual]", msg),
      getLastScreen: () => "bien",
      getClientDiagnostics: () => ({}),
    };
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function normText(str) {
    return String(str || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
  }

  function buildFlatChapters() {
    const data = window.PROYEKMEDIA_MANUAL_DATA;
    flatChapters = [];
    if (!data || !Array.isArray(data.categories)) return;
    data.categories.forEach((cat) => {
      (cat.chapters || []).forEach((ch) => {
        flatChapters.push({ ...ch, categoryId: cat.id, categoryNum: cat.num, categoryTitle: cat.title });
      });
    });
  }

  function getChapter(id) {
    return flatChapters.find((c) => c.id === id) || flatChapters[0] || null;
  }

  function getHotspotsForShot(shotKey) {
    const map = window.PROYEKMEDIA_MANUAL_HOTSPOTS || {};
    return (shotKey && map[shotKey]) ? map[shotKey] : null;
  }

  function getShotSrc(shotKey) {
    const base = `/static/manual/img/${encodeURIComponent(shotKey)}.webp`;
    const ver = String(window.PROYEKMEDIA_MANUAL_SHOT_VER || bridge().version || "").trim();
    return ver ? `${base}?v=${encodeURIComponent(ver)}` : base;
  }

  /* ========================================================================
     1. CONMUTADOR MANUAL <-> FEEDBACK E ÍNDICE POR CATEGORÍAS (<details>)
     ======================================================================== */
  function setMode(mode, opts = {}) {
    state.mode = mode === "feedback" ? "feedback" : "manual";
    const btnManual = document.getElementById("btnManualModeGuide");
    const btnFeedback = document.getElementById("btnManualModeFeedback");
    const manualPane = document.getElementById("manualReaderPane");
    const feedbackPane = document.getElementById("manualFeedbackPane");

    if (btnManual) btnManual.setAttribute("aria-selected", String(state.mode === "manual"));
    if (btnFeedback) btnFeedback.setAttribute("aria-selected", String(state.mode === "feedback"));
    if (manualPane) manualPane.hidden = state.mode !== "manual";
    if (feedbackPane) feedbackPane.hidden = state.mode !== "feedback";

    if (state.mode === "feedback") {
      if (opts.moduleKey) {
        const modSel = document.getElementById("fbModuleSelect");
        if (modSel && [...modSel.options].some((o) => o.value === opts.moduleKey)) {
          modSel.value = opts.moduleKey;
        }
      }
      refreshFeedbackData();
    } else {
      renderActiveChapter();
    }
  }

  function chapterMatchesQuery(ch, qNorm) {
    if (!qNorm) return true;
    const parts = [
      ch.code,
      ch.title,
      ch.categoryTitle,
      ch.summary,
      ...(ch.keywords || []),
      ...(ch.steps || []).map((s) => `${s.title} ${s.desc}`),
      ...(ch.sections || []).flatMap((sec) => [sec.heading, ...(sec.cards || []).map((c) => `${c.title} ${c.tag || ""} ${c.body}`)]),
      ...(ch.tips || []),
      ...(ch.warnings || []),
      ...(ch.shortcuts || []).map((s) => `${s.keys} ${s.where} ${s.action}`),
      ...(ch.faqs || []).map((f) => `${f.q} ${f.a}`),
    ];
    return normText(parts.join(" ")).includes(qNorm);
  }

  function syncExpandAllButton() {
    const btn = document.getElementById("btnManualToggleAll");
    const list = document.getElementById("manualTocList");
    if (!btn || !list) return;
    const details = [...list.querySelectorAll(":scope > details.manual-cat-group")];
    const allOpen = details.length > 0 && details.every((d) => d.open);
    btn.setAttribute("aria-expanded", String(allOpen));
  }

  function renderToc() {
    const list = document.getElementById("manualTocList");
    const countEl = document.getElementById("manualTocCount");
    const data = window.PROYEKMEDIA_MANUAL_DATA;
    if (!list || !data) return;

    const qNorm = normText(state.searchQuery.trim());
    const openBefore = new Set(
      [...list.querySelectorAll("details.manual-cat-group[open]")].map((d) => d.dataset.catId)
    );
    const firstRender = list.children.length === 0;

    list.innerHTML = "";
    let totalMatches = 0;

    data.categories.forEach((cat) => {
      const matched = (cat.chapters || []).filter((ch) =>
        chapterMatchesQuery({ ...ch, categoryTitle: cat.title }, qNorm)
      );
      if (!matched.length) return;
      totalMatches += matched.length;

      const det = document.createElement("details");
      det.className = "manual-cat-group";
      det.dataset.catId = cat.id;

      const hasActive = matched.some((c) => c.id === state.activeChapterId);
      if (qNorm || hasActive || (firstRender && cat.num <= 2) || openBefore.has(cat.id)) {
        det.open = true;
      }

      const sum = document.createElement("summary");
      sum.innerHTML = `<span class="manual-cat-num">${cat.num}</span><span>${escapeHtml(cat.title)}</span>`;
      det.appendChild(sum);

      const wrap = document.createElement("div");
      wrap.className = "manual-cat-chapters";
      matched.forEach((ch) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "manual-chap-btn" + (ch.id === state.activeChapterId ? " active" : "");
        btn.dataset.chapterId = ch.id;
        btn.setAttribute("aria-current", ch.id === state.activeChapterId ? "true" : "false");
        btn.innerHTML = `<span class="manual-chap-code">${escapeHtml(ch.code)}</span><span>${escapeHtml(ch.title)}</span>`;
        btn.addEventListener("click", () => {
          openChapter(ch.id);
        });
        wrap.appendChild(btn);
      });

      det.appendChild(wrap);
      list.appendChild(det);
    });

    if (!totalMatches) {
      const empty = document.createElement("div");
      empty.className = "manual-toc-empty";
      empty.innerHTML = `Sin resultados para <strong>«${escapeHtml(state.searchQuery)}»</strong>.<br/>Prueba con palabras como <em>QR</em>, <em>Antifonal</em>, <em>PPTX</em> o <em>Visor</em>.`;
      list.appendChild(empty);
    }

    if (countEl) {
      countEl.textContent = qNorm
        ? `${totalMatches} tema${totalMatches === 1 ? "" : "s"}`
        : `${flatChapters.length} capítulos`;
    }
    syncExpandAllButton();
  }

  /* ========================================================================
     2. RENDERIZADO DEL CAPÍTULO, CAPTURA ANOTADA Y ZONAS RESALTADAS
     ======================================================================== */
  function placeCalloutOutside(sp, allSpots, placedPins, isMobile) {
    const cx = sp.x + sp.w / 2;
    const cy = sp.y + sp.h / 2;
    const cands = [];
    const mx = isMobile ? 7.5 : 3.4;
    const my = isMobile ? 3.2 : 4.2;

    // Priorizar el espacio libre exterior (arriba, abajo, izquierda, derecha fuera de la captura)
    if (sp.y < 14) cands.push({ x: Math.max(2, Math.min(98, cx)), y: -my });
    if (sp.y + sp.h > 85) cands.push({ x: Math.max(2, Math.min(98, cx)), y: 100 + my });
    if (sp.x < 10) cands.push({ x: -mx, y: Math.max(3, Math.min(97, cy)) });
    if (sp.x + sp.w > 90) cands.push({ x: 100 + mx, y: Math.max(3, Math.min(97, cy)) });

    // Candidatos radiales alrededor del rectángulo para zonas interiores o grandes
    const rings = [3.6, 5.8, 8.2];
    for (const d of rings) {
      const dx = isMobile ? d * 2.0 : d;
      const dy = isMobile ? d * 1.15 : d * 1.45;
      cands.push(
        { x: cx, y: sp.y - dy },
        { x: sp.x + sp.w + dx, y: cy },
        { x: cx, y: sp.y + sp.h + dy },
        { x: sp.x - dx, y: cy },
        { x: sp.x - dx, y: sp.y - dy },
        { x: sp.x + sp.w + dx, y: sp.y - dy },
        { x: sp.x + sp.w + dx, y: sp.y + sp.h + dy },
        { x: sp.x - dx, y: sp.y + sp.h + dy }
      );
    }

    // Respaldo siempre al borde exterior más cercano
    const dTop = sp.y;
    const dBot = 100 - (sp.y + sp.h);
    const dLeft = sp.x;
    const dRight = 100 - (sp.x + sp.w);
    const minEdge = Math.min(dTop, dBot, dLeft, dRight);
    if (minEdge === dTop) cands.push({ x: Math.max(2, Math.min(98, cx)), y: -my });
    else if (minEdge === dRight) cands.push({ x: 100 + mx, y: Math.max(3, Math.min(97, cy)) });
    else if (minEdge === dBot) cands.push({ x: Math.max(2, Math.min(98, cx)), y: 100 + my });
    else cands.push({ x: -mx, y: Math.max(3, Math.min(97, cy)) });

    let best = cands[0] || { x: -mx, y: cy };
    let bestScore = Infinity;

    for (const c of cands) {
      if (c.x < -8 || c.x > 108 || c.y < -8 || c.y > 108) continue;
      let score = 0;

      // Nunca sobre ningún recuadro de UI/texto mapeado
      for (const other of allSpots) {
        const padX = isMobile ? 2.5 : 1.3;
        const padY = 1.6;
        if (
          c.x >= other.x - padX &&
          c.x <= other.x + other.w + padX &&
          c.y >= other.y - padY &&
          c.y <= other.y + other.h + padY
        ) {
          score += 12000;
        }
      }

      // Nunca encimar sobre otro número colocado
      for (const p of placedPins) {
        const dist = Math.hypot(c.x - p.x, c.y - p.y);
        if (dist < (isMobile ? 7.5 : 4.8)) score += 9000;
        else if (dist < (isMobile ? 10 : 6.8)) score += 250;
      }

      // Preferir cercanía y margen exterior limpio antes que flotar en medio
      const nearAnchorX = Math.max(sp.x, Math.min(sp.x + sp.w, c.x));
      const nearAnchorY = Math.max(sp.y, Math.min(sp.y + sp.h, c.y));
      score += Math.hypot(c.x - nearAnchorX, c.y - nearAnchorY) * 2.2;
      if (c.x < 0 || c.x > 100 || c.y < 0 || c.y > 100) score -= 4;

      if (score < bestScore) {
        bestScore = score;
        best = c;
      }
    }
    return best;
  }

  function buildHotspotsHtml(ch, shotMeta, forLightbox = false) {
    if (!shotMeta || !Array.isArray(shotMeta.spots) || !shotMeta.spots.length) return "";
    const stepBySpot = new Map();
    (ch.steps || []).forEach((st, i) => {
      if (st.spotId) stepBySpot.set(st.spotId, { num: i + 1, title: st.title, desc: st.desc });
    });

    const isMobile = ch.layout === "mobile";
    const isIpad = ch.layout === "ipad";
    const vbW = 1000;
    const vbH = isMobile ? Math.round((1000 * 860) / 440) : isIpad ? 750 : 625;
    const markerId = `mArrow_${forLightbox ? "lb" : "in"}_${String(ch.id || "s").replace(/[^a-zA-Z0-9_-]/g, "")}`;
    const activeId = getActiveSpotId();

    const placedPins = [];
    const leaderLines = [];
    const boxHtml = [];
    const pinHtml = [];

    shotMeta.spots.forEach((sp, idx) => {
      const linked = stepBySpot.get(sp.id);
      const num = linked ? linked.num : idx + 1;
      const label = linked ? linked.title : (sp.label || `Zona ${num}`);
      const pinPos = placeCalloutOutside(sp, shotMeta.spots, placedPins, isMobile);
      placedPins.push(pinPos);

      const isAct = activeId === sp.id;
      const activeCls = isAct ? " is-active" : "";
      const sidEsc = escapeHtml(sp.id);
      const scope = forLightbox ? "lightbox" : "inline";

      // Anclar la flecha sutil al borde más cercano del halo externo del elemento
      const anchorX = Math.max(sp.x, Math.min(sp.x + sp.w, pinPos.x));
      const anchorY = Math.max(sp.y, Math.min(sp.y + sp.h, pinPos.y));
      const x1 = (pinPos.x / 100) * vbW;
      const y1 = (pinPos.y / 100) * vbH;
      const x2Raw = (anchorX / 100) * vbW;
      const y2Raw = (anchorY / 100) * vbH;
      const dx = x2Raw - x1;
      const dy = y2Raw - y1;
      const len = Math.hypot(dx, dy) || 1;
      const startPad = Math.min(13, len * 0.35);
      const endPad = Math.min(4, len * 0.15);
      const sx = x1 + (dx / len) * startPad;
      const sy = y1 + (dy / len) * startPad;
      const ex = x2Raw - (dx / len) * endPad;
      const ey = y2Raw - (dy / len) * endPad;

      leaderLines.push(
        `<line class="manual-leader-line${activeCls}" data-spot-id="${sidEsc}" x1="${sx.toFixed(1)}" y1="${sy.toFixed(1)}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}" marker-end="url(#${markerId}${isAct ? "_act" : ""})" />`
      );

      boxHtml.push(
        `<button type="button" class="manual-spot${activeCls}" data-spot-id="${sidEsc}" data-spot-scope="${scope}" style="left:${sp.x}%;top:${sp.y}%;width:${sp.w}%;height:${sp.h}%;" aria-label="Zona ${num}: ${escapeHtml(label)}" title="${num}. ${escapeHtml(label)}"></button>`
      );

      pinHtml.push(
        `<button type="button" class="manual-spot-callout${activeCls}" data-spot-id="${sidEsc}" data-spot-scope="${scope}" style="left:${pinPos.x}%;top:${pinPos.y}%;" aria-label="Ir a zona ${num}: ${escapeHtml(label)}" title="${num}. ${escapeHtml(label)}">${num}</button>`
      );
    });

    const svgLeaders = `
      <svg class="manual-spot-leaders" viewBox="0 0 ${vbW} ${vbH}" aria-hidden="true">
        <defs>
          <marker id="${markerId}" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
            <path d="M0,0.8 L5.2,3 L0,5.2" fill="none" stroke="#2563eb" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
          </marker>
          <marker id="${markerId}_act" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
            <path d="M0,0.8 L5.2,3 L0,5.2" fill="none" stroke="#e11d48" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
          </marker>
        </defs>
        ${leaderLines.join("")}
      </svg>
    `;

    return svgLeaders + boxHtml.join("") + pinHtml.join("");
  }

  function updateSpotHighlightUI(ch, scope = "inline") {
    const activeId = getActiveSpotId();
    const layer = document.getElementById(scope === "lightbox" ? "manualLightboxSpots" : "manualShotSpots");
    const readout = document.getElementById(scope === "lightbox" ? "manualLightboxReadout" : "manualSpotReadout");
    if (layer) {
      layer.classList.toggle("spots-hidden", !state.showSpots);
      layer.classList.toggle("has-active", Boolean(activeId));
      const markerPrefix = `mArrow_${scope === "lightbox" ? "lb" : "in"}_${String((ch && ch.id) || "s").replace(/[^a-zA-Z0-9_-]/g, "")}`;
      layer.querySelectorAll(".manual-spot, .manual-spot-callout, .manual-leader-line").forEach((el) => {
        const isMatch = el.dataset.spotId === activeId;
        el.classList.toggle("is-active", isMatch);
        if (el.classList.contains("manual-leader-line")) {
          el.setAttribute("marker-end", `url(#${markerPrefix}${isMatch ? "_act" : ""})`);
        }
      });
    }

    if (scope === "inline") {
      document.querySelectorAll("#manualArticle .manual-step-item[data-spot-id]").forEach((li) => {
        li.classList.toggle("is-active", Boolean(state.lockedSpotId) && li.dataset.spotId === state.lockedSpotId);
      });
    }

    if (readout && ch) {
      if (!activeId) {
        readout.innerHTML = `<span class="manual-spot-readout-badge">i</span><div class="manual-spot-readout-text">Haz clic en cualquier número de la captura o en un paso debajo para fijar y resaltar esa función (vuelve a hacer clic para quitar el resaltado).</div>`;
      } else {
        const idx = (ch.steps || []).findIndex((s) => s.spotId === activeId);
        const st = idx >= 0 ? ch.steps[idx] : null;
        if (st) {
          readout.innerHTML = `<span class="manual-spot-readout-badge">${idx + 1}</span><div class="manual-spot-readout-text"><strong>${escapeHtml(st.title)}</strong><small>${st.desc}</small></div>`;
          readout.querySelectorAll("[data-nav-chapter]").forEach((btn) => {
            btn.addEventListener("click", (e) => {
              e.stopPropagation();
              const lb = document.getElementById("manualLightboxDialog");
              if (lb && lb.open) lb.close();
              openChapter(btn.dataset.navChapter);
            });
          });
        }
      }
    }
  }

  function openLightbox(ch) {
    const dlg = document.getElementById("manualLightboxDialog");
    const titleEl = document.getElementById("manualLightboxTitle");
    const frameEl = document.getElementById("manualLightboxFrame");
    const imgEl = document.getElementById("manualLightboxImg");
    const spotsEl = document.getElementById("manualLightboxSpots");
    if (!dlg || !ch || !ch.shotKey) return;

    const shotMeta = getHotspotsForShot(ch.shotKey);
    const imgSrc = getShotSrc(ch.shotKey);
    if (titleEl) titleEl.textContent = `${ch.code} · ${ch.title}`;
    if (frameEl) {
      frameEl.className = "manual-shot-frame" + (ch.layout === "mobile" ? " manual-shot-frame--mobile" : ch.layout === "ipad" ? " manual-shot-frame--ipad" : "");
    }
    if (imgEl) {
      imgEl.src = imgSrc;
      imgEl.alt = ch.shotCaption || ch.title;
    }
    if (spotsEl) {
      spotsEl.innerHTML = buildHotspotsHtml(ch, shotMeta, true);
      spotsEl.querySelectorAll(".manual-spot, .manual-spot-callout").forEach((btn) => {
        btn.addEventListener("mouseenter", () => {
          state.hoverSpotId = btn.dataset.spotId;
          updateSpotHighlightUI(ch, "lightbox");
          updateSpotHighlightUI(ch, "inline");
        });
        btn.addEventListener("mouseleave", () => {
          state.hoverSpotId = null;
          updateSpotHighlightUI(ch, "lightbox");
          updateSpotHighlightUI(ch, "inline");
        });
        btn.addEventListener("click", () => {
          const sid = btn.dataset.spotId;
          state.lockedSpotId = state.lockedSpotId === sid ? null : sid;
          state.hoverSpotId = null;
          updateSpotHighlightUI(ch, "lightbox");
          updateSpotHighlightUI(ch, "inline");
        });
      });
    }
    updateSpotHighlightUI(ch, "lightbox");
    if (typeof dlg.showModal === "function") dlg.showModal();
  }

  function renderActiveChapter() {
    const container = document.getElementById("manualArticle");
    const readerBody = document.getElementById("manualReaderPane");
    if (!container) return;

    const ch = getChapter(state.activeChapterId);
    if (!ch) return;

    state.activeChapterId = ch.id;
    state.lockedSpotId = null;
    state.hoverSpotId = null;

    const idx = flatChapters.findIndex((c) => c.id === ch.id);
    const prevCh = idx > 0 ? flatChapters[idx - 1] : null;
    const nextCh = idx >= 0 && idx < flatChapters.length - 1 ? flatChapters[idx + 1] : null;

    const shotMeta = ch.shotKey ? getHotspotsForShot(ch.shotKey) : null;
    const hasSpots = Boolean(shotMeta && Array.isArray(shotMeta.spots) && shotMeta.spots.length);
    const frameMod = ch.layout === "mobile" ? " manual-shot-frame--mobile" : ch.layout === "ipad" ? " manual-shot-frame--ipad" : "";

    let figureHtml = "";
    if (ch.shotKey) {
      figureHtml = `
        <figure class="manual-figure-card" style="margin:0;">
          <div class="manual-figure-bar">
            <figcaption class="manual-figure-caption">${escapeHtml(ch.shotCaption || ch.title)}</figcaption>
            <div class="manual-figure-actions">
              ${hasSpots ? `<button type="button" class="btn btn-sm" id="btnToggleShotSpots" aria-pressed="${state.showSpots ? "true" : "false"}">${state.showSpots ? "Ocultar zonas" : "Mostrar zonas"}</button>` : ""}
              <button type="button" class="btn btn-sm btn-brand" id="btnOpenShotLightbox">Ampliar captura</button>
            </div>
          </div>
          <div class="manual-shot-stage">
            <div class="manual-shot-frame${frameMod}" id="manualShotFrame">
              <img class="manual-shot-img" id="manualShotImg" src="${escapeHtml(getShotSrc(ch.shotKey))}" alt="${escapeHtml(ch.shotCaption || ch.title)}" loading="lazy" decoding="async" />
              <div class="manual-hotspot-layer${state.showSpots ? "" : " spots-hidden"}" id="manualShotSpots">
                ${buildHotspotsHtml(ch, shotMeta, false)}
              </div>
            </div>
          </div>
          ${hasSpots ? `<div class="manual-spot-readout" id="manualSpotReadout" aria-live="polite"></div>` : ""}
        </figure>
      `;
    }

    let stepsHtml = "";
    if (Array.isArray(ch.steps) && ch.steps.length) {
      const items = ch.steps
        .map((st, i) => {
          const spotAttr = st.spotId ? ` data-spot-id="${escapeHtml(st.spotId)}"` : "";
          const spotCls = st.spotId && hasSpots ? " has-spot" : "";
          return `
            <li class="manual-step-item${spotCls}"${spotAttr}>
              <span class="manual-step-num">${i + 1}</span>
              <div>
                <div class="manual-step-title">${escapeHtml(st.title)}</div>
                <div class="manual-step-desc">${st.desc}</div>
              </div>
            </li>
          `;
        })
        .join("");
      stepsHtml = `
        <h3 class="manual-steps-heading">${hasSpots ? "Zonas resaltadas y guía paso a paso" : "Guía paso a paso"}</h3>
        <ol class="manual-steps-list">${items}</ol>
      `;
    }

    let sectionsHtml = "";
    if (Array.isArray(ch.sections) && ch.sections.length) {
      sectionsHtml = ch.sections
        .map((sec) => {
          const cards = (sec.cards || [])
            .map(
              (c) => `
                <div class="manual-info-card">
                  <div class="manual-info-card-head">
                    <span class="manual-info-card-title">${escapeHtml(c.title)}</span>
                    ${c.tag ? `<span class="manual-info-card-tag">${escapeHtml(c.tag)}</span>` : ""}
                  </div>
                  <div class="manual-info-card-body">${c.body}</div>
                </div>
              `
            )
            .join("");
          return `
            <div class="manual-section-block">
              <h3 class="manual-steps-heading">${escapeHtml(sec.heading)}</h3>
              ${sec.intro ? `<p style="margin:0;font-size:13px;color:var(--text-muted);line-height:1.5;">${sec.intro}</p>` : ""}
              <div class="manual-cards-grid">${cards}</div>
            </div>
          `;
        })
        .join("");
    }

    let shortcutsHtml = "";
    if (Array.isArray(ch.shortcuts) && ch.shortcuts.length) {
      const rows = ch.shortcuts
        .map(
          (s) => `<tr><td><span class="manual-kbd">${escapeHtml(s.keys)}</span></td><td>${escapeHtml(s.where)}</td><td>${escapeHtml(s.action)}</td></tr>`
        )
        .join("");
      shortcutsHtml = `
        <table class="manual-shortcuts-table">
          <thead><tr><th>Tecla / Combinación</th><th>Dónde funciona</th><th>Acción</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      `;
    }

    let faqsHtml = "";
    if (Array.isArray(ch.faqs) && ch.faqs.length) {
      const items = ch.faqs
        .map(
          (f, i) => `
            <details class="manual-faq-item"${i === 0 ? " open" : ""}>
              <summary>${escapeHtml(f.q)}</summary>
              <div class="manual-faq-answer">${f.a}</div>
            </details>
          `
        )
        .join("");
      faqsHtml = `<div class="manual-faq-list">${items}</div>`;
    }

    let calloutsHtml = "";
    const tipBlocks = (ch.tips || []).map((t) => `<div class="manual-callout manual-callout--tip"><strong>Consejo:</strong> ${t}</div>`);
    const warnBlocks = (ch.warnings || []).map((w) => `<div class="manual-callout manual-callout--warn"><strong>Importante:</strong> ${w}</div>`);
    if (tipBlocks.length || warnBlocks.length) {
      calloutsHtml = `<div class="manual-callouts">${warnBlocks.join("")}${tipBlocks.join("")}</div>`;
    }

    let relatedHtml = "";
    if (Array.isArray(ch.related) && ch.related.length) {
      const chips = ch.related
        .map((rid) => getChapter(rid))
        .filter((rc) => rc && rc.id !== ch.id)
        .map(
          (rc) =>
            `<button type="button" class="btn btn-sm" data-nav-chapter="${escapeHtml(rc.id)}">${escapeHtml(rc.code)} ${escapeHtml(rc.title)}</button>`
        )
        .join("");
      if (chips) {
        relatedHtml = `<div class="manual-related-bar"><span class="manual-related-label">Temas relacionados:</span>${chips}</div>`;
      }
    }

    const pagerHtml = `
      <nav class="manual-pager" aria-label="Navegación entre capítulos">
        ${prevCh ? `<button type="button" class="manual-pager-btn" data-nav-chapter="${escapeHtml(prevCh.id)}"><span class="manual-pager-dir">← Anterior</span><span class="manual-pager-name">${escapeHtml(prevCh.code)} ${escapeHtml(prevCh.title)}</span></button>` : `<span></span>`}
        ${nextCh ? `<button type="button" class="manual-pager-btn manual-pager-btn--next" data-nav-chapter="${escapeHtml(nextCh.id)}"><span class="manual-pager-dir">Siguiente →</span><span class="manual-pager-name">${escapeHtml(nextCh.code)} ${escapeHtml(nextCh.title)}</span></button>` : ""}
      </nav>
    `;

    function fmtSec(sec) {
      const s = Math.max(0, Math.floor(Number(sec) || 0));
      const m = Math.floor(s / 60);
      const r = s % 60;
      return `${m}:${r < 10 ? "0" : ""}${r}`;
    }

    let videoHtml = "";
    const vidCatalog = window.PROYEKMEDIA_MANUAL_VIDEOS || null;
    const chVid = vidCatalog && vidCatalog.chapters ? vidCatalog.chapters[ch.code] : null;
    const catVid = vidCatalog && vidCatalog.categories ? vidCatalog.categories[String(ch.categoryNum)] : null;
    if (chVid && catVid) {
      const segBtns = (catVid.segments || [])
        .map((seg) => {
          const isCur = seg.code === ch.code;
          return `<button type="button" class="manual-video-seg-btn${isCur ? " is-active" : ""}" data-video-seek="${Number(seg.start_sec) || 0}" data-seg-code="${escapeHtml(seg.code)}" title="${escapeHtml(seg.title)}"><span>▶ ${escapeHtml(seg.code)}</span><span class="manual-video-seg-time">${fmtSec(seg.start_sec)}</span></button>`;
        })
        .join("");
      videoHtml = `
        <details class="manual-video-card" id="manualVideoCard" data-start-sec="${Number(chVid.start_sec) || 0}">
          <summary>
            <div class="manual-video-sum-left">
              <span class="manual-video-sum-badge">🎬 Tutorial 16:9</span>
              <span>Ver videotutorial de esta sección (${escapeHtml(ch.code)} · inicia en ${fmtSec(chVid.start_sec)})</span>
            </div>
            <span class="manual-video-sum-cta">Desplegar video ▾</span>
          </summary>
          <div class="manual-video-body">
            <div class="manual-video-stage">
              <video class="manual-video-player" id="manualChapterVideo" controls preload="metadata" playsinline src="${escapeHtml(chVid.web_video)}"></video>
            </div>
            <div class="manual-video-segments" aria-label="Saltar a capítulo dentro del video">
              <span class="manual-video-seg-label">Capítulos en este video:</span>
              ${segBtns}
            </div>
          </div>
        </details>
      `;
    }

    container.innerHTML = `
      <header class="manual-article-head">
        <div>
          <div class="manual-breadcrumb">
            <span>${ch.categoryNum}. ${escapeHtml(ch.categoryTitle)}</span>
            <span>›</span>
            <span class="manual-level-pill manual-level-pill--${escapeHtml(ch.levelClass || "basic")}">${escapeHtml(ch.level || "Guía")}</span>
          </div>
          <h2 class="manual-article-title">${escapeHtml(ch.code)} · ${escapeHtml(ch.title)}</h2>
          <p class="manual-article-lead">${escapeHtml(ch.summary)}</p>
        </div>
        <button type="button" class="btn btn-sm" id="btnChapterReportIssue">Reportar fallo o mejora aquí</button>
      </header>
      ${videoHtml}
      ${figureHtml}
      ${stepsHtml}
      ${sectionsHtml}
      ${shortcutsHtml}
      ${faqsHtml}
      ${calloutsHtml}
      ${relatedHtml}
      ${pagerHtml}
    `;

    // Enlazar reproductor de videotutorial integrado (salto automático al timestamp del capítulo)
    const videoCard = document.getElementById("manualVideoCard");
    const videoEl = document.getElementById("manualChapterVideo");
    if (videoCard && videoEl) {
      const seekToSec = (targetSec, autoPlay = false) => {
        const applySeek = () => {
          try {
            videoEl.currentTime = Number(targetSec) || 0;
          } catch (_) {}
          if (autoPlay) {
            const p = videoEl.play();
            if (p && typeof p.catch === "function") p.catch(() => {});
          }
        };
        if (videoEl.readyState >= 1) {
          applySeek();
        } else {
          videoEl.addEventListener("loadedmetadata", applySeek, { once: true });
          videoEl.load();
        }
      };

      videoCard.addEventListener("toggle", () => {
        if (videoCard.open) {
          const st = Number(videoCard.dataset.startSec) || 0;
          seekToSec(st, true);
        } else {
          try { videoEl.pause(); } catch (_) {}
        }
      });

      videoCard.querySelectorAll(".manual-video-seg-btn[data-video-seek]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const t = Number(btn.dataset.videoSeek) || 0;
          videoCard.querySelectorAll(".manual-video-seg-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
          seekToSec(t, true);
        });
      });
    }

    // Enlazar eventos interactivos del capítulo
    const btnReportHere = document.getElementById("btnChapterReportIssue");
    if (btnReportHere) {
      btnReportHere.addEventListener("click", () => {
        setMode("feedback", { moduleKey: ch.moduleKey || "general" });
      });
    }

    const btnToggleSpots = document.getElementById("btnToggleShotSpots");
    if (btnToggleSpots) {
      btnToggleSpots.addEventListener("click", () => {
        state.showSpots = !state.showSpots;
        btnToggleSpots.setAttribute("aria-pressed", String(state.showSpots));
        btnToggleSpots.textContent = state.showSpots ? "Ocultar zonas" : "Mostrar zonas";
        updateSpotHighlightUI(ch, "inline");
      });
    }

    const btnLightbox = document.getElementById("btnOpenShotLightbox");
    if (btnLightbox) {
      btnLightbox.addEventListener("click", () => openLightbox(ch));
    }

    if (hasSpots) {
      const spotsLayer = document.getElementById("manualShotSpots");
      if (spotsLayer) {
        spotsLayer.querySelectorAll(".manual-spot, .manual-spot-callout").forEach((btn) => {
          btn.addEventListener("mouseenter", () => {
            state.hoverSpotId = btn.dataset.spotId;
            updateSpotHighlightUI(ch, "inline");
          });
          btn.addEventListener("mouseleave", () => {
            state.hoverSpotId = null;
            updateSpotHighlightUI(ch, "inline");
          });
          btn.addEventListener("click", () => {
            const sid = btn.dataset.spotId;
            state.lockedSpotId = state.lockedSpotId === sid ? null : sid;
            state.hoverSpotId = null;
            updateSpotHighlightUI(ch, "inline");
            if (state.lockedSpotId) {
              const li = container.querySelector(`.manual-step-item[data-spot-id="${CSS.escape(sid)}"]`);
              if (li) li.scrollIntoView({ behavior: "smooth", block: "nearest" });
            }
          });
        });
      }

      container.querySelectorAll(".manual-step-item[data-spot-id]").forEach((li) => {
        li.addEventListener("click", () => {
          const sid = li.dataset.spotId;
          state.lockedSpotId = state.lockedSpotId === sid ? null : sid;
          state.hoverSpotId = null;
          updateSpotHighlightUI(ch, "inline");
          if (state.lockedSpotId) {
            const fig = container.querySelector(".manual-figure-card");
            if (fig) fig.scrollIntoView({ behavior: "smooth", block: "nearest" });
          }
        });
      });

      updateSpotHighlightUI(ch, "inline");
    }

    container.querySelectorAll("[data-nav-chapter]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        openChapter(btn.dataset.navChapter);
      });
    });

    if (readerBody) readerBody.scrollTop = 0;
    renderToc();
  }

  function openChapter(chapterId) {
    state.activeChapterId = chapterId;
    setMode("manual");
  }

  /* ========================================================================
     3. VALIDACIÓN ACCESIBLE (:user-invalid + ARIA SYNC + LIVE REGION)
     ======================================================================== */
  function ensureAnnouncer() {
    if (announcerEl) return announcerEl;
    announcerEl = document.createElement("div");
    announcerEl.setAttribute("aria-live", "polite");
    announcerEl.className = "visually-hidden";
    document.body.append(announcerEl);
    return announcerEl;
  }

  function linkFieldError(el, shown) {
    const errorId = el.dataset.error;
    if (!errorId) return;
    const ids = (el.getAttribute("aria-describedby") || "")
      .split(/\s+/)
      .filter((id) => id && id !== errorId);
    if (shown) ids.push(errorId);
    if (ids.length) el.setAttribute("aria-describedby", ids.join(" "));
    else el.removeAttribute("aria-describedby");
  }

  function announceFieldError(el) {
    const errEl = el.dataset.error ? document.getElementById(el.dataset.error) : null;
    if (!errEl) return;
    const ann = ensureAnnouncer();
    const lbl = el.labels && el.labels[0] ? `${el.labels[0].textContent.trim()}: ` : "";
    clearTimeout(announceTimer);
    ann.textContent = "";
    announcedField = el;
    announceTimer = setTimeout(() => {
      ann.textContent = lbl + errEl.textContent.replace(/\s+/g, " ").trim();
    }, 450);
  }

  function setupAccessibleFormValidation(form) {
    if (!form) return;
    const supportsUserInvalid = CSS.supports && CSS.supports("selector(:user-invalid)");
    const dirtyMap = new WeakMap();

    const syncAria = (el, announce = false) => {
      if (!el || !el.matches || !el.matches("input, select, textarea")) return;
      let isInvalid = false;
      if (supportsUserInvalid) {
        isInvalid = el.matches(":user-invalid");
      } else {
        const st = dirtyMap.get(el);
        isInvalid = Boolean(st && st.touched && !el.validity.valid);
        el.classList.toggle("user-invalid-fallback", isInvalid);
      }

      if (isInvalid) {
        if (announce && !announcedFields.has(el)) {
          announceFieldError(el);
          announcedFields.add(el);
        }
        el.setAttribute("aria-invalid", "true");
        linkFieldError(el, true);
        flaggedFields.add(el);
      } else if (flaggedFields.has(el) || el.getAttribute("aria-invalid") !== "true") {
        el.setAttribute("aria-invalid", "false");
        linkFieldError(el, false);
        flaggedFields.delete(el);
        announcedFields.delete(el);
        if (announcedField === el && announcerEl) {
          clearTimeout(announceTimer);
          announcerEl.textContent = "";
        }
      }
    };

    form.querySelectorAll("input, select, textarea").forEach((el) => {
      el.setAttribute("aria-invalid", "false");
    });

    form.addEventListener(
      "blur",
      (e) => {
        if (!supportsUserInvalid && e.target.matches?.("input, select, textarea")) {
          const st = dirtyMap.get(e.target) || { interacted: false, touched: false };
          if (st.interacted) st.touched = true;
          dirtyMap.set(e.target, st);
        }
        syncAria(e.target, true);
      },
      true
    );

    form.addEventListener("input", (e) => {
      if (!supportsUserInvalid && e.target.matches?.("input, select, textarea")) {
        const st = dirtyMap.get(e.target) || { interacted: false, touched: false };
        st.interacted = true;
        dirtyMap.set(e.target, st);
      }
      if (e.target.hasAttribute && e.target.hasAttribute("aria-invalid")) {
        syncAria(e.target, false);
      }
    });

    form.addEventListener(
      "invalid",
      (e) => {
        if (!supportsUserInvalid) {
          dirtyMap.set(e.target, { interacted: true, touched: true });
        }
        announcedFields.add(e.target);
        syncAria(e.target, false);
      },
      true
    );

    form.addEventListener(
      "reset",
      () => {
        setTimeout(() => {
          [...form.elements].forEach((el) => {
            dirtyMap.delete(el);
            el.classList?.remove("user-invalid-fallback");
            syncAria(el, false);
          });
        });
      },
      true
    );
  }

  /* ========================================================================
     4. MÓDULO DE FEEDBACK, CAPTURA COMPRIMIDA Y WEBHOOK APPS SCRIPT
     ======================================================================== */
  async function compressImageFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("No se pudo leer la imagen"));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Formato de imagen no soportado"));
        img.onload = () => {
          const maxSide = 1280;
          let w = img.naturalWidth || img.width;
          let h = img.naturalHeight || img.height;
          if (w > maxSide || h > maxSide) {
            const ratio = Math.min(maxSide / w, maxSide / h);
            w = Math.max(1, Math.round(w * ratio));
            h = Math.max(1, Math.round(h * ratio));
          }
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, w, h);
          let dataUrl = canvas.toDataURL("image/webp", 0.82);
          if (!dataUrl.startsWith("data:image/webp")) {
            dataUrl = canvas.toDataURL("image/jpeg", 0.82);
          }
          const ext = dataUrl.startsWith("data:image/webp") ? ".webp" : ".jpg";
          const base = (file.name || "captura").replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 50) || "captura";
          resolve({ name: base + ext, dataUrl });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function renderScreenshotPreview() {
    const wrap = document.getElementById("fbShotPreview");
    const img = document.getElementById("fbShotPreviewImg");
    const nameEl = document.getElementById("fbShotPreviewName");
    if (!wrap) return;
    if (!state.pendingScreenshot) {
      wrap.hidden = true;
      if (img) img.removeAttribute("src");
      return;
    }
    wrap.hidden = false;
    if (img) img.src = state.pendingScreenshot.dataUrl;
    if (nameEl) {
      const kb = Math.round((state.pendingScreenshot.dataUrl.length * 0.75) / 1024);
      nameEl.textContent = `${state.pendingScreenshot.name} (~${kb} KB)`;
    }
  }

  function updateDiagnosticsPreview() {
    const pre = document.getElementById("fbDiagPreviewPre");
    if (!pre) return;
    const serverDiag = (state.feedbackConfig && state.feedbackConfig.server_diagnostics) || {};
    const clientDiag = bridge().getClientDiagnostics ? bridge().getClientDiagnostics() : {};
    pre.textContent = JSON.stringify({ ...serverDiag, ...clientDiag }, null, 2);
  }

  function updatePendingBadge(count) {
    const pill = document.getElementById("manualFeedbackPendingPill");
    if (!pill) return;
    const n = Number(count || 0);
    pill.textContent = String(n);
    pill.hidden = n <= 0;
  }

  function renderFeedbackStatusAndHistory() {
    const cfg = state.feedbackConfig;
    const banner = document.getElementById("fbConnectionBanner");

    if (cfg && banner) {
      if (cfg.webhook_configured) {
        banner.className = "fb-status-banner fb-status-banner--ok";
        banner.innerHTML = `<strong>Servicio de soporte activo</strong> — los reportes se envían automáticamente al equipo de desarrollo (y si no hay Internet quedan guardados en la cola local).`;
      } else {
        banner.className = "fb-status-banner fb-status-banner--warn";
        banner.innerHTML = `<strong>Modo sin conexión (Cola local activa):</strong> tus reportes se guardan en SQLite sin perderse hasta restablecer envío, o usa <em>Abrir en Correo</em>.`;
      }
    }

    const histBox = document.getElementById("fbHistoryList");
    const retryAllBtn = document.getElementById("btnFbRetryAll");
    const pendingCount = state.feedbackReports.filter((r) => r.status !== "sent").length;
    updatePendingBadge(pendingCount);
    if (retryAllBtn) {
      retryAllBtn.hidden = pendingCount === 0;
      retryAllBtn.textContent = `Reenviar pendientes (${pendingCount})`;
    }

    if (!histBox) return;
    if (!state.feedbackReports.length) {
      histBox.innerHTML = `<div style="font-size:12px;color:var(--text-muted);text-align:center;padding:12px;">Todavía no has creado reportes desde este equipo.</div>`;
      return;
    }

    const typeMap = { bug: "Fallo", improvement: "Mejora", question: "Duda" };
    histBox.innerHTML = "";
    state.feedbackReports.forEach((rep) => {
      const item = document.createElement("div");
      item.className = "fb-history-item";
      const dt = new Date((rep.created_at || 0) * 1000).toLocaleString("es-SV", {
        dateStyle: "short",
        timeStyle: "short",
      });
      const isSent = rep.status === "sent";
      item.innerHTML = `
        <div class="fb-history-head">
          <strong>#${rep.id} · ${escapeHtml(typeMap[rep.report_type] || rep.report_type)}</strong>
          <span class="fb-state-chip ${isSent ? "fb-state-chip--sent" : "fb-state-chip--pending"}">${isSent ? "Enviado" : "Pendiente"}</span>
        </div>
        <div style="font-weight:600;color:var(--text);">${escapeHtml(rep.title)}</div>
        <div style="font-size:11px;color:var(--text-soft);">${escapeHtml(dt)} · Sección: ${escapeHtml(rep.module)}${rep.has_screenshot ? " · Con captura" : ""}</div>
        ${!isSent && rep.last_error ? `<div style="font-size:11px;color:#b45309;">${escapeHtml(rep.last_error)}</div>` : ""}
        <div style="display:flex;gap:6px;margin-top:4px;flex-wrap:wrap;">
          ${!isSent ? `<button type="button" class="btn btn-sm btn-brand" data-fb-retry="${rep.id}">Reenviar</button>` : ""}
          <button type="button" class="btn btn-sm" data-fb-delete="${rep.id}">Eliminar</button>
        </div>
      `;
      histBox.appendChild(item);
    });

    histBox.querySelectorAll("[data-fb-retry]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          const res = await bridge().api("/api/feedback/retry", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: Number(btn.dataset.fbRetry) }),
          });
          bridge().showToast(res.message || "Intento completado", res.sent === 0);
          await refreshFeedbackData();
        } catch (err) {
          bridge().showToast(err.message || "Error al reenviar", true);
        } finally {
          btn.disabled = false;
        }
      });
    });

    histBox.querySelectorAll("[data-fb-delete]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await bridge().api(`/api/feedback/reports/${Number(btn.dataset.fbDelete)}`, { method: "DELETE" });
          await refreshFeedbackData();
        } catch (err) {
          bridge().showToast(err.message || "No se pudo eliminar", true);
        }
      });
    });
  }

  async function refreshFeedbackData() {
    try {
      const [cfg, repRes] = await Promise.all([
        bridge().api("/api/feedback/config"),
        bridge().api("/api/feedback/reports").catch(() => ({ reports: [] })),
      ]);
      state.feedbackConfig = cfg;
      state.feedbackReports = Array.isArray(repRes.reports) ? repRes.reports : [];
      renderFeedbackStatusAndHistory();
      updateDiagnosticsPreview();
    } catch (err) {
      console.warn("[Manual/Feedback] Error cargando estado:", err);
    }
  }

  function buildPlainReportText() {
    const typeVal = (document.querySelector('input[name="fbType"]:checked') || {}).value || "bug";
    const modVal = (document.getElementById("fbModuleSelect") || {}).value || "general";
    const sevVal = (document.getElementById("fbSeveritySelect") || {}).value || "";
    const titleVal = (document.getElementById("fbTitleInput") || {}).value.trim();
    const descVal = (document.getElementById("fbDescInput") || {}).value.trim();
    const nameVal = (document.getElementById("fbSenderName") || {}).value.trim();
    const emailVal = (document.getElementById("fbSenderEmail") || {}).value.trim();
    const includeDiag = Boolean((document.getElementById("fbIncludeDiag") || {}).checked);
    const diagText = includeDiag ? (document.getElementById("fbDiagPreviewPre") || {}).textContent || "" : "(omitido)";

    return {
      subject: `[ProyekMedIA v${bridge().version}][${typeVal.toUpperCase()}] ${titleVal || "Reporte"}`,
      body: [
        `Tipo: ${typeVal}`,
        `Sección: ${modVal}`,
        typeVal === "bug" ? `Impacto: ${sevVal}` : null,
        `Remitente: ${nameVal || "Anónimo"} ${emailVal ? `<${emailVal}>` : ""}`,
        "",
        "Descripción:",
        descVal || "(sin descripción)",
        "",
        "Diagnóstico técnico:",
        diagText,
      ]
        .filter((x) => x !== null)
        .join("\n"),
    };
  }

  /* ========================================================================
     5. INICIALIZACIÓN Y EVENTOS GLOBALES DEL MÓDULO
     ======================================================================== */
  function bindLightboxFallback() {
    const dlg = document.getElementById("manualLightboxDialog");
    if (!dlg) return;
    const closeBtn = document.getElementById("btnCloseManualLightbox");
    if (closeBtn) closeBtn.addEventListener("click", () => dlg.close());

    if (!("closedBy" in HTMLDialogElement.prototype)) {
      const outside = (e, dialog) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      dlg.addEventListener("pointerdown", (e) => {
        pressedOutside = outside(e, dlg);
      });
      dlg.addEventListener("pointerup", (e) => {
        if (pressedOutside && outside(e, dlg)) dlg.close();
      });
    }
  }

  function init() {
    if (state.initialized) return;
    state.initialized = true;
    buildFlatChapters();
    bindLightboxFallback();

    // Conmutador Manual / Feedback
    const btnGuide = document.getElementById("btnManualModeGuide");
    const btnFb = document.getElementById("btnManualModeFeedback");
    if (btnGuide) btnGuide.addEventListener("click", () => setMode("manual"));
    if (btnFb) {
      btnFb.addEventListener("click", () => {
        const last = bridge().getLastScreen ? bridge().getLastScreen() : "general";
        setMode("feedback", { moduleKey: last });
      });
    }

    // Buscador instantáneo del índice
    const searchInput = document.getElementById("manualSearchInput");
    const clearBtn = document.getElementById("btnClearManualSearch");
    if (searchInput) {
      searchInput.addEventListener("input", () => {
        state.searchQuery = searchInput.value;
        if (clearBtn) clearBtn.hidden = !state.searchQuery.length;
        renderToc();
      });
    }
    if (clearBtn && searchInput) {
      clearBtn.addEventListener("click", () => {
        state.searchQuery = "";
        searchInput.value = "";
        clearBtn.hidden = true;
        renderToc();
        searchInput.focus();
      });
    }

    // Expandir / Contraer todas las categorías
    const toggleAllBtn = document.getElementById("btnManualToggleAll");
    const tocList = document.getElementById("manualTocList");
    if (toggleAllBtn && tocList) {
      toggleAllBtn.addEventListener("click", () => {
        const expand = toggleAllBtn.getAttribute("aria-expanded") !== "true";
        tocList.querySelectorAll(":scope > details.manual-cat-group").forEach((d) => {
          d.open = expand;
        });
        syncExpandAllButton();
      });
      tocList.addEventListener(
        "toggle",
        (e) => {
          if (e.target.matches && e.target.matches("details.manual-cat-group")) {
            syncExpandAllButton();
          }
        },
        { capture: true }
      );
    }

    // Formulario de Feedback
    const fbForm = document.getElementById("feedbackForm");
    setupAccessibleFormValidation(fbForm);

    const syncSeverityVisibility = () => {
      const checked = document.querySelector('input[name="fbType"]:checked');
      const wrap = document.getElementById("fbSeverityWrap");
      if (wrap) wrap.hidden = !checked || checked.value !== "bug";
    };
    document.querySelectorAll('input[name="fbType"]').forEach((r) => {
      r.addEventListener("change", syncSeverityVisibility);
    });
    syncSeverityVisibility();

    // Captura por archivo o pegar desde portapapeles (Cmd+V / Ctrl+V)
    const shotInput = document.getElementById("fbScreenshotInput");
    const pickShotBtn = document.getElementById("btnFbPickShot");
    const removeShotBtn = document.getElementById("btnFbRemoveShot");
    if (pickShotBtn && shotInput) {
      pickShotBtn.addEventListener("click", () => shotInput.click());
      shotInput.addEventListener("change", async () => {
        const f = shotInput.files && shotInput.files[0];
        if (!f) return;
        try {
          state.pendingScreenshot = await compressImageFile(f);
          renderScreenshotPreview();
        } catch (err) {
          bridge().showToast(err.message || "No se pudo adjuntar la imagen", true);
        }
        shotInput.value = "";
      });
    }
    if (removeShotBtn) {
      removeShotBtn.addEventListener("click", () => {
        state.pendingScreenshot = null;
        renderScreenshotPreview();
      });
    }

    document.addEventListener("paste", async (e) => {
      const fbPane = document.getElementById("manualFeedbackPane");
      const ayudaView = document.querySelector('[data-view="ayuda"]');
      if (!ayudaView || ayudaView.hidden || !fbPane || fbPane.hidden) return;
      const items = (e.clipboardData && e.clipboardData.items) || [];
      for (const item of items) {
        if (item.type && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            try {
              state.pendingScreenshot = await compressImageFile(file);
              renderScreenshotPreview();
              bridge().showToast("Captura pegada desde el portapapeles");
            } catch (err) {
              bridge().showToast(err.message || "No se pudo procesar la captura pegada", true);
            }
            break;
          }
        }
      }
    });

    // Submit de Feedback
    if (fbForm) {
      fbForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!fbForm.checkValidity()) {
          const firstInvalid = fbForm.querySelector(":invalid");
          if (firstInvalid) firstInvalid.focus();
          return;
        }
        const submitBtn = document.getElementById("btnFbSubmit");
        const resultEl = document.getElementById("fbSubmitResult");
        if (submitBtn) submitBtn.disabled = true;

        const payload = {
          report_type: (document.querySelector('input[name="fbType"]:checked') || {}).value || "bug",
          module: (document.getElementById("fbModuleSelect") || {}).value || "general",
          severity: (document.getElementById("fbSeveritySelect") || {}).value || "minor",
          title: (document.getElementById("fbTitleInput") || {}).value.trim(),
          description: (document.getElementById("fbDescInput") || {}).value.trim(),
          sender_name: (document.getElementById("fbSenderName") || {}).value.trim(),
          sender_email: (document.getElementById("fbSenderEmail") || {}).value.trim(),
          website_hp: (document.getElementById("fbWebsiteHp") || {}).value || "",
          include_diagnostics: Boolean((document.getElementById("fbIncludeDiag") || {}).checked),
          client_diagnostics: bridge().getClientDiagnostics ? bridge().getClientDiagnostics() : {},
          screenshot_name: state.pendingScreenshot ? state.pendingScreenshot.name : "",
          screenshot_data_url: state.pendingScreenshot ? state.pendingScreenshot.dataUrl : "",
        };

        try {
          const res = await bridge().api("/api/feedback", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          if (resultEl) {
            resultEl.hidden = false;
            resultEl.className = "fb-status-banner " + (res.delivered ? "fb-status-banner--ok" : "fb-status-banner--warn");
            resultEl.textContent = res.message || "Reporte registrado.";
          }
          bridge().showToast(res.message || "Reporte guardado", !res.delivered);
          fbForm.reset();
          syncSeverityVisibility();
          state.pendingScreenshot = null;
          renderScreenshotPreview();
          await refreshFeedbackData();
        } catch (err) {
          if (resultEl) {
            resultEl.hidden = false;
            resultEl.className = "fb-status-banner fb-status-banner--err";
            resultEl.textContent = err.message || "No se pudo registrar el reporte.";
          }
          bridge().showToast(err.message || "Error al enviar feedback", true);
        } finally {
          if (submitBtn) submitBtn.disabled = false;
        }
      });
    }

    // Botones de respaldo: Copiar y mailto:
    const btnCopy = document.getElementById("btnFbCopyReport");
    if (btnCopy) {
      btnCopy.addEventListener("click", async () => {
        const txt = buildPlainReportText();
        try {
          await navigator.clipboard.writeText(`${txt.subject}\n\n${txt.body}`);
          bridge().showToast("Reporte copiado al portapapeles");
        } catch (err) {
          bridge().showToast("No se pudo copiar automáticamente", true);
        }
      });
    }

    const btnGithub = document.getElementById("btnFbGithubFallback");
    if (btnGithub) {
      btnGithub.addEventListener("click", async () => {
        const txt = buildPlainReportText();
        try {
          await navigator.clipboard.writeText(`${txt.subject}\n\n${txt.body}`);
        } catch (err) {}
        const ghCard = document.getElementById("infoGithubCard");
        const repoUrl = ghCard && ghCard.dataset && ghCard.dataset.repoUrl ? ghCard.dataset.repoUrl : "";
        if (repoUrl) {
          const issueUrl = `${repoUrl.replace(/\/+$/, "")}/issues/new?title=${encodeURIComponent(txt.subject)}&body=${encodeURIComponent(txt.body.slice(0, 1800))}`;
          window.open(issueUrl, "_blank", "noopener,noreferrer");
        } else {
          bridge().showToast("Reporte copiado. El enlace público de GitHub Issues estará disponible al publicar el repositorio.");
        }
      });
    }

    // Descargar paquete ZIP con logs persistentes del servidor, caídas y consola
    const btnDownloadLogs = document.getElementById("btnFbDownloadLogs");
    if (btnDownloadLogs) {
      btnDownloadLogs.addEventListener("click", async () => {
        btnDownloadLogs.disabled = true;
        try {
          const a = document.createElement("a");
          a.href = `/api/diagnostics/logs/export?t=${Date.now()}`;
          a.download = "";
          document.body.appendChild(a);
          a.click();
          a.remove();
          bridge().showToast("Descargando paquete de logs de diagnóstico (.zip)...");
        } catch (err) {
          bridge().showToast("No se pudieron descargar los logs", true);
        } finally {
          setTimeout(() => { btnDownloadLogs.disabled = false; }, 600);
        }
      });
    }

    // Reenviar todos los pendientes
    const btnRetryAll = document.getElementById("btnFbRetryAll");
    if (btnRetryAll) {
      btnRetryAll.addEventListener("click", async () => {
        btnRetryAll.disabled = true;
        try {
          const res = await bridge().api("/api/feedback/retry", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
          });
          bridge().showToast(res.message || "Reenvío finalizado", res.sent === 0);
          await refreshFeedbackData();
        } catch (err) {
          bridge().showToast(err.message || "Error al reenviar pendientes", true);
        } finally {
          btnRetryAll.disabled = false;
        }
      });
    }

    renderToc();
    renderActiveChapter();
  }

  function onEnter(opts = {}) {
    init();
    if (opts.mode === "feedback") {
      setMode("feedback", { moduleKey: opts.moduleKey || bridge().getLastScreen() });
      return;
    }
    if (opts.chapterId) {
      openChapter(opts.chapterId);
      return;
    }
    if (opts.contextScreen) {
      const map = (window.PROYEKMEDIA_MANUAL_DATA && window.PROYEKMEDIA_MANUAL_DATA.contextScreenMap) || {};
      const targetChapter = map[opts.contextScreen];
      if (targetChapter) {
        openChapter(targetChapter);
        return;
      }
    }
    renderToc();
    if (state.mode === "manual") renderActiveChapter();
    else refreshFeedbackData();
    // Actualizar badge de pendientes en segundo plano
    bridge()
      .api("/api/feedback/config")
      .then((cfg) => {
        state.feedbackConfig = cfg;
        updatePendingBadge(cfg.pending_count || 0);
      })
      .catch(() => {});
  }

  window.ProyekMediaManual = {
    init,
    onEnter,
    openChapter,
    openFeedback: (moduleKey) => {
      init();
      setMode("feedback", { moduleKey });
    },
  };
})();
