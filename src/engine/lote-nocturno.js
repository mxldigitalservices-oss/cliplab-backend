const CINCO_MIN_MS = 5 * 60 * 1000;
const AST_OFFSET_MS = -4 * 60 * 60 * 1000;

const TENDENCIAS = [
  'alofoke', 'casa de alofoke', 'viral', 'tendencia', 'ultima hora',
  'rd', 'republica dominicana', 'santo domingo', 'polemica', 'exclusiva'
];

export function puntuarTendenciaYCalidad(item = {}) {
  const texto = [
    item.titulo, item.tema, item.gancho, item.transcripcion, item.descripcion
  ].filter(Boolean).join(' ').toLowerCase();
  if (!texto.trim()) return -10;
  if (/\.(mp4|mov|mkv|avi|webm)(\s|$)/i.test(texto) && texto.trim().split(/\s+/).length <= 2) {
    return -20;
  }
  let score = 0;
  for (const kw of TENDENCIAS) {
    if (texto.includes(kw)) score += 10;
  }
  if (texto.length >= 40) score += 5;
  return score;
}

export function esCaducadoParaLimpieza(item = {}, ahoraMs = Date.now(), maxEdadHoras = 18) {
  const ref = Date.parse(item.creadoEn || item.scheduledAt || '');
  if (!Number.isFinite(ref)) return false;
  return (ahoraMs - ref) > maxEdadHoras * 60 * 60 * 1000;
}

export function elegirRedAlternada(item = {}, indice = 0) {
  if (Array.isArray(item.platforms) && item.platforms.length === 1) {
    return item.platforms;
  }
  const score = puntuarTendenciaYCalidad(item);
  if (score >= 10) return [indice % 2 === 0 ? 'facebook' : 'instagram'];
  return [indice % 2 === 0 ? 'instagram' : 'facebook'];
}

export function resolverHoraBaseMedianoche(ahoraMs = Date.now()) {
  const localAst = new Date(ahoraMs + AST_OFFSET_MS);
  const y = localAst.getUTCFullYear();
  const m = localAst.getUTCMonth();
  const d = localAst.getUTCDate();
  const horaAst = localAst.getUTCHours();
  const medianocheAstUtc = Date.UTC(y, m, d, 0, 0, 0, 0) - AST_OFFSET_MS;
  if (horaAst >= 0 && horaAst < 6) return ahoraMs;
  return Math.max(ahoraMs, medianocheAstUtc + 24 * 60 * 60 * 1000);
}

export async function programarLoteCada5Min({
  pendientes = [],
  programarItem,
  descartarItem = null,
  baseMs = resolverHoraBaseMedianoche(),
  pasoMs = CINCO_MIN_MS
}) {
  if (typeof programarItem !== 'function') throw new Error('programarItem debe ser una funcion');
  const frescos = [];
  let descartados = 0;
  for (const item of pendientes) {
    if (esCaducadoParaLimpieza(item, baseMs)) {
      descartados += 1;
      if (typeof descartarItem === 'function') await descartarItem(item, 'limpieza_medianoche_caducado');
      continue;
    }
    frescos.push(item);
  }
  frescos.sort((a, b) => puntuarTendenciaYCalidad(b) - puntuarTendenciaYCalidad(a));
  const resultados = [];
  for (let i = 0; i < frescos.length; i++) {
    const item = frescos[i];
    const scheduledAt = new Date(baseMs + i * pasoMs).toISOString();
    const platforms = elegirRedAlternada(item, i);
    const resultado = await programarItem({ ...item, platforms }, scheduledAt, i);
    resultados.push({ indice: i, scheduledAt, platforms, item, resultado });
  }
  return {
    total: resultados.length,
    descartados,
    pasoMinutos: pasoMs / (60 * 1000),
    inicioIso: new Date(baseMs).toISOString(),
    finIso: resultados.length ? resultados[resultados.length - 1].scheduledAt : new Date(baseMs).toISOString(),
    resultados
  };
}

export async function ejecutarLoteNocturno({
  obtenerPendientes,
  programarItem,
  descartarItem = null,
  inmediato = false,
  pasoMs = CINCO_MIN_MS
}) {
  if (typeof obtenerPendientes !== 'function') throw new Error('obtenerPendientes debe ser una funcion');
  const pendientes = await obtenerPendientes();
  if (!Array.isArray(pendientes) || pendientes.length === 0) {
    return { total: 0, descartados: 0, pasoMinutos: pasoMs / (60 * 1000), resultados: [] };
  }
  const baseMs = inmediato ? Date.now() : resolverHoraBaseMedianoche(Date.now());
  return programarLoteCada5Min({ pendientes, programarItem, descartarItem, baseMs, pasoMs });
}

export function iniciarDisparadorMedianoche({
  obtenerPendientes,
  programarItem,
  descartarItem = null,
  pasoMs = CINCO_MIN_MS
}) {
  let ultimoDia = '';
  const timer = setInterval(async () => {
    const ast = new Date(Date.now() + AST_OFFSET_MS);
    const clave = `${ast.getUTCFullYear()}-${ast.getUTCMonth() + 1}-${ast.getUTCDate()}`;
    if (ast.getUTCHours() === 0 && ast.getUTCMinutes() <= 1 && ultimoDia !== clave) {
      ultimoDia = clave;
      try {
        const r = await ejecutarLoteNocturno({ obtenerPendientes, programarItem, descartarItem, inmediato: true, pasoMs });
        console.log('[lote-nocturno] Barrido 12:00 AM AST listo:', { total: r.total, descartados: r.descartados });
      } catch (e) {
        console.error('[lote-nocturno] Error en barrido medianoche:', e);
      }
    }
  }, 30 * 1000);
  if (timer.unref) timer.unref();
  return () => clearInterval(timer);
}
