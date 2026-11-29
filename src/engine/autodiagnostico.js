// ---------------------------------------------------------------------------
// Autodiagnostico de publicaciones (Parte 2 del asistente de marketing).
//
// Con los accesos OFICIALES de Instagram y Facebook activos, el sistema pregunta a la propia red si cada publicacion existe y
// deduce si funciono:
//   confirmado           la red devuelve el medio/video (Instagram con mediaId; Facebook directo, listo)
//   confirmado_reenvio   Facebook: el Reel que Instagram reenvio aparece de verdad en la Pagina
//   confirmado_respaldo  Facebook: Instagram fallo, entro el respaldo en cascada (Plan B) y el video esta en la Pagina
//   procesando           la red aun procesa el video o el reenvio todavia no aparece (se vuelve a mirar)
//   sin_verificar        el publicador dijo OK pero no se pudo comprobar (sin token, sin permiso, red caida, modo prueba, cookies)
//   no_encontrado        el publicador dijo OK pero la red NO lo tiene: no cumplio lo esperado
//   reintento            fallo y el programador lo volvera a intentar
//   fallo                no se publico (con el motivo real)
//
// Solo LEE: nunca publica ni republica (un diagnostico que duplicara un Reel seria peor que no diagnosticar). El veredicto se
// guarda en el trabajo con fecha/hora (programador.registrarDiagnostico) y el dashboard lo muestra en la bitacora.
// ---------------------------------------------------------------------------
import { programador as programadorDefecto } from './programador.js';
import { armarTexto } from './publicador.js';
import { logger } from '../utils/logger.js';
import { instagramConfigurado, verificarPublicacionInstagram } from '../services/instagramPublisher.js';
import { facebookConfigurado, verificarPublicacionFacebook, verificarReenvio } from '../services/facebookPublisher.js';

const MIN = 60 * 1000;
const DIA = 24 * 60 * MIN;

export const ESTADOS_DIAGNOSTICO = ['confirmado', 'confirmado_reenvio', 'confirmado_respaldo', 'procesando', 'sin_verificar', 'no_encontrado', 'reintento', 'fallo'];
const NIVEL = { confirmado: 'ok', confirmado_reenvio: 'ok', confirmado_respaldo: 'aviso', procesando: 'aviso', sin_verificar: 'aviso', no_encontrado: 'mal', reintento: 'aviso', fallo: 'mal' };
const CUMPLIO = { confirmado: true, confirmado_reenvio: true, confirmado_respaldo: true, no_encontrado: false, fallo: false };

/** Adaptadores por defecto sobre los clientes oficiales (todo es sustituible en las pruebas). */
export function adaptadoresMeta() {
  return {
    ig: { configurado: () => instagramConfigurado(), verificar: (p) => verificarPublicacionInstagram(p) },
    fb: { configurado: () => facebookConfigurado(), verificar: (p) => verificarPublicacionFacebook(p), verificarReenvio: (p) => verificarReenvio(p) },
  };
}

function diag(base, estado, resumen, extra = {}) {
  return {
    ...base,
    estado,
    nivel: NIVEL[estado],
    cumplio: estado in CUMPLIO ? CUMPLIO[estado] : null,
    resumen,
    ...extra,
  };
}

const corto = (t, n = 220) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/**
 * Deduce el resultado de UNA red de UN trabajo. Nunca lanza.
 * @param {{ red:string, job:object, resultado:object, ahora:number, ig:object, fb:object, graciaReenvioMs?:number }} p
 */
export async function diagnosticarResultado({ red, job, resultado, ahora, ig, fb, graciaReenvioMs = 15 * MIN }) {
  const r = resultado || null;
  const base = {
    intento: (r && r.intento) ?? (job && job.attempts) ?? null,
    publicadoEn: (r && r.timestamp) || null,
    verificadoEn: new Date(ahora).toISOString(),
    via: (r && r.via) || (r && r.codigo === 'CROSSPOST' ? 'reenvio' : null),
  };
  try {
    if (!r) return diag(base, 'procesando', 'Todavia no hay resultado de esta red.');

    // ---- no salio ----
    if (!r.ok) {
      const hayReintento = job && job.status === 'queued' && (job.attempts || 0) > 0;
      const motivo = corto(r.error || r.detalle || 'error sin detalle');
      const extra = { motivo, codigo: r.codigo || null };
      if (hayReintento) return diag(base, 'reintento', 'No salio en el intento ' + base.intento + ' y se vuelve a intentar: ' + motivo, extra);
      if (red === 'facebook' && r.via === 'respaldo') return diag(base, 'fallo', 'Instagram fallo, entro el respaldo en cascada y tampoco publico en Facebook: ' + motivo, { ...extra, respaldo: true });
      return diag(base, 'fallo', 'No se publico: ' + motivo, extra);
    }
    if (r.simulado) return diag(base, 'sin_verificar', 'Envio simulado (modo de prueba): no hay nada que comprobar en la red.');

    if (red === 'instagram') return await instagramOk({ base, r, ig });
    if (red === 'facebook') return await facebookOk({ base, r, job, fb, ahora, graciaReenvioMs });
    return diag(base, 'sin_verificar', 'El publicador la dio por publicada; esta red no ofrece API oficial para comprobarlo.');
  } catch (error) {
    logger.warn('Autodiagnostico: fallo inesperado al verificar', { red, mensaje: error && error.message });
    return diag(base, 'sin_verificar', 'No se pudo comprobar: ' + corto(error && error.message), { motivo: corto(error && error.message) });
  }
}

async function instagramOk({ base, r, ig }) {
  if (!r.mediaId) {
    return diag(base, 'sin_verificar', r.permalink ? 'Publicada (enlace guardado); Instagram no devolvio id para comprobarla.' : 'Publicada por cookies o confirmada por estado; sin id de medio no se puede comprobar en Instagram.', { permalink: r.permalink || null });
  }
  if (!ig || !ig.configurado()) return diag(base, 'sin_verificar', 'Sin acceso oficial de Instagram activo: no se puede comprobar en la red.', { id_red: r.mediaId });
  const v = await ig.verificar({ mediaId: r.mediaId });
  if (v.estado === 'encontrado') return diag(base, 'confirmado', 'Confirmada: el Reel esta publicado en Instagram.', { id_red: v.mediaId, permalink: v.permalink || r.permalink || null, publicadaSegunRed: v.publicadoEn || null });
  if (v.estado === 'no_encontrado') return diag(base, 'no_encontrado', 'El publicador la dio por publicada pero Instagram no encuentra el medio ' + r.mediaId + ' (borrado o rechazado).', { id_red: r.mediaId, motivo: corto(v.motivo) });
  return diag(base, 'sin_verificar', 'No se pudo preguntar a Instagram: ' + corto(v.motivo), { id_red: r.mediaId, motivo: corto(v.motivo), codigo: v.codigo || null });
}

function veredictoVideoFacebook({ base, v, resumenOk, estadoOk, extra }) {
  if (v.estado === 'encontrado') {
    const st = v.videoStatus;
    if (st === 'error' || st === 'expired') return diag(base, 'no_encontrado', 'Facebook tiene el video pero lo marca como "' + st + '": no se publico bien.', { ...extra, id_red: v.videoId, estadoRed: st });
    if (st && st !== 'ready') return diag(base, 'procesando', 'Facebook aun procesa el video (estado: ' + st + ').', { ...extra, id_red: v.videoId, estadoRed: st, permalink: v.permalink || null });
    return diag(base, estadoOk, resumenOk, { ...extra, id_red: v.videoId, estadoRed: st || null, permalink: v.permalink || null });
  }
  return null;
}

async function facebookOk({ base, r, job, fb, ahora, graciaReenvioMs }) {
  const configurado = Boolean(fb && fb.configurado());
  const cruzado = r.codigo === 'CROSSPOST';

  // ---- Plan B: Instagram fallo y entro el respaldo directo en la Pagina ----
  if (r.via === 'respaldo' && !cruzado) {
    const extra = { respaldo: true, motivoRespaldo: corto(r.motivoRespaldo || '') || null };
    if (!r.videoId || !configurado) return diag(base, 'sin_verificar', 'Entro el respaldo en cascada de Facebook (' + (extra.motivoRespaldo || 'Instagram fallo') + '); no se pudo comprobar en la Pagina.', extra);
    const v = await fb.verificar({ videoId: r.videoId });
    const ok = veredictoVideoFacebook({ base, v, resumenOk: 'Entro el respaldo en cascada: Instagram fallo (' + (extra.motivoRespaldo || 'sin detalle') + ') y el video esta publicado en la Pagina de Facebook.', estadoOk: 'confirmado_respaldo', extra });
    if (ok) return ok;
    if (v.estado === 'no_encontrado') return diag(base, 'no_encontrado', 'Entro el respaldo de Facebook pero la Pagina no encuentra el video ' + r.videoId + '.', { ...extra, id_red: r.videoId, motivo: corto(v.motivo) });
    return diag(base, 'sin_verificar', 'Entro el respaldo de Facebook; no se pudo preguntar a la Pagina: ' + corto(v.motivo), { ...extra, id_red: r.videoId, motivo: corto(v.motivo) });
  }

  // ---- Reenvio desde Instagram (Meta Accounts Center) ----
  if (cruzado) {
    if (!configurado) return diag(base, 'sin_verificar', 'Instagram publico y Meta reenvia a Facebook, pero sin token de Pagina no se puede comprobar que llegara.', { via: 'reenvio' });
    if (r.videoId) {
      const v = await fb.verificar({ videoId: r.videoId });
      const ok = veredictoVideoFacebook({ base, v, resumenOk: 'Confirmado: el Reel reenviado desde Instagram esta en la Pagina de Facebook.', estadoOk: 'confirmado_reenvio', extra: { via: 'reenvio' } });
      if (ok) return ok;
      if (v.estado === 'no_encontrado') return diag(base, 'no_encontrado', 'El reenvio figuraba como verificado pero la Pagina ya no encuentra el video ' + r.videoId + '.', { via: 'reenvio', id_red: r.videoId });
      return diag(base, 'sin_verificar', 'No se pudo preguntar a la Pagina por el reenvio: ' + corto(v.motivo), { via: 'reenvio', motivo: corto(v.motivo) });
    }
    const desde = Date.parse(r.timestamp) || ahora;
    const caption = armarTexto(job && job.descripcion, job && job.etiquetas);
    let busq;
    try { busq = await fb.verificarReenvio({ desde, caption }); } catch (error) { busq = { estado: 'inconcluso', motivo: error.message }; }
    if (busq.estado === 'encontrado') {
      return diag(base, 'confirmado_reenvio', 'Confirmado: el Reel reenviado desde Instagram aparece en la Pagina de Facebook.', { via: 'reenvio', id_red: busq.videoId || null, permalink: busq.permalink || null });
    }
    if (busq.estado === 'no_encontrado') {
      const edad = ahora - desde;
      if (edad < graciaReenvioMs) return diag(base, 'procesando', 'El reenvio aun no aparece en la Pagina (lleva ' + Math.max(0, Math.round(edad / MIN)) + ' min); se vuelve a mirar.', { via: 'reenvio' });
      return diag(base, 'no_encontrado', 'Instagram publico, pero el reenvio NO aparecio en la Pagina de Facebook tras ' + Math.round(edad / MIN) + ' min y el respaldo no entro. Revisa Accounts Center o activa FB_VERIFICAR_REENVIO=on.', { via: 'reenvio' });
    }
    return diag(base, 'sin_verificar', 'No se pudo leer la Pagina para comprobar el reenvio: ' + corto(busq.motivo), { via: 'reenvio', motivo: corto(busq.motivo) });
  }

  // ---- Publicacion directa en la Pagina ----
  if (!r.videoId) return diag(base, 'sin_verificar', 'Publicada en Facebook; no hay id de video para comprobarla.', { permalink: r.permalink || null });
  if (!configurado) return diag(base, 'sin_verificar', 'Sin acceso oficial de la Pagina activo: no se puede comprobar en la red.', { id_red: r.videoId });
  const v = await fb.verificar({ videoId: r.videoId });
  const ok = veredictoVideoFacebook({ base, v, resumenOk: 'Confirmada: el video esta publicado en la Pagina de Facebook.', estadoOk: 'confirmado', extra: { via: 'directo' } });
  if (ok) return ok;
  if (v.estado === 'no_encontrado') return diag(base, 'no_encontrado', 'El publicador la dio por publicada pero la Pagina no encuentra el video ' + r.videoId + '.', { id_red: r.videoId, motivo: corto(v.motivo) });
  return diag(base, 'sin_verificar', 'No se pudo preguntar a Facebook: ' + corto(v.motivo), { id_red: r.videoId, motivo: corto(v.motivo) });
}

/** ¿Hay que (volver a) diagnosticar esta red del trabajo? */
export function necesitaDiagnostico(job, red, ahora, { sinVerificarCadaMs = 30 * MIN, maxSinVerificar = 4, maxProcesando = 20, procesandoCadaMs = 60 * 1000 } = {}) {
  const r = job && job.resultados && job.resultados[red];
  if (!r) return false;
  const d = job.diagnostico && job.diagnostico[red];
  if (!d) return true;
  if ((d.intento ?? null) !== (r.intento ?? null)) return true;
  const edad = ahora - (Date.parse(d.verificadoEn) || 0);
  if (d.estado === 'reintento') return job.status !== 'queued';
  if (d.estado === 'procesando') return edad >= procesandoCadaMs && (d.verificaciones || 0) < maxProcesando;
  if (d.estado === 'sin_verificar') return edad >= sinVerificarCadaMs && (d.verificaciones || 0) < maxSinVerificar;
  return false;
}

/**
 * Orquestador: recorre los trabajos con resultados, verifica lo que falta y guarda el veredicto en el programador.
 * `iniciar()` lo repite cada DIAG_INTERVALO_SEG (120 s) salvo DIAG_AUTO=off; ademas se puede disparar al terminar un envio.
 */

function construirResumenSumo(items = []) {
  const porRed = {};
  const porEnfoque = {};
  let confirmados = 0;
  let procesando = 0;
  let sinVerificar = 0;
  let fallidos = 0;

  for (const item of items) {
    const red = String(item?.red || "general").toLowerCase();
    const estado = String(item?.estado || "").toLowerCase();
    const enfoque = String(item?.enfoque || item?.sumo?.enfoque || "general").toLowerCase();

    if (!porRed[red]) porRed[red] = { ok: 0, pendiente: 0, fallo: 0 };
    if (!porEnfoque[enfoque]) porEnfoque[enfoque] = { total: 0, ok: 0 };
    porEnfoque[enfoque].total += 1;

    if (estado.startsWith("confirmado")) {
      confirmados += 1;
      porRed[red].ok += 1;
      porEnfoque[enfoque].ok += 1;
    } else if (estado === "procesando") {
      procesando += 1;
      porRed[red].pendiente += 1;
    } else if (estado === "sin_verificar") {
      sinVerificar += 1;
      porRed[red].pendiente += 1;
    } else if (estado) {
      fallidos += 1;
      porRed[red].fallo += 1;
    }
  }

  return { confirmados, procesando, sinVerificar, fallidos, porRed, porEnfoque };
}

export function crearAutodiagnostico({ programador = programadorDefecto, ig, fb, ahora = Date.now, env = process.env, intervaloMs, maxPorBarrido = 15, diasAtras = 14 } = {}) {
  const meta = adaptadoresMeta();
  const adIg = ig || meta.ig;
  const adFb = fb || meta.fb;
  const apagado = /^(0|off|false|no)$/i.test(String(env.DIAG_AUTO ?? '').trim());
  const cada = intervaloMs ?? Math.max(15, Number(env.DIAG_INTERVALO_SEG) || 120) * 1000;
  let ocupado = false;
  let temporizador = null;
  let pendienteSoon = null;
  let ultimo = null;
  let acumulado = [];

  async function diagnosticarJob(job, { forzar = false } = {}) {
    const hecho = [];
    for (const red of job.platforms || []) {
      if (!job.resultados || !job.resultados[red]) continue;
      if (!forzar && !necesitaDiagnostico(job, red, ahora())) continue;
      const d = await diagnosticarResultado({ red, job, resultado: job.resultados[red], ahora: ahora(), ig: adIg, fb: adFb });
      const guardado = await programador.registrarDiagnostico(job.id, red, d);
      if (guardado) hecho.push(guardado);
    }
    return hecho;
  }

  /** Un barrido. `jobId` limita a un trabajo; `forzar` ignora la antiguedad del diagnostico previo. */
  async function barrer({ jobId = null, forzar = false } = {}) {
    if (ocupado) return { ok: false, motivo: 'ocupado', diagnosticados: 0 };
    ocupado = true;
    try {
      await programador.cargar();
      const corte = ahora() - diasAtras * DIA;
      const candidatos = programador.listar()
        .filter((j) => (jobId ? j.id === jobId : Date.parse(j.actualizadoEn) >= corte))
        .filter((j) => j.resultados && Object.keys(j.resultados).length > 0)
        .sort((a, b) => Date.parse(b.actualizadoEn) - Date.parse(a.actualizadoEn));
      const guardados = [];
      for (const job of candidatos) {
        if (guardados.length >= maxPorBarrido) break;
        const resJob = await diagnosticarJob(job, { forzar });
        guardados.push(...resJob);
        acumulado = [...resJob, ...acumulado].slice(0, 120);
      }
      ultimo = { en: new Date(ahora()).toISOString(), diagnosticados: guardados.length };
      return { ok: true, diagnosticados: guardados.length, diagnosticos: guardados };
    } catch (error) {
      logger.warn('Autodiagnostico: barrido fallido', { mensaje: error.message });
      return { ok: false, motivo: error.message, diagnosticados: 0 };
    } finally {
      ocupado = false;
    }
  }

  /** Tras un envio: un barrido breve despues (da tiempo a que la red registre el medio). */
  function pronto(esperaMs = 8000) {
    if (apagado || pendienteSoon) return;
    pendienteSoon = setTimeout(() => { pendienteSoon = null; barrer().catch(() => {}); }, esperaMs);
    if (pendienteSoon.unref) pendienteSoon.unref();
  }

  function iniciar() {
    if (apagado || temporizador) return false;
    const primero = setTimeout(() => barrer().catch(() => {}), 20 * 1000);
    if (primero.unref) primero.unref();
    temporizador = setInterval(() => { barrer().catch(() => {}); }, cada);
    if (temporizador.unref) temporizador.unref();
    return true;
  }
  function detener() {
    if (temporizador) clearInterval(temporizador);
    if (pendienteSoon) clearTimeout(pendienteSoon);
    temporizador = null; pendienteSoon = null;
  }

  return { barrer, diagnosticarJob, pronto, iniciar, detener, estado: () => ({ activo: Boolean(temporizador), apagado, intervaloSeg: Math.round(cada / 1000), ultimo, resumenSumo: construirResumenSumo(acumulado) }) };
}

export const autodiagnostico = crearAutodiagnostico();
