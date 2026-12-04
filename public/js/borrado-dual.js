(() => {
  if (window.__cliplabBorradoDual) return;
  window.__cliplabBorradoDual = true;

  const CLAVE_LLAVE = 'cliplab.masterKey';
  const CONTENEDORES = [
    { key: 'clips-listos', label: 'Resumen / Clips listos', sel: '#clips-listos > *' },
    { key: 'lista-proyectos', label: 'Proyectos', sel: '#lista-proyectos > *' },
    { key: 'vista-clips', label: 'Todos los clips', sel: '#vista-clips .grid > *, #vista-clips [data-clip-id], #vista-clips .tarjeta-clip, #vista-clips .clip-card' },
    { key: 'vista-lotes', label: 'Lotes y variantes', sel: '#vista-lotes .lote-card, #vista-lotes .variante-item, #vista-lotes [data-lote-id], #vista-lotes .tarjeta, #vista-lotes > div > div' },
    { key: 'lista-incidencias', label: 'Incidencias', sel: '#lista-incidencias > *' },
    { key: 'vista-marketing', label: 'Marketing', sel: '#vista-marketing .card, #vista-marketing .tarjeta, #vista-marketing [data-id], #vista-marketing > div > div' },
    { key: 'programacion-publicacion', label: 'Programación y publicación', sel: '#programador-cola > *, .pub-cola-item, .turno-item, [data-programado-para], [data-calendario-item]' }
  ];

  function leerLlave() {
    try {
      return (localStorage.getItem(CLAVE_LLAVE) || '').replace(/^"+|"+$/g, '').trim();
    } catch {
      return '';
    }
  }

  function cabeceras() {
    const h = { 'Content-Type': 'application/json', Accept: 'application/json' };
    const k = leerLlave();
    if (k) h['x-api-key'] = k;
    return h;
  }

  function extraerId(el) {
    if (!el) return '';
    const d = el.dataset || {};
    const directo = (
      d.id ||
      d.clipId ||
      d.loteId ||
      d.proyectoId ||
      d.incidenciaId ||
      d.turnoId ||
      el.getAttribute('data-id') ||
      el.getAttribute('data-clip-id') ||
      el.getAttribute('data-lote-id') ||
      el.getAttribute('data-turno-id') ||
      ''
    ).trim();
    if (directo) return directo;

    const hijoConId = el.querySelector('[data-id], [data-clip-id], [data-lote-id], [data-turno-id]');
    if (hijoConId) {
      return (
        hijoConId.dataset?.id ||
        hijoConId.dataset?.clipId ||
        hijoConId.dataset?.loteId ||
        hijoConId.dataset?.turnoId ||
        hijoConId.getAttribute('data-id') ||
        ''
      ).trim();
    }

    const txt = (el.textContent || '').trim();
    const match = txt.match(/\b(clip|lote|inc|proy|prj|mkt|turno)[_-][A-Za-z0-9_-]+\b/i);
    return match ? match[0] : txt.slice(0, 80);
  }

  function rutaPorKey(key) {
    if (key === 'clips-listos' || key === 'vista-clips') return '/api/panel/clips';
    if (key === 'lista-proyectos') return '/api/panel/proyectos';
    if (key === 'vista-lotes') return '/api/panel/lotes';
    if (key === 'lista-incidencias') return '/api/panel/incidencias';
    if (key === 'vista-marketing') return '/api/panel/marketing';
    return null;
  }

  async function borrarUnoRemoto(key, id, el) {
    if (key === 'programacion-publicacion') {
      if (id) {
        await fetch(`/api/programador/${encodeURIComponent(id)}/cancelar`, {
          method: 'POST',
          headers: cabeceras(),
          body: JSON.stringify({})
        }).catch(() => {});
      }
      if (el && el.parentNode) el.remove();
      return true;
    }

    const base = rutaPorKey(key);
    if (base && id) {
      const res = await fetch(`${base}/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: cabeceras()
      });
      if (res.ok || res.status === 404) {
        if (el && el.parentNode) el.remove();
        return true;
      }
    }

    if (el && el.parentNode) el.remove();
    return true;
  }

  async function borrarLoteRemoto(key, items) {
    const ids = items.map((x) => x.id).filter(Boolean);
    const base = rutaPorKey(key);

    if (key === 'programacion-publicacion') {
      for (const it of items) {
        if (it.id) {
          await fetch(`/api/programador/${encodeURIComponent(it.id)}/cancelar`, {
            method: 'POST',
            headers: cabeceras(),
            body: JSON.stringify({})
          }).catch(() => {});
        }
        if (it.el && it.el.parentNode) it.el.remove();
      }
      return true;
    }

    if (base) {
      const res = await fetch(`${base}/borrar-lote`, {
        method: 'POST',
        headers: cabeceras(),
        body: JSON.stringify({ ids })
      });
      if (res.ok) {
        for (const it of items) {
          if (it.el && it.el.parentNode) it.el.remove();
        }
        return true;
      }
    }

    for (const it of items) {
      await borrarUnoRemoto(key, it.id, it.el);
    }
    return true;
  }

  function refrescarPanel() {
    const btnRefrescar = document.querySelector('#btn-refrescar, [data-accion="refrescar"]');
    if (btnRefrescar && typeof btnRefrescar.click === 'function') {
      btnRefrescar.click();
    }
  }

  function asegurarBarra(host, key, label, itemsGetter) {
    if (!host || host.querySelector(`.cl-dual-bar[data-dual-key="${key}"]`)) return;
    const bar = document.createElement('div');
    bar.className = 'cl-dual-bar';
    bar.dataset.dualKey = key;
    bar.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:8px 0;padding:8px 10px;border-radius:8px;background:rgba(127,127,127,.14);font-size:12px;grid-column:1 / -1;width:100%;';

    const chkAll = document.createElement('input');
    chkAll.type = 'checkbox';
    chkAll.title = `Seleccionar todos en ${label}`;

    const lblAll = document.createElement('label');
    lblAll.style.cssText = 'display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-weight:600;';
    lblAll.appendChild(chkAll);
    lblAll.appendChild(document.createTextNode(`${label} — Seleccionar todos`));

    const btnBatch = document.createElement('button');
    btnBatch.type = 'button';
    btnBatch.textContent = 'Borrar seleccionados (0)';
    btnBatch.disabled = true;
    btnBatch.style.cssText = 'padding:5px 10px;border-radius:6px;border:0;background:#c62828;color:#fff;font-weight:700;cursor:pointer;opacity:.55;';

    const syncBtn = () => {
      const checks = itemsGetter().map((it) => it.chk).filter(Boolean);
      const marcados = checks.filter((c) => c.checked);
      btnBatch.textContent = `Borrar seleccionados (${marcados.length})`;
      btnBatch.disabled = marcados.length === 0;
      btnBatch.style.opacity = marcados.length === 0 ? '.55' : '1';
      chkAll.checked = checks.length > 0 && marcados.length === checks.length;
    };

    chkAll.addEventListener('change', () => {
      itemsGetter().forEach((it) => {
        if (it.chk) it.chk.checked = chkAll.checked;
      });
      syncBtn();
    });

    btnBatch.addEventListener('click', async () => {
      const seleccionados = itemsGetter().filter((it) => it.chk && it.chk.checked);
      if (!seleccionados.length) return;
      const ok = window.confirm(`¿Borrar ${seleccionados.length} elemento(s) seleccionado(s) de "${label}"?`);
      if (!ok) return;

      btnBatch.disabled = true;
      await borrarLoteRemoto(key, seleccionados);
      refrescarPanel();
      window.setTimeout(() => {
        decorarTodo();
        syncBtn();
      }, 150);
    });

    bar._syncBtn = syncBtn;
    bar.appendChild(lblAll);
    bar.appendChild(btnBatch);
    host.prepend(bar);
  }

  function decorarItem(el, key, label, onSync) {
    if (!el || el.classList?.contains('cl-dual-bar')) return;
    if (getComputedStyle(el).position === 'static') {
      el.style.position = 'relative';
    }

    let box = el.querySelector(':scope > .cl-dual-controles');
    if (!box) {
      box = document.createElement('div');
      box.className = 'cl-dual-controles';
      box.style.cssText = 'display:inline-flex;align-items:center;gap:6px;margin:4px;z-index:2;';

      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.className = 'cl-dual-chk';
      chk.title = 'Seleccionar este elemento';
      chk.addEventListener('change', (ev) => {
        ev.stopPropagation();
        if (typeof onSync === 'function') onSync();
      });

      const btnOne = document.createElement('button');
      btnOne.type = 'button';
      btnOne.className = 'cl-dual-borrar-uno';
      btnOne.textContent = 'Borrar';
      btnOne.title = `Borrar este elemento de ${label}`;
      btnOne.style.cssText = 'padding:3px 8px;border-radius:6px;border:0;background:#b71c1c;color:#fff;font-size:11px;font-weight:700;cursor:pointer;';
      btnOne.addEventListener('click', async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const id = extraerId(el);
        const ok = window.confirm(`¿Borrar este elemento de "${label}"?`);
        if (!ok) return;
        btnOne.disabled = true;
        await borrarUnoRemoto(key, id, el);
        refrescarPanel();
        window.setTimeout(() => {
          decorarTodo();
          if (typeof onSync === 'function') onSync();
        }, 150);
      });

      box.appendChild(chk);
      box.appendChild(btnOne);
      el.prepend(box);
    }
  }

  function decorarTodo() {
    for (const cfg of CONTENEDORES) {
      const matches = Array.from(document.querySelectorAll(cfg.sel)).filter(
        (el) => !el.classList?.contains('cl-dual-bar')
      );
      if (!matches.length) continue;

      const host = matches[0].parentElement;
      const itemsGetter = () =>
        Array.from(document.querySelectorAll(cfg.sel))
          .filter((el) => !el.classList?.contains('cl-dual-bar'))
          .map((el) => ({
            el,
            id: extraerId(el),
            chk: el.querySelector(':scope > .cl-dual-controles .cl-dual-chk')
          }));

      asegurarBarra(host, cfg.key, cfg.label, itemsGetter);
      const bar = host?.querySelector(`.cl-dual-bar[data-dual-key="${cfg.key}"]`);
      const syncFn = bar?._syncBtn || (() => {});

      for (const el of matches) {
        decorarItem(el, cfg.key, cfg.label, syncFn);
      }
      syncFn();
    }
  }

  const obs = new MutationObserver(() => {
    window.clearTimeout(obs._t);
    obs._t = window.setTimeout(decorarTodo, 90);
  });

  document.addEventListener('DOMContentLoaded', () => {
    decorarTodo();
    obs.observe(document.body, { childList: true, subtree: true });
  });

  if (document.readyState !== 'loading') {
    decorarTodo();
    obs.observe(document.body, { childList: true, subtree: true });
  }
})();
