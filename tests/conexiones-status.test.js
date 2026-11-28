import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.MASTER_KEY = 'llave-de-prueba';
process.env.LOG_LEVEL = 'error';
const { crearRouterConexiones } = await import('../src/routes/instagram.js');

// El panel consulta /api/connections/status cada ~20 s: sin ?refrescar=1 se sirve la ultima verificacion (< 5 min) sin llamar a Meta.
test('/api/connections/status: usa la verificacion reciente en cache y solo llama a Meta con ?refrescar=1 o si esta vencida', async () => {
  let llamadas = 0;
  let ultimo = null;
  const sincronizador = {
    ultimo: () => ultimo,
    sincronizar: async () => { llamadas += 1; ultimo = { success: true, connected: true, username: 'farol_al_dia', verificadoEn: new Date().toISOString(), data: { connected: true } }; return ultimo; },
  };
  const app = express();
  app.use('/api/connections', crearRouterConexiones({ sincronizador }));
  const servidor = app.listen(0, '127.0.0.1');
  await new Promise((ok) => servidor.once('listening', ok));
  const base = 'http://127.0.0.1:' + servidor.address().port;
  const get = async (ruta, cab = { 'x-master-key': 'llave-de-prueba' }) => { const r = await fetch(base + ruta, { headers: cab }); return { status: r.status, cuerpo: await r.json() }; };
  try {
    assert.equal((await get('/api/connections/status', {})).status, 401);
    const a = await get('/api/connections/status');
    assert.deepEqual([a.status, a.cuerpo.cache, llamadas], [200, false, 1]);
    assert.equal(a.cuerpo.username, 'farol_al_dia');
    const b = await get('/api/connections/status');
    assert.deepEqual([b.cuerpo.cache, llamadas], [true, 1], 'segunda consulta: desde cache');
    const c = await get('/api/connections/status?refrescar=1');
    assert.deepEqual([c.cuerpo.cache, llamadas], [false, 2], 'refrescar fuerza la verificacion real');
    ultimo.verificadoEn = new Date(Date.now() - 6 * 60 * 1000).toISOString();
    const d = await get('/api/connections/status');
    assert.deepEqual([d.cuerpo.cache, llamadas], [false, 3], 'vencida (> 5 min): vuelve a verificar');
  } finally {
    await new Promise((ok) => servidor.close(ok));
  }
});
