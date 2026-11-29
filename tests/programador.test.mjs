import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Programador } from '../src/engines/programador.js';

function crearStoreMock(estadoInicial) {
  let estado = {
    clips: estadoInicial.clips || [],
    colaProgramador: estadoInicial.colaProgramador || [],
    bitacora: estadoInicial.bitacora || [],
  };

  return {
    async leer() {
      return structuredClone(estado);
    },
    async actualizar(fn) {
      estado = await fn(structuredClone(estado));
      return structuredClone(estado);
    },
    async obtenerTrabajosProgramador() {
      return structuredClone(estado.colaProgramador);
    },
    async guardarTrabajosProgramador(trabajos) {
      estado.colaProgramador = structuredClone(trabajos);
      return structuredClone(estado.colaProgramador);
    },
    async obtenerClipPorId(clipId) {
      return estado.clips.find((c) => c.id === clipId || c.clipId === clipId) || null;
    },
    async agregarBitacora(entrada) {
      estado.bitacora.unshift(entrada);
      return entrada;
    },
    obtenerEstado() {
      return estado;
    },
  };
}

test('purga clip sin archivo/borrado, reajusta turno vencido y publica con respaldo en FAROL ALI DIA', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cliplab-test-'));
  const validVideoPath = path.join(tmpDir, 'clip_valido.mp4');
  await fs.writeFile(validVideoPath, Buffer.from('fake-mp4-content'));

  const ayerIso = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();

  const storeMock = crearStoreMock({
    clips: [
      { id: 'clip_valido', titulo: 'Noticia en vivo RD', rutaArchivo: validVideoPath },
      { id: 'clip_borrado', titulo: 'Clip eliminado', eliminado: true },
    ],
    colaProgramador: [
      {
        id: 'job_1',
        clipId: 'clip_borrado',
        redes: ['instagram', 'facebook'],
        estado: 'pendiente',
        programadoPara: ayerIso,
      },
      {
        id: 'job_2',
        clipId: 'clip_valido',
        redes: ['instagram', 'facebook'],
        estado: 'pendiente',
        programadoPara: ayerIso,
      },
    ],
  });

  const llamadasFb = [];
  const fbPublisherMock = {
    async publicarVideoPagina(payload) {
      llamadasFb.push(payload);
      return { ok: true, id: 'fb_post_999001' };
    },
  };

  const publicadorMock = {
    async publicarClip() {
      return { ok: false, facebook: { ok: false, error: 'reintentar_respaldo' } };
    },
  };

  const prog = new Programador({
    store: storeMock,
    publicador: publicadorMock,
    fbPublisher: fbPublisherMock,
    autoStart: false,
    minGapMs: 1000,
    fbPageId: '339135562840855',
  });

  const res = await prog.tick();
  const estadoFinal = storeMock.obtenerEstado();
  const jobBorrado = estadoFinal.colaProgramador.find((j) => j.id === 'job_1');
  const jobValido = estadoFinal.colaProgramador.find((j) => j.id === 'job_2');

  assert.equal(res.ok, true);
  assert.equal(jobBorrado.estado, 'purgado');
  assert.equal(jobValido.estado, 'publicado');
  assert.equal(llamadasFb.length, 1);
  assert.equal(llamadasFb[0].pageId, '339135562840855');
  assert.ok(estadoFinal.bitacora.length >= 2);

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test('cancelarTrabajosDeClip marca pendientes como cancelados al borrar un clip', async () => {
  const storeMock = crearStoreMock({
    clips: [{ id: 'clip_x', titulo: 'Prueba borrar' }],
    colaProgramador: [
      { id: 'job_x', clipId: 'clip_x', estado: 'pendiente' },
      { id: 'job_ya_pub', clipId: 'clip_x', estado: 'publicado' },
    ],
  });

  const prog = new Programador({ store: storeMock, autoStart: false });
  const cancelRes = await prog.cancelarTrabajosDeClip('clip_x', 'eliminado_desde_panel');
  const cola = storeMock.obtenerEstado().colaProgramador;

  assert.equal(cancelRes.cancelados, 1);
  assert.equal(cola.find((j) => j.id === 'job_x').estado, 'cancelado');
  assert.equal(cola.find((j) => j.id === 'job_ya_pub').estado, 'publicado');
});
