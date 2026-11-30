import test from 'node:test';
import assert from 'node:assert/strict';
import { aplicarDefectosAutomaticos, barrerClipsListos } from '../src/engine/barrido-cola.js';

test('defectos automaticos: con credenciales y sin valores se enciende; un valor explicito (off) se respeta', () => {
  const env = {};
  const d = aplicarDefectosAutomaticos(env, { instagram: true, facebook: false, crosspost: true });
  assert.equal(env.AUTO_PUBLICAR, 'instagram,facebook');
  assert.equal(env.PROG_AUTOARRANQUE, 'on');
  assert.deepEqual(Object.keys(d).sort(), ['AUTO_PUBLICAR', 'PROG_AUTOARRANQUE']);
  const off = { AUTO_PUBLICAR: 'off', PROG_AUTOARRANQUE: 'off' };
  assert.deepEqual(aplicarDefectosAutomaticos(off, { instagram: true }), {});
  assert.equal(off.AUTO_PUBLICAR, 'off');
  const sin = {};
  assert.deepEqual(aplicarDefectosAutomaticos(sin, {}), {});   // sin credenciales no se activa nada
});

function montar({ clips, jobs = [] }) {
  const encolados = [];
  const almacen = { clipsDonde: (pred) => clips.filter(pred) };
  const programador = { cargar: async () => {}, listar: () => jobs };
  const encolarClip = async (id) => { encolados.push(id); return { jobs: [{ id: 'j' + id, platforms: ['instagram'] }] }; };
  return { almacen, programador, encolarClip, encolados };
}
const listo = (id, extra = {}) => ({ id, estado: 'listo', url: '/clips/' + id + '.mp4', creadoEn: '2026-11-30T0' + id.slice(-1) + ':00:00Z', ...extra });
const ok = async () => ({ estado: 'ok' });

test('barrido: encola listos sin turno, del mas viejo al mas nuevo, sin duplicar ni tocar publicados/archivados/series/sin archivo', async () => {
  const { almacen, programador, encolarClip, encolados } = montar({
    clips: [listo('c5'), listo('c1'), listo('c2', { archivadoEn: 'x' }), listo('c3', { publicadoEn: 'x' }), listo('c4', { serie: { series_id: 's' } }),
      listo('c6'), listo('c7', { autoPublicar: { jobs: ['a'] } }), { ...listo('c8'), estado: 'procesando' }, listo('c9')],
    jobs: [{ id: 'jj', clipId: 'c6', status: 'published' }],
  });
  const r = await barrerClipsListos({ programador, almacen, env: { AUTO_PUBLICAR: 'instagram' }, encolarClip, estadoDeArchivo: async (c) => ({ estado: c.id === 'c9' ? 'no_existe' : 'ok' }) });
  assert.deepEqual(encolados, ['c1', 'c5']);
  assert.equal(r.encolados, 2);
  const r2 = await barrerClipsListos({ programador, almacen, env: { AUTO_PUBLICAR: 'off' }, encolarClip, estadoDeArchivo: ok });
  assert.equal(r2.motivo, 'auto-publicar-apagado');
});

test('barrido: respeta el tope de pendientes en cola', async () => {
  const jobs = Array.from({ length: 11 }, (_, i) => ({ id: 'q' + i, clipId: 'x' + i, status: 'queued' }));
  const { almacen, programador, encolarClip, encolados } = montar({ clips: [listo('c1'), listo('c2'), listo('c3')], jobs });
  await barrerClipsListos({ programador, almacen, env: { AUTO_PUBLICAR: 'instagram', BARRIDO_COLA_MAX: '12' }, encolarClip, estadoDeArchivo: ok });
  assert.deepEqual(encolados, ['c1']);
  const r = await barrerClipsListos({ programador, almacen, env: { AUTO_PUBLICAR: 'instagram', BARRIDO_COLA_MAX: '11' }, encolarClip, estadoDeArchivo: ok });
  assert.equal(r.motivo, 'cola-llena');
});
