import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

process.env.LOG_LEVEL = 'error';
const { publicarClip, decidirFacebook, modoFacebookEfectivo } = await import('../src/engine/publicador.js');
const raiz = await fs.mkdtemp(path.join(os.tmpdir(), 'cliplab-respaldo-'));
const video = path.join(raiz, 'clip.mp4');
await fs.writeFile(video, 'x');
test.after(() => fs.rm(raiz, { recursive: true, force: true }));

const falla = (codigo, transitorio) => Object.assign(new Error(codigo + ' simulado'), { codigo, transitorio });

function entorno({ modo = 'respaldo', crosspost = true, fbConfig = true, verificar = false, trasIntentos = 1, verif = null, igFalla = null, fbFalla = null, yaEnIg = false, publicadoEn = null } = {}) {
  const cuenta = { ig: 0, fb: 0, verif: 0, cookies: 0 };
  let t = 1_000_000;
  const dormidos = [];
  const clip = { instagram: yaEnIg ? { mediaId: 'previo', publicadoEn } : undefined };
  const anotaciones = [];
  return {
    cuenta, dormidos, anotaciones,
    opciones: {
      modo: 'real', reloj: () => '2026-01-01T00:00:00.000Z',
      ahoraMs: () => t, dormir: async (ms) => { dormidos.push(ms); t += ms; },
      almacen: { buscar: () => clip, actualizar: (id, p) => anotaciones.push([id, p]) },
      instagramOficial: {
        instagramConfigurado: () => true, crosspostFacebookActivo: () => crosspost,
        urlPublicaDeClip: (r) => 'https://cliplab.example.com/clips/' + path.basename(r),
        publishInstagramReel: async () => { cuenta.ig += 1; if (igFalla) throw igFalla; return { mediaId: 'ig1', permalink: 'https://instagram.com/reel/1' }; },
      },
      facebookOficial: {
        facebookConfigurado: () => fbConfig, facebookDirectoForzado: () => modo === 'directo', facebookModo: () => modo,
        ajustesRespaldo: () => ({ verificar, esperaSeg: 100, sondeoSeg: 20, trasIntentos }),
        verificarReenvio: async (p) => { cuenta.verif += 1; return typeof verif === 'function' ? verif(p, cuenta.verif) : (verif || { estado: 'no_encontrado' }); },
        publishFacebookReel: async () => { cuenta.fb += 1; if (fbFalla) throw fbFalla; return { videoId: 'fbDirecto', permalink: 'https://facebook.com/r/1', confirmado: true }; },
      },
      leerCookies: async () => { cuenta.cookies += 1; throw new Error('sin cookies'); },
      obligatorias: { facebook: [], instagram: [], tiktok: [] },
    },
  };
}
const pedir = (plataformas, e, extra = {}) => publicarClip({ clipId: 'c1', intento: 1, rutaVideo: video, plataformas, descripcion: 'Mi caption de prueba', etiquetas: ['a'], ...extra }, e.opciones);

test('respaldo: Instagram publica -> Facebook queda cubierto por el reenvio y NO se publica directo (sin duplicar)', async () => {
  const e = entorno();
  const r = await pedir(['instagram', 'facebook'], e);
  assert.equal(r.ok, true);
  assert.equal(r.resultados.facebook.codigo, 'CROSSPOST');
  assert.deepEqual([e.cuenta.ig, e.cuenta.fb, e.cuenta.cookies], [1, 0, 0]);
});

test('Plan B: si Instagram falla con error permanente, Facebook sube directo por la API de la Pagina de inmediato', async () => {
  const e = entorno({ igFalla: falla('MEDIA_INVALIDA', false) });
  const r = await pedir(['instagram', 'facebook'], e);
  assert.equal(r.resultados.instagram.ok, false);
  assert.equal(r.resultados.facebook.ok, true);
  assert.equal(r.resultados.facebook.via, 'respaldo');
  assert.match(r.resultados.facebook.detalle, /^PLAN B: Instagram fallo \(MEDIA_INVALIDA\)/);
  assert.equal(r.resultados.facebook.videoId, 'fbDirecto');
  assert.deepEqual([e.cuenta.fb, e.cuenta.cookies], [1, 0]);
  assert.equal(r.ok, false, 'el trabajo sigue marcado como incompleto por Instagram, pero Facebook ya salio');
  assert.ok(e.anotaciones.some(([, p]) => p.facebook && p.facebook.via === 'respaldo'));
});

test('Plan B: Instagram con error transitorio -> inmediato con FB_RESPALDO_TRAS_INTENTOS=1; con 2 espera al reintento', async () => {
  const a = entorno({ igFalla: falla('LIMITE_API', true) });
  const ra = await pedir(['instagram', 'facebook'], a);
  assert.equal(ra.resultados.facebook.ok, true);
  assert.equal(ra.resultados.facebook.via, 'respaldo');

  const b = entorno({ igFalla: falla('LIMITE_API', true), trasIntentos: 2 });
  const rb1 = await pedir(['instagram', 'facebook'], b, { intento: 1 });
  assert.equal(rb1.resultados.facebook.ok, false);
  assert.equal(rb1.resultados.facebook.transitorio, true, 'queda pendiente para el reintento');
  assert.match(rb1.resultados.facebook.detalle, /espera al reintento de Instagram/);
  assert.equal(b.cuenta.fb, 0);
  const rb2 = await pedir(['instagram', 'facebook'], b, { intento: 2 });
  assert.equal(rb2.resultados.facebook.ok, true);
  assert.equal(b.cuenta.fb, 1);
});

test('Plan B: si tambien falla el directo, el error conserva su clasificacion y NUNCA cae a Chromium', async () => {
  const e = entorno({ igFalla: falla('MEDIA_INVALIDA', false), fbFalla: falla('TOKEN_INVALIDO', false) });
  const r = await pedir(['instagram', 'facebook'], e);
  assert.equal(r.resultados.facebook.ok, false);
  assert.equal(r.resultados.facebook.codigo, 'TOKEN_INVALIDO');
  assert.equal(r.resultados.facebook.via, 'respaldo');
  assert.equal(e.cuenta.cookies, 0);
});

test('verificacion del reenvio: aparece en la Pagina -> cubierto y verificado, sin publicar directo', async () => {
  const e = entorno({ verificar: true, verif: { estado: 'encontrado', videoId: 'fbCross', permalink: 'https://facebook.com/r/9' } });
  const r = await pedir(['instagram', 'facebook'], e);
  assert.equal(r.resultados.facebook.codigo, 'CROSSPOST');
  assert.equal(r.resultados.facebook.verificado, true);
  assert.equal(r.resultados.facebook.videoId, 'fbCross');
  assert.equal(e.cuenta.fb, 0);
});

test('verificacion del reenvio: si NO llega dentro de la ventana, entra el Plan B una sola vez', async () => {
  const e = entorno({ verificar: true, verif: { estado: 'no_encontrado' } });
  const r = await pedir(['instagram', 'facebook'], e);
  assert.equal(r.resultados.facebook.ok, true);
  assert.equal(r.resultados.facebook.via, 'respaldo');
  assert.match(r.resultados.facebook.detalle, /no aparecio en la Pagina tras 100 s/);
  assert.ok(e.cuenta.verif >= 4, 'sondeo repetido durante la ventana: ' + e.cuenta.verif);
  assert.ok(e.dormidos.every((ms) => ms === 20000));
  assert.ok(e.dormidos.reduce((a, b) => a + b, 0) <= 100000, 'no espera mas que la ventana');
  assert.equal(e.cuenta.fb, 1);
});

test('verificacion del reenvio: aparece a mitad de la espera -> cubierto (sin Plan B)', async () => {
  const e = entorno({ verificar: true, verif: (_, n) => (n >= 3 ? { estado: 'encontrado', videoId: 'tarde' } : { estado: 'no_encontrado' }) });
  const r = await pedir(['instagram', 'facebook'], e);
  assert.equal(r.resultados.facebook.codigo, 'CROSSPOST');
  assert.equal(e.cuenta.verif, 3);
  assert.equal(e.cuenta.fb, 0);
});

test('verificacion inconclusa (permisos/red): se da por cubierto y NO se duplica', async () => {
  const e = entorno({ verificar: true, verif: { estado: 'inconcluso', motivo: 'sin permiso pages_read_engagement' } });
  const r = await pedir(['instagram', 'facebook'], e);
  assert.equal(r.resultados.facebook.codigo, 'CROSSPOST');
  assert.equal(r.resultados.facebook.verificado, false);
  assert.match(r.resultados.facebook.detalle, /no se pudo verificar/);
  assert.deepEqual([e.cuenta.verif, e.cuenta.fb, e.dormidos.length], [1, 0, 0]);
});

test('respaldo_previo: Facebook solo, el clip ya salio en Instagram -> comprueba el reenvio y, si no esta, Plan B', async () => {
  const hace = new Date(1_000_000 - 200_000).toISOString();   // Instagram publico hace 200 s: la ventana (100 s) ya vencio
  const e = entorno({ verificar: true, yaEnIg: true, publicadoEn: hace, verif: { estado: 'no_encontrado' } });
  const r = await pedir(['facebook'], e);
  assert.equal(r.resultados.facebook.via, 'respaldo');
  assert.deepEqual([e.cuenta.ig, e.cuenta.fb, e.cuenta.verif, e.dormidos.length], [0, 1, 1, 0], 'una sola comprobacion, sin esperar');
  const ok = entorno({ verificar: true, yaEnIg: true, publicadoEn: hace, verif: { estado: 'encontrado', videoId: 'x' } });
  assert.equal((await pedir(['facebook'], ok)).resultados.facebook.codigo, 'CROSSPOST');
  assert.equal(ok.cuenta.fb, 0);
});

test('Facebook solo y el clip NO esta en Instagram: se publica directo (peticion explicita)', async () => {
  const e = entorno({ yaEnIg: false });
  const r = await pedir(['facebook'], e);
  assert.equal(r.resultados.facebook.codigo, 'OK');
  assert.deepEqual([e.cuenta.ig, e.cuenta.fb], [0, 1]);
});

test('modos: off = sin Plan B (Facebook sigue a Instagram); auto = respaldo con reenvio + credenciales; directo = siempre directo', async () => {
  const off = entorno({ modo: 'off', igFalla: falla('MEDIA_INVALIDA', false) });
  const roff = await pedir(['instagram', 'facebook'], off);
  assert.equal(roff.resultados.facebook.ok, false);
  assert.equal(off.cuenta.fb, 0, 'con off nunca se usa el token de Pagina');

  const auto = entorno({ modo: 'auto', igFalla: falla('MEDIA_INVALIDA', false) });
  assert.equal((await pedir(['instagram', 'facebook'], auto)).resultados.facebook.via, 'respaldo');
  const autoSin = entorno({ modo: 'auto', crosspost: false, igFalla: falla('MEDIA_INVALIDA', false) });
  const rAutoSin = await pedir(['instagram', 'facebook'], autoSin);
  assert.equal(rAutoSin.resultados.facebook.codigo, 'OK', 'sin reenvio activo Facebook sale directo (no hay duplicado posible)');

  const directo = entorno({ modo: 'directo' });
  await pedir(['instagram', 'facebook'], directo);
  assert.deepEqual([directo.cuenta.ig, directo.cuenta.fb], [1, 1]);
});

test('respaldo sin credenciales de Pagina: no hay Plan B posible, sigue el comportamiento de reenvio', async () => {
  const e = entorno({ fbConfig: false, igFalla: falla('MEDIA_INVALIDA', false) });
  const r = await pedir(['instagram', 'facebook'], e);
  assert.equal(r.resultados.facebook.ok, false);
  assert.deepEqual([e.cuenta.fb, e.cuenta.cookies], [0, 0]);
});

test('decidirFacebook / modoFacebookEfectivo con respaldo', () => {
  const mk = ({ crosspost = true, fbConfig = true, modo = 'respaldo' } = {}) => ({ crosspostFacebookActivo: () => crosspost, facebookConfigurado: () => fbConfig, facebookDirectoForzado: () => modo === 'directo', facebookModo: () => modo });
  const d = (cfg, extra = {}) => { const m = mk(cfg); return decidirFacebook({ ig: m, fb: m, plataformas: ['facebook'], igOficial: false, clip: { clipId: 'c' }, almacen: { buscar: () => ({ instagram: extra.yaEnIg ? { mediaId: 'x' } : undefined }) }, ...extra }); };
  assert.equal(d({}, { igOficial: true }), 'respaldo');
  assert.equal(d({}, { yaEnIg: true }), 'respaldo_previo');
  assert.equal(d({}), 'directo');
  assert.equal(d({ modo: 'off' }, { igOficial: true }), 'crosspost');
  assert.equal(d({ modo: 'auto' }, { igOficial: true }), 'respaldo');
  assert.equal(d({ modo: 'auto', crosspost: false }, { igOficial: true }), 'directo');
  assert.equal(modoFacebookEfectivo(mk({ modo: 'auto', fbConfig: false }), mk({ modo: 'auto', fbConfig: false })), 'off');
});
