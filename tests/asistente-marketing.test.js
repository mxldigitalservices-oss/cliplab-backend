import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const raiz = await fs.mkdtemp(path.join(os.tmpdir(), 'cliplab-asist-'));
process.env.TMP_DIR = path.join(raiz, 'tmp');
process.env.DATA_DIR = path.join(raiz, 'datos');
process.env.CLIPS_DIR = path.join(raiz, 'clips');
process.env.LOG_LEVEL = 'error';
process.env.PROG_RITMO_MIN = '0';   // estas pruebas fijan el ritmo irregular clasico; el ritmo fijo de 30 min tiene sus propias pruebas
delete process.env.MONGODB_URI;

const A = await import('../src/engine/asistente-marketing.js');
const { crearProgramador, leerConfigProgramador } = await import('../src/engine/programador.js');
const { store } = await import('../src/storage/store.js');

const MIN = 60000;
const HORA = 3600000;
const DIA = 24 * HORA;
const OFF = -4;
const LUNES_8AM_RD = Date.UTC(2026, 10, 16, 12, 0, 0); // lunes 16-nov-2026 08:00 en UTC-4

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const local = (ms) => new Date(ms + OFF * HORA);
const horaLocal = (ms) => local(ms).getUTCHours() + local(ms).getUTCMinutes() / 60;
const diaLocal = (ms) => local(ms).toISOString().slice(0, 10);

const CFG = leerConfigProgramador({ PROG_RITMO_MIN: '0' });
let n = 0;
const ruta = () => path.join(raiz, 'asist-' + ++n + '.json');
const ok = (plataformas) => ({ ok: true, resultados: Object.fromEntries(plataformas.map((p) => [p, { ok: true, error: null, detalle: 'ok', timestamp: new Date().toISOString(), transitorio: false }])) });

async function crear(extra = {}) {
  const reloj = { ms: extra.t0 ?? LUNES_8AM_RD };
  const llamadas = [];
  const prog = crearProgramador({
    ahora: () => reloj.ms,
    azar: mulberry32(extra.seed ?? 3),
    publicar: async (spec) => { llamadas.push({ ms: reloj.ms, ...spec }); return ok(spec.plataformas); },
    rutaJson: extra.rutaJson || ruta(),
    mongoUri: '',
    config: extra.config || {},
  });
  await prog.cargar();
  return { prog, reloj, llamadas };
}
async function avanzar(prog, reloj, hasta, paso = MIN) {
  while (reloj.ms < hasta) { reloj.ms += paso; await prog.tick(); }
}
function clipListo(nombre, extra = {}) {
  // El programador purga los trabajos cuyo mp4 ya no existe: el clip de prueba lleva su archivo real (aunque sea minimo).
  mkdirSync(process.env.CLIPS_DIR, { recursive: true });
  writeFileSync(path.join(process.env.CLIPS_DIR, nombre + '.mp4'), 'mp4');
  const clip = store.encolar('https://youtu.be/' + nombre);
  store.completar(clip.id, { url: '/clips/' + nombre + '.mp4', copy: 'Texto ' + nombre, marketing: { hashtags: ['#a'] }, ...extra });
  return clip.id;
}

// ------------------------------ logica pura ---------------------------------

test('planificarSlots: una tanda de 5 queda espaciada, en horario y nunca de golpe', () => {
  const slots = A.planificarSlots({ ahora: LUNES_8AM_RD, cantidad: 5, cfg: CFG, azar: mulberry32(7) });
  assert.equal(slots.length, 5);
  assert.ok(slots[0] >= LUNES_8AM_RD, 'nada en el pasado');
  for (let i = 1; i < slots.length; i++) assert.ok(slots[i] - slots[i - 1] >= CFG.gapMinMs, 'separacion minima entre turnos: ' + (slots[i] - slots[i - 1]) / MIN);
  assert.ok(new Set(slots).size === 5);
  for (const s of slots) assert.ok(horaLocal(s) >= CFG.horaDesde && horaLocal(s) < CFG.horaHasta, 'dentro del horario: ' + horaLocal(s));
  for (const s of slots) assert.ok(slots.filter((x) => x > s - HORA && x <= s).length <= CFG.maxPorVentana, 'tope por hora');
  const porDia = {};
  for (const s of slots) porDia[diaLocal(s)] = (porDia[diaLocal(s)] || 0) + 1;
  assert.ok(Object.values(porDia).every((c) => c <= CFG.enviosDiaMax), 'tope por dia: ' + JSON.stringify(porDia));
  assert.ok(Object.keys(porDia).length >= 2, 'una tanda de 5 con maximo 3 por dia ocupa al menos 2 dias');
});

test('planificarSlots: respeta lo ya reservado y es determinista', () => {
  const ocupados = [LUNES_8AM_RD + 2 * HORA, LUNES_8AM_RD + 3 * HORA];
  const a = A.planificarSlots({ ahora: LUNES_8AM_RD, cantidad: 3, ocupados, cfg: CFG, azar: mulberry32(1) });
  const b = A.planificarSlots({ ahora: LUNES_8AM_RD, cantidad: 3, ocupados, cfg: CFG, azar: mulberry32(1) });
  assert.deepEqual(a, b);
  assert.ok(a.every((s) => s >= ocupados[1] + CFG.gapMinMs), 'las piezas nuevas van despues de las ya programadas');
});

test('planificarSlots: de madrugada espera a la apertura y de noche pasa al dia siguiente', () => {
  const madrugada = Date.UTC(2026, 10, 16, 6, 0, 0); // 02:00 local
  const [m] = A.planificarSlots({ ahora: madrugada, cantidad: 1, cfg: CFG, azar: mulberry32(2) });
  assert.ok(m > madrugada && horaLocal(m) >= CFG.horaDesde && diaLocal(m) === '2026-11-16');
  const noche = Date.UTC(2026, 10, 17, 3, 30, 0); // 23:30 local del lunes 16
  const [x] = A.planificarSlots({ ahora: noche, cantidad: 1, cfg: CFG, azar: mulberry32(2) });
  assert.equal(diaLocal(x), '2026-11-17');
  assert.ok(horaLocal(x) >= CFG.horaDesde);
});

test('planificarSlots: las publicaciones recientes cuentan para el tope por hora', () => {
  const ejecuciones = [LUNES_8AM_RD - 20 * MIN, LUNES_8AM_RD - 5 * MIN];
  const [s] = A.planificarSlots({ ahora: LUNES_8AM_RD, cantidad: 1, ejecuciones, cfg: CFG, azar: mulberry32(4) });
  assert.ok(s > ejecuciones[0] + HORA, 'espera a que salga la primera de la ventana de 60 min');
});

test('codigos de publicacion: unicos, deterministas por pieza+variante y validados', () => {
  const a = A.nuevoCodigoPublicacion();
  const b = A.nuevoCodigoPublicacion();
  assert.notEqual(a, b);
  assert.equal(A.normalizarCodigo(a), a);
  assert.equal(A.codigoDeterminista('clip_1', 'dinamico'), A.codigoDeterminista('clip_1', 'dinamico'));
  assert.notEqual(A.codigoDeterminista('clip_1', 'dinamico'), A.codigoDeterminista('clip_1', 'minimal'));
  assert.notEqual(A.codigoDeterminista('clip_1'), A.codigoDeterminista('clip_2'));
  for (const malo of ['', 'ab', 'con espacio', 'a.b.c.d', '$ne', null, undefined, 42, 'x'.repeat(65)]) assert.equal(A.normalizarCodigo(malo), null, String(malo));
});

test('registro de publicados: hora exacta por red, plataformas pendientes y poda', () => {
  const reg = {};
  A.registrarPublicacion(reg, 'pub_abc123', 'tiktok', '2026-11-16T14:05:09.123Z', { clipId: 'c1' });
  A.registrarPublicacion(reg, 'pub_abc123', 'tiktok', '2026-11-17T10:00:00.000Z');
  assert.equal(reg.pub_abc123.plataformas.tiktok, '2026-11-16T14:05:09.123Z', 'la primera hora exacta no se pisa');
  assert.deepEqual(A.plataformasPendientes(reg, 'pub_abc123', ['tiktok', 'instagram']), ['instagram']);
  assert.deepEqual(A.plataformasPendientes(reg, 'pub_otro1', ['tiktok']), ['tiktok']);
  A.registrarPublicacion(reg, 'pub_abc123', 'instagram', '2026-11-16T15:00:00.000Z');
  assert.equal(reg.pub_abc123.publicadoEn, '2026-11-16T15:00:00.000Z');
  for (let i = 0; i < 10; i++) A.registrarPublicacion(reg, 'pub_x' + i + 'abc', 'tiktok', new Date(Date.UTC(2026, 0, 1 + i)).toISOString());
  assert.equal(A.podarCodigos(reg, 5), 6);
  assert.equal(Object.keys(reg).length, 5);
  assert.ok(reg.pub_x9abc && !reg.pub_x0abc, 'se conservan los mas recientes');
});

test('caducidad: solo caduca por encima del limite y 0 la desactiva', () => {
  const ahora = LUNES_8AM_RD;
  assert.equal(A.estaCaducada(ahora - 31 * DIA, ahora, 30 * DIA), true);
  assert.equal(A.estaCaducada(ahora - 29 * DIA, ahora, 30 * DIA), false);
  assert.equal(A.estaCaducada(ahora - 400 * DIA, ahora, 0), false);
  assert.equal(A.estaCaducada(NaN, ahora, DIA), false);
});

// ------------------------------- programador --------------------------------

test('config: autoprogramacion apagada por defecto y caducidad de 30 dias', () => {
  assert.equal(leerConfigProgramador({}).autoprogramar, false);
  assert.equal(leerConfigProgramador({ PROG_AUTOPROGRAMAR: 'on' }).autoprogramar, true);
  assert.equal(leerConfigProgramador({}).caducidadMs, 30 * DIA);
  assert.equal(leerConfigProgramador({ PROG_CADUCIDAD_DIAS: '7' }).caducidadMs, 7 * DIA);
  assert.equal(leerConfigProgramador({ PROG_CADUCIDAD_DIAS: '0' }).caducidadMs, 0);
});

test('sin autoprogramar el comportamiento de siempre: fecha = ahora', async () => {
  const { prog, reloj } = await crear();
  const job = await prog.encolar({ rutaVideo: '/tmp/a.mp4', platforms: ['tiktok'] });
  assert.equal(Date.parse(job.scheduledAt), reloj.ms);
  assert.equal(job.autoFecha, false);
  assert.ok(A.normalizarCodigo(job.publication_code), 'aun asi lleva su codigo unico');
});

test('lote de 5 clips: cada uno recibe su turno futuro y se publica uno por turno, nunca de golpe', async () => {
  const { prog, reloj, llamadas } = await crear({ config: { autoprogramar: true } });
  const specs = Array.from({ length: 5 }, (_, i) => ({ clipId: clipListo('lote' + i + Date.now()), platforms: ['instagram'] }));
  const { programados, omitidos } = await prog.encolarLote(specs);
  assert.equal(omitidos.length, 0);
  assert.equal(programados.length, 5);
  const turnos = programados.map((j) => Date.parse(j.scheduledAt));
  assert.equal(new Set(turnos).size, 5, 'cinco turnos distintos');
  for (let i = 1; i < 5; i++) assert.ok(turnos[i] - turnos[i - 1] >= 15 * MIN, 'espaciados');
  assert.ok(programados.every((j) => j.autoFecha === true && j.fechaManual === false));
  assert.equal(new Set(programados.map((j) => j.publication_code)).size, 5, 'codigos distintos');

  await avanzar(prog, reloj, LUNES_8AM_RD + 6 * DIA);
  assert.equal(llamadas.length, 5, 'las cinco salieron');
  for (let i = 1; i < llamadas.length; i++) assert.ok(llamadas[i].ms - llamadas[i - 1].ms >= 15 * MIN, 'ninguna de golpe');
  for (const l of llamadas) assert.ok(llamadas.filter((x) => x.ms > l.ms - HORA && x.ms <= l.ms).length <= 2);
  for (const j of prog.listar()) assert.equal(j.status, 'published');
});

test('encolar con autoprogramar en la config: sin scheduledAt toma el siguiente turno; con scheduledAt respeta la fecha del usuario', async () => {
  const { prog, reloj } = await crear({ config: { autoprogramar: true } });
  const a = await prog.encolar({ rutaVideo: '/tmp/1.mp4', platforms: ['tiktok'] });
  const b = await prog.encolar({ rutaVideo: '/tmp/2.mp4', platforms: ['tiktok'] });
  assert.ok(Date.parse(b.scheduledAt) - Date.parse(a.scheduledAt) >= 15 * MIN);
  const fecha = new Date(reloj.ms + 5 * DIA).toISOString();
  const manual = await prog.encolar({ rutaVideo: '/tmp/3.mp4', platforms: ['tiktok'], scheduledAt: fecha });
  assert.equal(manual.scheduledAt, fecha);
  assert.equal(manual.fechaManual, true);
  assert.equal(manual.autoFecha, false);
});

test('al encender el programador reparte los trabajos que estaban "para ya", sin tocar los de fecha manual', async () => {
  const { prog, reloj } = await crear({ config: { autoprogramar: false } });
  for (let i = 0; i < 4; i++) await prog.encolar({ rutaVideo: '/tmp/p' + i + '.mp4', platforms: ['tiktok'] });
  const fecha = new Date(reloj.ms + 2 * DIA).toISOString();
  const manual = await prog.encolar({ rutaVideo: '/tmp/m.mp4', platforms: ['tiktok'], scheduledAt: fecha });
  assert.ok(prog.listar().filter((j) => !j.fechaManual).every((j) => Date.parse(j.scheduledAt) === reloj.ms));

  const { prog: prog2 } = await crear({ rutaJson: prog.estado().rutaJson, config: { autoprogramar: true }, t0: reloj.ms });
  const r = await prog2.autoprogramar();
  assert.equal(r.reprogramados, 4);
  const turnos = prog2.listar().filter((j) => !j.fechaManual).map((j) => Date.parse(j.scheduledAt)).sort((a, b) => a - b);
  assert.equal(new Set(turnos).size, 4);
  for (let i = 1; i < 4; i++) assert.ok(turnos[i] - turnos[i - 1] >= 15 * MIN);
  assert.equal(prog2.obtener(manual.id).scheduledAt, fecha, 'la fecha manual no se toca');
  assert.equal((await prog2.autoprogramar()).reprogramados, 0, 'idempotente');
});

test('codigo ya publicado: registra la hora exacta y no se vuelve a programar ni a poner en cola', async () => {
  const { prog, reloj, llamadas } = await crear();
  const clipId = clipListo('pub' + Date.now());
  const job = await prog.encolar({ clipId, platforms: ['tiktok'] });
  await avanzar(prog, reloj, reloj.ms + 3 * HORA);
  assert.equal(llamadas.length, 1);
  const salio = prog.obtener(job.id);
  assert.equal(salio.status, 'published');
  const reg = prog.consultarCodigo(job.publication_code);
  assert.ok(reg, 'figura en el registro');
  assert.equal(reg.plataformas.tiktok, salio.resultados.tiktok.timestamp, 'hora exacta de publicacion');
  assert.equal(reg.publicadoEn, salio.resultados.tiktok.timestamp);

  const antes = prog.listar().length;
  await assert.rejects(prog.encolar({ clipId, platforms: ['tiktok'] }), (e) => e.codigo === 'YA_PUBLICADO' && e.publicadoEn === reg.publicadoEn && e.publication_code === job.publication_code);
  await assert.rejects(prog.encolar({ rutaVideo: '/tmp/otro.mp4', platforms: ['tiktok'], publication_code: job.publication_code }), (e) => e.codigo === 'YA_PUBLICADO');
  assert.equal(prog.listar().length, antes, 'no se creo ningun trabajo nuevo');
  await assert.rejects(prog.reintentar(job.id), (e) => e.codigo === 'NO_REINTENTABLE');
});

test('una variante con codigo nuevo es una pieza nueva; un clip replicado (hijo) tambien', async () => {
  const { prog, reloj, llamadas } = await crear();
  const clipId = clipListo('var' + Date.now());
  const original = await prog.encolar({ clipId, platforms: ['tiktok'] });
  await avanzar(prog, reloj, reloj.ms + 3 * HORA);
  assert.equal(prog.obtener(original.id).status, 'published');

  const variante = await prog.encolar({ clipId, rutaVideo: '/tmp/variante-minimal.mp4', platforms: ['tiktok'], publication_code: 'pub_variante_minimal' });
  assert.equal(variante.publication_code, 'pub_variante_minimal');
  assert.equal(variante.status, 'queued');
  const otra = await prog.encolar({ clipId, rutaVideo: '/tmp/variante-blur.mp4', platforms: ['instagram'], variante: 'vertical-blur' });
  assert.notEqual(otra.publication_code, original.publication_code);

  const hijo = store.crearHijo(clipId, {});
  store.completar(hijo.id, { url: '/clips/hijo' + Date.now() + '.mp4', copy: 'x' });
  assert.notEqual(hijo.publication_code, store.buscar(clipId).publication_code, 'el clip replicado nace con otro codigo');
  const jobHijo = await prog.encolar({ clipId: hijo.id, platforms: ['tiktok'] });
  assert.equal(jobHijo.status, 'queued');
  assert.ok(llamadas.length >= 1);
});

test('publicado en una red: la variante solo se programa en las redes que le faltan', async () => {
  const { prog, reloj } = await crear();
  const clipId = clipListo('red' + Date.now());
  const j = await prog.encolar({ clipId, platforms: ['tiktok'] });
  await avanzar(prog, reloj, reloj.ms + 3 * HORA);
  assert.equal(prog.obtener(j.id).status, 'published');
  const nuevo = await prog.encolar({ clipId, rutaVideo: '/tmp/mismo-clip.mp4', platforms: ['tiktok', 'instagram'] });
  assert.deepEqual(nuevo.platforms, ['instagram']);
});

test('publication_code invalido o repetido en cola se rechaza', async () => {
  const { prog } = await crear();
  await assert.rejects(prog.encolar({ rutaVideo: '/tmp/a.mp4', platforms: ['tiktok'], publication_code: 'mal codigo!' }), (e) => e.codigo === 'CODIGO_INVALIDO');
  await prog.encolar({ rutaVideo: '/tmp/a.mp4', platforms: ['tiktok'], publication_code: 'pub_fijo_01' });
  await assert.rejects(prog.encolar({ rutaVideo: '/tmp/b.mp4', platforms: ['tiktok'], publication_code: 'pub_fijo_01' }), (e) => e.codigo === 'DUPLICADO');
});

test('el registro de codigos publicados sobrevive a un reinicio (JSON)', async () => {
  const rutaJson = ruta();
  const a = await crear({ rutaJson });
  const clipId = clipListo('reinicio' + Date.now());
  const j = await a.prog.encolar({ clipId, platforms: ['tiktok'] });
  await avanzar(a.prog, a.reloj, a.reloj.ms + 3 * HORA);
  assert.equal(a.prog.obtener(j.id).status, 'published');
  await a.prog.detener();
  const b = await crear({ rutaJson, t0: a.reloj.ms });
  assert.ok(b.prog.consultarCodigo(j.publication_code));
  await assert.rejects(b.prog.encolar({ clipId, platforms: ['tiktok'] }), (e) => e.codigo === 'YA_PUBLICADO');
});

test('caducidad: una pieza vieja no entra a la cola, salvo ignorarCaducidad', async () => {
  const { prog, reloj } = await crear();
  const clipId = clipListo('viejo' + Date.now());
  store.actualizar(clipId, { creadoEn: new Date(reloj.ms - 45 * DIA).toISOString() });
  await assert.rejects(prog.encolar({ clipId, platforms: ['tiktok'] }), (e) => e.codigo === 'PIEZA_CADUCADA');
  await assert.rejects(prog.encolar({ rutaVideo: '/tmp/v.mp4', platforms: ['tiktok'], piezaCreadaEn: new Date(reloj.ms - 31 * DIA).toISOString() }), (e) => e.codigo === 'PIEZA_CADUCADA');
  const forzada = await prog.encolar({ clipId, platforms: ['tiktok'], ignorarCaducidad: true });
  assert.equal(forzada.status, 'queued');
  const fresca = clipListo('fresco' + Date.now());
  assert.equal((await prog.encolar({ clipId: fresca, platforms: ['tiktok'] })).status, 'queued');
});

test('caducidad: lo que envejece en la cola se archiva solo y no se recicla', async () => {
  const { prog, reloj, llamadas } = await crear({ config: { caducidadMs: 10 * DIA } });
  const lejos = new Date(reloj.ms + 40 * DIA).toISOString();
  const job = await prog.encolar({ rutaVideo: '/tmp/espera.mp4', platforms: ['tiktok'], scheduledAt: lejos });
  const viva = await prog.encolar({ rutaVideo: '/tmp/viva.mp4', platforms: ['tiktok'], scheduledAt: lejos, ignorarCaducidad: true, piezaCreadaEn: new Date(reloj.ms + 39 * DIA).toISOString() });
  reloj.ms += 11 * DIA;
  const r = await prog.tick();
  assert.equal(r.ejecutado, false);
  const archivado = prog.obtener(job.id);
  assert.equal(archivado.status, 'cancelled');
  assert.equal(archivado.archivado, true);
  assert.equal(archivado.motivoArchivo, 'caducada');
  assert.ok(archivado.archivadoEn);
  assert.match(archivado.lastError, /caducada/i);
  assert.equal(prog.obtener(viva.id).status, 'queued', 'la pieza fresca sigue en cola');
  await assert.rejects(prog.reintentar(job.id), (e) => e.codigo === 'NO_REINTENTABLE');
  assert.equal(llamadas.length, 0);
  assert.equal(await prog.archivarCaducadas(reloj.ms), 0, 'idempotente');
});

test('estado del programador informa autoprogramacion, caducidad y codigos publicados', async () => {
  const { prog, reloj } = await crear({ config: { autoprogramar: true } });
  const e0 = prog.estado();
  assert.equal(e0.autoprogramar, true);
  assert.equal(e0.caducidadDias, 30);
  assert.equal(e0.codigosPublicados, 0);
  await prog.encolar({ rutaVideo: '/tmp/z.mp4', platforms: ['tiktok'] });
  await avanzar(prog, reloj, reloj.ms + 2 * DIA);
  assert.equal(prog.estado().codigosPublicados, 1);
});

test('store: cada clip nuevo (url o hijo) nace con un publication_code unico', () => {
  const a = store.encolar('https://youtu.be/uno');
  const b = store.encolar('https://youtu.be/dos');
  const h = store.crearHijo(a.id, { titulo: 'hijo' });
  const codigos = [a, b, h].map((c) => c.publication_code);
  assert.ok(codigos.every((c) => A.normalizarCodigo(c)));
  assert.equal(new Set(codigos).size, 3);
});
