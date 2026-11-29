import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { crearProgramador } from '../src/engine/programador.js';
import { planificarHuecos } from '../src/engine/asistente-marketing.js';

const CFG_BASE = {
  utcOffsetHoras: -4,
  horaDesde: 9,
  horaHasta: 21,
  enviosDiaMax: 4,
  maxPorVentana: 2,
  gapMinMs: 15 * 60 * 1000,
  arranqueMaxMs: 0,
  maxDiasInactivosSemana: 0,
  probDiaInactivo: 0,
  enviosDiaMin: 1,
  gapMinMin: 15,
  gapMaxMin: 20,
  maxIntentos: 3,
  backoffBaseMs: 60000,
  backoffMaxMs: 600000,
  timeoutMs: 60000,
  autoprogramar: false,
  caducidadMs: 0,
  purgarInvalidos: true,
  reajustarVencidos: true,
  vencidoToleranciaMs: 60 * 60 * 1000,
  fallosNoConsumenCupo: true,
};

test('purga turnos sin clip/archivo, reajusta vencidos y cancela turnos al borrar clip', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cliplab-purga-'));
  const clipsDir = path.join(tmpDir, 'clips');
  await fs.mkdir(clipsDir, { recursive: true });
  const mp4Valido = path.join(clipsDir, 'clip-ok.mp4');
  await fs.writeFile(mp4Valido, 'fake-mp4-data');

  const ahora = Date.parse('2026-11-29T15:00:00.000Z'); // 11:00 AM RD (-04:00)
  let msActual = ahora;

  const prog = crearProgramador({
    rutaJson: path.join(tmpDir, 'cola.json'),
    mongoUri: null,
    ahora: () => msActual,
    config: CFG_BASE,
    validarTrabajo: async (job) => {
      if (job.clipId === 'clip-borrado') {
        return { ok: false, motivo: 'clip_eliminado', detalle: 'Clip eliminado' };
      }
      if (!job.rutaVideo) {
        return { ok: false, motivo: 'sin_video', detalle: 'Sin video' };
      }
      try {
        await fs.access(job.rutaVideo);
        return { ok: true, rutaVideo: job.rutaVideo };
      } catch {
        return { ok: false, motivo: 'archivo_no_disponible', detalle: 'Archivo ausente' };
      }
    },
    publicador: async () => ({ ok: true, resultados: { facebook: { ok: true, simulado: true } } }),
  });

  await prog.iniciar();

  await prog.encolar({
    clipId: 'clip-borrado',
    rutaVideo: path.join(clipsDir, 'borrado.mp4'),
    platforms: ['facebook'],
    scheduledAt: new Date(ahora + 10 * 60000).toISOString(),
  });

  await prog.encolar({
    clipId: 'clip-vencido',
    rutaVideo: mp4Valido,
    platforms: ['facebook'],
    scheduledAt: new Date(ahora - 4 * 3600000).toISOString(), // 4h vencido (> 60m tolerancia)
  });

  await prog.encolar({
    clipId: 'clip-a-borrar',
    rutaVideo: mp4Valido,
    platforms: ['facebook'],
    scheduledAt: new Date(ahora + 40 * 60000).toISOString(),
  });

  const purga = await prog.purgarInvalidos(ahora);
  assert.equal(purga.purgados.length, 1);
  assert.equal(purga.purgados[0].clipId, 'clip-borrado');

  await prog.reajustarVencidos(ahora, { motivo: 'vencido' });
  const jobVencido = prog.listar().find((j) => j.clipId === 'clip-vencido');
  assert.equal(jobVencido.status, 'queued');
  assert.ok(Date.parse(jobVencido.scheduledAt) >= ahora);
  assert.ok(jobVencido.fechaOriginal);
  assert.ok((jobVencido.reajustes || 0) >= 1);

  const cascada = await prog.cancelarDeClip('clip-a-borrar');
  assert.equal(cascada.cancelados.length, 1);
  const jobCancelado = prog.listar().find((j) => j.clipId === 'clip-a-borrar');
  assert.equal(jobCancelado.status, 'cancelled');

  const huecos = planificarHuecos({
    ahora,
    cantidad: 2,
    cfg: { utcOffsetHoras: -4, horaDesde: 9, horaHasta: 21, enviosDiaMax: 5, maxPorVentana: 2, gapMinMs: 15 * 60000 },
  });
  assert.equal(huecos.length, 2);
  assert.ok(huecos[1] - huecos[0] >= 15 * 60000);

  await prog.detener();
  await fs.rm(tmpDir, { recursive: true, force: true });
});
