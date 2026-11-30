import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
let express; try { express = (await import('express')).default; } catch { /* sin express */ }
import { montarCaptura } from '../src/engine/captura-arranque.js';
import { crearAlmacenFake } from './helpers-captura.js';

const youtube = { buscarVideosRecientes: async () => [], triangularTendencias: async () => ({ palabrasCalientes: [] }) };

function base(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-arr-'));
  return { almacen: crearAlmacenFake(), config: { clipsDir: path.join(dir, 'clips') }, youtube,
    env: { DATA_DIR: dir }, ...extra };
}

test('montarCaptura crea clipsDir, no arranca el ciclo sin CAPTURA_AUTO y expone router', () => {
  const o = base();
  const m = montarCaptura(o);
  assert.ok(fs.existsSync(o.config.clipsDir));
  assert.equal(m.auto.activo, false);
  assert.equal(typeof m.router, 'function');
  assert.equal(m.repo.fuentes.tipo, 'archivo'); // sin bd
});

test('con CAPTURA_AUTO=1 el ciclo arranca y se detiene', () => {
  const o = base(); o.env.CAPTURA_AUTO = '1';
  const m = montarCaptura({ ...o, bitacora: () => {} });
  assert.equal(m.auto.activo, true);
  m.auto.detener();
});

test('con bd usa fuentes_vistas en bd', () => {
  const o = base({ bd: { collection: () => ({}) } });
  assert.equal(montarCaptura(o).repo.fuentes.tipo, 'bd');
});

test('exige clipsDir y las rutas quedan detras de requireMasterKey', { skip: !express }, async () => {
  assert.throws(() => montarCaptura({ ...base(), config: {} }), /clipsDir/);
  const o = base({ requireMasterKey: (req, res, next) => (req.get('x-master-key') === 'k' ? next() : res.status(401).json({ ok: false })) });
  const app = express();
  app.use('/api/captura', montarCaptura(o).router);
  const srv = app.listen(0);
  const url = `http://127.0.0.1:${srv.address().port}/api/captura/estado`;
  try {
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { 'x-master-key': 'k' } })).status, 200);
  } finally { srv.close(); }
});
