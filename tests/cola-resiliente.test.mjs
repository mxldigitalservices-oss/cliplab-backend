import assert from 'node:assert/strict';
import { test } from 'node:test';

function formatearTimeCode(msRestantes) {
  const totalSeg = Math.max(0, Math.floor(msRestantes / 1000));
  const horas = String(Math.floor(totalSeg / 3600)).padStart(2, '0');
  const minutos = String(Math.floor((totalSeg % 3600) / 60)).padStart(2, '0');
  const segundos = String(totalSeg % 60).padStart(2, '0');
  return `${horas}:${minutos}:${segundos}`;
}

function construirAgendaCola(trabajos, { ahoraMs = Date.now(), intervaloMs = 15 * 60 * 1000 } = {}) {
  let cursorMs = ahoraMs;

  return trabajos.map((job, idx) => {
    const baseMs = job.programadoPara ? new Date(job.programadoPara).getTime() : cursorMs + intervaloMs;
    const horaSalidaMs = Math.max(cursorMs + (idx === 0 ? 0 : intervaloMs), baseMs);
    cursorMs = horaSalidaMs;

    const restanteMs = Math.max(0, horaSalidaMs - ahoraMs);
    const fechaSalida = new Date(horaSalidaMs);

    return {
      ...job,
      horaPublicacion: fechaSalida.toLocaleTimeString('es-DO', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      }),
      horaPublicacionIso: fechaSalida.toISOString(),
      restanteMs,
      timeCode: formatearTimeCode(restanteMs),
      ritmoMinutos: Math.round(intervaloMs / 60000),
    };
  });
}

test('calcula hora de publicacion, ritmo y time code restante para cada clip en cola', () => {
  const baseAhora = new Date('2026-11-29T05:37:00-04:00').getTime();
  const cola = [
    { id: 'c1', titulo: 'Clip 1', programadoPara: new Date('2026-11-29T09:26:00-04:00').toISOString() },
    { id: 'c2', titulo: 'Clip 2', programadoPara: new Date('2026-11-29T09:29:00-04:00').toISOString() },
  ];

  const agenda = construirAgendaCola(cola, { ahoraMs: baseAhora, intervaloMs: 3 * 60 * 1000 });

  assert.equal(agenda.length, 2);
  assert.equal(agenda[0].timeCode, '03:49:00');
  assert.equal(agenda[1].timeCode, '03:52:00');
  assert.equal(agenda[0].ritmoMinutos, 3);
  assert.ok(agenda[0].horaPublicacion.includes('9:26') || agenda[0].horaPublicacion.includes('09:26'));
});
