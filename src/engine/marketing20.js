import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = process.env.CLIPLAB_DATA_DIR || '/home/mxl/cliplab-data';
const STORE_FILE = path.join(DATA_DIR, 'marketing_20.json');
export const CATEGORIAS_MARKETING = ['noticias', 'deportes', 'alofoke', 'vertical_9_16'];
export const VENTANA_DIAS = 7;
export const SIETE_DIAS_MS = VENTANA_DIAS * 24 * 60 * 60 * 1000;

function crearVariante(categoria, indice, ahoraMs) {
  const prefijo = categoria.slice(0, 3);
  const code = `${prefijo}_v${String(indice).padStart(2, '0')}`;
  return {
    id: code,
    categoria,
    indice,
    titulo: `Variante #${indice} — ${categoria}`,
    gancho: `Gancho ${indice} (${categoria}): ángulo directo para retener en los primeros 3 segundos`,
    copy: `Desarrollo claro y breve para ${categoria} con enfoque de variante #${indice}.`,
    cta: indice % 2 === 0 ? 'Comenta tu postura y compártelo' : 'Guárdalo y síguenos para no perderte el próximo clip',
    estado: indice === 1 ? 'activa' : 'disponible',
    diasVentana: VENTANA_DIAS,
    activadaEn: indice === 1 ? ahoraMs : null,
    metricas: {
      impresiones: 0,
      reproducciones: 0,
      interacciones: 0,
      umbralReproducciones: 100
    },
    ultimaEvaluacion: null
  };
}

export function crearEstadoInicial(ahoraMs = Date.now()) {
  const categorias = {};
  for (const cat of CATEGORIAS_MARKETING) {
    categorias[cat] = Array.from({ length: 20 }, (_, idx) => crearVariante(cat, idx + 1, ahoraMs));
  }
  return {
    version: 1,
    ventanaDias: VENTANA_DIAS,
    actualizadoEn: new Date(ahoraMs).toISOString(),
    categorias
  };
}

export function cargarMarketing20() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(STORE_FILE)) {
    const inicial = crearEstadoInicial();
    fs.writeFileSync(STORE_FILE, JSON.stringify(inicial, null, 2), 'utf8');
    return inicial;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    const base = crearEstadoInicial();
    for (const cat of CATEGORIAS_MARKETING) {
      if (!Array.isArray(raw?.categorias?.[cat]) || raw.categorias[cat].length !== 20) {
        raw.categorias = raw.categorias || {};
        raw.categorias[cat] = base.categorias[cat];
      }
    }
    return { ...base, ...raw, ventanaDias: VENTANA_DIAS };
  } catch {
    const fallback = crearEstadoInicial();
    fs.writeFileSync(STORE_FILE, JSON.stringify(fallback, null, 2), 'utf8');
    return fallback;
  }
}

export function guardarMarketing20(estado) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  estado.actualizadoEn = new Date().toISOString();
  fs.writeFileSync(STORE_FILE, JSON.stringify(estado, null, 2), 'utf8');
  return estado;
}

export function evaluarVariante7Dias(variante, ahoraMs = Date.now(), simularDiasTranscurridos = null) {
  const inicio = variante.activadaEn || ahoraMs;
  const efectivoAhora = typeof simularDiasTranscurridos === 'number' && Number.isFinite(simularDiasTranscurridos)
    ? inicio + simularDiasTranscurridos * 24 * 60 * 60 * 1000
    : ahoraMs;
  const transcurridoMs = Math.max(0, efectivoAhora - inicio);
  const diasTranscurridos = Number((transcurridoMs / (24 * 60 * 60 * 1000)).toFixed(2));
  const umbral = Number(variante.metricas?.umbralReproducciones ?? 100);
  const repros = Number(variante.metricas?.reproducciones ?? 0);

  if (transcurridoMs < SIETE_DIAS_MS) {
    return {
      ventanaCumplida: false,
      diasTranscurridos,
      diasRestantes: Number(((SIETE_DIAS_MS - transcurridoMs) / (24 * 60 * 60 * 1000)).toFixed(2)),
      decision: 'esperar_7_dias',
      rotar: false,
      motivo: `Aún no cumple los 7 días (${diasTranscurridos}/7 días). Se mantiene en prueba.`
    };
  }

  const funciona = repros >= umbral;
  return {
    ventanaCumplida: true,
    diasTranscurridos,
    diasRestantes: 0,
    decision: funciona ? 'mantener' : 'rotar',
    rotar: !funciona,
    motivo: funciona
      ? `Funcionó en 7 días (${repros} >= ${umbral} repros): NO se rota y se conserva.`
      : `No funcionó en 7 días (${repros} < ${umbral} repros): SE CAMBIA a la siguiente variante.`
  };
}

export function evaluarYRotarCategoria(categoria, { simularDias = null, forzarVentana = false } = {}) {
  if (!CATEGORIAS_MARKETING.includes(categoria)) {
    throw new Error(`Categoría inválida: ${categoria}`);
  }
  const estado = cargarMarketing20();
  const pool = estado.categorias[categoria];
  let idxActiva = pool.findIndex((v) => v.estado === 'activa');
  if (idxActiva === -1) {
    idxActiva = 0;
    pool[0].estado = 'activa';
    pool[0].activadaEn = pool[0].activadaEn || Date.now();
  }

  const activa = pool[idxActiva];
  const diasSimulados = forzarVentana && simularDias == null ? 7.1 : simularDias;
  const evalRes = evaluarVariante7Dias(activa, Date.now(), diasSimulados);

  let siguienteActiva = activa;
  if (evalRes.rotar) {
    activa.estado = 'rotada';
    activa.ultimaEvaluacion = { ...evalRes, fecha: new Date().toISOString() };

    let siguienteIdx = pool.findIndex((v, i) => i !== idxActiva && v.estado === 'disponible');
    if (siguienteIdx === -1) {
      for (const v of pool) {
        if (v.id !== activa.id) v.estado = 'disponible';
      }
      siguienteIdx = pool.findIndex((v) => v.id !== activa.id);
    }

    if (siguienteIdx !== -1) {
      pool[siguienteIdx].estado = 'activa';
      pool[siguienteIdx].activadaEn = Date.now();
      siguienteActiva = pool[siguienteIdx];
    }
  } else {
    activa.ultimaEvaluacion = { ...evalRes, fecha: new Date().toISOString() };
  }

  guardarMarketing20(estado);
  return {
    categoria,
    evaluacion: evalRes,
    varianteAnterior: activa,
    varianteActiva: siguienteActiva,
    pool
  };
}

export function activarVarianteManual(categoria, varianteId) {
  if (!CATEGORIAS_MARKETING.includes(categoria)) {
    throw new Error(`Categoría inválida: ${categoria}`);
  }
  const estado = cargarMarketing20();
  const pool = estado.categorias[categoria];
  const target = pool.find((v) => v.id === varianteId);
  if (!target) {
    throw new Error(`Variante no encontrada: ${varianteId}`);
  }
  for (const v of pool) {
    if (v.estado === 'activa' && v.id !== varianteId) {
      v.estado = 'pausada';
    }
  }
  target.estado = 'activa';
  target.activadaEn = Date.now();
  guardarMarketing20(estado);
  return { categoria, varianteActiva: target, pool };
}

export function actualizarMetricasVariante(categoria, varianteId, { reproducciones, impresiones, interacciones, umbralReproducciones }) {
  if (!CATEGORIAS_MARKETING.includes(categoria)) {
    throw new Error(`Categoría inválida: ${categoria}`);
  }
  const estado = cargarMarketing20();
  const pool = estado.categorias[categoria];
  const target = pool.find((v) => v.id === varianteId);
  if (!target) {
    throw new Error(`Variante no encontrada: ${varianteId}`);
  }
  if (reproducciones !== undefined) target.metricas.reproducciones = Math.max(0, Number(reproducciones) || 0);
  if (impresiones !== undefined) target.metricas.impresiones = Math.max(0, Number(impresiones) || 0);
  if (interacciones !== undefined) target.metricas.interacciones = Math.max(0, Number(interacciones) || 0);
  if (umbralReproducciones !== undefined) target.metricas.umbralReproducciones = Math.max(1, Number(umbralReproducciones) || 100);
  guardarMarketing20(estado);
  return { categoria, variante: target, pool };
}
