const CATEGORIAS = [
  { id: 'noticias', label: 'Noticias' },
  { id: 'deportes', label: 'Deportes' },
  { id: 'alofoke', label: 'La Casa de Alofoke' },
  { id: 'vertical_9_16', label: 'Clips 9:16' }
];

let categoriaActiva = 'noticias';
let ultimoEstado = null;

async function apiM20(ruta, opciones = {}) {
  const resp = await fetch(`/api/marketing20${ruta}`, {
    headers: { 'Content-Type': 'application/json' },
    ...opciones
  });
  const data = await resp.json();
  if (!resp.ok || data.ok === false) {
    throw new Error(data.error || 'Error en Marketing 20');
  }
  return data;
}

function crearContenedor() {
  let host = document.getElementById('m20-panel-host');
  if (host) return host;
  host = document.createElement('section');
  host.id = 'm20-panel-host';
  host.style.cssText = 'margin:16px auto;max-width:1180px;padding:16px;border:1px solid #2e3440;border-radius:10px;background:#11151c;color:#e6edf3;font-family:system-ui,sans-serif;';
  const anchor = document.querySelector('main') || document.body;
  anchor.appendChild(host);
  return host;
}

function renderPanel(data) {
  ultimoEstado = data;
  const host = crearContenedor();
  const variantes = data.variantes || [];
  const activa = variantes.find((v) => v.estado === 'activa') || variantes[0] || {};
  const reprosActual = activa?.metricas?.reproducciones ?? 0;
  const umbralActual = activa?.metricas?.umbralReproducciones ?? 100;

  host.innerHTML = `
    <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;">
      <div>
        <h3 style="margin:0;font-size:16px;">Marketing 20 Variantes — Ventana de 7 Días</h3>
        <small style="color:#9aa5b1;">Si funciona en 7 días: NO se rota · Si no funciona en 7 días: SE CAMBIA</small>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${CATEGORIAS.map((c) => `
          <button type="button" data-cat="${c.id}" style="padding:6px 12px;border-radius:6px;border:1px solid #3b4454;cursor:pointer;background:${categoriaActiva === c.id ? '#2563eb' : '#1b2230'};color:#fff;">
            ${c.label}
          </button>
        `).join('')}
      </div>
    </div>

    <div style="padding:12px;border-radius:8px;background:#171d29;margin-bottom:12px;display:flex;flex-wrap:wrap;justify-content:space-between;gap:12px;align-items:center;">
      <div>
        <div><strong>Activa:</strong> <span id="m20-activa-id">${activa.id || '-'}</span> (${activa.estado || '-'})</div>
        <div style="font-size:13px;color:#cbd5e1;margin-top:4px;">${activa.gancho || ''}</div>
        <div id="m20-eval-msg" style="font-size:12px;color:#93c5fd;margin-top:6px;">
          ${activa.ultimaEvaluacion?.motivo || 'Listo para evaluar ventana de 7 días'}
        </div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <label style="font-size:12px;">Repros:
          <input id="m20-repros" type="number" value="${reprosActual}" style="width:76px;padding:4px 6px;border-radius:4px;border:1px solid #3b4454;background:#0d1117;color:#fff;" />
        </label>
        <label style="font-size:12px;">Umbral:
          <input id="m20-umbral" type="number" value="${umbralActual}" style="width:76px;padding:4px 6px;border-radius:4px;border:1px solid #3b4454;background:#0d1117;color:#fff;" />
        </label>
        <button id="m20-btn-guardar-metricas" type="button" style="padding:6px 10px;border-radius:6px;border:0;background:#0f766e;color:#fff;cursor:pointer;">Guardar métricas</button>
        <button id="m20-btn-eval-real" type="button" style="padding:6px 10px;border-radius:6px;border:0;background:#1d4ed8;color:#fff;cursor:pointer;">Evaluar 7 días</button>
        <button id="m20-btn-sim-7d" type="button" style="padding:6px 10px;border-radius:6px;border:0;background:#7c3aed;color:#fff;cursor:pointer;">Simular cierre Día 7</button>
      </div>
    </div>

    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:8px;max-height:300px;overflow:auto;">
      ${variantes.map((v) => `
        <div style="padding:8px 10px;border-radius:6px;border:1px solid ${v.estado === 'activa' ? '#3b82f6' : '#262f3d'};background:${v.estado === 'activa' ? '#172554' : '#0f131a'};font-size:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <strong>${v.id}</strong>
            <span>${v.estado}</span>
          </div>
          <div style="color:#cbd5e1;margin:4px 0;">Repros: ${v.metricas?.reproducciones ?? 0}/${v.metricas?.umbralReproducciones ?? 100}</div>
          <button type="button" data-activar="${v.id}" style="padding:3px 8px;border-radius:4px;border:1px solid #475569;background:#1e293b;color:#fff;cursor:pointer;font-size:11px;">
            Activar esta
          </button>
        </div>
      `).join('')}
    </div>
  `;

  host.querySelectorAll('button[data-cat]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      categoriaActiva = btn.getAttribute('data-cat');
      await refrescar();
    });
  });

  host.querySelectorAll('button[data-activar]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const varianteId = btn.getAttribute('data-activar');
      await apiM20('/activar', {
        method: 'POST',
        body: JSON.stringify({ categoria: categoriaActiva, varianteId })
      });
      await refrescar();
    });
  });

  host.querySelector('#m20-btn-guardar-metricas')?.addEventListener('click', async () => {
    const reproducciones = Number(host.querySelector('#m20-repros')?.value || 0);
    const umbralReproducciones = Number(host.querySelector('#m20-umbral')?.value || 100);
    await apiM20('/metricas', {
      method: 'POST',
      body: JSON.stringify({
        categoria: categoriaActiva,
        varianteId: activa.id,
        reproducciones,
        umbralReproducciones
      })
    });
    await refrescar();
  });

  host.querySelector('#m20-btn-eval-real')?.addEventListener('click', async () => {
    const res = await apiM20('/evaluar-7dias', {
      method: 'POST',
      body: JSON.stringify({ categoria: categoriaActiva, forzarVentana: false })
    });
    await refrescar();
    const msgEl = document.getElementById('m20-eval-msg');
    if (msgEl && res?.evaluacion?.motivo) msgEl.textContent = res.evaluacion.motivo;
  });

  host.querySelector('#m20-btn-sim-7d')?.addEventListener('click', async () => {
    const res = await apiM20('/evaluar-7dias', {
      method: 'POST',
      body: JSON.stringify({ categoria: categoriaActiva, forzarVentana: true })
    });
    await refrescar();
    const msgEl = document.getElementById('m20-eval-msg');
    if (msgEl && res?.evaluacion?.motivo) msgEl.textContent = res.evaluacion.motivo;
  });
}

async function refrescar() {
  try {
    const data = await apiM20(`/estado?categoria=${encodeURIComponent(categoriaActiva)}`);
    renderPanel(data);
  } catch {
    crearContenedor().innerHTML = '<div style="font-size:13px;color:#fca5a5;">Marketing 20: no se pudo cargar /api/marketing20/estado</div>';
  }
}

document.addEventListener('DOMContentLoaded', () => {
  refrescar();
});
