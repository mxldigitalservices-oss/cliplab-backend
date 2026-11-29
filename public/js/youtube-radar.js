const BASE_URL = '';

function getMasterKey() {
  return (
    window.__MASTER_KEY__ ||
    localStorage.getItem('cliplab.masterKey') ||
    sessionStorage.getItem('cliplab.masterKey') ||
    sessionStorage.getItem('cliplab_master_key') ||
    localStorage.getItem('cliplab_master_key') ||
    ''
  ).trim();
}

function setMasterKey(k) {
  const val = String(k || '').trim();
  if (val) {
    localStorage.setItem('cliplab.masterKey', val);
    sessionStorage.setItem('cliplab_master_key', val);
    localStorage.setItem('cliplab_master_key', val);
    window.__MASTER_KEY__ = val;
  }
}

async function apiYouTube(path, options = {}) {
  const key = getMasterKey();
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (key) headers['x-master-key'] = key;

  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers,
  });
  return res.json();
}

function renderWidget() {
  if (document.getElementById('cliplab-radar-widget')) return;

  const ancla =
    document.querySelector('#resumen, [data-vista="resumen"], main, .contenedor, body') ||
    document.body;

  const box = document.createElement('section');
  box.id = 'cliplab-radar-widget';
  box.style.cssText =
    'margin:16px 0;padding:16px;border:1px solid rgba(255,255,255,0.12);border-radius:12px;background:rgba(255,255,255,0.03);';

  box.innerHTML = `
    <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px;">
      <div>
        <strong>Radar de Triangulación (YouTube + Redes)</strong>
        <div id="radar-estado-txt" style="font-size:12px;opacity:0.8;margin-top:2px;">Consultando estado...</div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
        <input id="radar-key-input" type="password" placeholder="Master Key (x-master-key)"
          value="${getMasterKey()}"
          style="padding:6px 10px;border-radius:8px;border:1px solid rgba(255,255,255,0.2);background:rgba(0,0,0,0.25);color:inherit;min-width:180px;">
        <button id="radar-btn-freno" class="btn" type="button">Alternar Freno</button>
        <button id="radar-btn-triangular" class="btn btn-primario" type="button">Triangular Tendencias</button>
      </div>
    </div>

    <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
      <input id="radar-temas-input" type="text" value="noticias,politica,deportes"
        placeholder="Temas (ej. noticias,politica,deportes)"
        style="flex:1;min-width:180px;padding:6px 10px;border-radius:8px;border:1px solid rgba(255,255,255,0.2);background:rgba(0,0,0,0.25);color:inherit;">
      <input id="radar-senales-input" type="text" value="LIDOM,Congreso,NoticiasRD"
        placeholder="Señales/hashtags de FB e IG (ej. LIDOM,Congreso,NoticiasRD)"
        style="flex:1.4;min-width:220px;padding:6px 10px;border-radius:8px;border:1px solid rgba(255,255,255,0.2);background:rgba(0,0,0,0.25);color:inherit;">
    </div>

    <div id="radar-resultado" style="font-size:13px;line-height:1.45;"></div>
  `;

  ancla.prepend(box);

  const keyInput = box.querySelector('#radar-key-input');
  keyInput.addEventListener('change', () => {
    setMasterKey(keyInput.value);
    refrescarEstado();
  });

  async function refrescarEstado() {
    setMasterKey(keyInput.value);
    const estTxt = box.querySelector('#radar-estado-txt');
    try {
      const data = await apiYouTube('/api/youtube/estado');
      if (data?.success && data?.data?.alimentador) {
        const al = data.data.alimentador;
        estTxt.textContent = `Alimentador: ${al.habilitado ? 'ACTIVO' : 'FRENADO'} | Cola: ${data.data.colaActual}/${data.data.maxQueue}`;
      } else {
        estTxt.textContent = data?.error || 'Revisa la Master Key para ver el estado.';
      }
    } catch (e) {
      estTxt.textContent = 'No se pudo consultar /api/youtube/estado.';
    }
  }

  box.querySelector('#radar-btn-freno').addEventListener('click', async () => {
    setMasterKey(keyInput.value);
    const est = await apiYouTube('/api/youtube/estado');
    const actual = Boolean(est?.data?.alimentador?.habilitado);
    await apiYouTube('/api/youtube/freno', {
      method: 'POST',
      body: JSON.stringify({ activo: !actual }),
    });
    refrescarEstado();
  });

  box.querySelector('#radar-btn-triangular').addEventListener('click', async () => {
    setMasterKey(keyInput.value);
    const out = box.querySelector('#radar-resultado');
    out.textContent = 'Triangulando tendencias de YouTube y señales de redes...';

    const temas = encodeURIComponent(box.querySelector('#radar-temas-input').value.trim());
    const senales = encodeURIComponent(box.querySelector('#radar-senales-input').value.trim());

    const res = await apiYouTube(`/api/youtube/triangular?temas=${temas}&senales=${senales}`);
    if (!res?.success || !res?.data) {
      out.textContent = `Error al triangular: ${res?.error || 'respuesta inválida'}`;
      return;
    }

    const { palabrasCalientes = [], ganador = null, totalCandidatos = 0 } = res.data;
    if (!ganador) {
      out.textContent = `Evaluados ${totalCandidatos} videos. Palabras calientes: ${palabrasCalientes.join(', ')}. Sin ganador disponible.`;
      return;
    }

    out.innerHTML = `
      <div style="padding:12px;border-radius:10px;background:rgba(0,0,0,0.22);border:1px solid rgba(255,255,255,0.1);">
        <div><strong>Palabras calientes:</strong> ${palabrasCalientes.join(', ') || 'ninguna'} (${totalCandidatos} evaluados)</div>
        <div style="margin-top:6px;"><strong>Ganador (Score ${ganador.score}):</strong> ${ganador.titulo || ganador.url}</div>
        <div style="margin-top:4px;opacity:0.85;"><strong>Hashtags sugeridos:</strong> ${(ganador.hashtagsSugeridos || []).join(' ')}</div>
        <div style="margin-top:10px;">
          <button id="radar-btn-encolar-ganador" class="btn btn-primario" type="button">Encolar Ganador (Anti-duplicado)</button>
          <span id="radar-encolar-msg" style="margin-left:10px;opacity:0.9;"></span>
        </div>
      </div>
    `;

    box.querySelector('#radar-btn-encolar-ganador').addEventListener('click', async () => {
      const msg = box.querySelector('#radar-encolar-msg');
      msg.textContent = 'Enviando a la cola...';
      const alim = await apiYouTube('/api/youtube/alimentar', {
        method: 'POST',
        body: JSON.stringify({
          triangular: true,
          limite: 1,
          temas: box.querySelector('#radar-temas-input').value.split(',').map((s) => s.trim()).filter(Boolean),
          senales: box.querySelector('#radar-senales-input').value.split(',').map((s) => s.trim()).filter(Boolean),
        }),
      });

      if (alim?.success && alim?.data?.encolados?.length) {
        msg.textContent = `Encolado: ${alim.data.encolados[0].titulo}`;
      } else if (alim?.data?.omitidos?.length) {
        msg.textContent = `Omitido (${alim.data.omitidos[0].motivo})`;
      } else {
        msg.textContent = alim?.data?.mensaje || alim?.error || 'No se pudo encolar.';
      }
      refrescarEstado();
    });
  });

  refrescarEstado();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', renderWidget);
} else {
  renderWidget();
}
