// ---------------------------------------------------------------------------
// Asistente de Marketing Digital - Parte 1 (logica pura, sin disco ni red).
//
//  1) Autoprogramacion: `planificarSlots` reparte fechas y horas FUTURAS para una tanda de piezas respetando la cadencia
//     del programador (separacion minima/maxima, horario local, tope por hora y por dia). Una pieza por turno, nunca todas
//     de golpe.
//  2) Codigo de publicacion unico (`publication_code`): identifica a la pieza o variante. Un codigo ya publicado se
//     registra con su hora exacta por red y no se vuelve a programar; un codigo nuevo es una pieza nueva.
//  3) Caducidad: una pieza con mas antiguedad que el limite se archiva en vez de reciclarse.
// Todo recibe la hora y el azar por parametro: es determinista y facil de probar.
// ---------------------------------------------------------------------------
import crypto from 'node:crypto';

const MIN = 60 * 1000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;
export const VENTANA_HORA_MS = HORA;
export const MAX_CODIGOS = 5000;

// Solo letras, numeros, guion y guion bajo: el codigo se usa como clave en JSON y en MongoDB (sin puntos ni $).
const CODIGO_VALIDO = /^[A-Za-z0-9_-]{4,64}$/;

/** Codigo aleatorio y unico para una pieza nueva. */
export function nuevoCodigoPublicacion() {
  return 'pub_' + crypto.randomBytes(5).toString('hex');
}

/** Codigo estable para la misma pieza + variante: pieza = clipId; variante = estilo/formato (cadena libre). */
export function codigoDeterminista(pieza, variante = '') {
  const huella = crypto.createHash('sha1').update(String(pieza) + '|' + String(variante || '')).digest('hex').slice(0, 10);
  return 'pub_' + huella;
}

/** Devuelve el codigo saneado o null si no es valido. */
export function normalizarCodigo(valor) {
  if (typeof valor !== 'string') return null;
  const t = valor.trim();
  return CODIGO_VALIDO.test(t) ? t : null;
}

// ------------------------------ autoprogramacion ----------------------------

const desplazado = (ms, off) => new Date(ms + off * HORA);
const fechaLocal = (ms, off) => desplazado(ms, off).toISOString().slice(0, 10);
const horaLocal = (ms, off) => {
  const d = desplazado(ms, off);
  return d.getUTCHours() + d.getUTCMinutes() / 60;
};
const inicioDiaLocal = (ms, off) => {
  const d = desplazado(ms, off);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - off * HORA;
};

/** Lleva `ms` a la ventana horaria de publicacion (si cae antes, a la apertura del dia; si cae despues, a la del dia siguiente). */
function enVentana(ms, c, azar) {
  const off = c.utcOffsetHoras;
  const h = horaLocal(ms, off);
  const apertura = (dia) => Math.round(dia + c.horaDesde * HORA + azar() * Math.min(c.arranqueMaxMs || 0, Math.max(0, (c.horaHasta - c.horaDesde) * HORA - 1)));
  if (h < c.horaDesde) return Math.max(ms, apertura(inicioDiaLocal(ms, off)));
  if (h >= c.horaHasta) return apertura(inicioDiaLocal(ms, off) + DIA);
  return ms;
}

/**
 * Fechas futuras para `cantidad` piezas nuevas.
 * @param {object} p
 * @param {number} p.ahora                 ms actuales
 * @param {number} p.cantidad              piezas a programar
 * @param {number[]} [p.ocupados]          ms ya reservados por trabajos en cola (cuentan para topes y para el orden)
 * @param {number[]} [p.ejecuciones]       ms de publicaciones recientes (cuentan para los topes y la separacion)
 * @param {object} p.cfg                   config del programador (gapMinMs, gapMaxMs, horaDesde, horaHasta, utcOffsetHoras,
 *                                         arranqueMaxMs, maxPorVentana, enviosDiaMax)
 * @param {() => number} [p.azar]
 * @returns {number[]} ms, estrictamente crecientes y separados al menos gapMinMs
 */
export function planificarSlots({ ahora, cantidad, ocupados = [], ejecuciones = [], cfg, azar = Math.random }) {
  const n = Math.max(0, Math.floor(Number(cantidad) || 0));
  const off = cfg.utcOffsetHoras;
  const maxPorVentana = Math.max(1, cfg.maxPorVentana);
  const maxDia = Math.max(1, cfg.enviosDiaMax);
  const usados = [...ocupados, ...ejecuciones].filter(Number.isFinite).sort((a, b) => a - b);
  const salida = [];

  for (let i = 0; i < n; i++) {
    const futuros = usados.filter((t) => t >= ahora - cfg.gapMinMs);
    const ultimo = futuros.length ? futuros[futuros.length - 1] : null;
    const gap = Math.round(cfg.gapMinMs + (cfg.gapMaxMs - cfg.gapMinMs) * Math.pow(azar(), 1.3));
    let t = ultimo === null ? ahora : Math.max(ahora, ultimo + gap);
    t = enVentana(t, cfg, azar);

    for (let intento = 0; intento < 500; intento++) {
      const delDia = usados.filter((u) => fechaLocal(u, off) === fechaLocal(t, off)).length;
      if (delDia >= maxDia) {
        t = enVentana(inicioDiaLocal(t, off) + DIA, cfg, azar);
        continue;
      }
      const enHora = usados.filter((u) => u > t - HORA && u <= t);
      if (enHora.length >= maxPorVentana) {
        t = enVentana(enHora[enHora.length - maxPorVentana] + HORA + 1000, cfg, azar);
        continue;
      }
      const cercano = usados.find((u) => Math.abs(u - t) < cfg.gapMinMs);
      if (cercano !== undefined) {
        t = enVentana(cercano + cfg.gapMinMs + Math.floor(azar() * 3000), cfg, azar);
        continue;
      }
      break;
    }
    t = Math.round(t);
    salida.push(t);
    usados.push(t);
    usados.sort((a, b) => a - b);
  }
  return salida;
}

// --------------------------- registro de codigos publicados -----------------

/**
 * Primer hueco valido (first-fit) para `cantidad` piezas: el turno mas cercano que respeta el horario local, el tope por hora,
 * el tope por dia, la separacion minima y (opcional) el plan de cada dia. A diferencia de `planificarSlots` (que SIEMPRE sigue
 * despues del ultimo turno ocupado) este rellena los huecos: sirve para replanificar turnos vencidos y para cerrar dias en
 * blanco cuando se borran clips.
 * @param {object} p
 * @param {number} p.ahora                 ms actuales (nunca devuelve un turno anterior)
 * @param {number} [p.desde]               no antes de este instante (p. ej. fin de la espera de cadencia); por defecto `ahora`
 * @param {number} p.cantidad
 * @param {number[]} [p.ocupados]          turnos ya reservados por OTROS trabajos
 * @param {number[]} [p.ejecuciones]       publicaciones recientes (cuentan para topes y separacion)
 * @param {object} p.cfg                   config del programador
 * @param {(ms:number)=>number} [p.capDia] tope de envios del dia de `ms` (0 = dia cerrado/inactivo); por defecto cfg.enviosDiaMax
 * @param {(ms:number)=>number|null} [p.inicioDia]  hora minima del dia de `ms` (plan.desde)
 * @param {number} [p.diasMax]             horizonte de busqueda (21 dias)
 * @returns {number[]} ms, uno por pieza colocada (puede devolver menos si no hay hueco en el horizonte)
 */
export function planificarHuecos({ ahora, desde, cantidad, ocupados = [], ejecuciones = [], cfg, azar = Math.random, capDia = null, inicioDia = null, diasMax = 21 }) {
  const n = Math.max(0, Math.floor(Number(cantidad) || 0));
  const off = cfg.utcOffsetHoras;
  const maxPorVentana = Math.max(1, cfg.maxPorVentana);
  const gap = Math.max(MIN, cfg.gapMinMs || 0);
  const tope = (t) => {
    const c = capDia ? Number(capDia(t)) : cfg.enviosDiaMax;
    return Number.isFinite(c) ? Math.max(0, Math.floor(c)) : Math.max(1, cfg.enviosDiaMax);
  };
  const usados = [...ocupados, ...ejecuciones].filter(Number.isFinite).sort((a, b) => a - b);
  const limite = ahora + diasMax * DIA;
  const base = Math.max(ahora, Number.isFinite(desde) ? desde : ahora);
  const salida = [];
  const porDia = new Map();   // fecha local -> envios ya ocupados ese dia (se mantiene al colocar cada pieza)
  for (const u of usados) porDia.set(fechaLocal(u, off), (porDia.get(fechaLocal(u, off)) || 0) + 1);

  for (let i = 0; i < n; i++) {
    let t = enVentana(base, cfg, azar);
    let colocado = false;
    for (let intento = 0; intento < 1500 && t <= limite; intento++) {
      const cap = tope(t);
      const delDia = porDia.get(fechaLocal(t, off)) || 0;
      if (cap <= 0 || delDia >= cap) {
        t = enVentana(inicioDiaLocal(t, off) + DIA, cfg, azar);
        continue;
      }
      const minimo = inicioDia ? Number(inicioDia(t)) : NaN;
      if (Number.isFinite(minimo) && t < minimo && fechaLocal(minimo, off) === fechaLocal(t, off)) {
        t = enVentana(minimo, cfg, azar);
        continue;
      }
      const cercano = usados.find((u) => Math.abs(u - t) < gap);
      if (cercano !== undefined) {
        t = enVentana(cercano + gap + Math.floor(azar() * 3000), cfg, azar);
        continue;
      }
      // Nunca mas de `maxPorVentana` envios dentro de cualquier hora que contenga a `t` (se miran tambien los turnos POSTERIORES).
      const lista = [...usados, t].sort((a, b) => a - b);
      const pos = lista.indexOf(t);
      let choca = false;
      for (let ini = Math.max(0, pos - maxPorVentana); ini <= pos; ini++) {
        const grupo = lista.slice(ini, ini + maxPorVentana + 1);
        if (grupo.length === maxPorVentana + 1 && grupo[grupo.length - 1] - grupo[0] < HORA) { choca = true; break; }
      }
      if (choca) {
        t = enVentana(t + gap, cfg, azar);
        continue;
      }
      colocado = true;
      break;
    }
    if (!colocado) break;
    t = Math.round(t);
    salida.push(t);
    usados.push(t);
    porDia.set(fechaLocal(t, off), (porDia.get(fechaLocal(t, off)) || 0) + 1);
    usados.sort((a, b) => a - b);
  }
  return salida;
}

/**
 * `codigos` = { [publication_code]: { clipId, plataformas: { red: ISO }, primeraPublicacion, publicadoEn } }
 * Registra la hora EXACTA en que `plataforma` publico el codigo. Si ya figuraba, conserva la hora original.
 */
export function registrarPublicacion(codigos, codigo, plataforma, cuando, extra = {}) {
  const c = normalizarCodigo(codigo);
  if (!c || !plataforma) return null;
  const hora = Number.isFinite(Date.parse(cuando)) ? new Date(cuando).toISOString() : new Date().toISOString();
  if (codigos[c] && codigos[c].plataformas[plataforma]) return codigos[c]; // ya registrada: la hora exacta original no se pisa
  const entrada = codigos[c] || { clipId: extra.clipId || null, jobId: extra.jobId || null, plataformas: {}, primeraPublicacion: hora, publicadoEn: hora };
  if (!entrada.plataformas[plataforma]) entrada.plataformas[plataforma] = hora;
  if (hora < entrada.primeraPublicacion) entrada.primeraPublicacion = hora;
  if (hora > entrada.publicadoEn) entrada.publicadoEn = hora;
  codigos[c] = entrada;
  return entrada;
}

/** Plataformas de `platforms` donde ese codigo todavia NO salio. */
export function plataformasPendientes(codigos, codigo, platforms) {
  const entrada = codigos[normalizarCodigo(codigo)];
  if (!entrada) return [...platforms];
  return platforms.filter((p) => !entrada.plataformas[p]);
}

/** Conserva solo los `max` codigos mas recientes (por publicadoEn). Devuelve cuantos descarto. */
export function podarCodigos(codigos, max = MAX_CODIGOS) {
  const claves = Object.keys(codigos);
  if (claves.length <= max) return 0;
  const orden = claves.sort((a, b) => String(codigos[a].publicadoEn).localeCompare(String(codigos[b].publicadoEn)));
  const sobran = orden.slice(0, claves.length - max);
  for (const k of sobran) delete codigos[k];
  return sobran.length;
}

// ---------------------------------- caducidad --------------------------------

/** true si la pieza (creada en `creadaMs`) supera `caducidadMs` de antiguedad. caducidadMs <= 0 desactiva la regla. */
export function estaCaducada(creadaMs, ahora, caducidadMs) {
  if (!(caducidadMs > 0) || !Number.isFinite(creadaMs)) return false;
  return ahora - creadaMs > caducidadMs;
}

export const DIAS_A_MS = (dias) => Math.round(Number(dias) * DIA);
