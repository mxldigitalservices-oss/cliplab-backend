import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const raiz = await fs.mkdtemp(path.join(os.tmpdir(), 'cliplab-purga-'));
process.env.TMP_DIR = path.join(raiz, 'tmp');
process.env.DATA_DIR = path.join(raiz, 'datos');
process.env.CLIPS_DIR = path.join(raiz, 'clips');
process.env.SESSION_DIR = path.join(raiz, 'sesion');
process.env.MASTER_KEY = 'llave-de-prueba';
process.env.LOG_LEVEL = 'error';
process.env.CLIPS_TTL_H = '72';
process.env.PUBLICADOS_TTL_H = '168';
delete process.env.MONGODB_URI;
await fs.mkdir(process.env.CLIPS_DIR, { recursive: true });
test.after(() => fs.rm(raiz, { recursive: true, force: true }));

const { store } = await import('../src/storage/store.js');
const { createApp } = await import('../src/app.js');
const L = await import('../src/limpieza-clips.js');
const clipsDir = process.env.CLIPS_DIR;
const H = 3600 * 1000;

const AUTH = { 'x-master-key': 'llave-de-prueba', 'content-type': 'application/json' };
const servidor = createApp().listen(0, '127.0.0.1');
await new Promise((ok) => servidor.once('listening', ok));
const base = 'http://127.0.0.1:' + servidor.address().port;
test.after(() => servidor.close());
const pedir = async (ruta, metodo = 'GET', cuerpo, cab = AUTH) => {
  const r = await fetch(base + ruta, { method: metodo, headers: cab, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
  const j = await r.json();
  return { status: r.status, cuerpo: j.success !== undefined && j.data ? { ...j.data, ok: j.success } : j };
};

let contador = 0;
/** Crea un clip `listo` con (o sin) archivo en disco. `bytes`: 0 = vacio, null = no crear el archivo. */
async function clip({ bytes = 100, estado = 'listo', hace = 0, extra = {} } = {}) {
  const c = store.encolar('https://youtu.be/x' + ++contador, { origen: 'url' });
  const nombre = c.id + '.mp4';
  if (bytes !== null) await fs.writeFile(path.join(clipsDir, nombre), Buffer.alloc(bytes, 1));
  store.completar(c.id, { url: '/clips/' + nombre, duracion: 42, ficha: { titulo: 'Titulo ' + c.id, descripcion: 'd', hashtags: [] }, marketing: null, copy: 'd', cta: '' });
  if (estado !== 'listo') store.actualizar(c.id, { estado, ...(estado === 'publicado' ? { publicadoEn: new Date(Date.now() - hace).toISOString() } : {}) });
  if (hace) {
    const real = store.buscar(c.id);
    real.actualizadoEn = new Date(Date.now() - hace).toISOString();
    real.creadoEn = real.actualizadoEn;
  }
  Object.assign(store.buscar(c.id), extra);
  return { id: c.id, nombre, ruta: path.join(clipsDir, nombre) };
}
const existe = (ruta) => fs.stat(ruta).then(() => true, () => false);
const programadorFalso = (jobs = []) => ({ cargar: async () => {}, listar: () => jobs });
const colaFalsa = (ids = [], archivos = []) => ({ cargar: async () => {}, clipIdsPendientes: () => new Set(ids), rutasPendientes: () => new Set(archivos) });

test('estadoArchivo: ok / sin_url / no_existe / vacio', async () => {
  const ok = await clip();
  const vacio = await clip({ bytes: 0 });
  const roto = await clip({ bytes: null });
  assert.equal((await L.estadoArchivo(store.buscar(ok.id), { clipsDir })).estado, 'ok');
  assert.equal((await L.estadoArchivo(store.buscar(vacio.id), { clipsDir })).estado, 'vacio');
  assert.equal((await L.estadoArchivo(store.buscar(roto.id), { clipsDir })).estado, 'no_existe');
  assert.equal((await L.estadoArchivo({ url: null }, { clipsDir })).estado, 'sin_url');
  assert.equal((await L.estadoArchivo({ url: '/clips/../../etc/passwd' }, { clipsDir })).estado, 'no_existe', 'solo mira el nombre dentro de /clips');
});

test('GET /api/clips/publicables: NUNCA lista clips sin archivo, de 0 bytes o caducados', async () => {
  const bueno = await clip({ extra: { instagram: { mediaId: 'm1' } } });
  const sinArchivo = await clip({ bytes: null });
  const vacio = await clip({ bytes: 0 });
  const viejo = await clip({ hace: 100 * H });                    // listo y pasado el TTL de 72 h
  const archivado = await clip();
  store.archivar([archivado.id]);
  const publicadoViejo = await clip({ estado: 'publicado', hace: 200 * H });   // publicado: TTL de 168 h

  const r = await pedir('/api/clips/publicables');
  assert.equal(r.status, 200);
  const ids = r.cuerpo.clips.map((c) => c.id);
  assert.ok(ids.includes(bueno.id));
  for (const malo of [sinArchivo, vacio, viejo, archivado, publicadoViejo]) assert.ok(!ids.includes(malo.id), malo.id + ' no debe listarse');
  assert.ok(r.cuerpo.ocultos.sinArchivo >= 2, 'cuenta los clips sin archivo / de 0 bytes que se ocultaron');
  assert.ok(r.cuerpo.ocultos.caducados >= 1, 'y los caducados');
  const fila = r.cuerpo.clips.find((c) => c.id === bueno.id);
  assert.deepEqual([fila.bytes, fila.enRedes.instagram, fila.enRedes.facebook], [100, true, false]);
  assert.equal((await pedir('/api/clips/publicables', 'GET', undefined, {})).status, 401);
});

test('si el archivo desaparece, el clip sale del listado en la siguiente consulta (sin cache)', async () => {
  const c = await clip();
  assert.ok((await pedir('/api/clips/publicables')).cuerpo.clips.some((x) => x.id === c.id));
  await fs.rm(c.ruta);
  assert.ok(!(await pedir('/api/clips/publicables')).cuerpo.clips.some((x) => x.id === c.id));
});

test('/api/panel/estado oculta clips listo/publicado sin archivo y recalcula los KPIs', async () => {
  const bueno = await clip();
  const roto = await clip({ bytes: null });
  const enProceso = store.encolar('https://youtu.be/proc', { origen: 'url' });   // sin url: nunca se oculta
  const antes = await L.filtrarSnapshot(store.snapshot(), { clipsDir, ahora: () => Date.now() + 10 * 60 * 1000 });
  const ids = antes.clips.map((c) => c.id);
  assert.ok(ids.includes(bueno.id) && ids.includes(enProceso.id));
  assert.ok(!ids.includes(roto.id));
  assert.equal(antes.resumen.kpis.clipsListos, antes.clips.filter((c) => c.estado === 'listo').length);
  assert.ok(antes.resumen.clipsSinArchivo >= 1);
  const http = await pedir('/api/panel/estado');
  assert.equal(http.status, 200);
  assert.ok(!http.cuerpo.clips.some((c) => c.id === roto.id));
});

test('publicar/programar un clip cuyo mp4 ya no existe -> 409 claro (no un fallo raro mas tarde)', async () => {
  const roto = await clip({ bytes: null });
  const a = await pedir('/api/clips/' + roto.id + '/programar', 'POST', { redes: ['instagram'] });
  assert.equal(a.status, 409);
  assert.match(a.cuerpo.error || JSON.stringify(a.cuerpo), /ya no está en el servidor/);
  const b = await pedir('/api/clips/' + roto.id + '/publicar-ahora', 'POST', { redes: ['instagram'], modo: 'seco' });
  assert.equal(b.status, 409);
  const vacio = await clip({ bytes: 0 });
  assert.equal((await pedir('/api/clips/' + vacio.id + '/programar', 'POST', { redes: ['instagram'] })).status, 409);
});

test('purga: simulacion cuenta sin borrar; "rotos" borra solo clips sin archivo y libera registro', async () => {
  const sano = await clip();
  const roto = await clip({ bytes: null });
  const vacio = await clip({ bytes: 0 });
  const args = { programador: programadorFalso(), colaSeries: colaFalsa(), clipsDir };
  const sim = await L.purgarClips({ ...args, modo: 'rotos', simular: true });
  assert.equal(sim.simulado, true);
  assert.ok(sim.rotos >= 2);
  assert.ok(store.buscar(roto.id) && store.buscar(vacio.id), 'simular no borra nada');

  const r = await L.purgarClips({ ...args, modo: 'rotos' });
  assert.ok(r.registrosEliminados >= 2);
  assert.equal(store.buscar(roto.id), null);
  assert.equal(store.buscar(vacio.id), null);
  assert.equal(await existe(vacio.ruta), false, 'el archivo de 0 bytes tambien se borra');
  assert.ok(store.buscar(sano.id) && await existe(sano.ruta), 'un clip sano nunca se toca');
});

test('purga: caducados (listo > 72 h, publicado > 168 h) se borran con su archivo y se cuenta el espacio liberado', async () => {
  const viejo = await clip({ hace: 80 * H, bytes: 2048 });
  const reciente = await clip({ hace: 10 * H });
  const pubViejo = await clip({ estado: 'publicado', hace: 170 * H, bytes: 1024 });
  const pubReciente = await clip({ estado: 'publicado', hace: 100 * H });
  const r = await L.purgarClips({ programador: programadorFalso(), colaSeries: colaFalsa(), clipsDir, modo: 'caducados' });
  assert.ok(r.caducados >= 2);
  assert.ok(r.bytesLiberados >= 3072);
  assert.equal(store.buscar(viejo.id), null);
  assert.equal(await existe(viejo.ruta), false);
  assert.equal(store.buscar(pubViejo.id), null);
  assert.ok(store.buscar(reciente.id) && store.buscar(pubReciente.id), 'lo reciente se conserva');
});

test('purga: NUNCA toca clips con publicacion pendiente (programador o cola de series) ni en proceso', async () => {
  const enCola = await clip({ hace: 100 * H });
  const enSerie = await clip({ hace: 100 * H });
  const rotoEnCola = await clip({ bytes: null });
  const proceso = store.encolar('https://youtu.be/en-proceso', { origen: 'url' });
  const jobs = [{ id: 'j1', clipId: enCola.id, status: 'queued', rutaVideo: enCola.ruta }, { id: 'j2', clipId: rotoEnCola.id, status: 'running' }];
  const r = await L.purgarClips({ programador: programadorFalso(jobs), colaSeries: colaFalsa([enSerie.id], [enSerie.nombre]), clipsDir, modo: 'todo' });
  assert.ok(r.protegidos >= 3);
  for (const c of [enCola, enSerie]) assert.ok(store.buscar(c.id) && await existe(c.ruta), c.id + ' protegido');
  assert.ok(store.buscar(rotoEnCola.id), 'un clip con publicacion en curso no se purga ni roto');
  assert.ok(store.buscar(proceso.id), 'un clip procesandose no se toca');
});

test('purga: archivos huerfanos se borran solo si pasaron 30 min y no estan referenciados ni protegidos', async () => {
  const huerfanoViejo = path.join(clipsDir, 'huerfano_viejo.mp4');
  const huerfanoNuevo = path.join(clipsDir, 'huerfano_nuevo.mp4');
  const protegido = path.join(clipsDir, 'protegido.mp4');
  const parcial = path.join(clipsDir, 'render.tmp');
  const ajeno = path.join(clipsDir, 'notas.txt');
  for (const f of [huerfanoViejo, huerfanoNuevo, protegido, parcial, ajeno]) await fs.writeFile(f, 'x'.repeat(10));
  const viejo = new Date(Date.now() - 2 * H);
  for (const f of [huerfanoViejo, protegido, parcial, ajeno]) await fs.utimes(f, viejo, viejo);
  const r = await L.purgarClips({ programador: programadorFalso([{ id: 'j', clipId: 'otro', status: 'queued', rutaVideo: protegido }]), colaSeries: colaFalsa(), clipsDir, modo: 'todo' });
  assert.ok(r.huerfanos >= 2);
  assert.equal(await existe(huerfanoViejo), false);
  assert.equal(await existe(parcial), false);
  assert.equal(await existe(huerfanoNuevo), true, 'menos de 30 min: puede estar renderizandose');
  assert.equal(await existe(protegido), true, 'referenciado por la cola de publicacion');
  assert.equal(await existe(ajeno), true, 'solo mp4/tmp/part');
});

test('purga: si no se puede consultar la cola de publicaciones, solo se purgan clips sin archivo', async () => {
  const viejo = await clip({ hace: 100 * H });
  const roto = await clip({ bytes: null });
  const caido = { cargar: async () => { throw new Error('mongo caido'); }, listar: () => [] };
  const r = await L.purgarClips({ programador: caido, colaSeries: colaFalsa(), clipsDir, modo: 'todo' });
  assert.match(r.aviso, /solo se purgaron clips sin archivo/);
  assert.ok(store.buscar(viejo.id) && await existe(viejo.ruta), 'un caducado con archivo podria estar pendiente: no se borra');
  assert.equal(store.buscar(roto.id), null);
});

test('purga: modo invalido y purga simultanea', async () => {
  await assert.rejects(L.purgarClips({ modo: 'borrar-todo', programador: programadorFalso(), colaSeries: colaFalsa() }), (e) => e instanceof L.ErrorPurga && e.status === 400);
  const lenta = { cargar: () => new Promise((ok) => setTimeout(ok, 80)), listar: () => [] };
  const a = L.purgarClips({ programador: lenta, colaSeries: colaFalsa(), clipsDir, modo: 'rotos', simular: true });
  await assert.rejects(L.purgarClips({ programador: lenta, colaSeries: colaFalsa(), clipsDir, modo: 'rotos' }), (e) => e.status === 409);
  await a;
});

test('rutas de purga: exigen llave; resumen simula; POST purga y refresca el listado', async () => {
  const roto = await clip({ bytes: null });
  assert.equal((await pedir('/api/panel/limpieza/purga/resumen', 'GET', undefined, {})).status, 401);
  assert.equal((await pedir('/api/panel/limpieza/purga', 'POST', {}, {})).status, 401);
  const sim = await pedir('/api/panel/limpieza/purga/resumen');
  assert.equal(sim.status, 200);
  assert.equal(sim.cuerpo.simulado, true);
  assert.ok(sim.cuerpo.rotos >= 1);
  assert.ok(store.buscar(roto.id), 'el resumen no borra');
  assert.equal((await pedir('/api/panel/limpieza/purga', 'POST', { modo: 'xyz' })).status, 400);
  const r = await pedir('/api/panel/limpieza/purga', 'POST', { modo: 'todo' });
  assert.equal(r.status, 200);
  assert.ok(r.cuerpo.registrosEliminados >= 1);
  assert.equal(store.buscar(roto.id), null);
});

test('limpiarClipPublicado + purga: tras publicar el mp4 se borra y el registro (sin archivo) se conserva como historial hasta caducar', async () => {
  const { limpiarClipPublicado } = await import('../src/utils/tmpCleaner.js');
  const c = await clip({ estado: 'publicado' });
  assert.equal(await limpiarClipPublicado({ rutaVideo: c.ruta }), true);
  assert.equal(await existe(c.ruta), false);
  assert.equal(store.buscar(c.id).url, null);
  const r = await L.purgarClips({ programador: programadorFalso(), colaSeries: colaFalsa(), clipsDir, modo: 'todo' });
  assert.ok(store.buscar(c.id), 'un publicado sin archivo es historial valido: no se purga hasta caducar');
  assert.ok(typeof r.registrosEliminados === 'number');
});

test('iniciarPurgaClips: PURGA_CLIPS_AUTO=off no programa nada; activa devuelve un detenedor', () => {
  const apagada = L.iniciarPurgaClips({ env: { PURGA_CLIPS_AUTO: 'off' } });
  assert.equal(typeof apagada, 'function');
  const activa = L.iniciarPurgaClips({ programador: programadorFalso(), colaSeries: colaFalsa(), primeraEnSeg: 3600, cadaMin: 600, env: {} });
  activa();
});

test('TTL por estado: CLIPS_TTL_H=0 desactiva la caducidad', () => {
  const t = L.ttlsDeEnv({ CLIPS_TTL_H: '0', PUBLICADOS_TTL_H: '24' });
  assert.equal(L.esCaducado({ estado: 'listo', creadoEn: '2000-01-01T00:00:00Z' }, Date.now(), t), false);
  assert.equal(L.esCaducado({ estado: 'publicado', publicadoEn: new Date(Date.now() - 30 * H).toISOString() }, Date.now(), t), true);
  assert.equal(L.esCaducado({ estado: 'listo' }, Date.now(), L.ttlsDeEnv({})), false, 'sin fecha valida no caduca por edad');
});

test('clips descartados por calidad (sin archivo, archivados) caducan a las 24 h y no dejan basura en el registro', async () => {
  const c = store.encolar('https://youtu.be/descartado', { origen: 'url' });
  store.actualizar(c.id, { estado: 'descartado', etapa: 'Descartado por calidad', archivadoEn: new Date().toISOString() });
  const real = store.buscar(c.id);
  const reciente = await L.purgarClips({ programador: programadorFalso(), colaSeries: colaFalsa(), clipsDir, modo: 'caducados' });
  assert.ok(store.buscar(c.id), 'reciente: se conserva (' + reciente.caducados + ' caducados)');
  real.actualizadoEn = new Date(Date.now() - 30 * H).toISOString();
  await L.purgarClips({ programador: programadorFalso(), colaSeries: colaFalsa(), clipsDir, modo: 'caducados' });
  assert.equal(store.buscar(c.id), null);
});
