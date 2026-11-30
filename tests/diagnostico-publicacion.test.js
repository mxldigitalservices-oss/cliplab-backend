import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

process.env.LOG_LEVEL = 'error';
process.env.PROG_RITMO_MIN = '0';   // fija el ritmo irregular clasico (el ritmo fijo tiene sus propias pruebas)
const raiz = await fs.mkdtemp(path.join(os.tmpdir(), 'cliplab-diag-'));
test.after(() => fs.rm(raiz, { recursive: true, force: true }));
const { crearProgramador } = await import('../src/engine/programador.js');
const { diagnosticarPublicacion, explicarMotivo } = await import('../src/engine/diagnostico-publicacion.js');

const local = (h, m = 0) => Date.UTC(2026, 2, 4, h + 4, m);   // hora de Republica Dominicana (UTC-4)

test('programador.motivoEspera: apagado -> fuera de horario -> sin pendientes -> listo -> pausa entre envios', async () => {
  let ms = local(7);
  const prog = crearProgramador({ rutaJson: path.join(raiz, 'p.json'), mongoUri: '', ahora: () => ms, azar: () => 0.99, publicar: async () => ({ resultados: { instagram: { ok: true } } }) });
  assert.equal(prog.motivoEspera().motivo, 'apagado');
  await prog.iniciar();
  assert.equal(prog.motivoEspera().motivo, 'fuera-de-horario');
  assert.match(explicarMotivo(prog.motivoEspera()), /Fuera de la ventana de publicacion \(8:00-23:00, UTC-4\)/);

  ms = local(14);
  assert.equal(prog.motivoEspera().motivo, 'sin-pendientes');
  await prog.encolar({ rutaVideo: '/tmp/clips/x.mp4', descripcion: 'd', platforms: ['instagram'] });
  const listo = prog.motivoEspera();
  assert.equal(listo.motivo, 'listo');
  assert.deepEqual(listo.enviosPorDia, { min: 1, max: 3 });
  assert.equal(listo.horario.utcOffsetHoras, -4);

  assert.equal((await prog.tick()).ejecutado, true);
  await prog.encolar({ rutaVideo: '/tmp/clips/y.mp4', descripcion: 'd', platforms: ['instagram'] });
  ms += 60_000;
  const despues = prog.motivoEspera();
  assert.ok(['espera-cadencia', 'cupo-diario'].includes(despues.motivo), despues.motivo);
  assert.match(explicarMotivo(despues), /Pausa aleatoria|Objetivo diario/);
  await prog.detener();
});

const fakes = ({ activo = true, enCola = 0, motivo = 'sin-pendientes', jobs = [], clips = [], ig = {}, fb = {}, ritmo = {} } = {}) => ({
  programador: {
    cargar: async () => {}, estado: () => ({ activo, enCola }), listar: () => jobs,
    motivoEspera: () => ({ motivo, horaLocal: 12, horario: { desde: 8, hasta: 23, utcOffsetHoras: -4 }, planHoy: { activo: true, objetivo: 2, ejecutados: 2, desde: null }, enviosPorDia: { min: 1, max: 3 }, cupoHorario: { usados: 0, maximo: 2 }, cadenciaMin: { gapMin: 15, gapMax: 50 }, proximaEjecucionMin: null, timeoutPublicacionMin: 10, maxIntentos: 4, ...ritmo }),
  },
  almacen: { snapshot: () => ({ clips }) },
  ig: { crosspostFacebookActivo: () => true, instagramConfigurado: () => true, baseUrlPublica: () => 'https://x.up.railway.app', ...ig },
  fb: { facebookConfigurado: () => true, facebookModo: () => 'auto', facebookDirectoForzado: () => false, ajustesRespaldo: () => ({ verificar: false }), ...fb },
});

test('diagnostico: sin AUTO_PUBLICAR, programador apagado y sin URL publica -> 3 errores accionables', async () => {
  const d = fakes({ activo: false, motivo: 'apagado', enCola: 2, ig: { baseUrlPublica: () => '' } });
  const r = await diagnosticarPublicacion({ env: {}, ...d });
  assert.equal(r.ok, false);
  const errores = r.hallazgos.filter((h) => h.nivel === 'error').map((h) => h.mensaje);
  assert.ok(errores.some((m) => /AUTO_PUBLICAR esta vacio/.test(m)));
  assert.ok(errores.some((m) => /programador esta apagado/.test(m)));
  assert.ok(errores.some((m) => /PUBLIC_BASE_URL/.test(m)));
  assert.deepEqual(r.disparadores.AUTO_PUBLICAR, []);
  assert.ok(!JSON.stringify(r).match(/EAA|token/i), 'no expone secretos');
});

test('diagnostico: cadena completa pero el ritmo del programador retiene trabajos -> lo explica', async () => {
  const jobs = [{ id: 'j1', clipId: 'c1', platforms: ['instagram', 'facebook'], status: 'queued', scheduledAt: '2026-03-04T15:00:00Z', creadoEn: '2026-03-04T15:00:00Z', attempts: 0, resultados: {} }];
  const clips = [{ id: 'c1', estado: 'listo', autoPublicar: { redes: ['instagram', 'facebook'], jobs: ['j1'], errores: 0 } }, { id: 'c2', estado: 'listo' }];
  const d = fakes({ enCola: 3, motivo: 'cupo-diario', jobs, clips });
  const r = await diagnosticarPublicacion({ env: { AUTO_PUBLICAR: 'instagram,facebook', PROG_AUTOARRANQUE: 'on' }, ...d });
  assert.equal(r.ok, true);
  assert.match(r.resumen, /Objetivo diario cumplido: 2 de 2 envios/);
  assert.ok(r.hallazgos.some((h) => h.nivel === 'aviso' && /1-3 envios al dia/.test(h.mensaje)), 'avisa del ritmo por defecto');
  assert.ok(r.hallazgos.some((h) => h.nivel === 'aviso' && /nunca pasaron por la autopublicacion/.test(h.mensaje)));
  assert.equal(r.disparadores.facebookModo, 'respaldo');
  assert.equal(r.trabajos[0].plataformas.join(), 'instagram,facebook');
});

test('diagnostico: avisa de FB_PUBLICAR_DIRECTO=off (sin Plan B) y de trabajos fallidos', async () => {
  const jobs = [{ id: 'j9', clipId: 'c1', platforms: ['instagram'], status: 'failed', scheduledAt: '2026-03-04T15:00:00Z', creadoEn: '2026-03-04T15:00:00Z', attempts: 4, resultados: { instagram: { ok: false, error: 'Instagram: token invalido', codigo: 'TOKEN_INVALIDO', transitorio: false } } }];
  const d = fakes({ jobs, fb: { facebookModo: () => 'off' } });
  const r = await diagnosticarPublicacion({ env: { AUTO_PUBLICAR: 'instagram', PROG_AUTOARRANQUE: 'on' }, ...d });
  assert.ok(r.hallazgos.some((h) => /sin Plan B/.test(h.mensaje)));
  assert.ok(r.hallazgos.some((h) => h.nivel === 'error' && /fallaron definitivamente.*token invalido/.test(h.mensaje)));
  assert.equal(r.ok, false);
});
