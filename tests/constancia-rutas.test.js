import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const raiz = await fs.mkdtemp(path.join(os.tmpdir(), 'cliplab-constancia-'));
process.env.TMP_DIR = path.join(raiz, 'tmp');
process.env.DATA_DIR = path.join(raiz, 'datos');
process.env.CLIPS_DIR = path.join(raiz, 'clips');
process.env.SESSION_DIR = path.join(raiz, 'sesion');
process.env.STORE_FILE = path.join(raiz, 'store.json');
process.env.STORE_PERSISTENCIA = 'on';
process.env.MASTER_KEY = 'llave-de-prueba';
process.env.LOG_LEVEL = 'error';
process.env.IG_ACCESS_TOKEN = 'EAAFAKETOKEN' + 'x'.repeat(30);
process.env.IG_USER_ID = '17841400000000001';
process.env.PUBLIC_BASE_URL = 'https://cliplab.test';
process.env.PROG_AUTOPROGRAMAR = 'on';
process.env.PROG_CADUCIDAD_DIAS = '0';
process.env.AUTO_PUBLICAR = 'off';
process.env.DIAG_AUTO = 'off';
delete process.env.FB_PAGE_ACCESS_TOKEN;
delete process.env.FB_PAGE_ID;
delete process.env.IG_CROSSPOST_FACEBOOK;
delete process.env.META_CROSSPOST_FB;
delete process.env.MONGODB_URI;

// Graph API falsa: los clientes de Meta capturan globalThis.fetch al importarse, asi que se instala ANTES de importar la app.
const realFetch = globalThis.fetch;
const MEDIA = '18000000000000077';
const graph = { existe: true, llamadas: [] };
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  if (u.hostname !== 'graph.facebook.com') return realFetch(url, init);
  const metodo = init.method || 'GET';
  graph.llamadas.push(metodo + ' ' + u.pathname);
  const json = (o, status = 200) => ({ ok: status < 400, status, json: async () => o });
  const ruta = u.pathname.replace(/^\/v[\d.]+/, '');
  if (ruta.endsWith('/content_publishing_limit')) return json({ data: [] });
  if (metodo === 'POST' && ruta.endsWith('/media')) return json({ id: '1000000000001' });
  if (metodo === 'POST' && ruta.endsWith('/media_publish')) return json({ id: MEDIA });
  if (ruta === '/1000000000001') return json({ status_code: 'FINISHED' });
  if (ruta === '/' + MEDIA) {
    if (!graph.existe) return json({ error: { message: 'Unsupported get request. Object with ID does not exist', code: 100, error_subcode: 33 } }, 400);
    return json({ id: MEDIA, permalink: 'https://www.instagram.com/reel/XYZ/', timestamp: '2026-11-28T18:00:00+0000', media_type: 'VIDEO' });
  }
  return json({ error: { message: 'ruta no simulada ' + ruta, code: 1 } }, 500);
};

const { store } = await import('../src/storage/store.js');
const { createApp } = await import('../src/app.js');
const { programador } = await import('../src/engine/programador.js');

const AUTH = { 'x-master-key': 'llave-de-prueba' };
const JSON_H = { ...AUTH, 'content-type': 'application/json' };
const servidor = createApp().listen(0, '127.0.0.1');
await new Promise((ok) => servidor.once('listening', ok));
const base = 'http://127.0.0.1:' + servidor.address().port;
test.after(() => servidor.close());
// Todo /api responde con el envelope { success, data, error }: se desempaqueta igual que lo hace el dashboard.
const pedir = async (ruta, o = {}) => {
  const r = await realFetch(base + ruta, o);
  const c = await r.json();
  return { status: r.status, cuerpo: c && 'success' in c ? { ok: c.success, ...(c.data || {}), ...(c.error ? { error: c.error } : {}) } : c };
};
const post = (ruta, cuerpo) => pedir(ruta, { method: 'POST', headers: JSON_H, body: JSON.stringify(cuerpo ?? {}) });

function clipListo() {
  const c = store.encolar('https://youtu.be/constancia');
  fsSync.mkdirSync(process.env.CLIPS_DIR, { recursive: true });
  fsSync.writeFileSync(path.join(process.env.CLIPS_DIR, c.id + '.mp4'), 'video');
  store.completar(c.id, { url: '/clips/' + c.id + '.mp4', duracion: 40, ficha: { titulo: 'Titulo de prueba', descripcion: 'desc', gancho: { frase: 'Gancho' } }, copy: 'copy generico' });
  return c.id;
}

test('las rutas de constancia exigen la llave maestra', async () => {
  for (const ruta of ['/api/programador/constancia', '/api/programador/calendario', '/api/programador/bitacora']) {
    assert.equal((await pedir(ruta)).status, 401, ruta);
  }
  assert.equal((await pedir('/api/programador/diagnosticar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
});

test('sin actividad: calendario y bitacora vacios, sin romper', async () => {
  const r = await pedir('/api/programador/constancia', { headers: AUTH });
  assert.equal(r.status, 200);
  assert.equal(r.cuerpo.ok, true);
  assert.equal(r.cuerpo.calendario.total, 0);
  assert.equal(r.cuerpo.bitacora.total, 0);
  assert.equal(r.cuerpo.autodiagnostico.apagado, true);
});

test('programar sin fecha con autoprogramacion: el turno aparece en el calendario con su fecha, hora, codigo y origen "auto"', async () => {
  const id1 = clipListo();
  const id2 = clipListo();
  assert.equal((await post(`/api/clips/${id1}/programar`, { redes: ['instagram'] })).status, 200);
  assert.equal((await post(`/api/clips/${id2}/programar`, { redes: ['instagram'] })).status, 200);
  const { cuerpo } = await pedir('/api/programador/calendario', { headers: AUTH });
  assert.equal(cuerpo.ok, true);
  assert.equal(cuerpo.total, 2);
  assert.equal(cuerpo.autoprogramar, true);
  const [a, b] = cuerpo.turnos;
  assert.deepEqual([a.turno, b.turno], [1, 2]);
  assert.ok(Date.parse(b.scheduledAt) - Date.parse(a.scheduledAt) >= programador.config.gapMinMs, 'turnos espaciados: ninguno sale de golpe');
  assert.equal(a.origen, 'auto');
  assert.match(a.hora, /^\d{2}:\d{2}$/);
  assert.match(a.fecha, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(a.publication_code, /^pub_/);
  assert.notEqual(a.publication_code, b.publication_code);
  assert.deepEqual(a.redes, ['instagram']);
  assert.equal(cuerpo.zona, 'UTC' + (programador.config.utcOffsetHoras >= 0 ? '+' : '-') + Math.abs(programador.config.utcOffsetHoras));
  for (const t of cuerpo.turnos) await post(`/api/programador/${t.jobId}/cancelar`);
  assert.equal((await pedir('/api/programador/calendario', { headers: AUTH })).cuerpo.total, 0, 'lo cancelado sale del calendario');
});

test('publicar ahora deja constancia (codigo + hora exacta), el codigo no se reprograma y el autodiagnostico lo confirma en Instagram', async () => {
  const id = clipListo();
  const pub = await post(`/api/clips/${id}/publicar-ahora`, { redes: ['instagram'] });
  assert.equal(pub.status, 200, JSON.stringify(pub.cuerpo));
  assert.equal(pub.cuerpo.ok, true);
  assert.match(pub.cuerpo.publication_code, /^pub_/);

  const antes = (await pedir('/api/programador/bitacora', { headers: AUTH })).cuerpo;
  assert.equal(antes.total, 1);
  const f = antes.filas[0];
  assert.equal(f.red, 'instagram');
  assert.equal(f.clipId, id);
  assert.equal(f.publication_code, pub.cuerpo.publication_code);
  assert.equal(f.estado, 'publicado');
  assert.equal(f.origen, 'directo');
  assert.equal(f.id_red, MEDIA);
  assert.match(f.hora, /^\d{2}:\d{2}:\d{2}$/, 'hora exacta con segundos');
  assert.equal(f.diagnostico, null, 'aun sin verificar (DIAG_AUTO=off)');
  assert.equal(antes.resumen.sinVerificar, 1);

  const dup = await post(`/api/clips/${id}/programar`, { redes: ['instagram'] });
  assert.equal(dup.status, 502, 'el mismo codigo ya publicado no se vuelve a programar');
  assert.match(dup.cuerpo.resultados[0].error, /ya se publico/);

  const d = await post('/api/programador/diagnosticar', {});
  assert.equal(d.status, 200, JSON.stringify(d.cuerpo));
  assert.equal(d.cuerpo.diagnosticados, 1);
  const fila = d.cuerpo.bitacora.filas[0];
  assert.equal(fila.diagnostico.estado, 'confirmado');
  assert.equal(fila.diagnostico.cumplio, true);
  assert.equal(fila.permalink, 'https://www.instagram.com/reel/XYZ/');
  assert.ok(Number.isFinite(Date.parse(fila.diagnostico.verificadoEn)));
  assert.equal(d.cuerpo.bitacora.resumen.confirmados, 1);
  assert.ok(graph.llamadas.includes('GET /v21.0/' + MEDIA), 'pregunto a Instagram por el medio');
  const publicaciones = graph.llamadas.filter((l) => l.endsWith('/media_publish')).length;
  assert.equal(publicaciones, 1, 'el diagnostico solo lee: no publico nada mas');
});

test('si Instagram ya no tiene el medio, el autodiagnostico lo marca como no cumplido (a demanda, solo ese trabajo)', async () => {
  const bit = (await pedir('/api/programador/bitacora', { headers: AUTH })).cuerpo;
  const jobId = bit.filas[0].jobId;
  graph.existe = false;
  const d = await post('/api/programador/diagnosticar', { jobId });
  assert.equal(d.status, 200);
  const fila = d.cuerpo.bitacora.filas.find((x) => x.jobId === jobId);
  assert.equal(fila.diagnostico.estado, 'no_encontrado');
  assert.equal(fila.diagnostico.cumplio, false);
  assert.equal(d.cuerpo.bitacora.resumen.conProblema, 1);
  graph.existe = true;
});

test('modo de prueba (seco): no deja constancia ni bloquea el codigo', async () => {
  const id = clipListo();
  const antes = (await pedir('/api/programador/bitacora', { headers: AUTH })).cuerpo.total;
  const r = await post(`/api/clips/${id}/publicar-ahora`, { redes: ['tiktok'], modo: 'seco' });
  assert.ok([200, 207, 502].includes(r.status));
  assert.equal((await pedir('/api/programador/bitacora', { headers: AUTH })).cuerpo.total, antes);
});

test('filtro por red y limite en la bitacora; red invalida se ignora', async () => {
  const fb = (await pedir('/api/programador/bitacora?red=facebook', { headers: AUTH })).cuerpo;
  assert.equal(fb.filas.length, 0);
  const ig = (await pedir('/api/programador/bitacora?red=instagram&limite=1', { headers: AUTH })).cuerpo;
  assert.equal(ig.filas.length, 1);
  const rara = (await pedir('/api/programador/bitacora?red=zzz', { headers: AUTH })).cuerpo;
  assert.ok(rara.filas.length >= 1);
});

test('diagnosticar con un jobId invalido -> 400 (no revienta)', async () => {
  const r = await post('/api/programador/diagnosticar', { jobId: 'x'.repeat(200) });
  assert.equal(r.status, 400);
});
