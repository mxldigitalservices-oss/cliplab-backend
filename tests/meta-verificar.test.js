import test from 'node:test';
import assert from 'node:assert/strict';

process.env.LOG_LEVEL = 'error';
const { crearClienteInstagram } = await import('../src/services/instagramPublisher.js');
const { crearClienteFacebook } = await import('../src/services/facebookPublisher.js');

const TOKEN = 'EAATOKEN' + 't'.repeat(40);
const ENV_IG = { IG_ACCESS_TOKEN: TOKEN, IG_USER_ID: '17841400000000001', META_APP_SECRET: 'secreto-xyz' };
const ENV_FB = { FB_PAGE_ID: '1122334455', FB_PAGE_ACCESS_TOKEN: TOKEN, META_APP_SECRET: 'secreto-xyz' };

function falso(handler) {
  const llamadas = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    llamadas.push({ metodo: init.method || 'GET', ruta: u.pathname, params: Object.fromEntries(u.searchParams) });
    const r = await handler(u);
    return { ok: !r.error && (r.status ?? 200) < 400, status: r.status ?? (r.error ? 400 : 200), json: async () => r.cuerpo ?? (r.error ? { error: r.error } : {}) };
  };
  return { fetch, llamadas };
}

test('Instagram.verificarPublicacion: medio existente -> encontrado, con enlace y fecha; solo lee (GET)', async () => {
  const m = falso(() => ({ cuerpo: { id: '18000000000000001', permalink: 'https://www.instagram.com/reel/abc/', timestamp: '2026-11-28T18:00:00+0000', media_type: 'VIDEO' } }));
  const r = await crearClienteInstagram({ env: ENV_IG, fetch: m.fetch }).verificarPublicacion({ mediaId: '18000000000000001' });
  assert.equal(r.estado, 'encontrado');
  assert.equal(r.permalink, 'https://www.instagram.com/reel/abc/');
  assert.equal(m.llamadas.length, 1);
  assert.equal(m.llamadas[0].metodo, 'GET');
  assert.equal(m.llamadas[0].ruta, '/v21.0/18000000000000001');
  assert.equal(m.llamadas[0].params.fields, 'id,permalink,timestamp,media_type');
});

test('Instagram.verificarPublicacion: objeto inexistente (code 100 / subcode 33) -> no_encontrado', async () => {
  const m = falso(() => ({ status: 400, error: { message: 'Unsupported get request. Object with ID does not exist', code: 100, error_subcode: 33 } }));
  const r = await crearClienteInstagram({ env: ENV_IG, fetch: m.fetch }).verificarPublicacion({ mediaId: '18000000000000001' });
  assert.equal(r.estado, 'no_encontrado');
});

test('Instagram.verificarPublicacion: token vencido, red caida, sin config o sin id -> inconcluso (nunca "no encontrado") y sin filtrar el token', async () => {
  const token = falso(() => ({ status: 401, error: { message: 'Invalid OAuth access token ' + TOKEN, code: 190 } }));
  const a = await crearClienteInstagram({ env: ENV_IG, fetch: token.fetch }).verificarPublicacion({ mediaId: '18000000000000001' });
  assert.equal(a.estado, 'inconcluso');
  assert.equal(a.codigo, 'TOKEN_INVALIDO');
  assert.ok(!JSON.stringify(a).includes(TOKEN));
  const caido = await crearClienteInstagram({ env: ENV_IG, fetch: async () => { throw new Error('ECONNRESET'); } }).verificarPublicacion({ mediaId: '18000000000000001' });
  assert.equal(caido.estado, 'inconcluso');
  const sinCfg = await crearClienteInstagram({ env: {}, fetch: token.fetch }).verificarPublicacion({ mediaId: '18000000000000001' });
  assert.equal(sinCfg.estado, 'inconcluso');
  const sinId = await crearClienteInstagram({ env: ENV_IG, fetch: token.fetch }).verificarPublicacion({});
  assert.equal(sinId.estado, 'inconcluso');
});

test('Facebook.verificarPublicacion: video listo -> encontrado/ready; procesando se informa; permalink relativo se completa', async () => {
  let estado = 'ready';
  const m = falso(() => ({ cuerpo: { id: '9988776655', status: { video_status: estado }, permalink_url: '/reel/9988776655', created_time: '2026-11-28T18:01:00+0000' } }));
  const c = crearClienteFacebook({ env: ENV_FB, fetch: m.fetch });
  const listo = await c.verificarPublicacion({ videoId: '9988776655' });
  assert.equal(listo.estado, 'encontrado');
  assert.equal(listo.videoStatus, 'ready');
  assert.equal(listo.permalink, 'https://www.facebook.com/reel/9988776655');
  estado = 'processing';
  assert.equal((await c.verificarPublicacion({ videoId: '9988776655' })).videoStatus, 'processing');
  assert.ok(m.llamadas.every((l) => l.metodo === 'GET'));
  assert.equal(m.llamadas[0].params.fields, 'id,status,permalink_url,created_time');
});

test('Facebook.verificarPublicacion: borrado -> no_encontrado; sin permiso/red -> inconcluso', async () => {
  const borrado = falso(() => ({ status: 400, error: { message: 'Unsupported get request. Object with ID does not exist', code: 100, error_subcode: 33 } }));
  assert.equal((await crearClienteFacebook({ env: ENV_FB, fetch: borrado.fetch }).verificarPublicacion({ videoId: '9988776655' })).estado, 'no_encontrado');
  const permiso = falso(() => ({ status: 403, error: { message: 'Requires pages_read_engagement', code: 200 } }));
  const r = await crearClienteFacebook({ env: ENV_FB, fetch: permiso.fetch }).verificarPublicacion({ videoId: '9988776655' });
  assert.equal(r.estado, 'inconcluso');
  assert.equal(r.codigo, 'PERMISOS');
});
