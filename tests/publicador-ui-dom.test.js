import test from 'node:test';
import assert from 'node:assert/strict';

// Prueba de humo del panel "Programar y Publicar" en un DOM simulado. Se omite si jsdom no esta instalado (no es dependencia del proyecto).
let JSDOM = null;
try { ({ JSDOM } = await import('jsdom')); } catch { /* sin jsdom: se omite */ }
const opts = { skip: JSDOM ? false : 'jsdom no instalado' };

const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));
const ahoraISO = (min) => new Date(Date.now() + min * 60000).toISOString();

async function montar({ conexiones, cola, infoClip, respuestasPost = {} }) {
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
