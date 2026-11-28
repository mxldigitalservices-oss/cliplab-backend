import test from 'node:test';
import assert from 'node:assert/strict';

const E = await import('../public/js/publicador-estado.js');

const igOk = { configurado: true, instagram: { connected: true, username: 'farol_al_dia', token: { diasRestantes: 40 } }, facebook: { metodo: 'pagina_api', pagina_conectada: true, pagina: 'FAROL ALI DIA', respaldo_activo: true, crosspost_facebook: true } };
const sinCookies = { estado: 'sin_sesion' };

test('Instagram y Facebook con API oficial: VERDES aunque no haya cookies (sin puntos rojos enganosos)', () => {
  const ig = E.viaDeRed('instagram', { conexiones: igOk, cookies: sinCookies });
  assert.deepEqual([ig.nivel, ig.via, ig.chip, ig.cuenta], ['ok', 'api', 'API oficial', '@farol_al_dia']);
  const fb = E.viaDeRed('facebook', { conexiones: igOk, cookies: { estado: 'expirada' } });
  assert.deepEqual([fb.nivel, fb.via, fb.cuenta], ['ok', 'api', 'FAROL ALI DIA']);
  assert.match(fb.detalle, /respaldo directo/);
  assert.equal(fb.respaldo.nivel, 'mal', 'las cookies vencidas quedan solo como respaldo secundario');
});

test('token por vencer: aviso (amarillo); token rechazado: rojo con el motivo', () => {
  const pronto = E.viaDeRed('instagram', { conexiones: { ...igOk, instagram: { connected: true, username: 'x', token: { diasRestantes: 3 } } } });
  assert.equal(pronto.nivel, 'aviso');
  assert.match(pronto.detalle, /vence en 3/);
  const mal = E.viaDeRed('instagram', { conexiones: { configurado: true, instagram: { connected: false, error: { mensaje: 'Token invalido' } } }, cookies: { estado: 'activa' } });
  assert.deepEqual([mal.nivel, mal.chip, mal.detalle], ['mal', 'Token con problema', 'Token invalido']);
  const fbMal = E.viaDeRed('facebook', { conexiones: { facebook: { metodo: 'pagina_api', pagina_conectada: false, pagina_error: { mensaje: 'Sesion expirada' } } } });
  assert.deepEqual([fbMal.nivel, fbMal.detalle], ['mal', 'Sesion expirada']);
});

test('Facebook por reenvio de Instagram (sin token de Pagina)', () => {
  const fb = E.viaDeRed('facebook', { conexiones: { configurado: true, facebook: { metodo: 'crosspost', crosspost_facebook: true } } });
  assert.deepEqual([fb.nivel, fb.via, fb.chip], ['ok', 'reenvio', 'Reenvío']);
});

test('sin API oficial: cookies. Sin cookies NO es rojo (es "sin conectar"); vencidas SI es rojo; activas verde', () => {
  assert.equal(E.viaDeRed('tiktok', { conexiones: igOk, cookies: sinCookies }).nivel, '');
  assert.equal(E.viaDeRed('tiktok', { cookies: sinCookies }).chip, 'Sin conectar');
  assert.match(E.viaDeRed('tiktok', { cookies: sinCookies }).detalle, /solo funciona con cookies/);
  assert.equal(E.viaDeRed('tiktok', { cookies: { estado: 'expirada' } }).nivel, 'mal');
  assert.deepEqual([E.viaDeRed('tiktok', { cookies: { estado: 'activa' } }).nivel, E.viaDeRed('tiktok', { cookies: { estado: 'activa' } }).via], ['ok', 'cookies']);
  // mientras /api/connections/status no ha cargado: nunca rojo por eso
  assert.equal(E.viaDeRed('instagram', { conexiones: null, cookies: undefined }).nivel, '');
  // Instagram sin token configurado cae a cookies
  assert.equal(E.viaDeRed('instagram', { conexiones: { configurado: false }, cookies: { estado: 'activa' } }).via, 'cookies');
});

test('cola: agrupa pendientes por fecha, problemas y publicados recientes', () => {
  const items = [
    { id: 'a', clipId: 'c1', platforms: ['instagram'], status: 'queued', scheduledAt: '2026-11-28T20:00:00Z' },
    { id: 'b', clipId: 'c2', platforms: ['facebook'], status: 'queued', scheduledAt: '2026-11-28T18:00:00Z' },
    { id: 'c', clipId: 'c3', platforms: ['tiktok'], status: 'running', scheduledAt: '2026-11-28T19:00:00Z' },
    { id: 'd', clipId: 'c4', platforms: ['instagram'], status: 'failed', scheduledAt: '2026-11-27T10:00:00Z', attempts: 4, lastError: { mensaje: 'x' } },
    ...Array.from({ length: 7 }, (_, i) => ({ id: 'p' + i, clipId: 'cp' + i, platforms: ['instagram'], status: 'published', scheduledAt: '2026-11-2' + i + 'T10:00:00Z', publicadoEn: '2026-11-2' + i + 'T10:05:00Z' })),
  ];
  const g = E.agruparCola(items, Date.parse('2026-11-28T12:00:00Z'));
  assert.deepEqual(g.pendientes.map((x) => x.id), ['c', 'b', 'a'], 'publicando primero, luego por fecha');
  assert.deepEqual(g.problemas.map((x) => x.id), ['d']);
  assert.equal(g.recientes.length, 5);
  assert.equal(g.recientes[0].id, 'p6', 'mas reciente primero');
});

test('cuandoSale: programado, vencido y esperando turno se explican con claridad', () => {
  const ahora = Date.parse('2026-11-28T12:00:00Z');
  const fut = E.cuandoSale({ status: 'queued', fecha: '2026-11-28T15:00:00Z' }, { activo: true }, ahora);
  assert.equal(fut.clase, 'prog');
  assert.match(fut.texto, /^Sale .* \(en 3 h\)$/);
  const apagado = E.cuandoSale({ status: 'queued', fecha: '2026-11-28T10:00:00Z' }, { activo: false }, ahora);
  assert.equal(apagado.clase, 'mal');
  assert.match(apagado.texto, /programador está apagado/);
  const turno = E.cuandoSale({ status: 'queued', fecha: '2026-11-28T10:00:00Z' }, { activo: true, proximaEjecucion: '2026-11-28T13:30:00Z' }, ahora);
  assert.match(turno.texto, /Esperando turno: próximo envío posible/);
  assert.match(E.cuandoSale({ status: 'queued', fecha: '2026-11-28T10:00:00Z' }, { activo: true }, ahora).texto, /en cuanto el ritmo/);
  assert.equal(E.cuandoSale({ status: 'running' }, {}, ahora).clase, 'ahora');
  assert.match(E.cuandoSale({ status: 'failed', intentos: 4 }, {}, ahora).texto, /4 intento/);
});

test('resumenRitmo y fechas legibles', () => {
  const r = E.resumenRitmo({ activo: true, enCola: 3, tope: { porHora: 2, usadosUltimaHora: 1 }, proximaEjecucion: new Date(Date.now() + 3600000).toISOString() });
  assert.equal(r[0], 'Programador ACTIVO');
  assert.ok(r.includes('3 en cola') && r.includes('Tope 1/2 por hora'));
  assert.ok(r.some((t) => t.startsWith('Próximo envío posible')));
  assert.equal(E.resumenRitmo({ activo: false })[0], 'Programador APAGADO');
  assert.equal(E.enRelativo(Date.now() + 25 * 60000), 'en 25 min');
  assert.equal(E.enRelativo(Date.now() - 10 * 60000), 'hace 10 min');
  assert.equal(E.fechaLegible('no-es-fecha'), '—');
});

test('validarEnvio: errores bloquean, avisos no', () => {
  const ahora = Date.parse('2026-11-28T12:00:00');
  const redesEstado = { instagram: { nivel: 'ok', chip: 'API oficial', detalle: '' }, tiktok: { nivel: '', via: 'ninguna', chip: 'Sin conectar', detalle: 'TikTok solo funciona con cookies' } };
  assert.deepEqual(E.validarEnvio({ clipId: '', redes: [], modo: 'cola' }).errores, ['Elige el clip.', 'Marca al menos una red.']);
  assert.equal(E.validarEnvio({ clipId: 'c', redes: ['instagram'], modo: 'cola', redesEstado, ahoraMs: ahora }).ok, true);
  assert.deepEqual(E.validarEnvio({ clipId: 'c', redes: ['instagram'], modo: 'fecha', fechaLocal: '', redesEstado }).errores, ['Indica la fecha y hora.']);
  assert.match(E.validarEnvio({ clipId: 'c', redes: ['instagram'], modo: 'fecha', fechaLocal: '2026-11-27T10:00', ahoraMs: ahora }).errores[0], /ya pasó/);
  assert.equal(E.validarEnvio({ clipId: 'c', redes: ['instagram'], modo: 'fecha', fechaLocal: '2026-11-29T10:00', ahoraMs: ahora }).ok, true);
  const av = E.validarEnvio({ clipId: 'c', redes: ['instagram', 'tiktok'], modo: 'cola', redesEstado, enRedes: { instagram: true } });
  assert.equal(av.ok, true);
  assert.ok(av.avisos.some((t) => /Instagram: este clip ya se publicó ahí/.test(t)));
  assert.ok(av.avisos.some((t) => /TikTok: TikTok solo funciona con cookies/.test(t)));
});

test('resumenEnvio y formatoTamano', () => {
  const redesEstado = { instagram: { chip: 'API oficial' }, facebook: { chip: 'Reenvío' } };
  assert.equal(E.resumenEnvio({ redes: [], modo: 'cola' }), 'Elige clip, redes y cuándo.');
  assert.equal(E.resumenEnvio({ redes: ['instagram', 'facebook'], modo: 'ahora', redesEstado }), 'Instagram (API oficial) · Facebook (Reenvío) — se publica en este momento.');
  assert.match(E.resumenEnvio({ redes: ['instagram'], modo: 'cola', redesEstado }), /entra a la cola y sale cuando el ritmo del programador lo permita\.$/);
  assert.equal(E.formatoTamano(3 * 1048576), '3.0 MB');
  assert.equal(E.formatoTamano(2048), '2 KB');
  assert.equal(E.formatoTamano(0), '');
});
