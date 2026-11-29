(function () {
  const RITMO_POR_HORA = Number(window.CLIP_LAB_RITMO_HORA || 2);
  const INTERVALO_BASE_MS = Math.round((60 * 60 * 1000) / Math.max(1, RITMO_POR_HORA));

  function formatearTimeCode(msRestantes) {
    const segTotal = Math.max(0, Math.floor(msRestantes / 1000));
    const h = String(Math.floor(segTotal / 3600)).padStart(2, '0');
    const m = String(Math.floor((segTotal % 3600) / 60)).padStart(2, '0');
    const s = String(segTotal % 60).padStart(2, '0');
    return `${h}:${m}:${s}`;
  }

  function formatearHoraCorta(dateObj) {
    return dateObj.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function parsearHoraHoy(textoHora) {
    if (!textoHora) return null;
    const match = textoHora.trim().match(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b/);
    if (!match) return null;
    const ahora = new Date();
    const d = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate(), Number(match[1]), Number(match[2]), Number(match[3] || 0));
    if (d.getTime() < ahora.getTime() - 12 * 60 * 60 * 1000) {
      d.setDate(d.getDate() + 1);
    }
    return d;
  }

  function actualizarTimeCodesEnPantalla() {
    const ahoraMs = Date.now();
    let cursorMs = ahoraMs;

    // 1. Filas o bloques de "Cola de publicación"
    const filasCola = document.querySelectorAll('[data-cola-item], .cola-item, tr[data-job-id]');
    filasCola.forEach((el, idx) => {
      const isoAttr = el.getAttribute('data-programado-para') || el.dataset?.programadoPara;
      let targetMs = isoAttr ? new Date(isoAttr).getTime() : NaN;

      if (Number.isNaN(targetMs)) {
        cursorMs = Math.max(cursorMs + (idx === 0 ? 15_000 : INTERVALO_BASE_MS), ahoraMs + (idx + 1) * INTERVALO_BASE_MS);
        targetMs = cursorMs;
      } else {
        cursorMs = Math.max(cursorMs, targetMs);
      }

      const restanteMs = Math.max(0, targetMs - ahoraMs);
      const tc = formatearTimeCode(restanteMs);
      const horaTxt = formatearHoraCorta(new Date(targetMs));

      let badge = el.querySelector('.cl-timecode-badge');
      if (!badge) {
        badge = document.createElement('div');
        badge.className = 'cl-timecode-badge';
        badge.style.cssText = 'font-size:12px;margin-top:4px;opacity:0.9;font-variant-numeric:tabular-nums;';
        el.appendChild(badge);
      }
      badge.textContent = `Sale ~${horaTxt} · Ritmo ${RITMO_POR_HORA}/h · Falta ${tc}`;
    });

    // 2. Elementos del "Calendario automático" con hora tipo 05:49 / 05:51
    const itemsCalendario = document.querySelectorAll('[data-calendario-item], .calendario-turno, .turno-item');
    itemsCalendario.forEach((el) => {
      const isoAttr = el.getAttribute('data-programado-para') || el.dataset?.programadoPara;
      let targetDate = isoAttr ? new Date(isoAttr) : parsearHoraHoy(el.textContent);
      if (!targetDate || Number.isNaN(targetDate.getTime())) return;

      const restanteMs = Math.max(0, targetDate.getTime() - ahoraMs);
      const tc = formatearTimeCode(restanteMs);

      let tag = el.querySelector('.cl-cal-timecode');
      if (!tag) {
        tag = document.createElement('span');
        tag.className = 'cl-cal-timecode';
        tag.style.cssText = 'margin-left:8px;font-weight:600;font-variant-numeric:tabular-nums;';
        el.appendChild(tag);
      }
      tag.textContent = `(${tc})`;
    });
  }

  actualizarTimeCodesEnPantalla();
  setInterval(actualizarTimeCodesEnPantalla, 1000);
})();
