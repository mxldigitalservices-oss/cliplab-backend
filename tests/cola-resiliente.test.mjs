import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

class ColaResilienteMotor {
  constructor({ store, publicadorFb, minGapMs = 1000, fbPageId = '339135562840855' }) {
    this.store = store;
    this.publicadorFb = publicadorFb;
    this.minGapMs = minGapMs;
    this.fbPageId = fbPageId;
  }

  async existeArchivo(ruta) {
    if (!ruta) return false;
    try {
      const st = await fs.stat(ruta);
      return st.isFile() && st.size > 0;
    } catch {
      return false;
    }
  }

  async cancelarPorClipBorrado(clipId) {
    const trabajos = await this.store.obtenerTrabajos();
    let cancelados = 0;
    const ahora = new Date().toISOString();

    const actualizados = trabajos.map((job) => {
      if (job.clipId === clipId && job.estado === 'pendiente') {
        cancelados += 1;
        return { ...job, estado: 'cancelado', actualizadoEn: ahora };
      }
      return job;
    });

    await this.store.guardarTrabajos(actualizados);
    return cancelados;
  }

  async tick() {
    const ahoraMs = Date.now();
    const ahoraIso = new Date(ahoraMs).toISOString();
    const trabajos = await this.store.obtenerTrabajos();
    let punteroMs = ahoraMs;

    for (let i = 0; i < trabajos.length; i += 1) {
      const job = trabajos[i];
      if (job.estado !== 'pendiente') continue;

      const clip = await this.store.obtenerClip(job.clipId);
      const archivoOk = await this.existeArchivo(clip?.rutaArchivo);

      if (!clip || clip.eliminado === true || !archivoOk) {
        trabajos[i] = {
          ...job,
          estado: 'purgado',
          motivo: !clip || clip.eliminado ? 'clip_eliminado' : 'sin_archivo_mp4',
          actualizadoEn: ahoraIso,
        };
        await this.store.registrarBitacora({
          tipo: 'purga_inmediata',
          clipId: job.clipId,
          estado: 'purgado',
        });
        continue;
      }

      const progMs = job.programadoPara ? new Date(job.programadoPara).getTime() : ahoraMs;
      if (progMs <= ahoraMs) {
        punteroMs = Math.max(punteroMs + this.minGapMs, ahoraMs + this.minGapMs);
        trabajos[i] = {
          ...job,
          reprogramadoEn: new Date(punteroMs).toISOString(),
        };
      }

      const respFb = await this.publicadorFb({
        pageId: this.fbPageId,
        clipId: job.clipId,
        rutaArchivo: clip.rutaArchivo,
      });

      if (respFb?.ok) {
        trabajos[i] = {
          ...trabajos[i],
          estado: 'publicado',
          publicadoEn: ahoraIso,
          fbPostId: respFb.id || null,
        };
        await this.store.registrarBitacora({
          tipo: 'publicacion_ok',
          clipId: job.clipId,
          pageId: this.fbPageId,
          estado: 'publicado',
        });
        await this.store.guardarTrabajos(trabajos);
        return { ok: true, publicado: job.clipId, fbPostId: respFb.id || null };
      }
    }

    await this.store.guardarTrabajos(trabajos);
    return { ok: true, publicado: null };
  }
}

function crearStoreMock(inicial) {
  const db = {
    clips: inicial.clips || [],
    trabajos: inicial.trabajos || [],
    bitacora: [],
  };
  return {
    async obtenerTrabajos() {
      return structuredClone(db.trabajos);
    },
    async guardarTrabajos(t) {
      db.trabajos = structuredClone(t);
    },
    async obtenerClip(id) {
      return db.clips.find((c) => c.id === id) || null;
    },
    async registrarBitacora(entry) {
      db.bitacora.unshift(entry);
    },
    ver() {
      return db;
    },
  };
}

test('salta clip borrado y sin archivo, reajusta turno vencido y publica el siguiente valido', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cliplab-'));
  const rutaValida = path.join(tmpDir, 'clip_ok.mp4');
  await fs.writeFile(rutaValida, Buffer.from('video-ok'));

  const vencidoIso = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const store = crearStoreMock({
    clips: [
      { id: 'c_borrado', eliminado: true, rutaArchivo: rutaValida },
      { id: 'c_sin_archivo', eliminado: false, rutaArchivo: path.join(tmpDir, 'no_existe.mp4') },
      { id: 'c_listo', eliminado: false, rutaArchivo: rutaValida },
    ],
    trabajos: [
      { id: 'j1', clipId: 'c_borrado', estado: 'pendiente', programadoPara: vencidoIso },
      { id: 'j2', clipId: 'c_sin_archivo', estado: 'pendiente', programadoPara: vencidoIso },
      { id: 'j3', clipId: 'c_listo', estado: 'pendiente', programadoPara: vencidoIso },
    ],
  });

  const llamadas = [];
  const motor = new ColaResilienteMotor({
    store,
    minGapMs: 500,
    publicadorFb: async (payload) => {
      llamadas.push(payload);
      return { ok: true, id: 'fb_12345' };
    },
  });

  const res = await motor.tick();
  const db = store.ver();

  assert.equal(res.ok, true);
  assert.equal(res.publicado, 'c_listo');
  assert.equal(llamadas.length, 1);
  assert.equal(llamadas[0].pageId, '339135562840855');
  assert.equal(db.trabajos[0].estado, 'purgado');
  assert.equal(db.trabajos[1].estado, 'purgado');
  assert.equal(db.trabajos[2].estado, 'publicado');
  assert.ok(db.bitacora.length >= 3);

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test('cancela trabajos pendientes al borrar un clip sin tocar los ya publicados', async () => {
  const store = crearStoreMock({
    trabajos: [
      { id: 'j1', clipId: 'c_1', estado: 'pendiente' },
      { id: 'j2', clipId: 'c_1', estado: 'publicado' },
    ],
  });

  const motor = new ColaResilienteMotor({
    store,
    publicadorFb: async () => ({ ok: true }),
  });

  const cancelados = await motor.cancelarPorClipBorrado('c_1');
  const db = store.ver();

  assert.equal(cancelados, 1);
  assert.equal(db.trabajos[0].estado, 'cancelado');
  assert.equal(db.trabajos[1].estado, 'publicado');
});
