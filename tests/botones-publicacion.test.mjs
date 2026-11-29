import assert from 'node:assert/strict';
import { test } from 'node:test';

class GestorModosPublicacion {
  constructor({ enviarInmediatoFn }) {
    this.enviarInmediatoFn = enviarInmediatoFn;
    this.cola = [];
    this.programadosFecha = [];
    this.publicadosAhora = [];
  }

  async accionBoton(modo, clip, { fechaHoraIso = null, ahoraMs = Date.now() } = {}) {
    if (modo === 'publicar_ahora') {
      const resp = await this.enviarInmediatoFn(clip);
      const registro = {
        clipId: clip.id,
        modo: 'publicar_ahora',
        inmediato: true,
        ejecutadoEn: new Date(ahoraMs).toISOString(),
        ok: Boolean(resp?.ok),
        error: resp?.ok ? null : (resp?.error || 'fallo_envio_inmediato'),
      };
      this.publicadosAhora.push(registro);
      return registro;
    }

    if (modo === 'programar_cola') {
      const item = {
        clipId: clip.id,
        modo: 'programar_cola',
        estado: 'pendiente',
        agregadoEn: new Date(ahoraMs).toISOString(),
      };
      this.cola.push(item);
      return item;
    }

    if (modo === 'programar_fecha_hora') {
      if (!fechaHoraIso) {
        return { ok: false, modo: 'programar_fecha_hora', error: 'falta_fecha_hora' };
      }
      const item = {
        clipId: clip.id,
        modo: 'programar_fecha_hora',
        programadoPara: new Date(fechaHoraIso).toISOString(),
        estado: 'programado',
      };
      this.programadosFecha.push(item);
      return item;
    }

    return { ok: false, error: 'modo_no_soportado' };
  }
}

test('publicar_ahora ejecuta de inmediato sin esperar cola, mientras programar_cola y programar_fecha_hora separan sus turnos', async () => {
  const ahoraMs = new Date('2026-11-29T06:36:00-04:00').getTime();
  let llamadasDirectas = 0;

  const gestor = new GestorModosPublicacion({
    enviarInmediatoFn: async (clip) => {
      llamadasDirectas += 1;
      return { ok: true, id: `live_${clip.id}` };
    },
  });

  const resAhora = await gestor.accionBoton('publicar_ahora', { id: 'clip_flash' }, { ahoraMs });
  const resCola = await gestor.accionBoton('programar_cola', { id: 'clip_cola' }, { ahoraMs });
  const resFecha = await gestor.accionBoton(
    'programar_fecha_hora',
    { id: 'clip_agenda' },
    { ahoraMs, fechaHoraIso: '2026-11-29T09:30:00-04:00' }
  );

  assert.equal(llamadasDirectas, 1);
  assert.equal(resAhora.ok, true);
  assert.equal(resAhora.inmediato, true);
  assert.equal(gestor.cola.length, 1);
  assert.equal(resCola.modo, 'programar_cola');
  assert.equal(gestor.programadosFecha.length, 1);
  assert.equal(resFecha.modo, 'programar_fecha_hora');
});

test('publicar_ahora reporta fallo directo si la publicacion inmediata falla', async () => {
  const gestor = new GestorModosPublicacion({
    enviarInmediatoFn: async () => ({ ok: false, error: 'Sin conexion o archivo faltante' }),
  });

  const res = await gestor.accionBoton('publicar_ahora', { id: 'clip_roto' });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'Sin conexion o archivo faltante');
});
