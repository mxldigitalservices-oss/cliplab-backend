import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const raiz = await fs.mkdtemp(path.join(os.tmpdir(), 'cliplab-diag-'));
process.env.TMP_DIR = path.join(raiz, 'tmp');
process.env.DATA_DIR = path.join(raiz, 'datos');
process.env.CLIPS_DIR = path.join(raiz, 'clips');
process.env.LOG_LEVEL = 'error';
delete process.env.MONGODB_URI;

const D = await import('../src/engine/autodiagnostico.js');
const { crearProgramador } = await import('../src/engine/programador.js');

const MIN = 60000;
const AHORA = Date.UTC(2026, 10, 28, 18, 0, 0);
const iso = (ms) => new Date(ms).toISOString();
const job = (extra = {}) => ({ id: 'j1', status: 'published', attempts: 1, platforms: ['instagram', 'facebook'], descripcion: 'Un texto para el reel', etiquetas: ['#a'], resultados: {}, ...extra });

// Dobles de los clientes oficiales: registran cada pregunta para comprobar que solo se LEE.
function metas({ ig = {}, fb = {} } = {}) {
  const preguntas = [];
  return {
    preguntas,
    ig: { configurado: () => ig.configurado ?? true, verificar: async (p) => { preguntas.push(['ig.verificar', p]); return ig.verificar ? ig.verificar(p) : { estado: 'encontrado', mediaId: p.mediaId, permalink: 'https://www.instagram.com/reel/ok/' }; } },
    fb: {
      configurado: () => fb.configurado ?? true,
      verificar: async (p) => { preguntas.push(['fb.verificar', p]); return fb.verificar ? fb.verificar(p) : { estado: 'encontrado', videoId: p.videoId, videoStatus: 'ready', permalink: 'https://www.facebook.com/reel/ok' }; },
      verificarReenvio: async (p) => { preguntas.push(['fb.reenvio', p]); return fb.reenvio ? fb.reenvio(p) : { estado: 'encontrado', videoId: '777', permalink: 'https://www.facebook.com/reel/777' }; },
    },
  };
}
const diag = (red, resultado, m, extra = {}) => D.diagnosticarResultado({ red, job: job(extra.job), resultado, ahora: extra.ahora ?? AHORA, ig: m.ig, fb: m.fb });
const okIg = { ok: true, codigo: 'OK', mediaId: '18000000000000001', timestamp: iso(AHORA - 2 * MIN), intento: 1 };

// ------------------------------------------------------------------ Instagram
test('Instagram publicado y presente en la red -> confirmado, con fecha/hora de verificacion y enlace', async () => {
  const m = metas();
  const d = await diag('instagram', okIg, m);
  assert.equal(d.estado, 'confirmado');
  assert.equal(d.cumplio, true);
  assert.equal(d.nivel, 'ok');
  assert.equal(d.verificadoEn, iso(AHORA));
  assert.equal(d.permalink, 'https://www.instagram.com/reel/ok/');
  assert.equal(d.id_red, '18000000000000001');
  assert.deepEqual(m.preguntas, [['ig.verificar', { mediaId: '18000000000000001' }]]);
});

test('Instagram: el publicador dijo OK pero la red no tiene el medio -> no_encontrado (no cumplio)', async () => {
  const d = await diag('instagram', okIg, metas({ ig: { verificar: async () => ({ estado: 'no_encontrado', motivo: 'Object does not exist' }) } }));
  assert.equal(d.estado, 'no_encontrado');
  assert.equal(d.cumplio, false);
  assert.equal(d.nivel, 'mal');
  assert.match(d.resumen, /Instagram no encuentra el medio 18000000000000001/);
});

test('Instagram: sin poder preguntar (token/red/permisos) o sin acceso oficial -> sin_verificar, NUNCA no_encontrado', async () => {
  const caido = await diag('instagram', okIg, metas({ ig: { verificar: async () => ({ estado: 'inconcluso', motivo: 'ECONNRESET', codigo: 'RED' }) } }));
  assert.equal(caido.estado, 'sin_verificar');
  assert.equal(caido.cumplio, null);
  const sinAcceso = await diag('instagram', okIg, metas({ ig: { configurado: false } }));
  assert.equal(sinAcceso.estado, 'sin_verificar');
  assert.match(sinAcceso.resumen, /Sin acceso oficial de Instagram/);
  const porCookies = await diag('instagram', { ok: true, timestamp: iso(AHORA) }, metas());
  assert.equal(porCookies.estado, 'sin_verificar', 'sin id de medio no hay nada que consultar');
});

test('modo de prueba (simulado): no se consulta nada ni se da por confirmado', async () => {
  const m = metas();
  const d = await diag('instagram', { ...okIg, simulado: true }, m);
  assert.equal(d.estado, 'sin_verificar');
  assert.deepEqual(m.preguntas, []);
});

test('Instagram fallido: fallo con el motivo real; si el programador lo reintentara -> reintento', async () => {
  const r = { ok: false, error: 'Meta no pudo procesar el video', codigo: 'MEDIA_INVALIDA', transitorio: false, intento: 2, timestamp: iso(AHORA) };
  const f = await diag('instagram', r, metas(), { job: { status: 'failed', attempts: 2 } });
  assert.equal(f.estado, 'fallo');
  assert.equal(f.cumplio, false);
  assert.match(f.resumen, /No se publico: Meta no pudo procesar el video/);
  assert.equal(f.codigo, 'MEDIA_INVALIDA');
  const re = await diag('instagram', { ...r, transitorio: true }, metas(), { job: { status: 'queued', attempts: 1 } });
  assert.equal(re.estado, 'reintento');
  assert.equal(re.cumplio, null);
});

// ------------------------------------------------------------------ Facebook
test('Facebook directo en la Pagina: video listo -> confirmado; procesando -> procesando; rechazado -> no_encontrado', async () => {
  const r = { ok: true, codigo: 'OK', videoId: '9988776655', timestamp: iso(AHORA - MIN), intento: 1 };
  assert.equal((await diag('facebook', r, metas())).estado, 'confirmado');
  const proc = await diag('facebook', r, metas({ fb: { verificar: async (p) => ({ estado: 'encontrado', videoId: p.videoId, videoStatus: 'processing' }) } }));
  assert.equal(proc.estado, 'procesando');
  assert.equal(proc.cumplio, null);
  const mal = await diag('facebook', r, metas({ fb: { verificar: async (p) => ({ estado: 'encontrado', videoId: p.videoId, videoStatus: 'error' }) } }));
  assert.equal(mal.estado, 'no_encontrado');
  const borrado = await diag('facebook', r, metas({ fb: { verificar: async () => ({ estado: 'no_encontrado', motivo: 'no existe' }) } }));
  assert.equal(borrado.estado, 'no_encontrado');
  const sinToken = await diag('facebook', r, metas({ fb: { configurado: false } }));
  assert.equal(sinToken.estado, 'sin_verificar');
});

test('Facebook por RESPALDO EN CASCADA: Instagram fallo, entro el Plan B y el video esta en la Pagina -> confirmado_respaldo', async () => {
  const r = { ok: true, codigo: 'OK', via: 'respaldo', motivoRespaldo: 'Instagram fallo (LIMITE_PUBLICACION)', videoId: '5551234567', timestamp: iso(AHORA - MIN), intento: 1 };
  const d = await diag('facebook', r, metas());
  assert.equal(d.estado, 'confirmado_respaldo');
  assert.equal(d.respaldo, true);
  assert.equal(d.cumplio, true);
  assert.equal(d.nivel, 'aviso', 'salio, pero conviene saber que Instagram fallo');
  assert.match(d.resumen, /Entro el respaldo en cascada: Instagram fallo \(Instagram fallo \(LIMITE_PUBLICACION\)\)/);
  assert.equal(d.motivoRespaldo, 'Instagram fallo (LIMITE_PUBLICACION)');
  const noEsta = await diag('facebook', r, metas({ fb: { verificar: async () => ({ estado: 'no_encontrado' }) } }));
  assert.equal(noEsta.estado, 'no_encontrado');
  const tambienFallo = await diag('facebook', { ok: false, via: 'respaldo', error: 'token de Pagina vencido', transitorio: false }, metas(), { job: { status: 'failed' } });
  assert.equal(tambienFallo.estado, 'fallo');
  assert.equal(tambienFallo.respaldo, true);
  assert.match(tambienFallo.resumen, /tampoco publico en Facebook/);
});

test('Facebook por REENVIO de Instagram: aparece -> confirmado_reenvio; aun no -> procesando; pasada la gracia -> no_encontrado', async () => {
  const r = { ok: true, codigo: 'CROSSPOST', verificado: false, timestamp: iso(AHORA - 2 * MIN), intento: 1 };
  const ve = await diag('facebook', r, metas());
  assert.equal(ve.estado, 'confirmado_reenvio');
  assert.equal(ve.id_red, '777');
  const m = metas({ fb: { reenvio: async () => ({ estado: 'no_encontrado' }) } });
  const aun = await diag('facebook', r, m);
  assert.equal(aun.estado, 'procesando');
  assert.deepEqual(m.preguntas[0][1].desde, AHORA - 2 * MIN);
  assert.match(m.preguntas[0][1].caption, /Un texto para el reel/);
  const tarde = await diag('facebook', { ...r, timestamp: iso(AHORA - 40 * MIN) }, metas({ fb: { reenvio: async () => ({ estado: 'no_encontrado' }) } }));
  assert.equal(tarde.estado, 'no_encontrado');
  assert.equal(tarde.cumplio, false);
  assert.match(tarde.resumen, /el reenvio NO aparecio en la Pagina.*el respaldo no entro/);
  const ilegible = await diag('facebook', r, metas({ fb: { reenvio: async () => ({ estado: 'inconcluso', motivo: 'sin pages_read_engagement' }) } }));
  assert.equal(ilegible.estado, 'sin_verificar');
  const sinToken = await diag('facebook', r, metas({ fb: { configurado: false } }));
  assert.equal(sinToken.estado, 'sin_verificar');
});

test('Facebook reenvio ya verificado al publicar (tiene videoId): se re-comprueba el video concreto', async () => {
  const m = metas();
  const d = await diag('facebook', { ok: true, codigo: 'CROSSPOST', verificado: true, videoId: '4443332221', timestamp: iso(AHORA - MIN), intento: 1 }, m);
  assert.equal(d.estado, 'confirmado_reenvio');
  assert.deepEqual(m.preguntas, [['fb.verificar', { videoId: '4443332221' }]]);
});

test('nunca lanza: un cliente que revienta deja sin_verificar con el motivo', async () => {
  const roto = { ig: { configurado: () => true, verificar: async () => { throw new Error('boom'); } }, fb: metas().fb };
  const d = await D.diagnosticarResultado({ red: 'instagram', job: job(), resultado: okIg, ahora: AHORA, ig: roto.ig, fb: roto.fb });
  assert.equal(d.estado, 'sin_verificar');
  assert.match(d.resumen, /boom/);
});

test('cada diagnostico trae estado conocido, nivel y fecha/hora de verificacion', async () => {
  const m = metas();
  const casos = [['instagram', okIg], ['facebook', { ok: true, codigo: 'CROSSPOST', timestamp: iso(AHORA) }], ['facebook', { ok: false, error: 'x' }], ['tiktok', { ok: true }]];
  for (const [red, r] of casos) {
    const d = await diag(red, r, m);
    assert.ok(D.ESTADOS_DIAGNOSTICO.includes(d.estado), d.estado);
    assert.ok(['ok', 'aviso', 'mal'].includes(d.nivel));
    assert.equal(d.verificadoEn, iso(AHORA));
  }
});

// ------------------------------------------------------------------ cuando volver a mirar
test('necesitaDiagnostico: nuevo intento, procesando cada minuto, sin_verificar espaciado y limitado; lo confirmado no se repite', () => {
  const r = { ok: true, intento: 1 };
  const con = (d, extra = {}) => job({ resultados: { instagram: r }, diagnostico: d ? { instagram: d } : undefined, ...extra });
  assert.equal(D.necesitaDiagnostico(job({ resultados: {} }), 'instagram', AHORA), false, 'sin resultado no hay que verificar');
  assert.equal(D.necesitaDiagnostico(con(null), 'instagram', AHORA), true, 'nunca verificado');
  assert.equal(D.necesitaDiagnostico(con({ estado: 'confirmado', intento: 1, verificadoEn: iso(AHORA - 99 * MIN) }), 'instagram', AHORA), false);
  assert.equal(D.necesitaDiagnostico(con({ estado: 'fallo', intento: 1, verificadoEn: iso(AHORA - 99 * MIN) }), 'instagram', AHORA), false);
  assert.equal(D.necesitaDiagnostico(con({ estado: 'confirmado', intento: 0, verificadoEn: iso(AHORA) }), 'instagram', AHORA), true, 'hubo otro intento: se verifica de nuevo');
  assert.equal(D.necesitaDiagnostico(con({ estado: 'procesando', intento: 1, verificadoEn: iso(AHORA - 30000), verificaciones: 1 }), 'instagram', AHORA), false, 'muy reciente');
  assert.equal(D.necesitaDiagnostico(con({ estado: 'procesando', intento: 1, verificadoEn: iso(AHORA - 2 * MIN), verificaciones: 1 }), 'instagram', AHORA), true);
  assert.equal(D.necesitaDiagnostico(con({ estado: 'procesando', intento: 1, verificadoEn: iso(AHORA - 2 * MIN), verificaciones: 20 }), 'instagram', AHORA), false, 'tope de consultas');
  assert.equal(D.necesitaDiagnostico(con({ estado: 'sin_verificar', intento: 1, verificadoEn: iso(AHORA - 10 * MIN), verificaciones: 1 }), 'instagram', AHORA), false);
  assert.equal(D.necesitaDiagnostico(con({ estado: 'sin_verificar', intento: 1, verificadoEn: iso(AHORA - 31 * MIN), verificaciones: 1 }), 'instagram', AHORA), true);
  assert.equal(D.necesitaDiagnostico(con({ estado: 'sin_verificar', intento: 1, verificadoEn: iso(AHORA - 31 * MIN), verificaciones: 4 }), 'instagram', AHORA), false);
  assert.equal(D.necesitaDiagnostico(con({ estado: 'reintento', intento: 1, verificadoEn: iso(AHORA) }, { status: 'queued' }), 'instagram', AHORA), false);
  assert.equal(D.necesitaDiagnostico(con({ estado: 'reintento', intento: 1, verificadoEn: iso(AHORA) }, { status: 'published' }), 'instagram', AHORA), true);
});

// ------------------------------------------------------------------ ciclo completo con el programador real
const ok = (plataformas, extra = {}) => ({ ok: true, resultados: Object.fromEntries(plataformas.map((p) => [p, { ok: true, error: null, detalle: 'ok', transitorio: false, timestamp: new Date().toISOString(), ...(extra[p] || {}) }])) });
let n = 0;
async function crear({ publicar, t0 = Date.UTC(2026, 10, 16, 12, 0, 0) } = {}) {
  const reloj = { ms: t0 };
  const prog = crearProgramador({ ahora: () => reloj.ms, azar: () => 0.5, publicar, rutaJson: path.join(raiz, 'p' + ++n + '.json'), mongoUri: '' });
  await prog.cargar();
  return { prog, reloj };
}

test('ciclo: el barrido verifica lo publicado, guarda el diagnostico en el trabajo (con fecha/hora) y no repite lo ya confirmado', async () => {
  const { prog, reloj } = await crear({ publicar: async (s) => ok(s.plataformas, { instagram: { mediaId: '18000000000000042', intento: 1 } }) });
  const j = await prog.encolar({ rutaVideo: '/tmp/a.mp4', platforms: ['instagram'], scheduledAt: new Date(reloj.ms - 1000).toISOString(), descripcion: 'x', publication_code: 'pub_ciclo1' });
  await prog.iniciar();
  for (let i = 0; i < 400 && (await prog.obtener(j.id)).status !== 'published'; i++) { reloj.ms += 60000; await prog.tick(); }
  assert.equal((await prog.obtener(j.id)).status, 'published');
  await prog.detener();

  const m = metas();
  const auto = D.crearAutodiagnostico({ programador: prog, ig: m.ig, fb: m.fb, ahora: () => reloj.ms, intervaloMs: 60000 });
  const r1 = await auto.barrer();
  assert.equal(r1.ok, true);
  assert.equal(r1.diagnosticados, 1);
  const guardado = (await prog.obtener(j.id)).diagnostico.instagram;
  assert.equal(guardado.estado, 'confirmado');
  assert.equal(guardado.verificadoEn, new Date(reloj.ms).toISOString());
  assert.equal(guardado.verificaciones, 1);
  assert.equal(guardado.intento, 1);

  const r2 = await auto.barrer();
  assert.equal(r2.diagnosticados, 0, 'lo confirmado no se vuelve a consultar');
  assert.equal(m.preguntas.length, 1);
  const r3 = await auto.barrer({ jobId: j.id, forzar: true });
  assert.equal(r3.diagnosticados, 1, 'a demanda se fuerza');
  assert.equal((await prog.obtener(j.id)).diagnostico.instagram.verificaciones, 2);
});

test('ciclo: un reenvio que aun no aparece queda "procesando" y se resuelve en un barrido posterior; no se republica nada', async () => {
  const publicados = [];
  const { prog, reloj } = await crear({ publicar: async (s) => { publicados.push(s.plataformas.join('+')); return ok(s.plataformas, { instagram: { mediaId: '18000000000000043' }, facebook: { codigo: 'CROSSPOST' } }); } });
  const j = await prog.encolar({ rutaVideo: '/tmp/a.mp4', platforms: ['instagram', 'facebook'], scheduledAt: new Date(reloj.ms - 1000).toISOString(), descripcion: 'reenvio' });
  await prog.iniciar();
  for (let i = 0; i < 400 && (await prog.obtener(j.id)).status !== 'published'; i++) { reloj.ms += 60000; await prog.tick(); }
  await prog.detener();
  let aparece = false;
  const m = metas({ fb: { reenvio: async () => (aparece ? { estado: 'encontrado', videoId: '888', permalink: 'https://www.facebook.com/reel/888' } : { estado: 'no_encontrado' }) } });
  const auto = D.crearAutodiagnostico({ programador: prog, ig: m.ig, fb: m.fb, ahora: () => reloj.ms });
  await auto.barrer();
  let d = (await prog.obtener(j.id)).diagnostico;
  assert.equal(d.instagram.estado, 'confirmado');
  assert.equal(d.facebook.estado, 'procesando');
  aparece = true;
  reloj.ms += 2 * 60000;
  await auto.barrer();
  d = (await prog.obtener(j.id)).diagnostico;
  assert.equal(d.facebook.estado, 'confirmado_reenvio');
  assert.equal(d.facebook.verificaciones, 2);
  assert.deepEqual(publicados, ['instagram+facebook'], 'el autodiagnostico solo lee: nunca publica');
});

test('registrarDiagnostico: trabajo inexistente -> null; el diagnostico previo pasa al historial acotado', async () => {
  const { prog } = await crear({ publicar: async (s) => ok(s.plataformas) });
  assert.equal(await prog.registrarDiagnostico('no-existe', 'instagram', { estado: 'confirmado' }), null);
  const j = await prog.encolar({ rutaVideo: '/tmp/a.mp4', platforms: ['instagram'], descripcion: 'x' });
  for (let i = 0; i < 13; i++) await prog.registrarDiagnostico(j.id, 'instagram', { estado: i % 2 ? 'procesando' : 'sin_verificar', verificadoEn: new Date(1700000000000 + i * 1000).toISOString() });
  const v = await prog.obtener(j.id);
  assert.equal(v.diagnostico.instagram.verificaciones, 13);
  assert.equal(v.diagnosticoHistorial.length, 10);
});

test('registrarEnvioDirecto: deja constancia (trabajo cerrado + historial con codigo y hora exacta) y el codigo ya no se reprograma', async () => {
  const { prog, reloj } = await crear({ publicar: async (s) => ok(s.plataformas) });
  const marca = new Date(reloj.ms).toISOString();
  const j = await prog.registrarEnvioDirecto({
    clipId: 'clip_directo', plataformas: ['instagram', 'facebook'], publication_code: 'pub_directo1', descripcion: 'directo',
    resultados: { instagram: { ok: true, mediaId: '18000000000000050', timestamp: marca }, facebook: { ok: false, error: 'token', transitorio: false, timestamp: marca } },
  });
  assert.equal(j.status, 'failed');
  assert.equal(j.origen, 'directo');
  assert.equal(j.publication_code, 'pub_directo1');
  assert.equal(j.resultados.instagram.timestamp, marca);
  const h = prog.historial(1)[0];
  assert.equal(h.origen, 'directo');
  assert.equal(h.publication_code, 'pub_directo1');
  assert.deepEqual(Object.keys(h.resultados).sort(), ['facebook', 'instagram']);
  assert.ok(prog.consultarCodigo('pub_directo1').plataformas.instagram, 'Instagram quedo registrada como publicada');
  assert.equal(prog.consultarCodigo('pub_directo1').plataformas.facebook, undefined, 'Facebook fallo: sigue pendiente');
  await assert.rejects(prog.encolar({ rutaVideo: '/tmp/a.mp4', platforms: ['instagram'], publication_code: 'pub_directo1' }), (e) => e.codigo === 'YA_PUBLICADO');
  assert.equal((await prog.listar({ status: 'queued' })).length, 0, 'no encola nada por su cuenta');
  assert.equal(await prog.registrarEnvioDirecto({ plataformas: ['whatsapp'], resultados: {} }), null);
});

test('registrarEnvioDirecto: un resultado simulado (modo de prueba) no bloquea el codigo', async () => {
  const { prog, reloj } = await crear({ publicar: async (s) => ok(s.plataformas) });
  await prog.registrarEnvioDirecto({ clipId: 'c_seco', plataformas: ['instagram'], publication_code: 'pub_seco1', resultados: { instagram: { ok: true, simulado: true, timestamp: new Date(reloj.ms).toISOString() } } });
  assert.equal(prog.consultarCodigo('pub_seco1'), null);
});

test('gancho alTerminar: avisa tras cada envio y un gancho roto no afecta a la publicacion', async () => {
  const avisos = [];
  const { prog, reloj } = await crear({ publicar: async (s) => ok(s.plataformas) });
  prog.alTerminar((e) => { avisos.push(e); throw new Error('gancho roto'); });
  const j = await prog.encolar({ rutaVideo: '/tmp/a.mp4', platforms: ['instagram'], scheduledAt: new Date(reloj.ms - 1000).toISOString(), descripcion: 'g' });
  await prog.iniciar();
  for (let i = 0; i < 400 && (await prog.obtener(j.id)).status !== 'published'; i++) { reloj.ms += 60000; await prog.tick(); }
  await prog.detener();
  await new Promise((r) => setImmediate(r));
  assert.equal((await prog.obtener(j.id)).status, 'published');
  assert.deepEqual(avisos, [{ jobId: j.id, status: 'published' }]);
});

test('crearAutodiagnostico: DIAG_AUTO=off no arranca el temporizador; barridos simultaneos no se pisan', async () => {
  const { prog } = await crear({ publicar: async (s) => ok(s.plataformas) });
  const apagado = D.crearAutodiagnostico({ programador: prog, env: { DIAG_AUTO: 'off' } });
  assert.equal(apagado.iniciar(), false);
  assert.equal(apagado.estado().apagado, true);
  const auto = D.crearAutodiagnostico({ programador: prog, intervaloMs: 60000 });
  const [a, b] = await Promise.all([auto.barrer(), auto.barrer()]);
  assert.deepEqual([a.ok, b.ok].sort(), [false, true]);
  assert.equal(auto.iniciar(), true);
  assert.equal(auto.iniciar(), false, 'no se duplica el temporizador');
  auto.detener();
});
