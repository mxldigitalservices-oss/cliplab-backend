import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

process.env.LOG_LEVEL = 'error';
const raiz = await fs.mkdtemp(path.join(os.tmpdir(), 'cliplab-ritmo-'));
process.env.DATA_DIR = path.join(raiz, 'datos');
process.env.CLIPS_DIR = path.join(raiz, 'clips');
delete process.env.MONGODB_URI;
await fs.mkdir(process.env.CLIPS_DIR, { recursive: true });
test.after(() => fs.rm(raiz, { recursive: true, force: true }));

const { crearProgramador, leerConfigProgramador } = await import('../src/engine/programador.js');
const { construirCalendario } = await import('../src/engine/constancia.js');
const { cerrarClipPublicado } = await import('../src/engine/cierre-publicacion.js');

const MIN = 60000;
const local = (h, m = 0, dia = 4) => Date.UTC(2026, 2, dia, h + 4, m);   // UTC-4

test('config: ritmo fijo de 30 min por defecto; sin pausas largas, dias inactivos ni arranque aleatorio; PROG_RITMO_MIN=0 lo apaga', () => {
  const c = leerConfigProgramador({});
  assert.equal(c.ritmoMs, 30 * MIN);
  assert.equal(c.gapMinMs, 30 * MIN);
  assert.equal(c.gapMaxMs, 30 * MIN);
  assert.equal(c.probPausaLarga, 0);
  assert.equal(c.probDiaInactivo, 0);
  assert.equal(c.maxDiasInactivosSemana, 0);
  assert.equal(c.arranqueMaxMs, 0);
  assert.equal(c.enviosDiaMax, 30);          // 15 h de horario / 30 min
  assert.equal(c.maxPorVentana, 2);          // el tope duro sigue intacto
  assert.equal(leerConfigProgramador({ PROG_RITMO_MIN: '0' }).ritmoMs, 0);
  assert.equal(leerConfigProgramador({ PROG_ENVIOS_DIA_MAX: '6' }).enviosDiaMax, 6);   // un tope explicito se respeta
});

async function crear(t0) {
  const reloj = { ms: t0 };
  const salidas = [];
  const prog = crearProgramador({
    ahora: () => reloj.ms,
    azar: () => 0.5,
    rutaJson: path.join(raiz, 'prog-' + Math.random().toString(36).slice(2) + '.json'),
    mongoUri: '',
    publicar: async ({ plataformas }) => {
      salidas.push(reloj.ms);
      reloj.ms += 6 * MIN;   // publicar tarda 6 min: el siguiente turno cuenta desde el INICIO, no desde el fin
      return { ok: true, resultados: Object.fromEntries(plataformas.map((p) => [p, { ok: true, error: null, detalle: 'ok', timestamp: new Date(reloj.ms).toISOString(), transitorio: false }])) };
    },
    config: leerConfigProgramador({}),
  });
  return { prog, reloj, salidas };
}

test('cola de 6 clips: sale uno cada ~30 min (inicio a inicio), nunca amontonados ni mas de 2 por hora', async () => {
  const { prog, reloj, salidas } = await crear(local(9));
  await prog.cargar();
  for (let i = 0; i < 6; i++) await prog.encolar({ platforms: ['instagram'], rutaVideo: '/tmp/v' + i + '.mp4', descripcion: 'clip ' + i });
  for (let paso = 0; paso < 6 * 60 * 2; paso++) {   // 6 h en ciclos de 30 s
    reloj.ms += 30 * 1000;
    await prog.tick();
  }
  assert.equal(salidas.length, 6, 'salieron los 6');
  for (let i = 1; i < salidas.length; i++) {
    const dif = (salidas[i] - salidas[i - 1]) / MIN;
    assert.ok(dif >= 30 && dif <= 37, 'separacion ' + dif + ' min (solo la demora del reloj de 30 s)');
  }
  for (const t of salidas) assert.ok(salidas.filter((u) => u >= t && u <= t + 60 * MIN).length <= 2, 'mas de 2 en una hora');
});

test('proyectarCola: turnos "por ritmo" se ubican a 30 min uno del otro, en horario, y el calendario los muestra asi', async () => {
  const { prog, reloj } = await crear(local(19, 12));
  await prog.cargar();
  for (let i = 0; i < 5; i++) { await prog.encolar({ platforms: ['instagram'], rutaVideo: '/tmp/v' + i + '.mp4', descripcion: 'clip ' + i }); reloj.ms += 60 * 1000; }
  const proy = prog.proyectarCola();
  const horas = Object.values(proy).sort((a, b) => a - b);
  assert.equal(horas.length, 5);
  for (let i = 1; i < horas.length; i++) assert.ok(horas[i] - horas[i - 1] >= 30 * MIN, 'turnos pegados en la proyeccion');
  // el horario cierra a las 23:00: el 5to turno (>= 21:12) sigue hoy y nada se proyecta fuera de 08:00-23:00 locales
  for (const h of horas) { const hl = new Date(h - 4 * 3600000).getUTCHours(); assert.ok(hl >= 8 && hl < 23, 'fuera de horario: ' + hl); }
  const cal = construirCalendario(prog.listar(), { ahora: reloj.ms, utcOffsetHoras: -4, proyeccion: proy });
  assert.equal(cal.turnos.length, 5);
  assert.ok(cal.turnos.every((t) => t.proyectado === true));
  const horasCal = cal.turnos.map((t) => t.hora);
  assert.equal(new Set(horasCal).size, 5, 'horas distintas: ' + horasCal.join(','));
});

test('cerrarClipPublicado: archiva solo cuando el trabajo salio y ya no quedan turnos del mismo clip', () => {
  const llamadas = [];
  const almacen = { buscar: (id) => ({ id }), actualizar: (id, c) => llamadas.push(['act', id, c.estado]), archivar: (ids) => llamadas.push(['arch', ...ids]) };
  const jobs = [
    { id: 'a', clipId: 'c1', status: 'published' },
    { id: 'b', clipId: 'c1', status: 'queued' },
    { id: 'c', clipId: 'c2', status: 'published' },
    { id: 'd', clipId: 'c3', status: 'failed' },
  ];
  const programador = { obtener: (id) => jobs.find((j) => j.id === id) || null, listar: () => jobs };
  assert.deepEqual(cerrarClipPublicado({ programador, almacen, jobId: 'a' }), { cerrado: false, motivo: 'quedan-turnos' });
  assert.deepEqual(cerrarClipPublicado({ programador, almacen, jobId: 'd' }), { cerrado: false, motivo: 'no-publicado' });
  assert.deepEqual(cerrarClipPublicado({ programador, almacen, jobId: 'c' }), { cerrado: true });
  assert.deepEqual(llamadas, [['act', 'c2', 'publicado'], ['arch', 'c2']]);
});
