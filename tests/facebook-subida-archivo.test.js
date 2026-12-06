import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

process.env.LOG_LEVEL = 'error';
const { crearClienteFacebook } = await import('../src/services/facebookPublisher.js');

const TOKEN = 'EAAPAGETOKEN' + 'p'.repeat(50);
const ENV = { FB_PAGE_ID: '1122334455', FB_PAGE_ACCESS_TOKEN: TOKEN, META_APP_SECRET: 'secreto-app-xyz' };
const UPLOAD = 'https://rupload.facebook.com/video-upload/v21.0/VID1';
const sinEspera = { sleep: async () => {} };

const raiz = await fs.mkdtemp(path.join(os.tmpdir(), 'cliplab-fb-archivo-'));
const clipsDir = path.join(raiz, 'clips');
await fs.mkdir(clipsDir, { recursive: true });
test.after(() => fs.rm(raiz, { recursive: true, force: true }));
const CONTENIDO = Buffer.from('mp4-falso-' + 'x'.repeat(5000));
const video = path.join(clipsDir, 'a.mp4');
await fs.writeFile(video, CONTENIDO);

function falso({ rupload } = {}) {
  const llamadas = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const params = init.method === 'POST' && typeof init.body === 'string' ? Object.fromEntries(new URLSearchParams(init.body)) : Object.fromEntries(u.searchParams);
    llamadas.push({ metodo: init.method || 'GET', host: u.host, ruta: u.pathname, params, cabeceras: init.headers || {}, body: init.body });
    let r;
    if (u.host === 'rupload.facebook.com') r = rupload ? rupload() : { cuerpo: { success: true } };
    else if (u.pathname.endsWith('/video_reels') && params.upload_phase === 'start') r = { cuerpo: { video_id: 'VID1', upload_url: UPLOAD } };
    else if (u.pathname.endsWith('/video_reels') && params.upload_phase === 'finish') r = { cuerpo: { success: true } };
    else if (u.pathname.endsWith('/VID1') && params.fields === 'status') r = { cuerpo: { status: { video_status: 'ready' } } };
    else if (u.pathname.endsWith('/VID1') && params.fields === 'permalink_url') r = { cuerpo: { permalink_url: '/reel/123' } };
    else r = { status: 404, error: { message: 'no existe ' + u.pathname, code: 100 } };
    return { ok: !r.error && (r.status ?? 200) < 400, status: r.status ?? (r.error ? 400 : 200), json: async () => r.cuerpo ?? (r.error ? { error: r.error } : {}) };
  };
  return { fetch, llamadas };
}
const cliente = (env, m) => crearClienteFacebook({ env: { ...ENV, ...env }, fetch: m.fetch, clipsDir, ...sinEspera });

test('FB_SUBIR_ARCHIVO=on: sube el mp4 local en binario (offset/file_size), sin file_url y sin URL publica', async () => {
  const m = falso();
  const r = await cliente({ FB_SUBIR_ARCHIVO: 'on' }, m).publishFacebookReel({ rutaVideo: video, caption: 'Hola' });
  assert.equal(r.ok, true);
  assert.equal(r.videoId, 'VID1');
  const sube = m.llamadas.find((l) => l.host === 'rupload.facebook.com');
  assert.ok(sube, 'no llamo a rupload');
  assert.equal(sube.cabeceras.offset, '0');
  assert.equal(sube.cabeceras.file_size, String(CONTENIDO.length));
  assert.equal(sube.cabeceras.file_url, undefined);
  assert.ok(String(sube.cabeceras.Authorization).startsWith('OAuth '));
  assert.ok(Buffer.isBuffer(sube.body) && sube.body.equals(CONTENIDO));
  const orden = m.llamadas.map((l) => (l.host === 'rupload.facebook.com' ? 'subida' : l.params.upload_phase || 'consulta')).filter((x) => ['start', 'subida', 'finish'].includes(x));
  assert.deepEqual(orden, ['start', 'subida', 'finish']);
});

test('sin FB_SUBIR_ARCHIVO (o en off) todo sigue igual: Facebook descarga por file_url y la URL es obligatoria', async () => {
  const m = falso();
  await cliente({}, m).publishFacebookReel({ videoUrl: 'https://x.test/a.mp4', rutaVideo: video });
  const sube = m.llamadas.find((l) => l.host === 'rupload.facebook.com');
  assert.equal(sube.cabeceras.file_url, 'https://x.test/a.mp4');
  assert.equal(sube.cabeceras.offset, undefined);
  await assert.rejects(cliente({ FB_SUBIR_ARCHIVO: 'off' }, falso()).publishFacebookReel({ rutaVideo: video }), (e) => e.codigo === 'URL_INVALIDA');
  await assert.rejects(cliente({}, falso()).publishFacebookReel({}), (e) => e.codigo === 'URL_INVALIDA');
});

test('modo videos no usa la subida binaria aunque este activa', async () => {
  const m = falso();
  m.fetch.__ = 1;
  await assert.rejects(cliente({ FB_SUBIR_ARCHIVO: 'on', FB_PUBLISH_MODE: 'videos' }, m).publishFacebookReel({ rutaVideo: video }), (e) => e.codigo === 'URL_INVALIDA');
});

test('archivo fuera de la carpeta de clips, inexistente o vacio: error claro y NO se publica (sin finish)', async () => {
  const fuera = path.join(raiz, 'fuera.mp4');
  await fs.writeFile(fuera, CONTENIDO);
  const vacio = path.join(clipsDir, 'vacio.mp4');
  await fs.writeFile(vacio, '');
  const casos = [[fuera, 'VIDEO_FUERA_DE_CLIPS'], [path.join(clipsDir, 'no-existe.mp4'), 'ARCHIVO_ILEGIBLE'], [vacio, 'ARCHIVO_VACIO']];
  for (const [ruta, codigo] of casos) {
    const m = falso();
    await assert.rejects(cliente({ FB_SUBIR_ARCHIVO: 'on' }, m).publishFacebookReel({ rutaVideo: ruta }), (e) => e.codigo === codigo, codigo);
    assert.ok(!m.llamadas.some((l) => l.params.upload_phase === 'finish'), 'publico pese al error: ' + codigo);
    assert.ok(!m.llamadas.some((l) => l.host === 'rupload.facebook.com'), 'subio pese al error: ' + codigo);
  }
});

test('error de Facebook al recibir el archivo: se informa sin filtrar el token y sin publicar', async () => {
  const m = falso({ rupload: () => ({ status: 400, error: { message: 'Video rechazado ' + TOKEN, code: 100 } }) });
  await assert.rejects(cliente({ FB_SUBIR_ARCHIVO: 'on' }, m).publishFacebookReel({ rutaVideo: video }), (e) => {
    assert.match(e.message, /no pudo recibir el archivo/);
    assert.ok(!JSON.stringify(e.message + (e.detalle || '')).includes(TOKEN));
    return true;
  });
  assert.ok(!m.llamadas.some((l) => l.params.upload_phase === 'finish'));
});
