import test from 'node:test';
import assert from 'node:assert/strict';
import { crearBuscadorYoutube, normalizarVideo, normalizarConsultas, OPCIONES_BUSQUEDA } from '../src/engine/captura-buscador.js';
import { crearCaptura } from '../src/engine/captura.js';
import { crearRepo } from '../src/engine/captura-repo.js';
import { crearBdFake, crearAlmacenFake } from './helpers-captura.js';

const crudos = [
  { id: { videoId: 'a1' }, snippet: { title: 'Gol', liveBroadcastContent: 'none' } },
  { videoId: 'b2', title: 'Directo', liveBroadcastContent: 'live' },
  { id: 'c3', titulo: 'Otro' },
  { nada: true },
];

test('normalizarVideo acepta las formas habituales y descarta invalidos', () => {
  assert.equal(normalizarVideo(crudos[0]).id, 'a1');
  assert.equal(normalizarVideo(crudos[1]).enVivo, true);
  assert.equal(normalizarVideo(crudos[2]).url, 'https://www.youtube.com/watch?v=c3');
  assert.equal(normalizarVideo(crudos[3]), null);
});

test('buscar en vivo devuelve solo directos y grabado excluye directos', async () => {
  const llamadas = [];
  const yt = { buscarVideosRecientes: async (o) => { llamadas.push(o); return crudos; } };
  const b = crearBuscadorYoutube(yt);
  assert.deepEqual((await b.buscar({ q: 'x', vivo: true, max: 5 })).map((v) => v.id), ['b2']);
  assert.deepEqual((await b.buscar({ q: 'x', vivo: false, max: 5 })).map((v) => v.id), ['a1', 'c3']);
  assert.equal(llamadas[0].eventType, 'live');
  assert.equal(llamadas[1].eventType, undefined);
  assert.deepEqual(llamadas[0], OPCIONES_BUSQUEDA({ q: 'x', vivo: true, max: 5, horasAtras: 48 }));
});

test('tendencias: contrato real {temas,maxPorTema,horasAtras} y usa palabrasCalientes o ranking', async () => {
  const sin = crearBuscadorYoutube({ buscarVideosRecientes: async () => [] });
  assert.equal(sin.tendencias, undefined);
  const llamadas = [];
  let resp = { palabrasCalientes: ['  final copa ', { palabra: 'liga' }, 'FINAL copa', ''], totalCandidatos: 9, ganador: 'x', ranking: ['otro'] };
  const con = crearBuscadorYoutube({
    buscarVideosRecientes: async () => [],
    triangularTendencias: async (o) => { llamadas.push(o); return resp; },
  }, { maxPorTema: 5, horasAtras: 24 });
  assert.deepEqual(await con.tendencias('deportes'), ['final copa', 'liga']);
  assert.deepEqual(llamadas[0], { temas: ['deportes'], maxPorTema: 5, horasAtras: 24 });
  resp = { palabrasCalientes: [], ranking: [{ palabra: 'gol' }, 'tabla'] };
  assert.deepEqual(await con.tendencias('deportes'), ['gol', 'tabla']);
  assert.deepEqual(normalizarConsultas(null), []);
});

test('falla claro si falta buscarVideosRecientes', () => {
  assert.throws(() => crearBuscadorYoutube({}), /buscarVideosRecientes/);
});

test('la captura antepone tendencias a las consultas fijas y tolera su fallo', async () => {
  const qs = [];
  const mk = (tendencias) => {
    const repo = crearRepo({ almacen: crearAlmacenFake(), bd: crearBdFake(), clipsDir: '/tmp/x' });
    return crearCaptura({
      repo, raices: ['/tmp/x'], rm: async () => {},
      buscador: { tendencias, async buscar({ q, vivo }) { qs.push(q); return vivo ? [] : []; } },
      descargador: {}, cortador: {}, evaluador: {},
    });
  };
  await mk(async () => ['tendencia uno']).capturarTematica('deportes');
  assert.equal(qs[0], 'tendencia uno');
  qs.length = 0;
  await mk(async () => { throw new Error('cuota'); }).capturarTematica('deportes');
  assert.equal(qs[0], 'resumen goles highlights');
});
