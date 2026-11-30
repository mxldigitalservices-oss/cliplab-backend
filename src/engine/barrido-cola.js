// ---------------------------------------------------------------------------
// Motor automatico interno: que el sistema publique SOLO, sin que nadie pulse "Publicar ahora".
//
// Por que el automatico no disparaba (la publicacion directa funciona porque no depende de nada de esto):
//   1) AUTO_PUBLICAR y PROG_AUTOARRANQUE estaban apagados por defecto. Sin ellos ningun clip entra solo a la cola y, tras cada deploy,
//      el programador queda APAGADO. Aqui se encienden solos cuando ya hay credenciales de Instagram/Facebook (un valor explicito,
//      incluido "off", siempre manda).
//   2) Autopublicar solo encolaba el clip en el instante en que terminaba el render. Todo clip que quedo 'listo' antes (de En Vivo, de
//      un enlace pegado, de antes de un deploy, o cuyo encolado fallo) se quedaba en la bandeja para siempre. El barrido revisa
//      periodicamente los clips listos y mete en la cola los que no tienen turno.
//
// Reglas del barrido (sin duplicar jamas):
//   - solo clips 'listo', con mp4 real (>0 bytes), no archivados, no publicados y que NO sean de una serie (tienen su cola);
//   - se salta cualquier clip que ya tenga un trabajo (en cola, en curso, publicado o fallido: lo fallido sigue su propio reintento);
//   - encola del mas viejo al mas nuevo (no deja piezas rezagadas) y solo hasta llenar BARRIDO_COLA_MAX trabajos pendientes.
// Variables: BARRIDO_COLA=off (apaga), BARRIDO_COLA_MIN=2 (cada cuantos minutos), BARRIDO_COLA_MAX=12 (pendientes maximos en cola).
// ---------------------------------------------------------------------------
import { logger } from '../utils/logger.js';
import { redesAutoPublicar, autoPublicarClip } from './autopublicar.js';
import { estadoArchivo } from '../limpieza-clips.js';

const APAGADO = /^(0|off|false|no)$/i;
const vacio = (v) => v === undefined || v === null || String(v).trim() === '';

/**
 * Enciende AUTO_PUBLICAR y PROG_AUTOARRANQUE cuando faltan y ya hay credenciales de Meta. Un valor explicito (incluso "off") se respeta.
 * Devuelve lo que decidio, para registrarlo.
 */
export function aplicarDefectosAutomaticos(env = process.env, { instagram = false, facebook = false, crosspost = false } = {}) {
  const decidido = {};
  if (vacio(env.AUTO_PUBLICAR) && env.AUTO_PUBLICAR === undefined) {
    const redes = [];
    if (instagram) redes.push('instagram');
    if (facebook || (instagram && crosspost)) redes.push('facebook');
    if (redes.length) { env.AUTO_PUBLICAR = redes.join(','); decidido.AUTO_PUBLICAR = env.AUTO_PUBLICAR; }
  }
  if (vacio(env.PROG_AUTOARRANQUE) && redesAutoPublicar(env).length) { env.PROG_AUTOARRANQUE = 'on'; decidido.PROG_AUTOARRANQUE = 'on'; }
  return decidido;
}

/** Una pasada: encola los clips listos que no tienen turno. */
export async function barrerClipsListos({ programador, almacen, env = process.env, encolarClip = autoPublicarClip, estadoDeArchivo = estadoArchivo } = {}) {
  const resultado = { encolados: 0, candidatos: 0, motivo: null, ids: [] };
  if (APAGADO.test(String(env.BARRIDO_COLA ?? '').trim())) return { ...resultado, motivo: 'barrido-apagado' };
  if (redesAutoPublicar(env).length === 0) return { ...resultado, motivo: 'auto-publicar-apagado' };
  try { await programador.cargar(); } catch (error) { return { ...resultado, motivo: 'programador-no-carga: ' + error.message }; }

  const jobs = programador.listar();
  const conTurno = new Set(jobs.filter((j) => j.clipId && j.status !== 'cancelled').map((j) => j.clipId));
  const pendientes = jobs.filter((j) => j.status === 'queued' || j.status === 'running').length;
  const maxCola = Math.max(1, Number(env.BARRIDO_COLA_MAX) || 12);
  let hueco = maxCola - pendientes;
  if (hueco <= 0) return { ...resultado, motivo: 'cola-llena' };

  const candidatos = almacen
    .clipsDonde((c) => c.estado === 'listo' && c.url && !c.archivadoEn && !c.publicadoEn && !c.serie && !conTurno.has(c.id) && !(c.autoPublicar && c.autoPublicar.jobs && c.autoPublicar.jobs.length))
    .sort((a, b) => String(a.creadoEn).localeCompare(String(b.creadoEn)));
  resultado.candidatos = candidatos.length;

  for (const clip of candidatos) {
    if (hueco <= 0) break;
    const archivo = await estadoDeArchivo(clip);
    if (archivo.estado !== 'ok') continue;   // sin mp4 real: la purga se encarga, aqui no se encola
    const r = await encolarClip(clip.id, { env, programador, almacen });
    if (r && r.jobs && r.jobs.length) { resultado.encolados++; resultado.ids.push(clip.id); hueco -= r.jobs.length; }
  }
  return resultado;
}

/** Barrido periodico (y uno poco despues de arrancar). Devuelve la funcion que lo detiene. */
export function iniciarBarridoCola({ programador, almacen, env = process.env, setIntervalFn = setInterval, clearIntervalFn = clearInterval } = {}) {
  if (APAGADO.test(String(env.BARRIDO_COLA ?? '').trim())) return () => {};
  const cadaMs = Math.max(30, Number(env.BARRIDO_COLA_MIN) > 0 ? Number(env.BARRIDO_COLA_MIN) * 60 : 120) * 1000;
  let enCurso = false;
  const pasada = async () => {
    if (enCurso) return;
    enCurso = true;
    try {
      const r = await barrerClipsListos({ programador, almacen, env });
      if (r.encolados > 0) logger.info('Barrido de cola: clips listos enviados a publicar', { encolados: r.encolados, candidatos: r.candidatos });
    } catch (error) {
      logger.warn('Barrido de cola fallido', { mensaje: error.message });
    } finally { enCurso = false; }
  };
  const arranque = setTimeout(pasada, 20 * 1000);
  const t = setIntervalFn(pasada, cadaMs);
  if (arranque.unref) arranque.unref();
  if (t && t.unref) t.unref();
  return () => { clearTimeout(arranque); clearIntervalFn(t); };
}
