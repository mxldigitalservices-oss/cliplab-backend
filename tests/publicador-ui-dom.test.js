import test from 'node:test';
import assert from 'node:assert/strict';

// Prueba de humo del panel "Programar y Publicar" en un DOM simulado. Se omite si jsdom no esta instalado (no es dependencia del proyecto).
let JSDOM = null;
try { ({ JSDOM } = await import('jsdom')); } catch { /* sin jsdom: se omite */ }
const opts = { skip: JSDOM ? false : 'jsdom no instalado' };

const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));
const ahoraISO = (min) => new Date(Date.now() + min * 60000).toISOString();

async function montar({ conexiones, cola, infoClip, respuestasPost = {}, constancia = null, diagnosticar = null }) {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="raiz"></div></body></html>', { url: 'http://localhost/' });
  const previos = { document: globalThis.document, window: globalThis.window, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, 'localStorage', { value: dom.window.localStorage, configurable: true });
  const llamadas = [];
  globalThis.fetch = async (url, init = {}) => {
    llamadas.push({ url, metodo: init.method || 'GET', cuerpo: init.body ? JSON.parse(init.body) : null });
    const json = (o, status = 200) => ({ ok: status < 400, status, json: async () => o });
    if (url.startsWith('/api/connections/status')) return json({ success: true, data: conexiones, error: null });
    if (url === '/api/programador/cola') return json({ ok: true, ...cola });
    if (url.startsWith('/api/programador/constancia')) return json({ success: true, data: constancia || { calendario: null, bitacora: null }, error: null });
    if (url === '/api/programador/diagnosticar') return json({ success: true, data: diagnosticar || { diagnosticados: 0 }, error: null });
    const m = /^\/api\/clips\/([^/]+)\/(programar|publicar-ahora)$/.exec(url);
    if (m) return json({ success: true, data: respuestasPost[m[2]] || { ok: true, resultados: [] }, error: null });
    return json({ ok: true });
  };
  const { montarPublicador } = await import('../public/js/publicador-ui.js');
  let clipSel = '';
  const panel = montarPublicador(document.getElementById('raiz'), { obtenerClipId: () => clipSel, infoClip, intervaloMs: 60000 });
  await dormir(30);
  return {
    dom, llamadas, panel, texto: () => document.body.textContent,
    elegirClip: (id) => { clipSel = id; panel.refrescarBotones(); },
    restaurar: () => { panel.destruir(); Object.assign(globalThis, previos.document ? { document: previos.document } : {}); },
  };
}

const CONEXIONES = { connected: true, configurado: true, username: 'farol_al_dia', instagram: { connected: true, username: 'farol_al_dia', token: { diasRestantes: 40 } }, facebook: { metodo: 'pagina_api', pagina_conectada: true, pagina: 'FAROL ALI DIA', respaldo_activo: true } };
const COLA = {
  activo: true, ejecutando: false, enCola: 2, tope: { porHora: 2, usadosUltimaHora: 0 }, proximaEjecucion: ahoraISO(25),
  cookiesRedes: { tiktok: { estado: 'sin_sesion' }, instagram: { estado: 'sin_sesion' }, facebook: { estado: 'expirada' } },
  mongo: { conectado: false, configurado: false },
  cola: [
    { id: 'j1', clipId: 'c1', platforms: ['instagram'], status: 'queued', scheduledAt: ahoraISO(180) },
    { id: 'j2', clipId: 'c2', platforms: ['facebook'], status: 'failed', scheduledAt: ahoraISO(-60), attempts: 4, lastError: { mensaje: 'token rechazado' } },
  ],
};
const INFO = { c1: { titulo: 'Historia del faro', duracion: 42, bytes: 3 * 1048576, enRedes: { instagram: false, facebook: false } }, c3: { titulo: 'Otro clip', duracion: 60, bytes: 1048576, enRedes: { instagram: true } } };

test('tarjetas: Instagram y Facebook en verde por API oficial aunque no haya cookies; cookies colapsadas como respaldo', opts, async () => {
  const t = await montar({ conexiones: CONEXIONES, cola: COLA, infoClip: (id) => INFO[id] || null });
  try {
    const tarjetas = [...document.querySelectorAll('.pub-redcard')];
    assert.equal(tarjetas.length, 3);
    const por = Object.fromEntries(tarjetas.map((c) => [c.querySelector('b').textContent, c]));
    assert.ok(por.Instagram.className.includes('n-ok') && por.Instagram.textContent.includes('API oficial') && por.Instagram.textContent.includes('@farol_al_dia'));
    assert.ok(por.Facebook.className.includes('n-ok') && por.Facebook.textContent.includes('FAROL ALI DIA'), 'Facebook verde pese a cookies expiradas');
    assert.ok(!por.TikTok.className.includes('n-mal'), 'TikTok sin cookies no se pinta rojo');
    const resp = document.querySelector('details.pub-resp');
    assert.ok(resp && !resp.hasAttribute('open'), 'cookies: respaldo colapsado');
    assert.match(resp.textContent, /Facebook: expirada/);
    assert.equal(document.querySelector('.pub-badge').textContent, 'ACTIVO');
    assert.ok(t.llamadas.some((l) => l.url === '/api/connections/status'), 'sincroniza con /api/connections/status');
  } finally { t.restaurar(); }
});

test('token de Meta rechazado: tarjeta en rojo con el motivo; no se esconde', opts, async () => {
  const mal = { ...CONEXIONES, instagram: { connected: false, error: { mensaje: 'Token invalido' } } };
  const t = await montar({ conexiones: mal, cola: COLA, infoClip: () => null });
  try {
    const ig = [...document.querySelectorAll('.pub-redcard')].find((c) => c.querySelector('b').textContent === 'Instagram');
    assert.ok(ig.className.includes('n-mal'));
    assert.match(ig.textContent, /Token con problema/);
    assert.match(ig.textContent, /Token invalido/);
  } finally { t.restaurar(); }
});

test('formulario guiado: sin clip/red no se puede confirmar; con clip + red se programa y se muestra cuando sale', opts, async () => {
  const sale = ahoraISO(95);
  const t = await montar({
    conexiones: CONEXIONES, cola: COLA, infoClip: (id) => INFO[id] || null,
    respuestasPost: { programar: { ok: true, resultados: [{ red: 'instagram', etiqueta: 'Instagram', ok: true, item: { scheduledAt: sale } }] } },
  });
  try {
    const confirmar = document.querySelector('.pub-btn.gr');
    assert.equal(confirmar.disabled, true);
    t.elegirClip('c1');
    assert.match(document.querySelector('.pub-clipinfo').textContent, /Historia del faro · 42 s · 3\.0 MB/);
    assert.equal(confirmar.disabled, true, 'falta elegir red');
    document.querySelector('.pub-red[data-red="instagram"]').click();
    assert.equal(confirmar.disabled, false);
    assert.equal(confirmar.textContent, 'Poner en cola');
    assert.match(document.querySelector('.pub-resumen').textContent, /Instagram \(API oficial\) — entra a la cola/);
    confirmar.click();
    await dormir(40);
    const post = t.llamadas.find((l) => l.url === '/api/clips/c1/programar');
    assert.deepEqual(post.cuerpo, { redes: ['instagram'] });
    assert.match(document.querySelector('.pub-msg').textContent, /Programado\.\nInstagram: entra a la cola · sale a partir de /);
  } finally { t.restaurar(); }
});

test('modo fecha: exige fecha futura y la envia en ISO; "Publicar ahora" usa publicar-ahora', opts, async () => {
  const t = await montar({ conexiones: CONEXIONES, cola: COLA, infoClip: (id) => INFO[id] || null });
  try {
    t.elegirClip('c1');
    document.querySelector('.pub-red[data-red="facebook"]').click();
    const [btnAhora, , btnFecha] = document.querySelectorAll('.pub-segbtn');
    btnFecha.click();
    const campo = document.querySelector('input[type="datetime-local"]');
    assert.equal(campo.hidden, false);
    assert.ok(campo.value, 'sugiere una fecha futura');
    campo.value = '2020-01-01T10:00';
    campo.dispatchEvent(new document.defaultView.Event('input'));
    const confirmar = document.querySelector('.pub-btn.gr');
    assert.equal(confirmar.disabled, true, 'fecha pasada: bloqueado');
    campo.value = new Date(Date.now() + 86400000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    campo.dispatchEvent(new document.defaultView.Event('input'));
    assert.equal(confirmar.disabled, false);
    assert.equal(confirmar.textContent, 'Programar');
    confirmar.click();
    await dormir(40);
    const post = t.llamadas.find((l) => l.url === '/api/clips/c1/programar');
    assert.deepEqual(post.cuerpo.redes, ['facebook']);
    assert.match(post.cuerpo.fecha, /^\d{4}-\d{2}-\d{2}T.*Z$/);
    btnAhora.click();
    assert.equal(confirmar.textContent, 'Publicar ahora');
    confirmar.click();
    await dormir(40);
    assert.ok(t.llamadas.some((l) => l.url === '/api/clips/c1/publicar-ahora'));
  } finally { t.restaurar(); }
});

test('aviso al elegir un clip que ya salio en esa red', opts, async () => {
  const t = await montar({ conexiones: CONEXIONES, cola: COLA, infoClip: (id) => INFO[id] || null });
  try {
    t.elegirClip('c3');
    document.querySelector('.pub-red[data-red="instagram"]').click();
    assert.match(document.querySelector('.pub-avisos').textContent, /Instagram: este clip ya se publicó ahí/);
    assert.match(document.querySelector('.pub-clipinfo').textContent, /ya en Instagram/);
  } finally { t.restaurar(); }
});

test('cola legible: titulo del clip, redes, cuando sale y problemas con su error', opts, async () => {
  const t = await montar({ conexiones: CONEXIONES, cola: COLA, infoClip: (id) => INFO[id] || null });
  try {
    const txt = t.texto();
    assert.match(txt, /En cola y programados \(1\)/);
    assert.match(txt, /Historia del faro/);
    assert.match(txt, /Sale .* \(en 3 h\)/);
    assert.match(txt, /Con problemas \(1\)/);
    assert.match(txt, /Falló tras 4 intento/);
    assert.match(txt, /token rechazado/);
    assert.match(txt, /Programador ACTIVO/);
    assert.match(txt, /Próximo envío posible/);
    const botones = [...document.querySelectorAll('.pub-btn.peq')].map((b) => b.textContent);
    assert.ok(botones.includes('Cancelar') && botones.includes('Reintentar'));
  } finally { t.restaurar(); }
});

// ------------------------------------------------------------ constancia: calendario + bitacora + autodiagnostico
const CALENDARIO = {
  zona: 'UTC-4', total: 3, autoprogramar: true,
  proximo: null,
  turnos: [],
  porDia: [
    { fecha: '2026-11-28', turnos: [
      { turno: 1, jobId: 'j1', clipId: 'c1', publication_code: 'pub_aaaa1111', redes: ['instagram', 'facebook'], scheduledAt: ahoraISO(120), fecha: '2026-11-28', hora: '16:05', estado: 'programado', origen: 'auto', enMinutos: 120, resumen: 'Primer clip', error: null },
      { turno: 2, jobId: 'j2', clipId: 'c3', publication_code: 'pub_bbbb2222', redes: ['instagram'], scheduledAt: ahoraISO(300), fecha: '2026-11-28', hora: '19:40', estado: 'programado', origen: 'manual', enMinutos: 300, resumen: '', error: null },
    ] },
    { fecha: '2026-11-29', turnos: [
      { turno: 3, jobId: 'j3', clipId: 'c1', publication_code: 'pub_cccc3333', redes: ['facebook'], scheduledAt: ahoraISO(1500), fecha: '2026-11-29', hora: '09:15', estado: 'reintento', origen: 'auto', enMinutos: 1500, resumen: '', error: 'facebook: 5xx' },
    ] },
  ],
};
CALENDARIO.turnos = CALENDARIO.porDia.flatMap((d) => d.turnos);
CALENDARIO.proximo = CALENDARIO.turnos[0];
const dg = (estado, nivel, cumplio, resumen, extra = {}) => ({ estado, nivel, cumplio, resumen, verificadoEn: ahoraISO(-2), intento: 1, ...extra });
const BITACORA = {
  zona: 'UTC-4', total: 4,
  resumen: { publicados: 3, fallidos: 1, confirmados: 1, conProblema: 1, sinVerificar: 1 },
  filas: [
    { id: 'h4:instagram', jobId: 'j9', clipId: 'c1', publication_code: 'pub_confirmado1', red: 'instagram', etiqueta: 'Instagram', fecha: '2026-11-28', hora: '11:00:07', estado: 'publicado', intento: 1, origen: 'cola', via: 'api',
      permalink: 'https://www.instagram.com/reel/XYZ/', diagnostico: dg('confirmado', 'ok', true, 'Confirmada: el Reel esta publicado en Instagram.', { permalink: 'https://www.instagram.com/reel/XYZ/' }) },
    { id: 'h4:facebook', jobId: 'j9', clipId: 'c1', publication_code: 'pub_confirmado1', red: 'facebook', etiqueta: 'Facebook', fecha: '2026-11-28', hora: '11:00:09', estado: 'publicado', intento: 1, origen: 'cola', via: 'respaldo',
      permalink: 'javascript:alert(1)', diagnostico: dg('confirmado_respaldo', 'aviso', true, 'Entro el respaldo en cascada: Instagram fallo y el video esta en la Pagina.') },
    { id: 'h3:instagram', jobId: 'j8', clipId: 'c3', publication_code: 'pub_malo', red: 'instagram', etiqueta: 'Instagram', fecha: '2026-11-27', hora: '20:15:30', estado: 'publicado', intento: 1, origen: 'directo', via: 'api',
      diagnostico: dg('no_encontrado', 'mal', false, 'Instagram no encuentra el medio <b>123</b>.') },
    { id: 'h2:facebook', jobId: 'j7', clipId: 'c2', publication_code: 'pub_fallo', red: 'facebook', etiqueta: 'Facebook', fecha: '2026-11-27', hora: '08:00:00', estado: 'fallido', intento: 2, origen: 'cola', via: null, error: 'token rechazado', diagnostico: null },
  ],
};

test('calendario automatico: turnos por dia con hora local, redes, codigo, estado y origen', opts, async () => {
  const t = await montar({ conexiones: CONEXIONES, cola: COLA, infoClip: (id) => INFO[id] || null, constancia: { calendario: CALENDARIO, bitacora: BITACORA } });
  try {
    const caja = document.querySelector('[data-seccion="calendario"]');
    assert.ok(caja);
    assert.match(caja.textContent, /Calendario automático/);
    assert.match(caja.textContent, /3 turnos/);
    assert.match(caja.textContent, /hora UTC-4/);
    assert.match(caja.textContent, /autoprogramación ACTIVA/);
    assert.match(caja.textContent, /sáb 28 nov · 2 turnos/);
    assert.match(caja.textContent, /dom 29 nov · 1 turno/);
    const filas = [...caja.querySelectorAll('tbody tr')];
    assert.equal(filas.length, 3);
    assert.match(filas[0].textContent, /#1/);
    assert.match(filas[0].textContent, /16:05/);
    assert.match(filas[0].textContent, /Historia del faro/);
    assert.match(filas[0].textContent, /InstagramFacebook/);
    assert.match(filas[0].textContent, /pub_aaaa1111/);
    assert.match(filas[0].textContent, /Programado/);
    assert.match(filas[0].textContent, /Automático/);
    assert.match(filas[1].textContent, /Fecha elegida/);
    assert.match(filas[2].textContent, /Reintento/);
    assert.match(filas[2].textContent, /facebook: 5xx/);
    assert.ok(filas[0].querySelector('.pub-cod').title === 'pub_aaaa1111');
  } finally { t.restaurar(); }
});

test('calendario vacio: explica como se asignan los turnos', opts, async () => {
  const t = await montar({ conexiones: CONEXIONES, cola: COLA, infoClip: () => null, constancia: { calendario: { zona: 'UTC-4', total: 0, turnos: [], porDia: [], proximo: null, autoprogramar: false }, bitacora: { total: 0, filas: [], resumen: {} } } });
  try {
    const caja = document.querySelector('[data-seccion="calendario"]');
    assert.match(caja.textContent, /Sin turnos asignados/);
    assert.match(caja.textContent, /No hay turnos asignados/);
    const bit = document.querySelector('[data-seccion="bitacora"]');
    assert.match(bit.textContent, /Todavía no hay envíos/);
    assert.match(bit.textContent, /Aún no hay envíos registrados/);
  } finally { t.restaurar(); }
});

test('bitacora: fecha, hora exacta, red, codigo, estado del envio y diagnostico con su fecha/hora de verificacion', opts, async () => {
  const t = await montar({ conexiones: CONEXIONES, cola: COLA, infoClip: (id) => INFO[id] || null, constancia: { calendario: CALENDARIO, bitacora: BITACORA } });
  try {
    const caja = document.querySelector('[data-seccion="bitacora"]');
    assert.match(caja.textContent, /4 envíos · 1 confirmado · 2 con problema · 1 sin verificar/);
    const filas = [...caja.querySelectorAll('tbody tr')];
    assert.equal(filas.length, 4);
    const [ig, fb, malo, fallo] = filas;
    assert.match(ig.textContent, /28 nov · 11:00:07/);
    assert.match(ig.textContent, /Instagram/);
    assert.match(ig.textContent, /pub_confirmado1/);
    assert.match(ig.textContent, /Publicado/);
    assert.match(ig.textContent, /vía api/);
    assert.match(ig.textContent, /Confirmado en la red/);
    assert.match(ig.textContent, /Confirmada: el Reel esta publicado en Instagram/);
    assert.match(ig.textContent, /Verificado .*hace 2 min/);
    assert.ok(ig.querySelector('.pub-chip.ok'), 'diagnostico verde');
    const enlace = ig.querySelector('a[href^="https://www.instagram.com/"]');
    assert.ok(enlace && enlace.target === '_blank' && /noopener/.test(enlace.rel));
    assert.match(fb.textContent, /Entró el respaldo/);
    assert.match(fb.textContent, /respaldo en cascada/);
    assert.ok(fb.querySelector('td:last-child .pub-chip.aviso'));
    assert.equal(fb.querySelector('a'), null, 'un permalink no https no se pinta como enlace');
    assert.match(malo.textContent, /No aparece en la red/);
    assert.ok(malo.querySelector('td:last-child .pub-chip.mal'));
    assert.match(malo.textContent, /Publicar ahora/);
    assert.equal(malo.querySelector('b'), null, 'el texto del diagnostico se escapa: no se inyecta HTML');
    assert.match(malo.textContent, /<b>123<\/b>/);
    assert.match(fallo.textContent, /Falló/);
    assert.match(fallo.textContent, /Intento 2/);
    assert.match(fallo.textContent, /token rechazado/);
  } finally { t.restaurar(); }
});

test('bitacora: un envio publicado sin diagnostico dice "Aún sin verificar"; el filtro por red oculta la otra', opts, async () => {
  const sin = { ...BITACORA, filas: BITACORA.filas.map((f) => ({ ...f, diagnostico: null })) };
  const t = await montar({ conexiones: CONEXIONES, cola: COLA, infoClip: () => null, constancia: { calendario: CALENDARIO, bitacora: sin } });
  try {
    const caja = document.querySelector('[data-seccion="bitacora"]');
    assert.match(caja.textContent, /Aún sin verificar/);
    assert.equal(caja.querySelectorAll('tbody tr').length, 4);
    caja.querySelector('[data-filtro="facebook"]').click();
    const filas = [...caja.querySelectorAll('tbody tr')];
    assert.equal(filas.length, 2);
    assert.ok(filas.every((f) => /Facebook/.test(f.children[1].textContent)));
    assert.equal(caja.querySelector('[data-filtro="facebook"]').getAttribute('aria-pressed'), 'true');
    assert.equal(caja.querySelector('[data-filtro="todas"]').getAttribute('aria-pressed'), 'false');
    caja.querySelector('[data-filtro="todas"]').click();
    assert.equal(caja.querySelectorAll('tbody tr').length, 4);
  } finally { t.restaurar(); }
});

test('"Verificar ahora": llama a /diagnosticar, repinta la bitacora con el veredicto y avisa cuantas verifico', opts, async () => {
  const antes = { ...BITACORA, filas: BITACORA.filas.map((f) => ({ ...f, diagnostico: null })) };
  const t = await montar({ conexiones: CONEXIONES, cola: COLA, infoClip: () => null, constancia: { calendario: CALENDARIO, bitacora: antes }, diagnosticar: { diagnosticados: 3, calendario: CALENDARIO, bitacora: BITACORA } });
  try {
    const caja = document.querySelector('[data-seccion="bitacora"]');
    assert.doesNotMatch(caja.textContent, /Confirmado en la red/);
    const btn = [...caja.querySelectorAll('button')].find((b) => b.textContent === 'Verificar ahora');
    assert.ok(btn);
    btn.click();
    await dormir(60);
    assert.ok(t.llamadas.some((l) => l.url === '/api/programador/diagnosticar' && l.metodo === 'POST'));
    assert.match(caja.textContent, /Confirmado en la red/);
    assert.match(document.querySelector('.pub-msg').textContent, /Verificadas 3 publicación\(es\)/);
    assert.equal(btn.disabled, false);
    assert.equal(btn.textContent, 'Verificar ahora');
  } finally { t.restaurar(); }
});

test('el sondeo pide /constancia junto con la cola (un solo ciclo mantiene calendario y bitacora sincronizados)', opts, async () => {
  const t = await montar({ conexiones: CONEXIONES, cola: COLA, infoClip: () => null, constancia: { calendario: CALENDARIO, bitacora: BITACORA } });
  try {
    assert.ok(t.llamadas.some((l) => l.url.startsWith('/api/programador/constancia')));
    assert.ok(t.llamadas.some((l) => l.url === '/api/programador/cola'));
    await t.panel.actualizar();
    assert.ok(t.llamadas.filter((l) => l.url.startsWith('/api/programador/constancia')).length >= 2);
  } finally { t.restaurar(); }
});
