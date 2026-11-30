import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { crearRepo, esUsado } from '../src/engine/captura-repo.js';
import { crearFuentes } from '../src/engine/captura-fuentes.js';
import { limpiarUsados, borrarArchivo } from '../src/engine/captura-limpieza.js';
import { crearBdFake, crearAlmacenFake } from './helpers-captura.js';

const CLIPS = path.resolve('/tmp/cl-test/clips');
const AHORA = Date.now();
const viejo = new Date(AHORA - 3600e3).toISOString();

function montar() {
  const almacen = crearAlmacenFake([
    { id: 'a', estado: 'publicado', url: '/clips/a.mp4', publicadoEn: viejo },
    { id: 'b', estado: 'listo', url: '/clips/b.mp4', archivadoEn: viejo },
    { id: 'c', estado: 'publicado', url: '/clips/c.mp4', publicadoEn: new Date(AHORA - 1000).toISOString() }, // gracia
    { id: 'd', estado: 'publicado', url: '/clips/d.mp4', publicadoEn: viejo },                               // job activo
    { id: 'e', estado: 'listo', url: '/clips/e.mp4' },                                                        // no usado
    { id: 'f', estado: 'publicado', url: '/clips/../../etc/passwd', publicadoEn: viejo },                    // path malicioso
  ]);
  const bd = crearBdFake({
    cliplab_cola: [
      { _id: 1, clipId: 'a', estado: 'done' },
      { _id: 2, clipId: 'a', estado: 'failed' },
      { _id: 3, clipId: 'd', estado: 'running' },
      { _id: 4, clipId: 'e', estado: 'queued' },
    ],
  });
  const borrados = [];
  return { almacen, bd, repo: crearRepo({ almacen, bd, clipsDir: CLIPS }), borrados, rm: async (r) => borrados.push(r) };
}

test('limpia usados: mp4, almacen y jobs terminados; respeta gracia y jobs activos', async () => {
  const { almacen, bd, repo, borrados, rm } = montar();
  const r = await limpiarUsados({ repo, rm, ahora: AHORA });
  assert.deepEqual(almacen.clips.map((c) => c.id).sort(), ['c', 'd', 'e']);
  assert.equal(r.borrados, 3);
  assert.equal(r.saltados, 2);
  assert.deepEqual(bd.cols.cliplab_cola.docs.map((j) => j._id), [3, 4]);
  assert.ok(borrados.includes(path.join(CLIPS, 'a.mp4')));
  assert.ok(borrados.includes(path.join(CLIPS, 'b.mp4')));
});

test('clip con url maliciosa: se quita del almacen pero nunca se borra fuera de clipsDir', async () => {
  const { borrados, repo, rm } = montar();
  await limpiarUsados({ repo, rm, ahora: AHORA });
  assert.ok(borrados.every((r) => r.startsWith(CLIPS + path.sep)));
});

test('borrarArchivo respeta raices', async () => {
  const borrados = [];
  const rm = async (r) => borrados.push(r);
  assert.equal(await borrarArchivo('/etc/passwd', [CLIPS], rm), false);
  assert.equal(await borrarArchivo(CLIPS + '-otro/x.mp4', [CLIPS], rm), false);
  assert.equal(borrados.length, 0);
});

test('idempotente y esUsado cubre estado y marcas de fecha', async () => {
  const { repo, rm } = montar();
  await limpiarUsados({ repo, rm, ahora: AHORA });
  assert.equal((await limpiarUsados({ repo, rm, ahora: AHORA })).borrados, 0);
  assert.ok(esUsado({ estado: 'listo', publicadoEn: 'x' }) && esUsado({ estado: 'archivado' }) && !esUsado({ estado: 'listo' }));
});

test('sin bd: solo rige la gracia y no falla', async () => {
  const almacen = crearAlmacenFake([{ id: 'a', estado: 'publicado', url: '/clips/a.mp4', publicadoEn: viejo }]);
  const repo = crearRepo({ almacen, clipsDir: CLIPS });
  assert.equal((await limpiarUsados({ repo, rm: async () => {}, ahora: AHORA })).borrados, 1);
});

test('crearRepo falla claro si el almacen no expone escritura', () => {
  assert.throws(
    () => crearRepo({ almacen: { clipsDonde: () => [], archivar() {} }, clipsDir: CLIPS }),
    /agregar.*Funciones disponibles: clipsDonde, archivar/s,
  );
  const ok = crearRepo({ almacen: { clipsDonde: () => [] }, clipsDir: CLIPS, opsAlmacen: { agregar() {}, eliminar() {} } });
  assert.ok(ok);
});

test('fuentes: bd y fallback en archivo/memoria', async () => {
  const bd = crearBdFake({ fuentes_vistas: [{ _id: 'x', ts: new Date(0) }, { _id: 'y', ts: new Date() }] });
  assert.equal(await crearFuentes({ bd }).podar(new Date(Date.now() - 1000)), 1);
  const f = crearFuentes({});
  await f.marcar('k');
  assert.ok(await f.vista('k'));
  assert.equal(await f.podar(new Date(Date.now() + 1000)), 1);
  assert.equal(await f.vista('k'), false);
});

test('store real: eliminarClips([id]) recibe arreglo y agregar en lote se envuelve', async () => {
  const llamadas = { eliminar: [], agregar: [] };
  const almacen = {
    clipsDonde: () => [],
    archivar() {}, desarchivar() {}, registrarIncidencia() {}, snapshot() {},
    eliminarClips: (ids) => llamadas.eliminar.push(ids),
    guardarClips: (cs) => llamadas.agregar.push(cs),
  };
  const repo = crearRepo({ almacen, clipsDir: CLIPS });
  await repo.borrarClip('z1');
  await repo.insertarClip({ id: 'n1' });
  assert.deepEqual(llamadas.eliminar, [['z1']]);
  assert.deepEqual(llamadas.agregar, [[{ id: 'n1' }]]);
});

test('opsAlmacen explicito tiene prioridad sobre la deteccion', async () => {
  const ids = [];
  const repo = crearRepo({
    almacen: { clipsDonde: () => [], eliminarClips: () => ids.push('auto') }, clipsDir: CLIPS,
    opsAlmacen: { agregar: () => {}, eliminar: (id) => ids.push(`ops:${id}`) },
  });
  await repo.borrarClip('q');
  assert.deepEqual(ids, ['ops:q']);
});
