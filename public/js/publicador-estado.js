// Logica PURA (sin DOM ni red) del panel "Programar y Publicar": estado de cada red segun la API oficial, resumen de la
// cola y validacion de lo que se va a programar. Vive aparte para poder probarla en Node.

export const REDES = [
  { id: 'tiktok', nombre: 'TikTok' },
  { id: 'instagram', nombre: 'Instagram' },
  { id: 'facebook', nombre: 'Facebook' },
];
export const nombreRed = (id) => (REDES.find((r) => r.id === id) || { nombre: id }).nombre;

/** Nivel de un estado de cookies: ok | mal (solo si hay un problema REAL: vencida/expirada) | '' (sin datos o sin configurar). */
export function nivelCookie(v) {
  const s = String(v && typeof v === 'object' ? (v.estado ?? '') : v ?? '').toLowerCase();
  if (v === true || /^(activa|activo|ok|valida|válida|conectad)/.test(s)) return 'ok';
  if (/^(expirada|vencida|caducada|ilegible|error)/.test(s)) return 'mal';
  return '';   // sin_sesion / desconocido: no es una falla, simplemente no hay cookies
}

function textoCookie(v) {
  const s = String(v && typeof v === 'object' ? (v.estado ?? '') : v ?? '').toLowerCase();
  if (!s || s === 'desconocido') return 'sin datos';
  if (s === 'sin_sesion') return 'sin cookies';
  return s;
}

/**
 * Como esta conectada una red y en que nivel mostrarla.
 *  conexiones: respuesta de /api/connections/status (o null si aun no cargo)
 *  cookies:    estado de cookies de esa red (de /api/programador/cola -> cookiesRedes[red])
 * La API oficial MANDA: una red con token valido es verde aunque no tenga cookies; las cookies solo se muestran como respaldo.
 * Rojo = problema real (token de Meta rechazado, cookies vencidas), nunca "no hay cookies".
 */
export function viaDeRed(redId, { conexiones = null, cookies = null } = {}) {
  const respaldo = { nivel: nivelCookie(cookies), texto: textoCookie(cookies) };
  const base = { red: redId, nombre: nombreRed(redId), respaldo };

  if (redId === 'instagram' && conexiones && conexiones.configurado) {
    const ig = conexiones.instagram || {};
    if (ig.connected) {
      const dias = ig.token && Number.isFinite(ig.token.diasRestantes) ? ig.token.diasRestantes : null;
      const porVencer = dias !== null && dias <= 7;
      return { ...base, nivel: porVencer ? 'aviso' : 'ok', via: 'api', chip: 'API oficial', cuenta: ig.username ? '@' + ig.username : 'Cuenta conectada',
        detalle: porVencer ? 'El token vence en ' + dias + ' día(s): renuévalo' : 'Publica por la API oficial de Instagram (sin cookies)' };
    }
    return { ...base, nivel: 'mal', via: 'api', chip: 'Token con problema', cuenta: null,
      detalle: (ig.error && ig.error.mensaje) || 'Meta rechazó el token de Instagram' };
  }

  if (redId === 'facebook' && conexiones && conexiones.facebook) {
    const f = conexiones.facebook;
    if (f.metodo === 'pagina_api') {
      if (f.pagina_conectada) {
        return { ...base, nivel: 'ok', via: 'api', chip: 'API oficial', cuenta: f.pagina || 'Página conectada',
          detalle: f.respaldo_activo ? 'Reenvío desde Instagram + respaldo directo en la Página' : 'Publica directo en la Página por API oficial' };
      }
      return { ...base, nivel: 'mal', via: 'api', chip: 'Token con problema', cuenta: null,
        detalle: (f.pagina_error && f.pagina_error.mensaje) || 'Meta rechazó el token de la Página' };
    }
    if (f.metodo === 'crosspost') {
      return { ...base, nivel: 'ok', via: 'reenvio', chip: 'Reenvío', cuenta: 'Desde Instagram', detalle: 'Facebook recibe el Reel que Instagram reenvía (Meta Accounts Center)' };
    }
  }

  // Sin API oficial para esta red: cookies (TikTok siempre; Instagram/Facebook solo si no hay token configurado).
  if (respaldo.nivel === 'ok') return { ...base, nivel: 'ok', via: 'cookies', chip: 'Cookies', cuenta: null, detalle: 'Publica con la sesión de cookies guardada' };
  if (respaldo.nivel === 'mal') return { ...base, nivel: 'mal', via: 'cookies', chip: 'Cookies vencidas', cuenta: null, detalle: 'La sesión de cookies venció: pégalas de nuevo en Conexiones' };
  return { ...base, nivel: '', via: 'ninguna', chip: 'Sin conectar', cuenta: null,
    detalle: redId === 'tiktok' ? 'TikTok solo funciona con cookies: pégalas en Conexiones' : 'Sin API oficial ni cookies: conéctala en Conexiones' };
}

const ESTADOS = { queued: 'En cola', running: 'Publicando', published: 'Publicado', failed: 'Falló', cancelled: 'Cancelado' };

/** Normaliza un trabajo del programador a lo que pinta la tabla. */
export function itemDeCola(it) {
  const redes = Array.isArray(it.platforms) ? it.platforms : (it.red ? String(it.red).split(/[,\s]+/).filter(Boolean) : []);
  return {
    id: it.id ?? it._id ?? null,
    clipId: it.clipId ?? it.clip ?? null,
    redes,
    status: it.status ?? '',
    estado: ESTADOS[it.status] ?? it.estado ?? '—',
    fecha: it.scheduledAt ?? it.fecha ?? it.programadoPara ?? null,
    publicadoEn: it.publicadoEn ?? null,
    intentos: it.attempts ?? 0,
    error: it.lastError ?? it.error ?? null,
    resultados: it.resultados || {},
  };
}

/** Separa la cola en: pendientes (por fecha), con problemas, y publicados recientes (max 5). */
export function agruparCola(items, ahoraMs = Date.now()) {
  const lista = (Array.isArray(items) ? items : []).map(itemDeCola);
  const f = (x) => { const t = Date.parse(x.fecha); return Number.isFinite(t) ? t : Infinity; };
  const pendientes = lista.filter((x) => x.status === 'queued' || x.status === 'running').sort((a, b) => (a.status === 'running' ? -1 : 0) - (b.status === 'running' ? -1 : 0) || f(a) - f(b));
  const problemas = lista.filter((x) => x.status === 'failed').sort((a, b) => f(b) - f(a));
  const recientes = lista.filter((x) => x.status === 'published').sort((a, b) => (Date.parse(b.publicadoEn) || f(b)) - (Date.parse(a.publicadoEn) || f(a))).slice(0, 5);
  const cancelados = lista.filter((x) => x.status === 'cancelled' && ahoraMs - f(x) < 24 * 3600 * 1000).length;
  return { pendientes, problemas, recientes, cancelados };
}

const dosDig = (n) => String(n).padStart(2, '0');
const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

/** "sáb 28 nov, 15:40" (hora local del navegador). */
export function fechaLegible(valor) {
  const d = new Date(valor);
  if (Number.isNaN(d.getTime())) return '—';
  return DIAS[d.getDay()] + ' ' + d.getDate() + ' ' + MESES[d.getMonth()] + ', ' + dosDig(d.getHours()) + ':' + dosDig(d.getMinutes());
}

/** "en 25 min", "en 3 h", "hace 10 min". */
export function enRelativo(valor, ahoraMs = Date.now()) {
  const t = new Date(valor).getTime();
  if (!Number.isFinite(t)) return '';
  const min = Math.round((t - ahoraMs) / 60000);
  const abs = Math.abs(min);
  const u = abs < 60 ? abs + ' min' : abs < 1440 ? Math.round(abs / 60) + ' h' : Math.round(abs / 1440) + ' d';
  if (abs < 1) return 'ahora';
  return min > 0 ? 'en ' + u : 'hace ' + u;
}

/** Cuando sale un trabajo de la cola, en lenguaje claro. */
export function cuandoSale(item, estadoProg = {}, ahoraMs = Date.now()) {
  if (item.status === 'running') return { texto: 'Publicando ahora…', clase: 'ahora' };
  if (item.status === 'published') return { texto: 'Publicado ' + (item.publicadoEn ? fechaLegible(item.publicadoEn) : ''), clase: 'ok' };
  if (item.status === 'failed') return { texto: 'Falló tras ' + (item.intentos || 0) + ' intento(s)', clase: 'mal' };
  if (item.status === 'cancelled') return { texto: 'Cancelado', clase: '' };
  const t = Date.parse(item.fecha);
  if (!Number.isFinite(t)) return { texto: 'En cola', clase: '' };
  if (t > ahoraMs) return { texto: 'Sale ' + fechaLegible(t) + ' (' + enRelativo(t, ahoraMs) + ')', clase: 'prog' };
  const prox = Date.parse(estadoProg.proximaEjecucion);
  if (estadoProg.activo === false) return { texto: 'Vencido: el programador está apagado', clase: 'mal' };
  if (Number.isFinite(prox) && prox > ahoraMs) return { texto: 'Esperando turno: próximo envío posible ' + fechaLegible(prox), clase: 'espera' };
  return { texto: 'Sale en cuanto el ritmo del programador lo permita', clase: 'espera' };
}

/** Linea de ritmo del programador. */
export function resumenRitmo(estado = {}, ahoraMs = Date.now()) {
  const partes = [];
  partes.push(estado.activo ? 'Programador ACTIVO' : 'Programador APAGADO');
  partes.push((estado.enCola ?? 0) + ' en cola');
  if (estado.tope && estado.tope.porHora != null) partes.push('Tope ' + (estado.tope.usadosUltimaHora ?? 0) + '/' + estado.tope.porHora + ' por hora');
  const prox = Date.parse(estado.proximaEjecucion);
  if (estado.activo && Number.isFinite(prox) && prox > ahoraMs) partes.push('Próximo envío posible ' + fechaLegible(prox));
  return partes;
}

/**
 * Valida lo que se va a enviar. modo: 'ahora' | 'cola' | 'fecha'.
 * redesEstado: { instagram: viaDeRed(...), ... } -> avisa si una red elegida tiene problema.
 */
export function validarEnvio({ clipId, redes, modo, fechaLocal, redesEstado = {}, enRedes = {}, ahoraMs = Date.now() }) {
  const errores = [];
  const avisos = [];
  if (!clipId) errores.push('Elige el clip.');
  if (!redes || redes.length === 0) errores.push('Marca al menos una red.');
  if (modo === 'fecha') {
    const t = fechaLocal ? new Date(fechaLocal).getTime() : NaN;
    if (!Number.isFinite(t)) errores.push('Indica la fecha y hora.');
    else if (t < ahoraMs - 60000) errores.push('La fecha ya pasó: elige una futura.');
    else if (t > ahoraMs + 30 * 86400000) avisos.push('Es dentro de más de 30 días.');
  }
  for (const r of redes || []) {
    if (enRedes[r]) avisos.push(nombreRed(r) + ': este clip ya se publicó ahí (se duplicaría).');
    const e = redesEstado[r];
    if (e && e.nivel === 'mal') avisos.push(nombreRed(r) + ': ' + e.detalle);
    else if (e && e.via === 'ninguna') avisos.push(nombreRed(r) + ': ' + e.detalle);
  }
  return { ok: errores.length === 0, errores, avisos };
}

/** Frase de confirmacion: que se hara y por que via. */
export function resumenEnvio({ redes, modo, fechaLocal, redesEstado = {} }) {
  if (!redes || redes.length === 0) return 'Elige clip, redes y cuándo.';
  const vias = redes.map((r) => nombreRed(r) + (redesEstado[r] && redesEstado[r].chip ? ' (' + redesEstado[r].chip + ')' : '')).join(' · ');
  const cuando = modo === 'ahora' ? 'se publica en este momento'
    : modo === 'fecha' ? (fechaLocal ? 'sale ' + fechaLegible(fechaLocal) : 'elige fecha y hora')
      : 'entra a la cola y sale cuando el ritmo del programador lo permita';
  return vias + ' — ' + cuando + '.';
}

export function formatoTamano(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '';
  return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
}

/** "sáb 28 nov" a partir de un dia 'YYYY-MM-DD' ya expresado en la zona de la jornada (sin convertir de zona horaria). */
export function etiquetaDia(fecha) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(fecha ?? ''));
  if (!m) return 'Sin fecha';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return DIAS[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MESES[d.getUTCMonth()];
}

/** "2026-11-28 14:32:07" -> "28 nov · 14:32:07" (la hora exacta tal como la registro el servidor en la zona de la jornada). */
export function fechaHoraBitacora(fila) {
  if (!fila || !fila.fecha) return '—';
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(fila.fecha);
  const dia = m ? Number(m[2]) + ' ' + MESES[Number(m[1]) - 1] : fila.fecha;
  return dia + ' · ' + (fila.hora || '--:--:--');
}

/** Una linea con lo esencial del calendario: "3 turnos · proximo sáb 28 nov 15:40 (en 25 min) · Automático". */
export function resumenCalendario(cal, ahoraMs = Date.now()) {
  if (!cal || !cal.total) return 'Sin turnos asignados';
  const p = cal.proximo;
  const partes = [cal.total + (cal.total === 1 ? ' turno' : ' turnos')];
  if (p && p.fecha) partes.push('próximo ' + etiquetaDia(p.fecha) + ' ' + p.hora + (Number.isFinite(p.enMinutos) ? ' (' + enRelativo(Date.parse(p.estimadoEn || p.scheduledAt), ahoraMs) + ')' : ''));
  return partes.join(' · ');
}

/** Totales de la bitacora para la cabecera: "12 envíos · 9 confirmados · 1 con problema · 2 sin verificar". */
export function resumenBitacora(bit) {
  if (!bit || !bit.total) return 'Aún no hay envíos registrados';
  const r = bit.resumen || {};
  const partes = [bit.total + (bit.total === 1 ? ' envío' : ' envíos')];
  if (r.confirmados) partes.push(r.confirmados + ' confirmado' + (r.confirmados === 1 ? '' : 's'));
  const problemas = (r.conProblema || 0) + (r.fallidos || 0);
  if (problemas) partes.push(problemas + ' con problema');
  if (r.sinVerificar) partes.push(r.sinVerificar + ' sin verificar');
  return partes.join(' · ');
}

/** Solo enlaces https hacia la red (el permalink viene de la API, pero se valida antes de pintarlo como enlace). */
export function enlaceSeguro(url) {
  return typeof url === 'string' && /^https:\/\//i.test(url) ? url : '';
}
