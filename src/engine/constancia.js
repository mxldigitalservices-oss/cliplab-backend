// ---------------------------------------------------------------------------
// Constancia de publicaciones (Parte 2 del asistente de marketing) - logica PURA, sin disco ni red.
//
//  1) `construirCalendario`: la cola automatica con la fecha y hora asignadas a cada turno (hora local de la jornada).
//  2) `construirBitacora`:   registro historico, una fila por envio y por red, con la hora EXACTA en que salio, el codigo de
//     publicacion unico, el estado y el autodiagnostico guardado (si ya se verifico).
// Todo se calcula desde lo que el programador ya guarda (trabajos + historial): no hay una segunda fuente de verdad que pueda
// desincronizarse del dashboard.
// ---------------------------------------------------------------------------

const HORA = 3600 * 1000;
const dos = (n) => String(n).padStart(2, '0');

const desplazar = (ms, off) => new Date(ms + off * HORA);

/** { fecha: 'YYYY-MM-DD', hora: 'HH:MM', horaExacta: 'HH:MM:SS' } en la zona de la jornada (offset en horas respecto a UTC). */
export function partesLocales(valor, offsetHoras = 0) {
  const ms = typeof valor === 'number' ? valor : Date.parse(valor);
  if (!Number.isFinite(ms)) return null;
  const d = desplazar(ms, offsetHoras);
  const hh = dos(d.getUTCHours());
  const mm = dos(d.getUTCMinutes());
  return { fecha: d.toISOString().slice(0, 10), hora: hh + ':' + mm, horaExacta: hh + ':' + mm + ':' + dos(d.getUTCSeconds()) };
}

export const etiquetaZona = (off) => 'UTC' + (off >= 0 ? '+' : '-') + Math.abs(off);

const NOMBRES_RED = { tiktok: 'TikTok', instagram: 'Instagram', facebook: 'Facebook' };
export const nombreRed = (red) => NOMBRES_RED[red] || String(red);

/** De donde salio la fecha: 'auto' (autoprogramacion), 'manual' (la eligio la persona) o 'cola' (sin fecha: sale al primer hueco del ritmo). */
export function origenDeFecha(job) {
  if (job && job.autoFecha) return 'auto';
  if (job && job.fechaManual) return 'manual';
  return 'cola';
}

/**
 * Calendario de lo que viene.
 * @param {object[]} jobs      trabajos del programador (programador.listar())
 * @param {object} [o]         { ahora (ms), utcOffsetHoras, autoprogramar }
 * @returns {{ zona:string, total:number, proximo:object|null, turnos:object[], porDia:Array<{fecha:string, turnos:object[]}>, autoprogramar:boolean }}
 */
export function construirCalendario(jobs, { ahora = Date.now(), utcOffsetHoras = 0, autoprogramar = false, proyeccion = null } = {}) {
  const activos = (Array.isArray(jobs) ? jobs : [])
    .filter((j) => j && (j.status === 'queued' || j.status === 'running'))
    // Un turno "por ritmo" (sin fecha propia) se ubica en su hora ESTIMADA de salida, no en la hora en que se encolo.
    .map((j) => {
      const real = Date.parse(j.scheduledAt);
      const est = proyeccion && j.status === 'queued' && origenDeFecha(j) === 'cola' ? proyeccion[j.id] : undefined;
      return { j, t: Number.isFinite(est) ? est : real, proyectado: Number.isFinite(est) };
    })
    .sort((a, b) => (a.j.status === 'running' ? -1 : 0) - (b.j.status === 'running' ? -1 : 0) || (Number.isFinite(a.t) ? a.t : Infinity) - (Number.isFinite(b.t) ? b.t : Infinity));

  const turnos = activos.map(({ j, t, proyectado }, i) => {
    const local = partesLocales(t, utcOffsetHoras);
    const vencido = Number.isFinite(t) && t <= ahora && j.status === 'queued' && !proyectado;
    return {
      turno: i + 1,
      jobId: j.id ?? null,
      clipId: j.clipId ?? null,
      publication_code: j.publication_code ?? null,
      variante: j.variante ?? null,
      redes: Array.isArray(j.platforms) ? [...j.platforms] : [],
      scheduledAt: Number.isFinite(t) ? new Date(t).toISOString() : null,
      fecha: local ? local.fecha : null,
      hora: local ? local.hora : null,
      estado: j.status === 'running' ? 'publicando' : (j.attempts > 0 ? 'reintento' : (vencido ? 'vencido' : 'programado')),
      origen: origenDeFecha(j),
      intentos: j.attempts ?? 0,
      enMinutos: Number.isFinite(t) ? Math.round((t - ahora) / 60000) : null,
      resumen: String(j.descripcion || '').replace(/\s+/g, ' ').trim().slice(0, 80),
      error: j.lastError || null,
      proyectado,
      estimadoEn: proyectado ? new Date(t).toISOString() : null,
      reajustado: Boolean(j.reajustes),
      fechaOriginal: j.fechaOriginal || null,
      motivoReajuste: j.motivoReajuste || null,
    };
  });

  const porDia = [];
  for (const t of turnos) {
    const clave = t.fecha || 'sin-fecha';
    let grupo = porDia.find((g) => g.fecha === clave);
    if (!grupo) porDia.push((grupo = { fecha: clave, turnos: [] }));
    grupo.turnos.push(t);
  }
  return { zona: etiquetaZona(utcOffsetHoras), total: turnos.length, proximo: turnos.find((t) => t.estado !== 'publicando') || turnos[0] || null, turnos, porDia, autoprogramar: Boolean(autoprogramar) };
}

/** Como salio un resultado de una red: api | reenvio | respaldo | cookies | simulado. */
export function viaDeResultado(red, r) {
  if (!r) return null;
  if (r.simulado) return 'simulado';
  if (r.via === 'respaldo') return 'respaldo';
  if (r.codigo === 'CROSSPOST') return 'reenvio';
  if (r.mediaId || r.videoId) return 'api';
  return r.ok ? 'cookies' : (r.via || null);
}

/**
 * Bitacora historica: una fila por (envio, red). El diagnostico solo se adjunta a la fila del MISMO intento en que se verifico.
 * @param {{ historial:object[], jobs:object[] }} datos
 * @param {{ limite?:number, utcOffsetHoras?:number, red?:string }} [o]
 */
export function construirBitacora({ historial = [], jobs = [] } = {}, { limite = 200, utcOffsetHoras = 0, red = null } = {}) {
  const porId = new Map((Array.isArray(jobs) ? jobs : []).map((j) => [j.id, j]));
  const filas = [];
  for (const e of Array.isArray(historial) ? historial : []) {
    const job = porId.get(e.jobId) || null;
    for (const [r, res] of Object.entries(e.resultados || {})) {
      if (red && r !== red) continue;
      const cuando = (res && res.timestamp) || e.fin || e.inicio || null;
      const local = partesLocales(cuando, utcOffsetHoras);
      const diag = job && job.diagnostico && job.diagnostico[r] && (job.diagnostico[r].intento == null || job.diagnostico[r].intento === e.intento) ? job.diagnostico[r] : null;
      const reintentando = !res.ok && e.estadoFinal === 'queued';
      filas.push({
        id: (e.id || e.jobId || 'h') + ':' + r,
        jobId: e.jobId ?? null,
        clipId: e.clipId ?? (job && job.clipId) ?? null,
        publication_code: e.publication_code ?? (job && job.publication_code) ?? null,
        red: r,
        etiqueta: nombreRed(r),
        timestamp: cuando,
        fecha: local ? local.fecha : null,
        hora: local ? local.horaExacta : null,
        zona: etiquetaZona(utcOffsetHoras),
        estado: res.ok ? 'publicado' : (res.cancelado ? 'cancelado' : (reintentando ? 'reintentando' : 'fallido')),
        intento: e.intento ?? null,
        origen: e.origen || 'cola',
        via: viaDeResultado(r, res),
        detalle: String(res.detalle || '').slice(0, 300) || null,
        error: res.ok ? null : String(res.error || res.detalle || 'error').slice(0, 300),
        id_red: res.mediaId || res.videoId || null,
        permalink: (diag && diag.permalink) || res.permalink || null,
        diagnostico: diag ? { ...diag } : null,
      });
    }
  }
  filas.sort((a, b) => (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0));
  const recorte = filas.slice(0, Math.max(1, Math.floor(Number(limite) || 200)));
  const cuenta = (f) => recorte.filter(f).length;
  return {
    zona: etiquetaZona(utcOffsetHoras),
    total: filas.length,
    resumen: {
      publicados: cuenta((x) => x.estado === 'publicado'),
      fallidos: cuenta((x) => x.estado === 'fallido'),
      confirmados: cuenta((x) => x.diagnostico && x.diagnostico.cumplio === true),
      conProblema: cuenta((x) => x.diagnostico && (x.diagnostico.cumplio === false)),
      sinVerificar: cuenta((x) => x.estado === 'publicado' && !x.diagnostico),
    },
    filas: recorte,
  };
}
