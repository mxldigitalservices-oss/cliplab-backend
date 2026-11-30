import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { crearCaptura } from '../src/engine/captura.js';
import { crearRepo } from '../src/engine/captura-repo.js';
import { crearBdFake, crearAlmacenFake } from './helpers-captura.js';

const CLIPS = path.resolve('/tmp/cl-test/clips');
const TMP = path.resolve('/tmp/cl-test/tmp');
const f = (n) => path.join(CLIPS, n);

// Mismo criterio que barrido-cola.js
const candidato = (conTurno = new Set()) => (c) =>
  c.estado === 'listo' && c.url && !c.archivadoEn && !c.publicadoEn && !c.serie && !conTurno.has(c.id);

function montar({ dur = 600, malos = [], items, listos = 0, frenado = false } = {}) {
  const almacen = crearAlmacenFake(Array.from({ length: listos }, (_, i) => ({ id: `p${i}`, estado: 'listo', url: `/clips/p${i}.mp4` })));
  const bd = crearBdFake();
  const repo = crearRepo({ almacen, bd, clipsDir: CLIPS });
  const borrados = [];
  const buscar = [];
  const captura = crearCaptura({
    repo, raices: [CLIPS, TMP], rm: async (r) => borrados.push(r),
    buscador: {
      estado: () => ({ frenado }),
      async buscar(a) { buscar.push(a); return a.vivo ? [] : (items || [{ id: 'v1', url: 'u1', titulo: 'T' }]); },
    },
    descargador: { async descargar({ url }) { return { archivo: path.join(TMP, `src-${url}.mp4`), duracion: dur }; } },
    cortador: { async cortar(_s, c) { return f(`cap-${c.fuenteId}-${c.indice}.mp4`); } },
    evaluador: { async evaluar(r) { return { ok: !malos.some((m) => r.includes(`-${m}.mp4`)), puntaje: 0.9 }; } },
  });
  return { almacen, bd, repo, captura, borrados, buscar };
}

test('clips creados cumplen el criterio de candidato de barrido-cola y viven en /clips/', async () => {
  const { almacen, captura } = montar({ malos: [1] });
  const r = await captura.capturarTematica('deportes');
  assert.equal(r.fuentes[0].creados, 3);
  assert.equal(r.fuentes[0].descartados, 1);
  const cand = almacen.clipsDonde(candidato());
  assert.equal(cand.length, 3);
  assert.ok(cand.every((c) => c.url.startsWith('/clips/cap-v1-') && c.url.endsWith('.mp4') && c.id && c.origen === 'captura'));
  assert.equal(almacen.clipsDonde(candidato(new Set([cand[0].id]))).length, 2);
});

test('borra el corte malo y el video fuente completo', async () => {
  const { captura, borrados } = montar({ malos: [1] });
  await captura.capturarTematica('deportes');
  assert.ok(borrados.includes(f('cap-v1-1.mp4')));
  assert.ok(borrados.includes(path.join(TMP, 'src-u1.mp4')));
});

test('no repite fuentes ya vistas', async () => {
  const { almacen, captura } = montar();
  await captura.capturarTematica('noticias');
  await captura.capturarTematica('noticias');
  assert.equal(almacen.clips.length, 4);
});

test('respeta freno de YouTube y contrapresion de cola', async () => {
  assert.equal((await montar({ frenado: true }).captura.capturarTematica('deportes')).omitido, 'youtube_frenado');
  const lleno = montar({ listos: 12 });
  assert.equal((await lleno.captura.capturarTematica('deportes')).omitido, 'cola_llena');
  assert.equal(lleno.buscar.length, 0);
});

test('tematica desconocida se omite', async () => {
  assert.equal((await montar().captura.capturarTematica('xyz')).omitido, 'tematica_desconocida');
});

test('enlace directo funciona y respeta force', async () => {
  const { almacen, captura } = montar();
  assert.equal((await captura.capturarEnlace({ url: 'https://y/1', id: 'e1' })).creados, 4);
  assert.ok(almacen.clips.every((c) => c.origen === 'enlace'));
  assert.equal((await captura.capturarEnlace({ url: 'https://y/1', id: 'e1' })).omitido, 'ya_vista');
  assert.equal((await captura.capturarEnlace({ url: 'https://y/1', id: 'e1', force: true })).creados, 4);
});

test('fuente corta: sin clips y queda marcada como vista', async () => {
  const { almacen, captura, repo } = montar({ dur: 30 });
  assert.equal((await captura.capturarEnlace({ url: 'https://y/2', id: 's' })).motivo, 'fuente_corta');
  assert.equal(almacen.clips.length, 0);
  assert.ok(await repo.fuenteVista('s'));
});

test('error de descarga: marca la fuente y no crea clips', async () => {
  const m = montar();
  const c2 = crearCaptura({
    repo: m.repo, raices: [CLIPS, TMP], rm: async () => {},
    buscador: { async buscar() { return []; } },
    descargador: { async descargar() { throw new Error('boom'); } }, cortador: {}, evaluador: {},
  });
  assert.equal((await c2.capturarEnlace({ url: 'https://y/3', id: 'x' })).motivo, 'error');
  assert.ok(await m.repo.fuenteVista('x'));
  assert.equal(m.almacen.clips.length, 0);
});

test('alCapturar se invoca solo si hubo clips y un fallo suyo no rompe', async () => {
  const m = montar();
  let n = 0;
  const c = crearCaptura({
    repo: m.repo, raices: [CLIPS, TMP], rm: async () => {}, alCapturar: async () => { n++; throw new Error('x'); },
    buscador: { async buscar() { return []; } },
    descargador: { async descargar() { return { archivo: path.join(TMP, 's.mp4'), duracion: 600 }; } },
    cortador: { async cortar(_s, k) { return f(`cap-z-${k.indice}.mp4`); } },
    evaluador: { async evaluar() { return { ok: true }; } },
  });
  assert.equal((await c.capturarEnlace({ url: 'https://y/4', id: 'z' })).creados, 4);
  assert.equal(n, 1);
});
