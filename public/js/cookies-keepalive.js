(function () {
  const INTERVALO_KEEPALIVE_MS = Number(window.CLIP_LAB_COOKIE_KEEPALIVE_MS || 5 * 60 * 1000);
  let timerId = null;
  let sesionActivaEnPanel = false;

  async function pingSesionCookies() {
    if (!sesionActivaEnPanel || document.hidden) return;
    try {
      const resp = await fetch('/api/panel/sesion/keepalive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ activoEnPanel: true, ts: Date.now() }),
      });
      if (!resp.ok) {
        console.warn('[cookies-keepalive] respuesta no ok:', resp.status);
      }
    } catch (err) {
      console.warn('[cookies-keepalive] fallo temporal de red:', err?.message || err);
    }
  }

  function iniciarKeepAlive() {
    sesionActivaEnPanel = true;
    if (timerId) clearInterval(timerId);
    pingSesionCookies();
    timerId = setInterval(pingSesionCookies, INTERVALO_KEEPALIVE_MS);
  }

  function detenerKeepAlive() {
    sesionActivaEnPanel = false;
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  // Detectar clic en botón Guardar cookies dentro del panel
  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest('button, [role="button"], input[type="submit"]');
    if (!btn) return;
    const texto = (btn.textContent || btn.value || '').toLowerCase();
    const esGuardarCookie =
      btn.matches('[data-guardar-cookies], #guardarCookies, .btn-guardar-cookies') ||
      (texto.includes('guardar') && (texto.includes('cookie') || btn.closest('[data-panel-cookies], #panelCookies')));

    if (esGuardarCookie) {
      iniciarKeepAlive();
    }

    const esSalir =
      btn.matches('[data-logout], #btnSalir, .btn-logout') ||
      texto.includes('cerrar sesión') ||
      texto.includes('cerrar sesion') ||
      texto.includes('salir');

    if (esSalir) {
      detenerKeepAlive();
    }
  });

  // Si ya hay panel de cookies presente en la vista, iniciar mientras estés dentro
  window.addEventListener('DOMContentLoaded', () => {
    if (document.querySelector('[data-panel-cookies], #panelCookies, [data-cookies-activas="true"]')) {
      iniciarKeepAlive();
    }
  });

  // Parar al salir o cerrar la pestaña/página
  window.addEventListener('beforeunload', detenerKeepAlive);
  window.addEventListener('pagehide', detenerKeepAlive);

  window.ClipLabCookiesKeepAlive = {
    iniciar: iniciarKeepAlive,
    detener: detenerKeepAlive,
    estado: () => ({ sesionActivaEnPanel, intervaloMs: INTERVALO_KEEPALIVE_MS }),
  };
})();
