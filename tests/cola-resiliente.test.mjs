import assert from 'node:assert/strict';
import { test } from 'node:test';

function evaluarRitmoYEstado(trabajos, { minPorHora = 2, ahoraMs = Date.now() } = {}) {
  const haceUnaHoraMs = ahoraMs - 60 * 60 * 1000;
  const publicadosUltimaHora = trabajos.filter((j) => {
    if (j.estado !== 'publicado' || !j.publicadoEn) return false;
    const t = new Date(j.publicadoEn).getTime();
    return t >= haceUnaHoraMs && t <= ahoraMs;
  }).length;

  const hayFalloSinAtender = trabajos.some((j) => j.estado === 'fallido' && !j.reconocido);

  return {
    minPorHora,
    publicadosUltimaHora,
    cumpleMetaHora: publicadosUltimaHora >= minPorHora,
    estadoMotor: hayFalloSinAtender ? 'detenido_por_fallo' : 'activo',
    corriendoSolo: !hayFalloSinAtender,
  };
}

async function ejecutarSiguienteTurno(trabajos, publicarFn, { ahoraMs = Date.now() } = {}) {
  const bloqueado = trabajos.some((j) => j.estado === 'fallido' && !j.reconocido);
  if (bloqueado) {
    return { ok: false, motivo: 'fallo_previo_sin_atender', trabajos };
  }

  const idx = trabajos.findIndex((j) => j.estado === 'pendiente');
  if (idx === -1) {
    return { ok: true, motivo: 'sin_pendientes', trabajos };
  }

  const res = await publicarFn(trabajos[idx]);
  const copia = structuredClone(trabajos);

  if (!res?.ok) {
    copia[idx] = {
      ...copia[idx],
      estado: 'fallido',
      error: res?.error || 'error_publicacion',
      falloEn: new Date(ahoraMs).toISOString(),
      reconocido: false,
    };
    return { ok: false, motivo: 'fallo_en_publicacion', trabajos: copia };
  }

  copia[idx] = {
    ...copia[idx],
    estado: 'publicado',
    publicadoEn: new Date(ahoraMs).toISOString(),
  };
  return { ok: true, motivo: 'publicado', trabajos: copia };
}

test('si falla una publicacion, marca fallido y no sigue corriendo solo el siguiente turno', async () => {
  const ahoraMs = new Date('2026-11-29T10:00:00-04:00').getTime();
  let cola = [
    { id: 'v1', titulo: 'Clip 1', estado: 'pendiente' },
    { id: 'v2', titulo: 'Clip 2', estado: 'pendiente' },
  ];

  let intentos = 0;
  const r1 = await ejecutarSiguienteTurno(
    cola,
    async () => {
      intentos += 1;
      return { ok: false, error: 'Token o red con fallo' };
    },
    { ahoraMs }
  );
  cola = r1.trabajos;

  // Segundo intento sin atender el fallo debe bloquearse y no avanzar solo
  const r2 = await ejecutarSiguienteTurno(
    cola,
    async () => {
      intentos += 1;
      return { ok: true };
    },
    { ahoraMs: ahoraMs + 60_000 }
  );

  const estado = evaluarRitmoYEstado(r2.trabajos, { minPorHora: 2, ahoraMs: ahoraMs + 60_000 });

  assert.equal(r1.ok, false);
  assert.equal(r2.ok, false);
  assert.equal(intentos, 1);
  assert.equal(estado.estadoMotor, 'detenido_por_fallo');
  assert.equal(estado.corriendoSolo, false);
});

test('verifica ritmo minimo de 2 videos por hora cuando salen bien', async () => {
  const ahoraMs = new Date('2026-11-29T10:30:00-04:00').getTime();
  const cola = [
    { id: 'v1', estado: 'publicado', publicadoEn: new Date('2026-11-29T10:05:00-04:00').toISOString() },
    { id: 'v2', estado: 'publicado', publicadoEn: new Date('2026-11-29T10:25:00-04:00').toISOString() },
  ];

  const estado = evaluarRitmoYEstado(cola, { minPorHora: 2, ahoraMs });
  assert.equal(estado.publicadosUltimaHora, 2);
  assert.equal(estado.cumpleMetaHora, true);
  assert.equal(estado.estadoMotor, 'activo');
});
