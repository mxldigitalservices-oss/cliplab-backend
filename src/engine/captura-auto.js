
// Ciclo automatico: captura por tematica + limpieza. No toca el ritmo ni la bitacora del programador.
import { limpiarUsados } from './captura-limpieza.js';

export function iniciarAuto({ captura, repo, rm, log = () => {}, env = process.env }) {
  if (env.CAPTURA_AUTO === '0') return { detener() {}, activo: false };
  const cadaMs = (Number(env.CAPTURA_CADA_MIN) || 20) * 60 * 1000;
  const limpiezaMs = (Number(env.CAPTURA_LIMPIEZA_MIN) || 5) * 60 * 1000;
  const graciaMs = (Number(env.CAPTURA_GRACIA_MIN) || 10) * 60 * 1000;
  const retencionFuentesMs = (Number(env.CAPTURA_FUENTES_DIAS) || 90) * 86400000;

  const t1 = setInterval(() => {
    captura.capturarTodas().catch((e) => log('captura.auto.error', { error: e.message }));
  }, cadaMs);
  const t2 = setInterval(async () => {
    try {
      await limpiarUsados({ repo, rm, log, graciaMs });
      await repo.podarFuentes(new Date(Date.now() - retencionFuentesMs));
    } catch (e) { log('captura.limpieza.error', { error: e.message }); }
  }, limpiezaMs);
  const arranqueInicial = setTimeout(() => {
    captura.capturarTodas().catch((e) => log('captura.auto.inicial.error', { error: e.message }));
  }, 15000);
  arranqueInicial.unref();
  t1.unref(); t2.unref();
  log('captura.auto.on', { cadaMs, limpiezaMs });
  return { activo: true, detener() { clearInterval(t1); clearInterval(t2); } };
}
