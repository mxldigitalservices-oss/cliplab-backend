import test from 'node:test';
import assert from 'node:assert/strict';
let express; try { express = (await import('express')).default; } catch { /* sin express */ }
import { crearRutaCaptura } from '../src/routes/captura.js';

test('rutas /api/captura validan entrada y responden', { skip: !express }, async () => {
  const llamadas = [];
  const captura = {
    estado: () => ({ ciclos: 0 }),
    capturarTematica: async (t) => { llamadas.push(t); return { tema: t }; },
    capturarEnlace: async (b) => ({ fuenteId: b.url }),
  };
  const app = express();
  app.use('/api/captura', crearRutaCaptura({ captura, repo: { clipsUsados: async () => [], clipsDir: '/tmp/x' }, rm: async () => {} }));
  const srv = app.listen(0);
  const base = `http://127.0.0.1:${srv.address().port}/api/captura`;
  const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  try {
    assert.equal((await post('/tematica', {})).status, 400);
    assert.equal((await post('/tematica', { tema: 'deportes' })).status, 200);
    assert.equal((await post('/enlace', { url: 'ftp://x' })).status, 400);
    assert.equal((await post('/enlace', { url: 'https://y/1' })).status, 200);
    assert.equal((await post('/limpiar', {})).status, 200);
    assert.deepEqual(llamadas, ['deportes']);
  } finally { srv.close(); }
});
