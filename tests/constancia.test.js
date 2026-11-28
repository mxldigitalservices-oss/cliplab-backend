import test from 'node:test';
import assert from 'node:assert/strict';

const C = await import('../src/engine/constancia.js');
const E = await import('../public/js/publicador-estado.js');
const V = await import('../public/js/views.js');

const HORA = 3600000;
const OFF = -4;
// sabado 28-nov-2026 14:00 en UTC-4 = 18:00 UTC
const AHORA = Date.UTC(2026, 10, 28, 18, 0, 0);
const iso = (ms) => new Date(ms).toISOString();

test('partesLocales: dia y hora en la zona de la jornada (cruza la medianoche UTC)', () => {
  const p = C.partesLocales(Date.UTC(2026, 10, 29, 2, 5, 9), OFF);   // 22:05:09 del 28 en UTC-4
  assert.deepEqual(p, { fecha: '2026-11-28', hora: '22:05', horaExacta: '22:05:09' });
  assert.equal(C.partesLocales('no-es-fecha', OFF), null);
  assert.equal(C.etiquetaZona(-4), 'UTC-4');
  assert.equal(C.etiquetaZona(2), 'UTC+2');
});

test('calendario: solo lo que esta por salir, ordenado por hora, agrupado por dia local y con su turno', () => {
  const jobs = [
    { id: 'c', status: 'queued', scheduledAt: iso(AHORA + 30 * HORA), platforms: ['facebook'], clipId: 'k3', publication_code: 'pub_c', autoFecha: true, attempts: 0, descripcion: 'Tercero' },
    { id: 'a', status: 'queued', scheduledAt: iso(AHORA + 2 * HORA), platforms: ['instagram', 'facebook'], clipId: 'k1', publication_code: 'pub_a', autoFecha: true, attempts: 0, descripcion: '  Primero   con   espacios ' },
    { id: 'b', status: 'queued', scheduledAt: iso(AHORA + 6 * HORA), platforms: ['instagram'], clipId: 'k2', publication_code: 'pub_b', fechaManual: true, attempts: 0 },
    { id: 'x', status: 'published', scheduledAt: iso(AHORA - HORA), platforms: ['instagram'] },
    { id: 'y', status: 'cancelled', scheduledAt: iso(AHORA + HORA), platforms: ['instagram'] },
    { id: 'z', status: 'failed', scheduledAt: iso(AHORA + HORA), platforms: ['instagram'] },
  ];
  const cal = C.construirCalendario(jobs, { ahora: AHORA, utcOffsetHoras: OFF, autoprogramar: true });
  assert.equal(cal.total, 3);
  assert.deepEqual(cal.turnos.map((t) => t.jobId), ['a', 'b', 'c']);
  assert.deepEqual(cal.turnos.map((t) => t.turno), [1, 2, 3]);
  assert.equal(cal.turnos[0].fecha, '2026-11-28');
  assert.equal(cal.turnos[0].hora, '16:00');
  assert.equal(cal.turnos[0].origen, 'auto');
  assert.equal(cal.turnos[1].origen, 'manual');
  assert.equal(cal.turnos[0].resumen, 'Primero con espacios');
  assert.equal(cal.turnos[0].enMinutos, 120);
  assert.equal(cal.zona, 'UTC-4');
  assert.equal(cal.autoprogramar, true);
  assert.deepEqual(cal.porDia.map((d) => [d.fecha, d.turnos.length]), [['2026-11-28', 2], ['2026-11-29', 1]]);
  assert.equal(cal.proximo.jobId, 'a');
});

test('calendario: vencido (cola esperando ritmo), reintento y publicando se distinguen; vacio no rompe', () => {
  const jobs = [
    { id: 'v', status: 'queued', scheduledAt: iso(AHORA - 10 * 60000), platforms: ['instagram'], attempts: 0 },
    { id: 'r', status: 'queued', scheduledAt: iso(AHORA + 5 * 60000), platforms: ['instagram'], attempts: 2, lastError: 'instagram: 5xx' },
    { id: 'p', status: 'running', scheduledAt: iso(AHORA - 60000), platforms: ['facebook'], attempts: 1 },
  ];
  const cal = C.construirCalendario(jobs, { ahora: AHORA, utcOffsetHoras: OFF });
  const por = Object.fromEntries(cal.turnos.map((t) => [t.jobId, t]));
  assert.equal(por.v.estado, 'vencido');
  assert.equal(por.r.estado, 'reintento');
  assert.equal(por.p.estado, 'publicando');
  assert.equal(cal.turnos[0].jobId, 'p', 'lo que se esta publicando va primero');
  assert.equal(cal.proximo.jobId, 'v', 'el proximo turno no es el que ya esta saliendo');
  const vacio = C.construirCalendario([], { ahora: AHORA });
  assert.deepEqual([vacio.total, vacio.proximo, vacio.turnos.length], [0, null, 0]);
  assert.equal(C.construirCalendario(null).total, 0);
});

const ENTRADAS = () => ({
  historial: [
    { id: 'h3', jobId: 'j2', clipId: 'k2', publication_code: 'pub_2', intento: 1, fin: iso(AHORA - HORA), estadoFinal: 'queued', resultados: { instagram: { ok: false, error: 'Meta caido', transitorio: true, timestamp: iso(AHORA - HORA) } } },
    { id: 'h2', jobId: 'j1', clipId: 'k1', publication_code: 'pub_1', intento: 1, fin: iso(AHORA - 3 * HORA), estadoFinal: 'published', resultados: {
      instagram: { ok: true, mediaId: '18000000000000009', permalink: 'https://www.instagram.com/reel/x/', timestamp: Date.UTC(2026, 10, 28, 15, 0, 7) && iso(Date.UTC(2026, 10, 28, 15, 0, 7)) },
      facebook: { ok: true, codigo: 'CROSSPOST', timestamp: iso(Date.UTC(2026, 10, 28, 15, 0, 9)) } } },
    { id: 'h1', jobId: 'j0', clipId: 'k0', publication_code: 'pub_0', intento: 2, fin: iso(AHORA - 9 * HORA), estadoFinal: 'failed', resultados: { facebook: { ok: false, error: 'token', transitorio: false, timestamp: iso(AHORA - 9 * HORA) } } },
    { id: 'h0', jobId: 'jX', clipId: 'kX', origen: 'directo', intento: 1, fin: iso(AHORA - 20 * HORA), estadoFinal: 'published', resultados: { facebook: { ok: true, via: 'respaldo', videoId: '5551234', timestamp: iso(AHORA - 20 * HORA) } } },
  ],
  jobs: [
    { id: 'j1', publication_code: 'pub_1', diagnostico: { instagram: { estado: 'confirmado', cumplio: true, intento: 1, verificadoEn: iso(AHORA), permalink: 'https://www.instagram.com/reel/x/' }, facebook: { estado: 'confirmado_reenvio', cumplio: true, intento: 1, verificadoEn: iso(AHORA) } } },
    { id: 'j2', publication_code: 'pub_2' },
    { id: 'j0', publication_code: 'pub_0', diagnostico: { facebook: { estado: 'fallo', cumplio: false, intento: 1, verificadoEn: iso(AHORA) } } },
  ],
});

test('bitacora: una fila por envio y red, mas reciente primero, con hora exacta local, codigo y estado', () => {
  const b = C.construirBitacora(ENTRADAS(), { utcOffsetHoras: OFF });
  assert.equal(b.total, 5);
  assert.deepEqual(b.filas.map((f) => f.id), ['h3:instagram', 'h2:facebook', 'h2:instagram', 'h1:facebook', 'h0:facebook']);
  const ig = b.filas.find((f) => f.id === 'h2:instagram');
  assert.equal(ig.fecha, '2026-11-28');
  assert.equal(ig.hora, '11:00:07', '15:00:07 UTC = 11:00:07 en UTC-4: hora exacta con segundos');
  assert.equal(ig.zona, 'UTC-4');
  assert.equal(ig.publication_code, 'pub_1');
  assert.equal(ig.estado, 'publicado');
  assert.equal(ig.etiqueta, 'Instagram');
  assert.equal(ig.via, 'api');
  assert.equal(ig.id_red, '18000000000000009');
  assert.equal(b.filas.find((f) => f.id === 'h2:facebook').via, 'reenvio');
  assert.equal(b.filas.find((f) => f.id === 'h0:facebook').via, 'respaldo');
  assert.equal(b.filas.find((f) => f.id === 'h0:facebook').origen, 'directo');
});

test('bitacora: estados fallido/reintentando y el diagnostico solo se adjunta al MISMO intento', () => {
  const b = C.construirBitacora(ENTRADAS(), { utcOffsetHoras: OFF });
  const por = Object.fromEntries(b.filas.map((f) => [f.id, f]));
  assert.equal(por['h3:instagram'].estado, 'reintentando');
  assert.equal(por['h1:facebook'].estado, 'fallido');
  assert.equal(por['h1:facebook'].error, 'token');
  assert.equal(por['h1:facebook'].diagnostico, null, 'el diagnostico guardado es del intento 1; esta fila es el intento 2');
  assert.equal(por['h2:instagram'].diagnostico.estado, 'confirmado');
  assert.equal(por['h2:facebook'].diagnostico.estado, 'confirmado_reenvio');
  assert.equal(por['h0:facebook'].diagnostico, null, 'el job ya no existe: sin diagnostico, pero la fila se conserva');
});

test('bitacora: resumen, filtro por red y limite', () => {
  const b = C.construirBitacora(ENTRADAS(), { utcOffsetHoras: OFF });
  assert.deepEqual(b.resumen, { publicados: 3, fallidos: 1, confirmados: 2, conProblema: 0, sinVerificar: 1 });
  const solo = C.construirBitacora(ENTRADAS(), { utcOffsetHoras: OFF, red: 'instagram' });
  assert.ok(solo.filas.every((f) => f.red === 'instagram'));
  assert.equal(solo.total, 2);
  const corta = C.construirBitacora(ENTRADAS(), { utcOffsetHoras: OFF, limite: 2 });
  assert.equal(corta.filas.length, 2);
  assert.equal(corta.total, 5, 'total cuenta todo; solo se recorta lo que se muestra');
  const vacia = C.construirBitacora({}, {});
  assert.deepEqual([vacia.total, vacia.filas.length], [0, 0]);
});

test('helpers de la UI: dia, hora de bitacora y resumenes', () => {
  assert.equal(E.etiquetaDia('2026-11-28'), 'sáb 28 nov');
  assert.equal(E.etiquetaDia('2026-11-29'), 'dom 29 nov');
  assert.equal(E.etiquetaDia('basura'), 'Sin fecha');
  assert.equal(E.fechaHoraBitacora({ fecha: '2026-11-28', hora: '11:00:07' }), '28 nov · 11:00:07');
  assert.equal(E.fechaHoraBitacora(null), '—');
  assert.equal(E.resumenCalendario(null), 'Sin turnos asignados');
  const cal = C.construirCalendario([{ id: 'a', status: 'queued', scheduledAt: iso(Date.now() + 2 * HORA), platforms: ['instagram'], attempts: 0 }], { ahora: Date.now(), utcOffsetHoras: OFF });
  assert.match(E.resumenCalendario(cal), /^1 turno · próximo .+ \(en 2 h\)$/);
  const b = C.construirBitacora(ENTRADAS(), { utcOffsetHoras: OFF });
  assert.equal(E.resumenBitacora(b), '5 envíos · 2 confirmados · 1 con problema · 1 sin verificar');
  assert.equal(E.resumenBitacora(null), 'Aún no hay envíos registrados');
  assert.equal(E.enlaceSeguro('https://www.instagram.com/reel/x/'), 'https://www.instagram.com/reel/x/');
  assert.equal(E.enlaceSeguro('javascript:alert(1)'), '');
  assert.equal(E.enlaceSeguro('http://inseguro.test'), '');
});

test('views: etiquetas de diagnostico cubren todos los estados del motor y el codigo largo se acorta', async () => {
  const { ESTADOS_DIAGNOSTICO } = await import('../src/engine/autodiagnostico.js');
  for (const estado of ESTADOS_DIAGNOSTICO) {
    const e = V.etiquetaDiagnostico(estado);
    assert.ok(e.texto && ['ok', 'aviso', 'mal'].includes(e.nivel), estado + ' sin etiqueta valida');
  }
  assert.equal(V.etiquetaDiagnostico(undefined).nivel, 'neutro');
  assert.equal(V.etiquetaDiagnostico('no_encontrado').cumplio, false);
  assert.equal(V.etiquetaEnvio('publicado').nivel, 'ok');
  assert.equal(V.etiquetaOrigen('auto'), 'Automático');
  assert.equal(V.codigoCorto('pub_abc'), 'pub_abc');
  assert.equal(V.codigoCorto('pub_' + 'x'.repeat(40)).length, 18);
  const html = V.renderClips([{ id: 'c1', titulo: 'T', estado: 'listo', publication_code: 'pub_abc123' }]);
  assert.ok(html.includes('Código: pub_abc123'));
  assert.ok(!V.renderClips([{ id: 'c1', titulo: 'T', estado: 'listo' }]).includes('Código:'));
});
