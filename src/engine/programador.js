// ---------------------------------------------------------------------------
// Programador de publicaciones (cola sobre clips ya generados).
//
//  - Cada trabajo: { id, clipId, rutaVideo, descripcion, etiquetas, scheduledAt (ISO), platforms[], status, attempts,
//    lastError, resultados{ red: {ok,...} }, creadoEn, actualizadoEn, publicadoEn }
//    status: 'queued' | 'running' | 'published' | 'failed' | 'cancelled'
//  - Persistencia: MongoDB (MONGODB_URI) con respaldo automatico a JSON en dataDir/programador.json si no hay URI,
//    el modulo `mongodb` no esta instalado o falla la conexion. Si Mongo falla DESPUES (una escritura), tambien pasa a JSON.
//  - Ritmo: tope DURO de 2 ejecuciones por ventana deslizante de 60 min (aunque la config pida mas), plan diario/semanal
//    aleatorio (1..3 envios o dia inactivo), esperas irregulares entre ejecuciones y ejecucion estrictamente secuencial.
//  - Un fallo transitorio reprograma SOLO ese trabajo con backoff exponencial + jitter; los demas siguen su curso.
//    En un reintento solo se publica en las plataformas que aun no salieron bien (no se duplica).
//  - Cola siempre sana: en CADA ciclo se purgan los trabajos cuyo clip ya no existe en el registro o cuyo mp4 ya no esta en el
//    volumen/disco (status 'cancelled' + purgado:true, tambien en MongoDB, con su fila en la bitacora) y en el mismo ciclo se
//    sigue con el siguiente clip valido. Un trabajo roto NUNCA gasta cupo, ritmo ni turno.
//  - Turnos vencidos: si un pendiente lleva mas de PROG_VENCIDO_TOLERANCIA_MIN con su hora pasada y hoy no puede salir (dia
//    inactivo, cupo diario o fuera de horario) se replanifica al primer hueco valido (planificarHuecos), sin romper topes.
//    Al purgar o borrar clips se cierran los huecos que dejan los turnos automaticos.
//  - cancelarDeClip(clipId): al borrar un clip se cancelan sus turnos pendientes y se recalcula la cola.
// Nada aqui toca upload.js ni la rotacion.
// ---------------------------------------------------------------------------
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';
import { store } from '../storage/store.js';
import { resolverMongo, mascararUri } from '../config/mongo.js';
import { limpiarClipPublicado } from '../utils/tmpCleaner.js';
import {
  planificarSlots, codigoDeterminista, normalizarCodigo, registrarPublicacion, plataformasPendientes,
  podarCodigos, estaCaducada, nuevoCodigoPublicacion, planificarHuecos,
} from './asistente-marketing.js';

export const PLATAFORMAS = ['tiktok', 'instagram', 'facebook'];
export const ESTADOS = ['queued', 'running', 'published', 'failed', 'cancelled'];
export const TOPE_DURO_POR_VENTANA = 2;
export const VENTANA_MS = 60 * 60 * 1000;

const MIN = 60 * 1000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;
const MAX_JOBS_MEMORIA = 1000;
// Margen sobre el ritmo fijo: dos salidas a exactamente 30 min dejarian 3 dentro de una hora cerrada y chocarian con el tope duro de 2/hora.
const MARGEN_RITMO_MS = 2000;
const MAX_HISTORIAL = 500;

const num = (valor, porDefecto) => {
  const n = Number(valor);
  return valor !== undefined && valor !== '' && Number.isFinite(n) ? n : porDefecto;
};

/** Config por defecto desde variables de entorno (PROG_*). Siempre pasa por normalizar(). */
export function leerConfigProgramador(env = process.env) {
  const c = {
    cicloMs: num(env.PROG_CICLO_SEG, 30) * 1000,
    maxPorVentana: num(env.PROG_MAX_POR_HORA, TOPE_DURO_POR_VENTANA),
    enviosDiaMin: num(env.PROG_ENVIOS_DIA_MIN, 1),
    enviosDiaMax: num(env.PROG_ENVIOS_DIA_MAX, 3),
    probDiaInactivo: num(env.PROG_PROB_DIA_INACTIVO, 0.12),
    maxDiasInactivosSemana: num(env.PROG_MAX_DIAS_INACTIVOS_SEMANA, 2),
    horaDesde: num(env.PROG_HORA_DESDE, 8),
    horaHasta: num(env.PROG_HORA_HASTA, 23),
    utcOffsetHoras: num(env.PROG_UTC_OFFSET, -4), // Republica Dominicana: UTC-4 todo el ano
    arranqueMaxMs: num(env.PROG_ARRANQUE_MAX_MIN, 90) * MIN,
    gapMinMs: num(env.PROG_GAP_MIN_MIN, 30) * MIN,
    gapMaxMs: num(env.PROG_GAP_MAX_MIN, 50) * MIN,
    probPausaLarga: num(env.PROG_PROB_PAUSA_LARGA, 0.2),
    pausaLargaMinMs: num(env.PROG_PAUSA_LARGA_MIN_MIN, 45) * MIN,
    pausaLargaMaxMs: num(env.PROG_PAUSA_LARGA_MAX_MIN, 150) * MIN,
    maxIntentos: num(env.PROG_MAX_INTENTOS, 4),
    backoffBaseMs: num(env.PROG_BACKOFF_BASE_SEG, 120) * 1000,
    backoffMaxMs: num(env.PROG_BACKOFF_MAX_MIN, 60) * MIN,
    // 20 min por defecto: Instagram + Facebook (Graph API) esperan hasta ~10 min cada uno; con 10 el temporizador cortaba una
    // publicacion que Meta ya habia aceptado y el reintento la duplicaba.
    timeoutMs: num(env.PROG_TIMEOUT_PUBLICACION_MIN, 20) * MIN,
    // Asistente de marketing: autoprogramacion de fechas (apagada por defecto) y caducidad de piezas (dias; 0 = sin limite).
    autoprogramar: /^(1|true|si|sí|on|yes)$/i.test(String(env.PROG_AUTOPROGRAMAR ?? '').trim()),
    caducidadMs: num(env.PROG_CADUCIDAD_DIAS, 30) * DIA,
    // Cola sana: purga de trabajos sin clip/archivo (PROG_PURGAR_INVALIDOS=off la apaga), replanificacion de turnos vencidos
    // (PROG_REAJUSTAR_VENCIDOS=off) y tolerancia antes de considerar "vencido" un turno (minutos).
    purgarInvalidos: !/^(0|false|no|off)$/i.test(String(env.PROG_PURGAR_INVALIDOS ?? 'on').trim()),
    reajustarVencidos: !/^(0|false|no|off)$/i.test(String(env.PROG_REAJUSTAR_VENCIDOS ?? 'on').trim()),
    vencidoToleranciaMs: num(env.PROG_VENCIDO_TOLERANCIA_MIN, 60) * MIN,
    // Un intento que no publico NADA (todas las redes fallaron) no gasta cupo diario y solo espera la separacion minima.
    fallosNoConsumenCupo: !/^(0|false|no|off)$/i.test(String(env.PROG_FALLOS_NO_CONSUMEN_CUPO ?? 'on').trim()),
  };
  // RITMO FIJO (por defecto 30 min; PROG_RITMO_MIN=0 vuelve al ritmo irregular clasico): una salida cada N minutos durante todo el
  // horario, sin pausas largas, sin dias inactivos sorteados y sin arranque aleatorio. 30 min = 2 por hora, justo el tope duro.
  // El cupo diario pasa a ser la capacidad del horario salvo que PROG_ENVIOS_DIA_MAX lo fije expresamente.
  const ritmoMin = Math.max(0, num(env.PROG_RITMO_MIN, 30));
  if (ritmoMin > 0) {
    const vacio = (k) => env[k] === undefined || env[k] === '';
    c.ritmoMs = ritmoMin * MIN;
    // Cada turno de 30 min suelta hasta PROG_POR_TURNO videos (2 por defecto), uno tras otro con PROG_PAUSA_PAR_SEG de por medio.
    c.porTurno = Math.max(1, Math.floor(num(env.PROG_POR_TURNO, 2)));
    c.pausaParMs = Math.max(0, num(env.PROG_PAUSA_PAR_SEG, 60)) * 1000;
    if (vacio('PROG_MAX_POR_HORA')) c.maxPorVentana = c.porTurno * Math.max(1, Math.ceil(60 / ritmoMin));
    c.gapMinMs = c.gapMaxMs = c.ritmoMs;
    c.probPausaLarga = 0;
    if (vacio('PROG_PROB_DIA_INACTIVO')) c.probDiaInactivo = 0;
    if (vacio('PROG_MAX_DIAS_INACTIVOS_SEMANA')) c.maxDiasInactivosSemana = 0;
    if (vacio('PROG_ARRANQUE_MAX_MIN')) c.arranqueMaxMs = 0;
    if (vacio('PROG_ENVIOS_DIA_MAX')) c.enviosDiaMax = Math.max(1, Math.floor(((c.horaHasta - c.horaDesde) * 60) / ritmoMin)) * c.porTurno;
    if (vacio('PROG_ENVIOS_DIA_MIN')) c.enviosDiaMin = c.enviosDiaMax;
  }
  return normalizar(c);
}

/** Sanea la config: el tope de 2/hora NUNCA se puede superar, y los rangos quedan coherentes. */
export function normalizar(c) {
  const r = { ...c };
  r.cicloMs = Math.max(1, Math.round(r.cicloMs));
  // El tope duro de 2/hora solo se sube con ritmo fijo: porTurno x turnos por hora (30 min y 2 por turno = 4/hora).
  r.porTurno = r.ritmoMs > 0 ? Math.max(1, Math.floor(Number(r.porTurno) || 1)) : 1;
  r.pausaParMs = Math.max(0, Number(r.pausaParMs) || 0);
  const techo = r.ritmoMs > 0 ? Math.max(TOPE_DURO_POR_VENTANA, r.porTurno * Math.ceil(VENTANA_MS / r.ritmoMs)) : TOPE_DURO_POR_VENTANA;
  r.maxPorVentana = Math.min(techo, Math.max(1, Math.floor(r.maxPorVentana)));
  r.enviosDiaMin = Math.max(1, Math.floor(r.enviosDiaMin));
  r.enviosDiaMax = Math.max(r.enviosDiaMin, Math.floor(r.enviosDiaMax));
  r.probDiaInactivo = Math.min(1, Math.max(0, r.probDiaInactivo));
  r.maxDiasInactivosSemana = Math.min(6, Math.max(0, Math.floor(r.maxDiasInactivosSemana)));
  r.horaDesde = Math.min(23, Math.max(0, r.horaDesde));
  r.horaHasta = Math.min(24, Math.max(r.horaDesde + 1, r.horaHasta));
  r.arranqueMaxMs = Math.max(0, r.arranqueMaxMs);
  r.ritmoMs = Math.max(0, Number(r.ritmoMs) || 0);
  r.gapMinMs = Math.max(0, r.gapMinMs);
  r.gapMaxMs = Math.max(r.gapMinMs, r.gapMaxMs);
  r.probPausaLarga = Math.min(1, Math.max(0, r.probPausaLarga));
  r.pausaLargaMinMs = Math.max(0, r.pausaLargaMinMs);
  r.pausaLargaMaxMs = Math.max(r.pausaLargaMinMs, r.pausaLargaMaxMs);
  r.maxIntentos = Math.max(1, Math.floor(r.maxIntentos));
  r.backoffBaseMs = Math.max(0, r.backoffBaseMs);
  r.backoffMaxMs = Math.max(r.backoffBaseMs, r.backoffMaxMs);
  r.timeoutMs = Math.max(1000, r.timeoutMs);
  r.autoprogramar = Boolean(r.autoprogramar);
  r.caducidadMs = Math.max(0, Number(r.caducidadMs) || 0);
  r.purgarInvalidos = r.purgarInvalidos !== false;
  r.reajustarVencidos = r.reajustarVencidos !== false;
  r.fallosNoConsumenCupo = r.fallosNoConsumenCupo !== false;
  r.vencidoToleranciaMs = Number.isFinite(Number(r.vencidoToleranciaMs)) && r.vencidoToleranciaMs !== null ? Math.max(0, Number(r.vencidoToleranciaMs)) : 60 * MIN;
  return Object.freeze(r);
}

const iso = (ms) => new Date(ms).toISOString();
const nuevoId = () => 'prog_' + crypto.randomBytes(4).toString('hex');
const copia = (o) => JSON.parse(JSON.stringify(o));

function errorCodigo(codigo, mensaje) {
  return Object.assign(new Error(mensaje), { codigo });
}

function conTiempoLimite(promesa, ms) {
  let temporizador;
  const limite = new Promise((_, rechazar) => {
    // Sin unref: mientras una publicacion esta en curso el proceso NO debe darse por ocioso; se limpia en finally.
    temporizador = setTimeout(() => rechazar(errorCodigo('TIMEOUT', 'Tiempo de publicacion agotado')), ms);
  });
  return Promise.race([promesa, limite]).finally(() => clearTimeout(temporizador));
}

// ----------------------------- persistencia ---------------------------------

function datosVacios() {
  return { jobs: [], historial: [], estado: estadoVacio() };
}

function estadoVacio() {
  return { ejecuciones: [], fallidas: [], proximaEjecucionMin: 0, planes: {}, semanas: {}, codigos: {}, actualizadoEn: null };
}

/** Respaldo local: un solo JSON, escritura atomica (temporal + rename), encadenada para que no se pisen. */
function crearAlmacenJson(ruta, obtenerDatos) {
  let cadena = Promise.resolve();
  const volcar = () => {
    cadena = cadena
      .then(async () => {
        await fs.mkdir(path.dirname(ruta), { recursive: true });
        const temporal = ruta + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
        const d = obtenerDatos();
        await fs.writeFile(temporal, JSON.stringify({ version: 1, ...d, actualizado: new Date().toISOString() }));
        await fs.rename(temporal, ruta);
      })
      .catch((error) => logger.error('No se pudo escribir el JSON del programador', { ruta, mensaje: error.message }));
    return cadena;
  };
  return {
    tipo: 'json',
    ruta,
    async cargar() {
      let texto;
      try {
        texto = await fs.readFile(ruta, 'utf8');
      } catch (error) {
        if (error.code === 'ENOENT') return datosVacios();
        throw error;
      }
      try {
        const d = JSON.parse(texto);
        return {
          jobs: Array.isArray(d.jobs) ? d.jobs : [],
          historial: Array.isArray(d.historial) ? d.historial : [],
          estado: { ...estadoVacio(), ...(d.estado || {}) },
        };
      } catch {
        // Archivo corrupto: se aparta (no se pierde) y se empieza limpio.
        await fs.rename(ruta, ruta + '.corrupto-' + Date.now()).catch(() => {});
        logger.warn('programador.json ilegible: se aparto y se empieza limpio', { ruta });
        return datosVacios();
      }
    },
    guardarJob: volcar,
    guardarEstado: volcar,
    agregarHistorial: volcar,
    volcarTodo: volcar,
    /** Prueba de ida y vuelta real: escribe un archivo junto al JSON, lo lee, lo borra y cuenta lo pendiente en disco. */
    async sonda() {
      const inicio = Date.now();
      const sonda = ruta + '.sonda-' + crypto.randomBytes(4).toString('hex');
      const marca = crypto.randomBytes(6).toString('hex');
      await fs.mkdir(path.dirname(ruta), { recursive: true });
      await fs.writeFile(sonda, marca);
      const leido = await fs.readFile(sonda, 'utf8');
      await fs.rm(sonda, { force: true });
      if (leido !== marca) throw new Error('El disco devolvio datos distintos a los escritos');
      let enAlmacen = 0;
      try {
        const d = JSON.parse(await fs.readFile(ruta, 'utf8'));
        enAlmacen = (d.jobs || []).filter((j) => j.status === 'queued' || j.status === 'running').length;
      } catch { /* aun no hay archivo: 0 */ }
      return { ok: true, ms: Date.now() - inicio, enAlmacen, detalle: ruta };
    },
    async cerrar() {
      await cadena;
    },
  };
}

const sinId = ({ _id, ...resto }) => resto;

/** Mongo: cola, historial y estado en tres colecciones. `cargarModulo` es inyectable (pruebas). */
async function crearAlmacenMongo({ uri, cargarModulo, nombreBd }) {
  const modulo = await cargarModulo();
  const MongoClient = modulo.MongoClient || (modulo.default && modulo.default.MongoClient);
  if (!MongoClient) throw new Error('El modulo mongodb no exporta MongoClient');
  const cliente = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000 });
  await cliente.connect();
  try {
    const bd = nombreBd ? cliente.db(nombreBd) : cliente.db();
    await bd.command({ ping: 1 });
    const jobs = bd.collection('cliplab_cola');
    const historial = bd.collection('cliplab_historial');
    const estado = bd.collection('cliplab_programador');
    await Promise.resolve(jobs.createIndex({ status: 1, scheduledAt: 1 })).catch(() => {});
    await Promise.resolve(historial.createIndex({ jobId: 1 })).catch(() => {});
    return {
      tipo: 'mongo',
      async cargar() {
        const activos = await jobs.find({ status: { $in: ['queued', 'running'] } }).toArray();
        const cerrados = await jobs
          .find({ status: { $in: ['published', 'failed', 'cancelled'] } })
          .sort({ creadoEn: -1 })
          .limit(500)
          .toArray();
        const hist = await historial.find({}).sort({ inicio: -1 }).limit(MAX_HISTORIAL).toArray();
        const est = await estado.findOne({ _id: 'estado' });
        return {
          jobs: [...activos, ...cerrados].map(sinId),
          historial: hist.map(sinId),
          estado: { ...estadoVacio(), ...(est ? sinId(est) : {}) },
        };
      },
      guardarJob: (job) => jobs.replaceOne({ _id: job.id }, { ...job, _id: job.id }, { upsert: true }),
      guardarEstado: (e) => estado.replaceOne({ _id: 'estado' }, { ...e, _id: 'estado' }, { upsert: true }),
      agregarHistorial: (h) => historial.insertOne({ ...h, _id: h.id }),
      volcarTodo: async () => {},
      /** Prueba de ida y vuelta real: ping + escribe, lee y borra un documento + cuenta lo pendiente en la cola. */
      async sonda() {
        const inicio = Date.now();
        await bd.command({ ping: 1 });
        const coleccion = bd.collection('cliplab_sonda');
        const marca = crypto.randomBytes(6).toString('hex');
        await coleccion.replaceOne({ _id: 'sonda' }, { _id: 'sonda', marca, en: new Date().toISOString() }, { upsert: true });
        const leido = await coleccion.findOne({ _id: 'sonda' });
        await coleccion.deleteOne({ _id: 'sonda' });
        if (!leido || leido.marca !== marca) throw new Error('MongoDB devolvio un documento distinto al escrito');
        const enAlmacen = await jobs.countDocuments({ status: { $in: ['queued', 'running'] } });
        return { ok: true, ms: Date.now() - inicio, enAlmacen, detalle: bd.databaseName || nombreBd || 'bd' };
      },
      cerrar: () => cliente.close(),
    };
  } catch (error) {
    await Promise.resolve(cliente.close()).catch(() => {});
    throw error;
  }
}

// ------------------------------- programador --------------------------------

/**
 * @param {object} [o]
 * @param {object} [o.config]        sobrescribe campos de leerConfigProgramador() (siempre se normaliza)
 * @param {() => number} [o.ahora]   reloj en ms (Date.now por defecto)
 * @param {() => number} [o.azar]    fuente de azar en [0,1) (Math.random por defecto)
 * @param {(spec) => Promise<object>} [o.publicar]  publica un clip; por defecto publicador.publicarClip
 * @param {string} [o.rutaJson]      ruta del JSON de respaldo
 * @param {string|null} [o.mongoUri] por defecto process.env.MONGODB_URI
 * @param {() => Promise<object>} [o.cargarMongo]   por defecto import('mongodb')
 * @param {(job:object) => Promise<{ok:boolean, motivo?:string, detalle?:string, rutaVideo?:string}>} [o.validarTrabajo]
 *        comprueba que el clip y su mp4 sigan existiendo; por defecto mira el registro de clips y el volumen (solo trabajos con
 *        clipId o con mp4 dentro de CLIPS_DIR)
 */
/** PROG_AUTOARRANQUE=on: el programador se enciende solo al arrancar el servidor (tras cada deploy o reinicio en Railway). */
export const autoarranqueActivo = (env = process.env) => /^(1|true|si|sí|on|yes)$/i.test(String(env.PROG_AUTOARRANQUE ?? '').trim());

// Secuencia escalonada: 4 en 25m -> 4 en 30m -> 2 en 40m -> regreso hacia atras (30m -> 25m)
const ESCALONES_CICLO = [
  { id: '25_x4', ventanaMs: 25 * 1000, cupoClips: 4, pasoMs: 5000 },
  { id: '30_x4', ventanaMs: 30 * 1000, cupoClips: 4, pasoMs: 5000 },
  { id: '25_x4_b', ventanaMs: 25 * 1000, cupoClips: 4, pasoMs: 5000 },
  { id: '30_x4_b', ventanaMs: 30 * 1000, cupoClips: 4, pasoMs: 5000 },
];

const obtenerEscalonActual = (estado) => {
  const idxRaw = Number(estado?.escalonIdx ?? 0);
  const idx = ((Number.isFinite(idxRaw) ? Math.floor(idxRaw) : 0) % ESCALONES_CICLO.length + ESCALONES_CICLO.length) % ESCALONES_CICLO.length;
  const usado = Number(estado?.escalonUsadosEnBloque ?? 0);
  return { idx, usado, escalon: ESCALONES_CICLO[idx] };
};
const avanzarEscalonTrasEnvio = (estado) => {
  if (!estado || typeof estado !== 'object') return;
  const { idx, usado, escalon } = obtenerEscalonActual(estado);
  const siguienteUsado = usado + 1;
  if (siguienteUsado >= escalon.cupoClips) {
    estado.escalonIdx = (idx + 1) % ESCALONES_CICLO.length;
    estado.escalonUsadosEnBloque = 0;
  } else {
    estado.escalonIdx = idx;
    estado.escalonUsadosEnBloque = siguienteUsado;
  }
};

export function crearProgramador(o = {}) {
  const cfg = normalizar({ ...leerConfigProgramador(), ...(o.config || {}) });
  const ahora = o.ahora || Date.now;
  const azar = o.azar || Math.random;
  let gancho = o.alTerminar || null;   // aviso opcional tras cada envio (lo usa el autodiagnostico)
  const rutaJson = o.rutaJson || path.join(config.dataDir, 'programador.json');
  // MONGODB_URI, MONGO_URL (Railway), MONGO_PUBLIC_URL o MONGOHOST/MONGOUSER/MONGOPASSWORD: ver config/mongo.js
  const mongoCfg = o.mongoUri !== undefined
    ? { uri: o.mongoUri, fuente: o.mongoUri ? 'opcion' : null, nombreBd: process.env.MONGODB_DB || undefined, problema: null }
    : resolverMongo(process.env);
  const mongoUri = mongoCfg.uri;
  const reintentoMongoMs = o.reintentoMongoMs ?? (Number(process.env.MONGO_REINTENTO_MS) || 300000);
  let errorMongo = null;
  let ultimoIntentoMongo = 0;
  const sinSecretos = (texto) => (mongoUri ? String(texto).split(mongoUri).join(mascararUri(mongoUri)) : String(texto));
  const cargarMongo = o.cargarMongo || (() => import('mongodb'));
  const publicarPorDefecto = async (spec) => (await import('./publicador.js')).publicarClip(spec);
  const publicar = o.publicar || publicarPorDefecto;

  let datos = datosVacios();
  let almacen = null;
  let respaldoJson = null;
  let cargada = null;
  const asegurarCarga = () => (cargada ||= inicializar());
  let temporizador = null;
  let ocupado = false;
  let ejecucionActual = Promise.resolve();
  let detenido = true;

  // ---- persistencia con degradacion automatica a JSON ----
  const jsonDe = () => (respaldoJson ||= crearAlmacenJson(rutaJson, () => datos));

  async function persistir(operacion, ...args) {
    if (!almacen) {
      // Antes de inicializar no hay almacen: se inicializa aqui en vez de fallar con "Cannot read properties of null".
      cargada ||= inicializar();
      await cargada;
    }
    try {
      await almacen[operacion](...args);
    } catch (error) {
      if (!almacen || almacen.tipo !== 'mongo') throw error;
      errorMongo = sinSecretos(error.message);
      logger.warn('Fallo MongoDB en el programador: se pasa al respaldo JSON local', { operacion, mensaje: errorMongo });
      const roto = almacen;
      almacen = jsonDe();
      Promise.resolve(roto.cerrar()).catch(() => {});
      await almacen.volcarTodo();
    }
  }
  const guardarJob = (job) => persistir('guardarJob', job);
  /** Guarda varios trabajos. El respaldo JSON vuelca TODA la cola de una vez, asi que basta una escritura. */
  const guardarJobs = async (jobs) => {
    if (!jobs.length) return;
    if (almacen && almacen.tipo === 'json') { await guardarJob(jobs[0]); return; }
    for (const j of jobs) await guardarJob(j);
  };
  const guardarEstado = async () => {
    datos.estado.actualizadoEn = iso(ahora());
    await persistir('guardarEstado', datos.estado);
  };

  async function abrirAlmacen() {
    if (mongoUri) {
      ultimoIntentoMongo = ahora();
      try {
        const m = await crearAlmacenMongo({ uri: mongoUri, cargarModulo: cargarMongo, nombreBd: mongoCfg.nombreBd });
        errorMongo = null;
        logger.info('Programador: persistencia en MongoDB', { fuente: mongoCfg.fuente, uri: mascararUri(mongoUri), bd: mongoCfg.nombreBd });
        return m;
      } catch (error) {
        errorMongo = sinSecretos(error.message);
        logger.warn('Programador: MongoDB no disponible, se usa el respaldo JSON local', { mensaje: errorMongo, fuente: mongoCfg.fuente, ruta: rutaJson });
      }
    } else {
      logger.info('Programador: sin URI de MongoDB (MONGODB_URI / MONGO_URL), se usa el respaldo JSON local', { ruta: rutaJson, problema: mongoCfg.problema });
    }
    return jsonDe();
  }

  /**
   * Vuelve a intentar MongoDB cuando se arranco con el respaldo JSON (p. ej. el servicio Mongo aun no estaba listo) y
   * migra lo que hay en memoria: cola, historial y estado. Idempotente (upserts). Lanza si no logra conectar.
   */
  async function reconectarMongo() {
    await asegurarCarga();
    if (!mongoUri) throw errorCodigo('MONGO_NO_CONFIGURADO', 'No hay URI de MongoDB: define MONGODB_URI o MONGO_URL en las variables del servicio');
    if (almacen && almacen.tipo === 'mongo') return { backend: 'mongo', migrados: 0, yaConectado: true };
    ultimoIntentoMongo = ahora();
    let nuevo;
    try {
      nuevo = await crearAlmacenMongo({ uri: mongoUri, cargarModulo: cargarMongo, nombreBd: mongoCfg.nombreBd });
    } catch (error) {
      errorMongo = sinSecretos(error.message);
      throw errorCodigo('MONGO_NO_DISPONIBLE', 'No se pudo conectar a MongoDB: ' + errorMongo);
    }
    const volcar = async () => {
      for (const job of datos.jobs) await nuevo.guardarJob(job);
      await nuevo.guardarEstado(datos.estado);
    };
    await volcar();
    for (const h of datos.historial) await Promise.resolve(nuevo.agregarHistorial(h)).catch(() => {}); // ya existentes: se ignoran
    const anterior = almacen;
    almacen = nuevo;
    await volcar(); // lo que cambio mientras se migraba y se escribio al respaldo viejo
    errorMongo = null;
    if (anterior) await Promise.resolve(anterior.cerrar()).catch(() => {});
    logger.info('Programador: reconectado a MongoDB y cola migrada', { trabajos: datos.jobs.length });
    return { backend: 'mongo', migrados: datos.jobs.length, yaConectado: false };
  }

  /** Prueba de ida y vuelta contra el almacen activo (Mongo o JSON): escribe, lee, borra y cuenta lo pendiente. */
  async function sonda() {
    await asegurarCarga();
    if (!almacen || typeof almacen.sonda !== 'function') throw errorCodigo('SIN_SONDA', 'El almacen activo no soporta la prueba de lectura/escritura');
    try {
      return { backend: almacen.tipo, enMemoria: datos.jobs.filter((j) => j.status === 'queued' || j.status === 'running').length, ...(await almacen.sonda()) };
    } catch (error) {
      throw errorCodigo('SONDA_FALLO', 'El almacen ' + almacen.tipo + ' no responde: ' + sinSecretos(error.message));
    }
  }

  async function inicializar() {
    almacen = await abrirAlmacen();
    try {
      datos = await almacen.cargar();
    } catch (error) {
      if (almacen.tipo !== 'mongo') throw error;
      logger.warn('Programador: no se pudo leer MongoDB, se usa el respaldo JSON local', { mensaje: error.message });
      almacen = jsonDe();
      datos = await almacen.cargar();
    }
    // Un trabajo 'running' al arrancar = el proceso murio a mitad de publicar. NO se reintenta solo: podria duplicar el post.
    const marca = iso(ahora());
    for (const job of datos.jobs) {
      if (job.status === 'running') {
        job.status = 'failed';
        job.lastError = 'Interrumpido durante la publicacion (reinicio del proceso). Revisa las redes y usa reintentar().';
        job.actualizadoEn = marca;
        await guardarJob(job);
      }
    }
    datos.estado.ejecuciones = (datos.estado.ejecuciones || []).filter((t) => t > ahora() - 48 * HORA);
    datos.estado.fallidas = (datos.estado.fallidas || []).filter((t) => t > ahora() - 48 * HORA);
    // Registro de codigos publicados: se completa con los trabajos ya publicados (por si el estado es anterior a esta version).
    if (!datos.estado.codigos || typeof datos.estado.codigos !== 'object') datos.estado.codigos = {};
    for (const job of datos.jobs) {
      if (job.status !== 'published' || !job.publication_code) continue;
      for (const [red, r] of Object.entries(job.resultados || {})) {
        if (r && r.ok) registrarPublicacion(datos.estado.codigos, job.publication_code, red, r.timestamp || job.publicadoEn, { clipId: job.clipId, jobId: job.id });
      }
    }
  }

  // ---- fechas locales (la jornada se mide en hora local, p. ej. UTC-4) ----
  const desplazado = (ms) => new Date(ms + cfg.utcOffsetHoras * HORA);
  const fechaLocal = (ms) => desplazado(ms).toISOString().slice(0, 10);
  const horaLocal = (ms) => {
    const d = desplazado(ms);
    return d.getUTCHours() + d.getUTCMinutes() / 60;
  };
  const inicioDiaLocal = (ms) => {
    const d = desplazado(ms);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - cfg.utcOffsetHoras * HORA;
  };
  const lunesDe = (ms) => {
    const d = desplazado(ms);
    const atras = (d.getUTCDay() + 6) % 7;
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - atras)).toISOString().slice(0, 10);
  };

  /** Borra las claves (fechas AAAA-MM-DD) anteriores a `corte`. Por fecha y no por cantidad: planificar dias FUTUROS no debe expulsar el plan de hoy. */
  function podar(mapa, corte) {
    for (const k of Object.keys(mapa)) if (k < corte) delete mapa[k];
  }

  /** Plan del dia (se decide una vez, queda guardado y sobrevive reinicios). */
  function planDe(ms) {
    const fecha = fechaLocal(ms);
    const existente = datos.estado.planes[fecha];
    // Ritmo fijo: un plan guardado ANTES (arranque aleatorio de hasta 90 min, dia inactivo, 1-3 envios) ya no vale. Se descarta y se rehace
    // con el ritmo actual: arranca en la hora de apertura, sin dias muertos y con el cupo del horario completo.
    const firma = cfg.ritmoMs > 0 ? 'r' + cfg.ritmoMs + 'x' + cfg.porTurno + 'x' + cfg.enviosDiaMax + 'a' + cfg.arranqueMaxMs + 'i' + cfg.probDiaInactivo : null;
    if (existente && (!firma || existente.firma === firma)) return { plan: existente, nuevo: false };

    const semana = lunesDe(ms);
    let sem = datos.estado.semanas[semana];
    if (!sem) {
      const k = Math.floor(azar() * (cfg.maxDiasInactivosSemana + 1));
      const dias = [0, 1, 2, 3, 4, 5, 6];
      for (let i = dias.length - 1; i > 0; i--) {
        const j = Math.floor(azar() * (i + 1));
        [dias[i], dias[j]] = [dias[j], dias[i]];
      }
      sem = { diasInactivos: dias.slice(0, k) };
      datos.estado.semanas[semana] = sem;
      podar(datos.estado.semanas, fechaLocal(ms - 42 * DIA));
    }
    const inactivo = cfg.ritmoMs > 0 && cfg.maxDiasInactivosSemana === 0 && cfg.probDiaInactivo === 0
      ? false
      : sem.diasInactivos.includes(desplazado(ms).getUTCDay()) || azar() < cfg.probDiaInactivo;
    const plan = {
      fecha,
      activo: !inactivo,
      objetivo: cfg.enviosDiaMin + Math.floor(azar() * (cfg.enviosDiaMax - cfg.enviosDiaMin + 1)),
      desde: Math.round(inicioDiaLocal(ms) + cfg.horaDesde * HORA + azar() * cfg.arranqueMaxMs),
      ...(firma ? { firma } : {}),
    };
    datos.estado.planes[fecha] = plan;
    podar(datos.estado.planes, fechaLocal(ms - 14 * DIA));
    return { plan, nuevo: true };
  }

  /**
   * Ritmo fijo con varios videos por turno: tras el 1.o del turno sigue el 2.o casi de inmediato (pausa corta); tras el ultimo del
   * turno se espera hasta inicio-del-turno + ritmo. Sin ritmo fijo devuelve null y manda la espera clasica.
   */
  function siguienteSalidaFija(inicio, fin) {
    if (!(cfg.ritmoMs > 0)) return null;
    const previa = datos.estado.salva;
    const mismo = previa && previa.hechos < cfg.porTurno && inicio - previa.inicio < cfg.ritmoMs;
    const salva = mismo ? { inicio: previa.inicio, hechos: previa.hechos + 1 } : { inicio, hechos: 1 };
    datos.estado.salva = salva;
    if (salva.hechos < cfg.porTurno) return fin + cfg.pausaParMs;
    return Math.max(salva.inicio + cfg.ritmoMs + MARGEN_RITMO_MS, fin);
  }

  function siguienteEspera() {
    if (cfg.ritmoMs > 0) return cfg.ritmoMs;   // ritmo fijo: sin sesgo, sin pausa larga, sin jitter
    // Sesgo a esperas cortas con cola larga + pausa larga ocasional + jitter de segundos: sin intervalos repetitivos.
    const intervaloTreintaMin = 30 * MIN;
    let espera = cfg.ritmoMs > 0 ? cfg.ritmoMs : Math.max(cfg.gapMinMs, intervaloTreintaMin);
    if (azar() < cfg.probPausaLarga) espera += cfg.pausaLargaMinMs + (cfg.pausaLargaMaxMs - cfg.pausaLargaMinMs) * azar();
    espera += Math.floor(azar() * 3000);
    return Math.round(espera);
  }

  function backoff(intentos) {
    const base = Math.min(cfg.backoffMaxMs, cfg.backoffBaseMs * Math.pow(2, Math.max(0, intentos - 1)));
    return Math.round(base * (0.75 + azar() * 0.5));
  }

  const ejecucionesEnVentana = (ms) => datos.estado.ejecuciones.filter((t) => t >= ms - VENTANA_MS && t <= ms).length;
  // Un intento en que NINGUNA red publico nada (p. ej. Facebook caido) sigue contando para el tope por HORA (no se martillea a Meta)
  // pero no gasta el cupo del DIA: los clips buenos de la jornada no se quedan sin su turno por culpa de un fallo.
  const ejecucionesDelDia = (ms) => {
    const dia = fechaLocal(ms);
    const hechas = datos.estado.ejecuciones.filter((t) => fechaLocal(t) === dia).length;
    const fallidas = cfg.fallosNoConsumenCupo ? (datos.estado.fallidas || []).filter((t) => fechaLocal(t) === dia).length : 0;
    return Math.max(0, hechas - fallidas);
  };

  /** Decide si toca ejecutar algo ahora. No modifica trabajos; solo puede crear/guardar el plan del dia. */
  function evaluar(ms) {
    // 1) Tope duro por hora (siempre primero).
    if (ejecucionesEnVentana(ms) >= cfg.maxPorVentana) return { ok: false, motivo: 'cupo-horario' };
    // 2) Plan diario/semanal y horario.
    const { plan, nuevo } = planDe(ms);
    const sucio = nuevo;
    if (!plan.activo) return { ok: false, motivo: 'dia-inactivo', sucio };
    const hora = horaLocal(ms);
    if (hora < cfg.horaDesde || hora >= cfg.horaHasta) return { ok: false, motivo: 'fuera-de-horario', sucio };
    if (ms < plan.desde) return { ok: false, motivo: 'fuera-de-horario', sucio };
    if (false && ejecucionesDelDia(ms) >= plan.objetivo) return { ok: false, motivo: 'cupo-diario', sucio };
  // 3) Cadencia irregular entre ejecuciones (salvo reintento transitorio vencido).
  const tieneReintentoListo = datos.jobs.some((j) =>
    j.status === 'queued' &&
    j.attempts > 0 &&
    Date.parse(j.scheduledAt) <= ms &&
    Object.values(j.resultados || {}).some((r) => r && !r.ok && r.transitorio !== false)
  );
  if (!tieneReintentoListo && ms < datos.estado.proximaEjecucionMin) return { ok: false, motivo: 'espera-cadencia', sucio };
    // 4) Trabajo vencido mas antiguo.
    const job = datos.jobs
      // Ritmo fijo: un trabajo "por ritmo" con fecha puesta por el sistema (autoFecha) no espera a esa fecha futura: sale en el siguiente turno.
      .filter((j) => j.status === 'queued' && (Date.parse(j.scheduledAt) <= ms || (cfg.ritmoMs > 0 && j.autoFecha && !j.fechaManual && j.attempts === 0)))
      .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))[0];
    if (!job) return { ok: false, motivo: 'sin-pendientes', sucio };
    return { ok: true, job, sucio };
  }

  async function ejecutar(job, inicio) {
    const pendientes = job.platforms.filter((p) => !(job.resultados[p] && job.resultados[p].ok));
    const proximaPrevia = datos.estado.proximaEjecucionMin;
    job.status = 'running';
    job.attempts += 1;
    job.iniciadoEn = iso(inicio);
    job.actualizadoEn = iso(inicio);
    // La ejecucion cuenta contra el tope desde el INICIO (aunque el proceso muera a mitad, no hay rafaga al reiniciar).
    datos.estado.ejecuciones.push(inicio);
    datos.estado.ejecuciones = datos.estado.ejecuciones.filter((t) => t > inicio - 48 * HORA);
    const escalonadoActivo = (env = process.env) => !/^(0|false|no|off)$/i.test(String(env.PROG_ESCALONADO ?? 'on').trim());
if (escalonadoActivo(process.env)) {
        const { escalon } = obtenerEscalonActual(datos.estado);
        avanzarEscalonTrasEnvio(datos.estado);
        datos.estado.proximaEjecucionMin = inicio + escalon.pasoMs;
      } else {
        datos.estado.proximaEjecucionMin = inicio + cfg.gapMinMs;
      }
    await guardarJob(job);
    await guardarEstado();

    let respuesta;
    try {
      respuesta = await conTiempoLimite(
        Promise.resolve(publicar({ jobId: job.id, clipId: job.clipId, intento: job.attempts, rutaVideo: job.rutaVideo, descripcion: job.descripcion, etiquetas: job.etiquetas, plataformas: pendientes })),
        cfg.timeoutMs
      );
    } catch (error) {
      const marca = iso(ahora());
      respuesta = {
        resultados: Object.fromEntries(
          pendientes.map((p) => [p, { ok: false, error: error.message, detalle: error.codigo || error.name, timestamp: marca, transitorio: true }])
        ),
      };
    }

    const fin = ahora();
    const marcaFin = iso(fin);
    for (const p of pendientes) {
      const r = respuesta && respuesta.resultados && respuesta.resultados[p];
      job.resultados[p] = {
        ...(r || { ok: false, error: 'El publicador no devolvio resultado para ' + p, detalle: '', timestamp: marcaFin, transitorio: true }),
        intento: job.attempts,
      };
    }
    for (const p of pendientes) {
      if (job.resultados[p] && job.resultados[p].ok && job.publication_code) {
        registrarPublicacion(datos.estado.codigos, job.publication_code, p, job.resultados[p].timestamp || marcaFin, { clipId: job.clipId, jobId: job.id });
      }
    }
    podarCodigos(datos.estado.codigos);
    const fallidas = job.platforms.filter((p) => !(job.resultados[p] && job.resultados[p].ok));
    // El mp4 desaparecio entre la comprobacion del ciclo y el envio: no es un fallo de la red, es un trabajo roto. Se purga.
    const sinArchivo = pendientes.length > 0 && pendientes.every((p) => !(job.resultados[p] && job.resultados[p].ok)
      && /^(ARCHIVO_NO_ENCONTRADO|SIN_VIDEO)$/.test(String(job.resultados[p].codigo || '')));
    const ningunaOk = pendientes.every((p) => !(job.resultados[p] && job.resultados[p].ok));
    job.actualizadoEn = marcaFin;
    if (sinArchivo) {
      job.status = 'cancelled';
      job.purgado = true;
      job.motivoPurga = 'archivo_no_disponible';
      job.purgadoEn = marcaFin;
      job.lastError = 'Purgado: el video ya no esta en el servidor (' + String(job.resultados[pendientes[0]].error || '').slice(0, 160) + ')';
    } else if (fallidas.length === 0) {
      job.status = 'published';
      job.publicadoEn = marcaFin;
      job.lastError = null;
    } else {
      job.lastError = fallidas.map((p) => p + ': ' + (job.resultados[p].error || 'error')).join('; ');
      const hayTransitorio = fallidas.some((p) => job.resultados[p].transitorio !== false);
      if (hayTransitorio && job.attempts < cfg.maxIntentos) {
        job.status = 'queued';
        job.scheduledAt = iso(fin + backoff(job.attempts));
      } else {
        job.status = 'failed';
      }
    }

    const entrada = {
      id: 'hist_' + crypto.randomBytes(4).toString('hex'),
      jobId: job.id,
      clipId: job.clipId,
      publication_code: job.publication_code || null,
      intento: job.attempts,
      inicio: iso(inicio),
      fin: marcaFin,
      plataformas: pendientes,
      resultados: copia(Object.fromEntries(pendientes.map((p) => [p, job.resultados[p]]))),
      estadoFinal: job.status,
      ...(sinArchivo ? { origen: 'purga' } : {}),
    };
    datos.historial.unshift(entrada);
    datos.historial.length = Math.min(datos.historial.length, MAX_HISTORIAL);
    if (sinArchivo) {
      // Trabajo roto: no gasta turno ni cupo ni espera (se devuelve el ritmo tal como estaba) y el ciclo sigue con el siguiente clip.
      datos.estado.ejecuciones = datos.estado.ejecuciones.filter((t) => t !== inicio);
      datos.estado.proximaEjecucionMin = proximaPrevia;
    } else if (cfg.fallosNoConsumenCupo && ningunaOk) {
      // Nada salio publicado: no hay motivo para la pausa "humana" larga; solo la separacion minima, y no gasta cupo del dia.
      datos.estado.fallidas = [...(datos.estado.fallidas || []), inicio].filter((t) => t > inicio - 48 * HORA);
      datos.estado.proximaEjecucionMin = siguienteSalidaFija(inicio, fin) ?? fin + cfg.gapMinMs;
    } else {
      // Ritmo fijo: el siguiente turno cuenta desde el INICIO de este (si publicar tardo 8 min, no se corre el reloj 8 min).
      datos.estado.proximaEjecucionMin = siguienteSalidaFija(inicio, fin) ?? fin + siguienteEspera();
    }
    await guardarJob(job);
    await persistir('agregarHistorial', entrada);
    await guardarEstado();
    if (sinArchivo) {
      logger.warn('Programador: trabajo purgado al publicar (el video ya no existe); se sigue con el siguiente', { jobId: job.id, clipId: job.clipId });
      return { ejecutado: false, motivo: 'archivo-no-disponible', purgado: true, jobId: job.id, status: job.status };
    }
    // Publicado en TODAS sus redes: el mp4 renderizado ya no hace falta (si ningun otro trabajo pendiente lo usa).
    if (job.status === 'published' && job.rutaVideo && !datos.jobs.some((j) => j.id !== job.id && j.rutaVideo === job.rutaVideo && (j.status === 'queued' || j.status === 'running'))) {
      await (o.limpiar || limpiarClipPublicado)({ rutaVideo: job.rutaVideo }).catch(() => {});
    }
    // Gancho opcional (autodiagnostico): se avisa sin esperar y un fallo del gancho nunca afecta a la publicacion.
    if (typeof gancho === 'function') {
      Promise.resolve().then(() => gancho({ jobId: job.id, status: job.status })).catch((error) => logger.warn('Programador: fallo el gancho alTerminar', { mensaje: error.message }));
    }
    return { ejecutado: true, jobId: job.id, status: job.status, resultados: copia(job.resultados) };
  }

  // ---- cola sana: trabajos sin clip/archivo, turnos vencidos, borrado en cascada ----

  /** Validacion por defecto: el clip sigue en el registro y su mp4 sigue en el volumen. Solo juzga trabajos con clipId o con mp4 en CLIPS_DIR. */
  async function validarPorDefecto(job) {
    if (job.clipId) {
      const clip = store.buscar(job.clipId);
      if (!clip) return { ok: false, motivo: 'clip_eliminado', detalle: 'El clip ' + job.clipId + ' ya no existe (fue eliminado)' };
      // Existe el registro pero la pieza ya no es publicable: archivada a mano, con error o sin render terminado.
      if (clip.archivadoEn || !['listo', 'publicado'].includes(clip.estado)) {
        return { ok: false, motivo: 'clip_no_disponible', detalle: 'El clip ' + job.clipId + ' no esta disponible (' + (clip.archivadoEn ? 'archivado' : 'estado ' + clip.estado) + ')' };
      }
    }
    const ruta = job.rutaVideo ? String(job.rutaVideo) : '';
    const enVolumen = ruta ? path.join(config.clipsDir, path.basename(ruta)) : '';
    const gestionado = Boolean(job.clipId) || (ruta && (ruta === enVolumen || ruta.startsWith(config.clipsDir + path.sep)));
    if (!gestionado) return { ok: true };
    if (!ruta) return { ok: false, motivo: 'sin_video', detalle: 'El trabajo no tiene video asociado' };
    // Se prueba la ruta guardada y la misma pieza en el volumen ACTUAL (CLIPS_DIR pudo cambiar entre despliegues).
    for (const candidata of new Set([ruta, enVolumen])) {
      try {
        const info = await fs.stat(candidata);
        if (info.isFile() && info.size > 0) return { ok: true, rutaVideo: candidata };
      } catch { /* siguiente candidata */ }
    }
    return { ok: false, motivo: 'archivo_no_disponible', detalle: 'El video ' + path.basename(ruta) + ' ya no esta en el servidor (volumen/disco)' };
  }
  // Sin validador propio solo se mira el disco de los trabajos que gestiona el servidor (con clipId o con mp4 en CLIPS_DIR):
  // el resto no cuesta ni un await en cada ciclo.
  const requiereValidar = (job) => Boolean(o.validarTrabajo) || Boolean(job.clipId)
    || (typeof job.rutaVideo === 'string' && job.rutaVideo.startsWith(config.clipsDir + path.sep));
  const validarTrabajo = async (job) => {
    if (!requiereValidar(job)) return { ok: true };
    try {
      return (await (o.validarTrabajo || validarPorDefecto)(job)) || { ok: true };
    } catch (error) {
      // Si NO se puede comprobar (error de disco/lectura) no se purga: peor es perder un clip bueno.
      logger.warn('Programador: no se pudo validar el trabajo; se conserva', { jobId: job.id, mensaje: error.message });
      return { ok: true };
    }
  };

  /** Cancela un trabajo en cola como purgado (MongoDB/JSON) y deja su fila en la bitacora: nada queda "colgado" sin explicacion. */
  async function marcarPurgado(job, { motivo, detalle }, ms = ahora()) {
    const marca = iso(ms);
    const pendientes = job.platforms.filter((p) => !(job.resultados[p] && job.resultados[p].ok));
    job.status = 'cancelled';
    job.purgado = true;
    job.motivoPurga = motivo;
    job.purgadoEn = marca;
    job.lastError = 'Purgado: ' + detalle;
    job.actualizadoEn = marca;
    await guardarJob(job);
    const entrada = {
      id: 'hist_' + crypto.randomBytes(4).toString('hex'),
      jobId: job.id,
      clipId: job.clipId,
      publication_code: job.publication_code || null,
      origen: 'purga',
      intento: job.attempts,
      inicio: marca,
      fin: marca,
      plataformas: pendientes,
      resultados: Object.fromEntries(pendientes.map((p) => [p, { ok: false, cancelado: true, error: detalle, detalle: motivo, codigo: 'PURGADO', timestamp: marca, transitorio: false }])),
      estadoFinal: 'cancelled',
    };
    datos.historial.unshift(entrada);
    datos.historial.length = Math.min(datos.historial.length, MAX_HISTORIAL);
    await persistir('agregarHistorial', entrada);
    logger.warn('Programador: trabajo purgado', { jobId: job.id, clipId: job.clipId, motivo, redes: pendientes });
  }

  /** Primeros huecos validos (horario, tope por hora y por dia, plan de cada dia) sin contar los trabajos `excluir`. */
  function huecos(cantidad, { excluir = [], ms = ahora() } = {}) {
    const ocupados = datos.jobs
      .filter((j) => j.status === 'queued' && !excluir.includes(j.id))
      .map((j) => Date.parse(j.scheduledAt))
      .filter(Number.isFinite);
    const planes = new Map();   // el plan de cada dia se pide una sola vez por busqueda
    const planDia = (t) => {
      const k = fechaLocal(t);
      if (!planes.has(k)) planes.set(k, planDe(t).plan);
      return planes.get(k);
    };
    return planificarHuecos({
      ahora: ms,
      diasMax: 14,
      desde: Math.max(ms, datos.estado.proximaEjecucionMin || 0),
      cantidad,
      ocupados,
      ejecuciones: (datos.estado.ejecuciones || []).filter((t) => !cfg.fallosNoConsumenCupo || !(datos.estado.fallidas || []).includes(t)),
      cfg,
      azar,
      capDia: (t) => { const plan = planDia(t); return plan.activo ? plan.objetivo : 0; },
      inicioDia: (t) => planDia(t).desde,
    });
  }

  function reprogramar(job, cuandoMs, motivo, ms = ahora()) {
    job.fechaOriginal = job.fechaOriginal || job.scheduledAt;
    job.scheduledAt = iso(cuandoMs);
    if (!job.fechaManual) job.autoFecha = true;
    job.reajustes = (job.reajustes || 0) + 1;
    job.motivoReajuste = motivo;
    job.reajustadoEn = iso(ms);
    job.actualizadoEn = iso(ms);
  }

  /**
   * Cierra los huecos de la cola: cada trabajo automatico (sin fecha elegida por la persona y sin intentos) se adelanta al primer
   * hueco valido si queda mas de 5 min antes que su turno actual. Se llama tras purgar/borrar clips. Nunca retrasa nada.
   * @returns {Promise<{ movidos: number }>}
   */
  async function recalcularCola(ms = ahora(), { motivo = 'recalculo' } = {}) {
    cargada ||= inicializar();
    await cargada;
    const candidatos = datos.jobs
      .filter((j) => j.status === 'queued' && j.attempts === 0 && !j.fechaManual && Date.parse(j.scheduledAt) > ms)
      .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt) || Date.parse(a.creadoEn) - Date.parse(b.creadoEn));
    const movidos = [];
    for (const job of candidatos) {
      const actual = Date.parse(job.scheduledAt);
      const [nuevo] = huecos(1, { excluir: [job.id], ms });
      if (Number.isFinite(nuevo) && nuevo + 5 * MIN < actual) {
        reprogramar(job, nuevo, motivo, ms);
        movidos.push(job);
      }
    }
    await guardarJobs(movidos);
    if (candidatos.length) await guardarEstado();   // planDe pudo decidir el plan de dias futuros
    if (movidos.length) logger.info('Programador: cola recalculada', { motivo, movidos: movidos.length });
    return { movidos: movidos.length };
  }

  /**
   * Replanifica los pendientes cuyo turno ya paso por mas de la tolerancia y que hoy no pueden salir. Mantiene el orden original y
   * los reparte por los primeros huecos validos (rellenando dias en blanco) en vez de dejarlos congelados como contenido viejo.
   * @returns {Promise<{ reprogramados: number }>}
   */
  async function reajustarVencidos(ms = ahora(), { motivo = 'vencido' } = {}) {
    cargada ||= inicializar();
    await cargada;
    const vencidos = datos.jobs
      .filter((j) => j.status === 'queued' && Date.parse(j.scheduledAt) < ms - cfg.vencidoToleranciaMs)
      .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt) || Date.parse(a.creadoEn) - Date.parse(b.creadoEn))
      .slice(0, REAJUSTE_LOTE);
    if (vencidos.length === 0) return { reprogramados: 0 };
    const turnos = huecos(vencidos.length, { excluir: vencidos.map((j) => j.id), ms });
    const movidos = [];
    for (const [i, job] of vencidos.entries()) {
      if (!Number.isFinite(turnos[i])) break;
      reprogramar(job, turnos[i], motivo, ms);
      movidos.push(job);
    }
    const n = movidos.length;
    await guardarJobs(movidos);
    await guardarEstado();
    if (n < vencidos.length) ultimoReajusteMs = ahora() + 55 * MIN;   // el horizonte esta lleno: no se vuelve a calcular en una hora
    if (n) logger.info('Programador: turnos vencidos replanificados', { reprogramados: n, motivo });
    return { reprogramados: n };
  }

  /**
   * Revisa TODOS los trabajos en cola y purga los que ya no pueden publicarse (clip borrado o mp4 ausente). Si purgo alguno,
   * recalcula la cola. Barato: un stat por trabajo en cola.
   * @returns {Promise<{ revisados: number, purgados: Array<{jobId:string, clipId:string|null, motivo:string}> }>}
   */
  async function purgarInvalidos(ms = ahora()) {
    cargada ||= inicializar();
    await cargada;
    if (!cfg.purgarInvalidos) return { revisados: 0, purgados: [] };
    const purgados = [];
    const enCola = datos.jobs.filter((j) => j.status === 'queued');
    for (const job of enCola) {
      const v = await validarTrabajo(job);
      if (job.status !== 'queued') continue;   // cambio mientras se esperaba el disco
      if (v.ok) {
        if (v.rutaVideo && v.rutaVideo !== job.rutaVideo) {   // el mp4 sigue en el volumen pero la ruta guardada era otra: se corrige
          job.rutaVideo = v.rutaVideo;
          job.actualizadoEn = iso(ms);
          await guardarJob(job);
        }
        continue;
      }
      await marcarPurgado(job, v, ms);
      purgados.push({ jobId: job.id, clipId: job.clipId, motivo: v.motivo });
    }
    if (purgados.length) await recalcularCola(ms, { motivo: 'purga' });
    return { revisados: enCola.length, purgados };
  }

  /**
   * Borrado de un clip: cancela sus turnos pendientes (todas las redes) y recalcula la cola. Un envio que esta publicando AHORA no
   * se puede cortar: se informa en `enCurso`.
   * @returns {Promise<{ cancelados: string[], enCurso: string[] }>}
   */
  async function cancelarDeClip(clipId, { motivo = 'clip_eliminado', detalle } = {}) {
    cargada ||= inicializar();
    await cargada;
    const id = String(clipId || '');
    const ms = ahora();
    const propios = datos.jobs.filter((j) => j.clipId === id);
    const cancelados = [];
    for (const job of propios.filter((j) => j.status === 'queued')) {
      await marcarPurgado(job, { motivo, detalle: detalle || 'El clip ' + id + ' fue eliminado' }, ms);
      cancelados.push(job.id);
    }
    if (cancelados.length) await recalcularCola(ms, { motivo: 'borrado' });
    return { cancelados, enCurso: propios.filter((j) => j.status === 'running').map((j) => j.id) };
  }

  const MOTIVOS_REAJUSTE = new Set(['dia-inactivo', 'cupo-diario', 'fuera-de-horario']);
  const REAJUSTE_CADA_MS = 5 * MIN;   // la replanificacion no corre en cada ciclo de 30 s
  const REAJUSTE_LOTE = 20;           // y cada pasada mueve a lo sumo 20 turnos (acota el calculo con colas enormes)
  let ultimoReajusteMs = 0;

  /** Un ciclo: evalua y, si toca, publica UN clip. Estrictamente secuencial (nunca dos a la vez). */
  async function tick() {
    if (!cargada) return { ejecutado: false, motivo: 'no-iniciado' };
    if (ocupado) return { ejecutado: false, motivo: 'ocupado' };
    ocupado = true; // sincrono, antes de cualquier await: dos tick() simultaneos no pueden entrar los dos
    const ciclo = (async () => {
      try {
        await cargada;
        const ms = ahora();
        // Arranco en JSON aunque hay URI (Mongo no estaba listo): se reintenta cada pocos minutos, sin bloquear el ciclo.
        if (mongoUri && almacen && almacen.tipo === 'json' && ms - ultimoIntentoMongo >= reintentoMongoMs) {
          await reconectarMongo().catch((error) => logger.warn('Programador: reintento de MongoDB fallido', { mensaje: error.message }));
        }
        await archivarCaducadas(ms);
        // Antes de gastar un turno: los trabajos sin clip o sin mp4 se purgan y NO cuentan.
        const purga = await purgarInvalidos(ms);
        let previo = purga.purgados.length ? { ejecutado: false, motivo: 'purga', purgados: purga.purgados.length } : null;
        // Si el primero no sale (purgado al publicar, o ya publicado), se sigue en el MISMO ciclo con el siguiente valido.
        for (let vuelta = 0; vuelta < 30; vuelta += 1) {
          const t = vuelta === 0 ? ms : ahora();
          const decision = evaluar(t);
          if (decision.sucio) await guardarEstado();
          if (!decision.ok) {
            // Hoy no puede salir nada y hay turnos que ya quedaron viejos: se replanifican a los primeros huecos validos.
            // (Con ritmo fijo no se replanifica a fechas futuras: los turnos salen por ritmo, no por fecha.)
            if (cfg.reajustarVencidos && cfg.ritmoMs === 0 && MOTIVOS_REAJUSTE.has(decision.motivo) && t - ultimoReajusteMs >= REAJUSTE_CADA_MS) {
              ultimoReajusteMs = t;
              await reajustarVencidos(t, { motivo: decision.motivo }).catch((error) => logger.warn('Programador: no se pudieron replanificar los turnos vencidos', { mensaje: error.message }));
            }
            return previo && previo.motivo !== 'purga' ? previo : { ejecutado: false, motivo: decision.motivo, ...(purga.purgados.length ? { purgados: purga.purgados.length } : {}) };
          }
          const job = decision.job;
          // Ultima comprobacion justo antes de publicar (el mp4 pudo desaparecer desde el barrido).
          const v = await validarTrabajo(job);
          if (!v.ok && cfg.purgarInvalidos) {
            await marcarPurgado(job, v, t);
            previo = { ejecutado: false, motivo: 'purgado', jobId: job.id };
            continue;
          }
          if (v.ok && v.rutaVideo && v.rutaVideo !== job.rutaVideo) job.rutaVideo = v.rutaVideo;
          // Red de seguridad: si el codigo de esta pieza ya salio en todas sus redes, no se vuelve a publicar ni a poner en cola.
          const yaSalio = job.publication_code
            && plataformasPendientes(datos.estado.codigos, job.publication_code, job.platforms).length === 0;
          if (yaSalio) {
            const reg = datos.estado.codigos[job.publication_code];
            job.status = 'cancelled';
            job.lastError = 'Ya publicado el ' + reg.publicadoEn + ' (codigo ' + job.publication_code + ')';
            job.actualizadoEn = iso(t);
            await guardarJob(job);
            previo = { ejecutado: false, motivo: 'ya-publicado', jobId: job.id };
            continue;
          }
          const r = await ejecutar(job, t);
          if (r.purgado) { previo = r; continue; }
          return r;
        }
        return previo || { ejecutado: false, motivo: 'sin-pendientes' };
      } finally {
        ocupado = false;
      }
    })();
    ejecucionActual = ciclo.catch(() => {});
    return ciclo;
  }

  // ---- API publica ----
  function resolverClip(spec) {
    let { rutaVideo, descripcion, etiquetas } = spec;
    if (spec.clipId && !rutaVideo) {
      const clip = store.buscar(spec.clipId);
      if (!clip) throw errorCodigo('CLIP_NO_ENCONTRADO', 'No existe el clip ' + spec.clipId);
      if (clip.estado !== 'listo' || !clip.url) throw errorCodigo('CLIP_NO_LISTO', 'El clip ' + spec.clipId + ' aun no esta listo');
      rutaVideo = path.join(config.clipsDir, path.basename(clip.url));
      if (descripcion === undefined) descripcion = clip.copy || '';
      if (etiquetas === undefined) etiquetas = (clip.marketing && clip.marketing.hashtags) || [];
    }
    if (!rutaVideo || typeof rutaVideo !== 'string') throw errorCodigo('SIN_VIDEO', 'Indica clipId o rutaVideo');
    return { rutaVideo, descripcion: String(descripcion || ''), etiquetas: Array.isArray(etiquetas) ? etiquetas.map(String) : [] };
  }

  async function encolar(spec = {}) {
    cargada ||= inicializar();
    await cargada;
    let plataformas = [...new Set((Array.isArray(spec.platforms) ? spec.platforms : []).map((p) => String(p).toLowerCase()))];
    if (plataformas.length === 0) throw errorCodigo('SIN_PLATAFORMAS', 'Indica al menos una plataforma: ' + PLATAFORMAS.join(', '));
    const invalida = plataformas.find((p) => !PLATAFORMAS.includes(p));
    if (invalida) throw errorCodigo('PLATAFORMA_INVALIDA', 'Plataforma no soportada: ' + invalida);
    let programadoMs = ahora();
    if (spec.scheduledAt !== undefined) {
      programadoMs = Date.parse(spec.scheduledAt);
      if (!Number.isFinite(programadoMs)) throw errorCodigo('FECHA_INVALIDA', 'scheduledAt debe ser una fecha ISO valida');
    }
    // --- Asistente de marketing: codigo de publicacion unico, registro de publicados y caducidad ---
    const clipStore = spec.clipId ? store.buscar(spec.clipId) : null;
    const codigoPedido = normalizarCodigo(spec.publication_code ?? spec.publicationCode);
    if ((spec.publication_code ?? spec.publicationCode) !== undefined && !codigoPedido) {
      throw errorCodigo('CODIGO_INVALIDO', 'publication_code debe tener 4-64 caracteres: letras, numeros, guion o guion bajo');
    }
    const codigo = codigoPedido
      || (spec.clipId && spec.variante ? codigoDeterminista(spec.clipId, spec.variante) : null)   // misma pieza + misma variante = mismo codigo
      || normalizarCodigo(clipStore && clipStore.publication_code)
      || (spec.clipId ? codigoDeterminista(spec.clipId, spec.variante) : nuevoCodigoPublicacion());
    const pendientesRed = plataformasPendientes(datos.estado.codigos, codigo, plataformas);
    if (pendientesRed.length === 0) {
      const reg = datos.estado.codigos[codigo];
      throw Object.assign(
        errorCodigo('YA_PUBLICADO', 'La pieza ' + codigo + ' ya se publico el ' + reg.publicadoEn + ' en ' + Object.keys(reg.plataformas).join(', ') + ': no se vuelve a programar'),
        { publication_code: codigo, publicadoEn: reg.publicadoEn, plataformas: { ...reg.plataformas } }
      );
    }
    plataformas = pendientesRed; // una variante ya publicada en otra red solo sale en las redes que le faltan
    const piezaCreadaMs = Date.parse(spec.piezaCreadaEn || (clipStore && clipStore.creadoEn)) || ahora();
    if (!spec.ignorarCaducidad && estaCaducada(piezaCreadaMs, ahora(), cfg.caducidadMs)) {
      throw errorCodigo('PIEZA_CADUCADA', 'La pieza ' + (spec.clipId || codigo) + ' tiene mas de ' + Math.round(cfg.caducidadMs / DIA) + ' dias: se excluye para no reciclar contenido viejo');
    }
    if (spec.publication_code !== undefined || spec.publicationCode !== undefined) {
      const ya = datos.jobs.find((j) => j.publication_code === codigo && (j.status === 'queued' || j.status === 'running') && j.platforms.some((p) => plataformas.includes(p)));
      if (ya) throw errorCodigo('DUPLICADO', 'El codigo ' + codigo + ' ya esta en la cola (' + ya.id + ')');
    }
    // Un clip ya publicado puede haber perdido su mp4 (limpieza): por eso el codigo se revisa ANTES de exigir que este listo.
    const clip = resolverClip(spec);
    // `porRed: true` (copy distinto por red, un trabajo por red): solo choca si comparte alguna plataforma. Sin la marca, igual que siempre.
    const choca = (j) => !spec.porRed || j.platforms.some((p) => plataformas.includes(p));
    // Mismo clip + mismo codigo = la misma pieza; una variante con codigo propio (otro estilo/formato) puede esperar en la cola a la vez.
    if (spec.clipId && datos.jobs.some((j) => j.clipId === spec.clipId && (j.status === 'queued' || j.status === 'running') && choca(j) && (!j.publication_code || j.publication_code === codigo))) {
      throw errorCodigo('DUPLICADO', 'El clip ' + spec.clipId + ' ya esta en la cola');
    }
    // Autoprogramacion: sin scheduledAt y con la opcion activa, la pieza recibe el siguiente turno libre (una por turno).
    const fechaManual = spec.scheduledAt !== undefined;
    const auto = !fechaManual && (spec.autoprogramar ?? cfg.autoprogramar);
    if (auto) programadoMs = siguientesTurnos(1)[0];
    const marca = iso(ahora());
    const job = {
      id: nuevoId(),
      clipId: spec.clipId || null,
      ...clip,
      publication_code: codigo,
      variante: spec.variante ? String(spec.variante).slice(0, 60) : null,
      piezaCreadaEn: iso(piezaCreadaMs),
      fechaManual,
      autoFecha: Boolean(auto),
      scheduledAt: iso(programadoMs),
      platforms: plataformas,
      status: 'queued',
      attempts: 0,
      lastError: null,
      resultados: {},
      creadoEn: marca,
      actualizadoEn: marca,
      publicadoEn: null,
    };
    datos.jobs.unshift(job);
    // Memoria acotada: solo se descartan trabajos ya cerrados y antiguos.
    while (datos.jobs.length > MAX_JOBS_MEMORIA) {
      const i = datos.jobs.map((j) => j.status).lastIndexOf('published');
      const k = i >= 0 ? i : datos.jobs.map((j) => j.status).findLastIndex((s) => s === 'failed' || s === 'cancelled');
      if (k < 0) break;
      datos.jobs.splice(k, 1);
    }
    await guardarJob(job);
    if (clipStore && !clipStore.publication_code) { try { store.actualizar(clipStore.id, { publication_code: codigo }); } catch { /* informativo */ } }
    return copia(job);
  }

  /** Turnos libres (ms) para `cantidad` piezas, segun la cadencia configurada y lo que ya esta en cola. */
  function siguientesTurnos(cantidad, { excluir = [] } = {}) {
    const ms = ahora();
    const ocupados = datos.jobs
      .filter((j) => j.status === 'queued' && !excluir.includes(j.id))
      .map((j) => Date.parse(j.scheduledAt))
      .filter(Number.isFinite);
    return planificarSlots({ ahora: ms, cantidad, ocupados, ejecuciones: datos.estado.ejecuciones || [], cfg, azar });
  }

  /**
   * Encola una tanda (lote de fotos o varios clips): cada pieza recibe su propio turno, espaciado, y ninguna sale de golpe.
   * Las piezas ya publicadas, caducadas o repetidas se omiten y se informan; el resto sigue.
   * @returns {{ programados: object[], omitidos: Array<{indice:number, codigo:string, mensaje:string, publication_code?:string, publicadoEn?:string}> }}
   */
  async function encolarLote(specs = [], opciones = {}) {
    cargada ||= inicializar();
    await cargada;
    const programados = [];
    const omitidos = [];
    for (const [indice, spec] of (Array.isArray(specs) ? specs : []).entries()) {
      try {
        programados.push(await encolar({ ...spec, autoprogramar: spec.scheduledAt === undefined ? (opciones.autoprogramar ?? true) : undefined }));
      } catch (error) {
        omitidos.push({ indice, codigo: error.codigo || 'ERROR', mensaje: error.message, publication_code: error.publication_code, publicadoEn: error.publicadoEn });
      }
    }
    return { programados, omitidos };
  }

  /**
   * Reparte en turnos futuros los trabajos en cola SIN fecha manual que se quedaron "para ya" (o con un turno vencido porque
   * el programador estaba apagado). Se llama al encender el programador; no toca trabajos con fecha elegida por el usuario.
   * @returns {Promise<{ reprogramados: number }>}
   */
  async function autoprogramar() {
    cargada ||= inicializar();
    await cargada;
    const ms = ahora();
    const adoptables = datos.jobs
      .filter((j) => j.status === 'queued' && j.attempts === 0 && !j.fechaManual && Date.parse(j.scheduledAt) <= (j.autoFecha ? ms - cfg.gapMaxMs : ms))
      .sort((a, b) => Date.parse(a.creadoEn) - Date.parse(b.creadoEn));
    if (adoptables.length === 0) return { reprogramados: 0 };
    const turnos = siguientesTurnos(adoptables.length, { excluir: adoptables.map((j) => j.id) });
    for (const [i, job] of adoptables.entries()) {
      job.scheduledAt = iso(turnos[i]);
      job.autoFecha = true;
      job.actualizadoEn = iso(ms);
      await guardarJob(job);
    }
    return { reprogramados: adoptables.length };
  }

  /** Archiva (cancela con marca `archivado`) los trabajos en cola cuya pieza supera la caducidad. @returns {Promise<number>} */
  async function archivarCaducadas(ms = ahora()) {
    if (!(cfg.caducidadMs > 0)) return 0;
    let n = 0;
    for (const job of datos.jobs) {
      if (job.status !== 'queued' || job.attempts > 0) continue;
      const creada = Date.parse(job.piezaCreadaEn || job.creadoEn);
      if (!estaCaducada(creada, ms, cfg.caducidadMs)) continue;
      job.status = 'cancelled';
      job.archivado = true;
      job.motivoArchivo = 'caducada';
      job.archivadoEn = iso(ms);
      job.lastError = 'Pieza caducada: supera ' + Math.round(cfg.caducidadMs / DIA) + ' dias';
      job.actualizadoEn = iso(ms);
      await guardarJob(job);
      n++;
    }
    return n;
  }

  /** Registro de un codigo de publicacion (hora exacta por red) o null si nunca se publico. */
  const consultarCodigo = (codigo) => {
    const reg = datos.estado.codigos[normalizarCodigo(codigo)];
    return reg ? copia(reg) : null;
  };

  /**
   * Guarda el autodiagnostico de UNA red de un trabajo (ultimo diagnostico + hasta 10 anteriores). `diag` ya trae su fecha/hora.
   * @returns {Promise<object|null>} el diagnostico guardado, o null si el trabajo ya no existe
   */
  async function registrarDiagnostico(jobId, red, diag) {
    cargada ||= inicializar();
    await cargada;
    const job = datos.jobs.find((j) => j.id === jobId);
    if (!job || !red || !diag || typeof diag !== 'object') return null;
    const previo = job.diagnostico && job.diagnostico[red];
    const guardado = { ...diag, red, verificadoEn: diag.verificadoEn || iso(ahora()), verificaciones: ((previo && previo.verificaciones) || 0) + 1 };
    job.diagnostico = { ...(job.diagnostico || {}), [red]: guardado };
    job.diagnosticoHistorial = [...(job.diagnosticoHistorial || []), ...(previo ? [{ red, estado: previo.estado, verificadoEn: previo.verificadoEn, intento: previo.intento ?? null }] : [])].slice(-10);
    await guardarJob(job);
    return copia(guardado);
  }

  /**
   * Deja constancia de un envio hecho FUERA de la cola (boton \"Publicar ahora\"): crea un trabajo ya cerrado, con su hora exacta por
   * red, y registra el codigo en el libro de publicados. No programa ni reenvia nada: solo anota lo que ya ocurrio.
   * @param {{clipId?:string, publication_code?:string, descripcion?:string, etiquetas?:string[], rutaVideo?:string, plataformas:string[], resultados:object, inicio?:string, fin?:string}} spec
   */
  async function registrarEnvioDirecto(spec = {}) {
    cargada ||= inicializar();
    await cargada;
    const plataformas = [...new Set((Array.isArray(spec.plataformas) ? spec.plataformas : []).map((p) => String(p).toLowerCase()).filter((p) => PLATAFORMAS.includes(p)))];
    if (plataformas.length === 0) return null;
    const fin = Number.isFinite(Date.parse(spec.fin)) ? Date.parse(spec.fin) : ahora();
    const marca = iso(fin);
    const codigo = normalizarCodigo(spec.publication_code)
      || normalizarCodigo(spec.clipId && store.buscar(spec.clipId) && store.buscar(spec.clipId).publication_code)
      || (spec.clipId ? codigoDeterminista(spec.clipId, '') : nuevoCodigoPublicacion());
    const resultados = {};
    for (const p of plataformas) {
      const r = spec.resultados && spec.resultados[p];
      resultados[p] = { ...(r || { ok: false, error: 'Sin resultado para ' + p, detalle: '', transitorio: false }), timestamp: (r && r.timestamp) || marca, intento: 1 };
    }
    const fallidas = plataformas.filter((p) => !resultados[p].ok);
    const job = {
      id: nuevoId(),
      clipId: spec.clipId || null,
      rutaVideo: spec.rutaVideo || null,
      descripcion: spec.descripcion || '',
      etiquetas: Array.isArray(spec.etiquetas) ? spec.etiquetas : [],
      publication_code: codigo,
      variante: null,
      piezaCreadaEn: marca,
      fechaManual: true,
      autoFecha: false,
      origen: 'directo',
      scheduledAt: Number.isFinite(Date.parse(spec.inicio)) ? iso(Date.parse(spec.inicio)) : marca,
      platforms: plataformas,
      status: fallidas.length === 0 ? 'published' : 'failed',
      attempts: 1,
      lastError: fallidas.length ? fallidas.map((p) => p + ': ' + (resultados[p].error || 'error')).join('; ') : null,
      resultados,
      creadoEn: marca,
      actualizadoEn: marca,
      publicadoEn: fallidas.length === 0 ? marca : null,
    };
    for (const p of plataformas) {
      if (resultados[p].ok && !resultados[p].simulado) registrarPublicacion(datos.estado.codigos, codigo, p, resultados[p].timestamp, { clipId: job.clipId, jobId: job.id });
    }
    podarCodigos(datos.estado.codigos);
    datos.jobs.unshift(job);
    while (datos.jobs.length > MAX_JOBS_MEMORIA) {
      const k = datos.jobs.map((j) => j.status).findLastIndex((st) => st === 'published' || st === 'failed' || st === 'cancelled');
      if (k < 0) break;
      datos.jobs.splice(k, 1);
    }
    const entrada = {
      id: 'hist_' + crypto.randomBytes(4).toString('hex'),
      jobId: job.id,
      clipId: job.clipId,
      publication_code: codigo,
      origen: 'directo',
      intento: 1,
      inicio: job.scheduledAt,
      fin: marca,
      plataformas,
      resultados: copia(resultados),
      estadoFinal: job.status,
    };
    datos.historial.unshift(entrada);
    datos.historial.length = Math.min(datos.historial.length, MAX_HISTORIAL);
    await guardarJob(job);
    await persistir('agregarHistorial', entrada);
    await guardarEstado();
    if (typeof gancho === 'function') {
      Promise.resolve().then(() => gancho({ jobId: job.id, status: job.status })).catch((error) => logger.warn('Programador: fallo el gancho alTerminar', { mensaje: error.message }));
    }
    return copia(job);
  }

  async function cancelar(id) {
    cargada ||= inicializar();
    await cargada;
    const job = datos.jobs.find((j) => j.id === id);
    if (!job) throw errorCodigo('NO_ENCONTRADO', 'No existe el trabajo ' + id);
    if (job.status === 'running') throw errorCodigo('EN_CURSO', 'El trabajo esta publicando ahora mismo; no se puede cancelar');
    if (job.status !== 'queued') throw errorCodigo('NO_CANCELABLE', 'Solo se cancelan trabajos en cola (estado: ' + job.status + ')');
    job.status = 'cancelled';
    job.actualizadoEn = iso(ahora());
    await guardarJob(job);
    return copia(job);
  }

  /** Vuelve a encolar un trabajo fallido/cancelado. Conserva las plataformas que ya salieron bien (no se duplican). */
  async function reintentar(id) {
    cargada ||= inicializar();
    await cargada;
    const job = datos.jobs.find((j) => j.id === id);
    if (!job) throw errorCodigo('NO_ENCONTRADO', 'No existe el trabajo ' + id);
    if (job.status !== 'failed' && job.status !== 'cancelled') throw errorCodigo('NO_REINTENTABLE', 'Solo se reintenta un trabajo fallido o cancelado');
    if (job.archivado) throw errorCodigo('NO_REINTENTABLE', 'La pieza esta archivada por caducidad; no se recicla');
    if (job.purgado) throw errorCodigo('NO_REINTENTABLE', 'El clip o su video ya no existen en el servidor (' + (job.motivoPurga || 'purgado') + '); vuelve a generarlo y programalo de nuevo');
    if (job.publication_code && plataformasPendientes(datos.estado.codigos, job.publication_code, job.platforms).length === 0) {
      throw errorCodigo('NO_REINTENTABLE', 'La pieza ' + job.publication_code + ' ya figura como publicada');
    }
    job.status = 'queued';
    job.attempts = 0;
    job.scheduledAt = iso(ahora());
    job.actualizadoEn = iso(ahora());
    await guardarJob(job);
    return copia(job);
  }

  const obtener = (id) => {
    const job = datos.jobs.find((j) => j.id === id);
    return job ? copia(job) : null;
  };
  const limpiarFeedAlPublicar = () => !/^(0|off|false|no)$/i.test(String(process.env.LIMPIAR_AL_PUBLICAR ?? '1').trim());
  const estadosTerminadosFeed = new Set(['published', 'publicado', 'cancelled', 'cancelado', 'failed', 'error', 'fallo', 'deleted', 'eliminado']);
  const esItemTerminado = (j) => {
    const st = String(j?.status || j?.estado || '').trim().toLowerCase();
    const err = String(j?.lastError || j?.error || j?.motivo || '').trim().toLowerCase();
    if (estadosTerminadosFeed.has(st)) return true;
    if (j?.publishedAt || j?.publicadoEn || j?.publicado === true) return true;
    if (/ya no existe|fue eliminado|clip no disponible|clip_eliminado/i.test(err)) return true;
    return false;
  };
  const listar = (filtro = {}) =>
    copia(
      datos.jobs
        .filter((j) => {
          if (filtro.status) return j.status === filtro.status;
          if (limpiarFeedAlPublicar() && esItemTerminado(j)) return false;
          return true;
        })
        .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))
    );
  const historial = (limite = 50) =>
    copia(
      datos.historial
        .filter((h) => !limpiarFeedAlPublicar() || !esItemTerminado(h))
        .slice(0, limite)
    );

  /** Por que NO sale nada ahora mismo, en claro (sin crear planes ni tocar el estado). null = puede salir. */
  function motivoActual(ms) {
    const fmt = (t) => new Date(t + cfg.utcOffsetHoras * HORA).toISOString().slice(11, 16);
    const hayCola = datos.jobs.some((j) => j.status === 'queued' && Date.parse(j.scheduledAt) <= ms);
    if (!hayCola) return { codigo: 'sin-pendientes', texto: 'No hay trabajos vencidos en la cola.' };
    if (detenido) return { codigo: 'pausado', texto: 'El publicador esta en pausa.' };
    if (ejecucionesEnVentana(ms) >= cfg.maxPorVentana) return { codigo: 'cupo-horario', texto: 'Tope de ' + cfg.maxPorVentana + ' por hora alcanzado.' };
    const plan = datos.estado.planes[fechaLocal(ms)];
    if (!plan) return { codigo: 'sin-plan', texto: 'El plan de hoy se decide en el proximo ciclo.' };
    if (!plan.activo) return { codigo: 'dia-inactivo', texto: 'Hoy es DIA INACTIVO segun el plan semanal (descanso aleatorio anti-bot): no sale nada hasta manana ' + fmt(inicioDiaLocal(ms) + DIA + cfg.horaDesde * HORA) + '. Para publicar todos los dias: PROG_MAX_DIAS_INACTIVOS_SEMANA=0 y PROG_PROB_DIA_INACTIVO=0.' };
    const hora = horaLocal(ms);
    if (hora < cfg.horaDesde || hora >= cfg.horaHasta || ms < plan.desde) return { codigo: 'fuera-de-horario', texto: 'Fuera de horario: hoy arranca a las ' + fmt(Math.max(plan.desde, inicioDiaLocal(ms) + cfg.horaDesde * HORA)) + ' y cierra a las ' + String(cfg.horaHasta).padStart(2, '0') + ':00.' };
    if (false && ejecucionesDelDia(ms) >= plan.objetivo) return { codigo: 'cupo-diario', texto: 'Cupo del dia completo (' + plan.objetivo + ' envios). Sigue manana.' };
    if (ms < datos.estado.proximaEjecucionMin) return { codigo: 'espera-cadencia', texto: 'Pausa de ritmo: sale a las ' + fmt(datos.estado.proximaEjecucionMin) + '.' };
    return null;
  }

  /**
   * Hora ESTIMADA de salida de cada trabajo en cola (mapa id -> ms), siguiendo el ritmo, el horario y el cupo del dia.
   * Los trabajos "por ritmo" nacen con scheduledAt = hora de encolado (19:12, 19:12, 19:14...), que no es cuando saldran:
   * el calendario muestra esta proyeccion para que los turnos nunca se vean amontonados.
   */
  function proyectarCola(ms = ahora()) {
    const paso = cfg.ritmoMs > 0 ? cfg.ritmoMs + MARGEN_RITMO_MS : Math.round((cfg.gapMinMs + cfg.gapMaxMs) / 2);
    const cola = datos.jobs.filter((j) => j.status === 'queued').sort((a, b) => (Date.parse(a.scheduledAt) || 0) - (Date.parse(b.scheduledAt) || 0));
    const fallidas = cfg.fallosNoConsumenCupo ? (datos.estado.fallidas || []) : [];
    const mapa = {};
    const colocados = {};
    let t = Math.max(ms, datos.estado.proximaEjecucionMin || 0);
    let idx = 0;
    for (const j of cola) {
      let s = Math.max(t, Date.parse(j.scheduledAt) || 0);
      for (let i = 0; i < 400; i++) {
        const h = horaLocal(s);
        if (h < cfg.horaDesde) { s = inicioDiaLocal(s) + cfg.horaDesde * HORA; continue; }
        if (h >= cfg.horaHasta) { s = inicioDiaLocal(s) + DIA + cfg.horaDesde * HORA; continue; }
        const f = fechaLocal(s);
        const plan = datos.estado.planes[f];
        const hechos = Math.max(0, datos.estado.ejecuciones.filter((e) => fechaLocal(e) === f).length - fallidas.filter((e) => fechaLocal(e) === f).length) + (colocados[f] || 0);
        if (plan && !plan.activo) { s = inicioDiaLocal(s) + DIA + cfg.horaDesde * HORA; continue; }
        break;
      }
      mapa[j.id] = s;
      colocados[fechaLocal(s)] = (colocados[fechaLocal(s)] || 0) + 1;
      // Con varios por turno, el siguiente del mismo turno va a +pausa; el resto, al turno siguiente.
      const enTurno = cfg.ritmoMs > 0 && cfg.porTurno > 1 ? (idx % cfg.porTurno) + 1 : 1;
      t = cfg.ritmoMs > 0 && cfg.porTurno > 1 && enTurno < cfg.porTurno ? s + cfg.pausaParMs : (cfg.ritmoMs > 0 ? s - (enTurno - 1) * cfg.pausaParMs + paso : s + paso);
      idx++;
    }
    return mapa;
  }

  function estadoActual() {
    const ms = ahora();
    const plan = datos.estado.planes[fechaLocal(ms)] || null;
    return {
      backend: almacen ? almacen.tipo : null,
      rutaJson: almacen && almacen.tipo === 'json' ? rutaJson : null,
      mongo: {
        configurado: Boolean(mongoUri),
        fuente: mongoCfg.fuente,
        uri: mongoUri ? mascararUri(mongoUri) : null,
        bd: mongoUri ? mongoCfg.nombreBd ?? null : null,
        conectado: Boolean(almacen && almacen.tipo === 'mongo'),
        error: errorMongo,
        problema: mongoCfg.problema,
      },
      activo: !detenido,
      ocupado,
      cupoHorario: { usados: ejecucionesEnVentana(ms), maximo: cfg.maxPorVentana },
      hoy: plan ? { ...plan, ejecutados: ejecucionesDelDia(ms) } : null,
      proximaEjecucionMin: datos.estado.proximaEjecucionMin ? iso(datos.estado.proximaEjecucionMin) : null,
      enCola: datos.jobs.filter((j) => j.status === 'queued').length,
      esperando: motivoActual(ms),
      autoprogramar: cfg.autoprogramar,
      caducidadDias: cfg.caducidadMs > 0 ? Math.round(cfg.caducidadMs / DIA) : null,
      codigosPublicados: Object.keys(datos.estado.codigos || {}).length,
      purgados: datos.jobs.filter((j) => j.purgado).length,
      reajustados: datos.jobs.filter((j) => j.status === 'queued' && j.reajustes).length,
      vencidos: datos.jobs.filter((j) => j.status === 'queued' && Date.parse(j.scheduledAt) < ms - cfg.vencidoToleranciaMs).length,
      limpiezaCola: { purgarInvalidos: cfg.purgarInvalidos, reajustarVencidos: cfg.reajustarVencidos, toleranciaMin: Math.round(cfg.vencidoToleranciaMs / MIN) },
    };
  }

  async function iniciar() {
    if (!detenido) return;
    detenido = false;
    try {
      cargada ||= inicializar();
      await cargada;
    } catch (error) {
      detenido = true;     // sin almacen no hay ciclo: no se deja el estado "activo" colgado
      cargada = null;
      throw error;
    }
    if (cfg.autoprogramar) {
      await autoprogramar().catch((error) => logger.warn('Programador: no se pudo autoprogramar al encender', { mensaje: error.message }));
    }
    temporizador = setInterval(() => {
      tick().catch((error) => logger.error('Error en el ciclo del programador', error));
    }, cfg.cicloMs);
    if (temporizador.unref) temporizador.unref();
  }

  /** Enciende el ciclo solo si PROG_AUTOARRANQUE=on. Nunca lanza (un fallo de almacen no debe tumbar el arranque). Devuelve si quedo encendido. */
  async function autoarrancar(env = process.env) {
    if (!autoarranqueActivo(env)) return false;
    try {
      await iniciar();
      logger.info('Programador encendido automaticamente (PROG_AUTOARRANQUE=on)', { cicloSeg: Math.round(cfg.cicloMs / 1000) });
      return true;
    } catch (error) {
      logger.warn('No se pudo autoarrancar el programador', { mensaje: sinSecretos(error.message) });
      return false;
    }
  }

  async function detener() {
    detenido = true;
    if (temporizador) clearInterval(temporizador);
    temporizador = null;
    await ejecucionActual;
    if (almacen) await Promise.resolve(almacen.cerrar()).catch(() => {});
  }

  /** Para pruebas y para usar el modulo sin ticker: carga el almacen sin arrancar el ciclo periodico. */
  async function cargar() {
    cargada ||= inicializar();
    await cargada;
  }

  /**
   * Por que el programador NO esta publicando ahora mismo (sin ejecutar nada). Reusa evaluar(), la misma regla que aplica tick().
   * motivo: apagado | no-iniciado | cupo-horario | dia-inactivo | fuera-de-horario | cupo-diario | espera-cadencia | sin-pendientes | listo
   */
  function motivoEspera() {
    if (detenido) return { motivo: 'apagado' };
    if (!cargada) return { motivo: 'no-iniciado' };
    const ms = ahora();
    const d = evaluar(ms);
    const { plan } = planDe(ms);
    return {
      motivo: d.ok ? 'listo' : d.motivo,
      horaLocal: Math.round(horaLocal(ms) * 100) / 100,
      horario: { desde: cfg.horaDesde, hasta: cfg.horaHasta, utcOffsetHoras: cfg.utcOffsetHoras },
      planHoy: { activo: Boolean(plan.activo), objetivo: plan.objetivo ?? null, ejecutados: ejecucionesDelDia(ms), desde: Number.isFinite(plan.desde) ? iso(plan.desde) : null },
      enviosPorDia: { min: cfg.enviosDiaMin, max: cfg.enviosDiaMax },
      cupoHorario: { usados: ejecucionesEnVentana(ms), maximo: cfg.maxPorVentana },
      cadenciaMin: { gapMin: Math.round(cfg.gapMinMs / MIN), gapMax: Math.round(cfg.gapMaxMs / MIN) },
      proximaEjecucionMin: datos.estado.proximaEjecucionMin ? iso(datos.estado.proximaEjecucionMin) : null,
      timeoutPublicacionMin: Math.round(cfg.timeoutMs / MIN),
      maxIntentos: cfg.maxIntentos,
    };
  }

  return { iniciar, autoarrancar, detener, cargar, tick, motivoEspera, encolar, encolarLote, autoprogramar, archivarCaducadas, consultarCodigo, registrarDiagnostico, registrarEnvioDirecto, alTerminar: (fn) => { gancho = typeof fn === 'function' ? fn : null; }, cancelar, reintentar, obtener, listar, historial, estado: estadoActual, reconectarMongo, sonda, purgarInvalidos, reajustarVencidos, recalcularCola, cancelarDeClip, proyectarCola, config: cfg };
}

export const programador = crearProgramador();

/**
 * Toma los clips pendientes de hoy que quedaron sin salir y los agenda en Facebook
 * a razon de 1 video cada 5 minutos (configurable) para que salgan sin perderse.
 */
export function programarSobranNocheFacebook(jobs = [], opts = {}) {
  const {
    intervaloMinutos = 5,
    horaInicioManana = 7,
    mananaDesdeInicioDia = false,
    baseMs = Date.now(),
  } = opts;

  if (!Array.isArray(jobs) || jobs.length === 0) return [];

  const pasoMs = Math.max(1, Number(intervaloMinutos) || 5) * 60 * 1000;
  const inicio = new Date(baseMs);
  if (mananaDesdeInicioDia) {
    inicio.setDate(inicio.getDate() + 1);
    inicio.setHours(horaInicioManana, 0, 0, 0);
  } else {
    inicio.setTime(baseMs + pasoMs);
  }

  let cursorMs = inicio.getTime();

  return jobs.map((job) => {
    const pendientes = job?.pendientes || job?.cola || job?.items || [];
    if (!Array.isArray(pendientes) || pendientes.length === 0) return job;

    const programadosFb = pendientes.map((item) => {
      const scheduledUnix = Math.floor(cursorMs / 1000);
      const scheduledIso = new Date(cursorMs).toISOString();
      cursorMs += pasoMs;
      return {
        ...item,
        plataforma: 'facebook',
        programadoFacebook: true,
        intervaloMinutos: Math.max(1, Number(intervaloMinutos) || 5),
        scheduled_publish_time: scheduledUnix,
        programadoPara: scheduledIso,
      };
    });

    return {
      ...job,
      plataforma: 'facebook',
      intervaloMinutos: Math.max(1, Number(intervaloMinutos) || 5),
      programadosFacebook: programadosFb,
    };
  });
}



export function separarViejosParaFacebookYNuevos(items = [], opts = {}) {
  const {
    intervaloMinutos = 5,
    umbralNuevoMs = 2 * 60 * 60 * 1000,
    plataformas = ['facebook', 'instagram'],
    alternarPlataformas = true,
    turnosOcupadosMs = [],
    baseMs = Date.now(),
  } = opts;

  const lista = Array.isArray(items) ? [...items] : [];
  const canales = Array.isArray(plataformas) && plataformas.length > 0
    ? [...new Set(plataformas.map((p) => String(p).toLowerCase()))]
    : ['facebook', 'instagram'];

  const marcaTiempo = (x) => {
    const raw = x?.createdAt ?? x?.fetchedAt ?? x?.scheduledAt ?? x?.timestamp ?? 0;
    const t = typeof raw === 'number' ? raw : Date.parse(raw);
    return Number.isFinite(t) ? t : 0;
  };

  lista.sort((a, b) => marcaTiempo(a) - marcaTiempo(b));

  const corteNuevo = baseMs - umbralNuevoMs;
  const idsAsignados = new Set();
  const viejos = [];
  const nuevos = [];

  for (const item of lista) {
    const claveId = String(item?.id ?? item?._id ?? item?.codigo ?? '');
    if (claveId && idsAsignados.has(claveId)) continue;
    if (claveId) idsAsignados.add(claveId);

    const t = marcaTiempo(item);
    if (t > 0 && t >= corteNuevo) {
      nuevos.push({
        ...item,
        carrilExclusivo: 'nuevo-publicador-automatico',
        bloqueadoParaProgramadorViejo: true,
        plataformas: canales,
      });
    } else {
      viejos.push({
        ...item,
        carrilExclusivo: 'viejo-programado-meta',
        bloqueadoParaAutoPublicador: true,
      });
    }
  }

  const pasoMs = Math.max(1, Number(intervaloMinutos) || 5) * 60 * 1000;
  const ocupados = new Set(
    (Array.isArray(turnosOcupadosMs) ? turnosOcupadosMs : [])
      .map((n) => Math.floor(Number(n) / 60000))
      .filter(Number.isFinite)
  );

  // Reloj independiente por plataforma para que Facebook e Instagram nunca colisionen
  const relojPorCanal = {};
  canales.forEach((c, idx) => {
    relojPorCanal[c] = baseMs + (idx + 1) * pasoMs;
  });

  const reservarTurnoLibre = (canal) => {
    let candidato = relojPorCanal[canal];
    while (ocupados.has(Math.floor(candidato / 60000))) {
      candidato += pasoMs;
    }
    ocupados.add(Math.floor(candidato / 60000));
    relojPorCanal[canal] = candidato + pasoMs;
    return candidato;
  };

  const viejosProgramadosMeta = viejos.map((item, idx) => {
    const plataformaAsignada = alternarPlataformas
      ? canales[idx % canales.length]
      : canales.join('+');

    const turnoMs = alternarPlataformas
      ? reservarTurnoLibre(plataformaAsignada)
      : Math.max(...canales.map((c) => reservarTurnoLibre(c)));

    return {
      ...item,
      plataforma: plataformaAsignada,
      plataformas: canales,
      programadoFacebook: alternarPlataformas ? plataformaAsignada === 'facebook' : canales.includes('facebook'),
      programadoInstagram: alternarPlataformas ? plataformaAsignada === 'instagram' : canales.includes('instagram'),
      intervaloMinutos: Math.max(1, Number(intervaloMinutos) || 5),
      scheduled_publish_time: Math.floor(turnoMs / 1000),
      programadoPara: new Date(turnoMs).toISOString(),
    };
  });

  return {
    viejosProgramadosMeta,
    viejosProgramadosFacebook: viejosProgramadosMeta.filter((x) => x.programadoFacebook),
    viejosProgramadosInstagram: viejosProgramadosMeta.filter((x) => x.programadoInstagram),
    nuevosParaAutoPublicador: nuevos,
    idsBloqueadosTotal: idsAsignados.size,
  };
}


export function resumenTablaProgramadosYPublicados({
  viejosProgramadosMeta = [],
  nuevosParaAutoPublicador = [],
  idsPublicados = [],
} = {}) {
  const publicadosSet = new Set(
    (Array.isArray(idsPublicados) ? idsPublicados : []).map((x) => String(x))
  );

  const yaSalio = (item) => {
    const idStr = String(item?.id ?? item?._id ?? item?.codigo ?? '');
    if (idStr && publicadosSet.has(idStr)) return true;
    const estado = String(item?.estado ?? item?.status ?? '').toLowerCase();
    if (['publicado', 'published', 'done', 'completado'].includes(estado)) return true;
    if (item?.publicado === true || item?.published === true) return true;
    if (item?.publicadoEn || item?.publishedAt) return true;
    return false;
  };

  const pendientesViejos = (Array.isArray(viejosProgramadosMeta) ? viejosProgramadosMeta : [])
    .filter((item) => !yaSalio(item));

  const pendientesNuevos = (Array.isArray(nuevosParaAutoPublicador) ? nuevosParaAutoPublicador : [])
    .filter((item) => !yaSalio(item));

  const filas = [
    ...pendientesViejos.map((item) => ({
      id: item.id ?? item._id ?? item.codigo ?? '',
      titulo: item.titulo || item.title || 'Sin titulo',
      carril: 'Viejo (Programado)',
      plataforma: String(item.plataforma || 'FB + IG').toUpperCase(),
      hora: item.programadoPara || '',
      estado: 'Programado',
    })),
    ...pendientesNuevos.map((item) => ({
      id: item.id ?? item._id ?? item.codigo ?? '',
      titulo: item.titulo || item.title || 'Sin titulo',
      carril: 'Nuevo (Auto)',
      plataforma: 'FB + IG',
      hora: 'En cola automatica',
      estado: 'Pendiente',
    })),
  ];

  return {
    pendientesRestantes: filas.length,
    totalViejosProgramados: pendientesViejos.length,
    totalNuevosEnCola: pendientesNuevos.length,
    filas,
  };
}

export function depurarCicloMadrugada(jobs = [], opts = {}) {
  const {
    ahoraMs = Date.now(),
    horaInicioVentana = 5,
    horaFinVentana = 6,
    horaCorteTotal = 7,
    maxClipsImpacto = 8,
  } = opts;

  if (!Array.isArray(jobs) || jobs.length === 0) {
    return { seleccionados: [], descartados: [], totalEvaluados: 0 };
  }

  const fechaAhora = new Date(ahoraMs);
  const horaActual = fechaAhora.getHours();
  if (horaActual < horaFinVentana) {
    return { seleccionados: jobs, descartados: [], totalEvaluados: jobs.length };
  }

  const puntuarClip = (job) => {
    let score = 0;
    const texto = String(job?.titulo || job?.title || job?.descripcion || job?.caption || job?.texto || "").trim();
    const duracion = Number(job?.duracionSeg || job?.duracion || job?.duration || 0);
    if (texto.length >= 12) score += 2;
    if (duracion >= 15 && duracion <= 60) score += 3;
    else if (duracion > 0) score += 1;
    if (Number(job?.prioridad || 0) > 0) score += Number(job.prioridad);
    return score;
  };

  const esDeMadrugada = (job) => {
    const raw = job?.piezaCreadaEn || job?.creadoEn || job?.scheduledAt || job?.programadoPara;
    const ms = typeof raw === "number" ? raw : Date.parse(raw || "");
    if (!Number.isFinite(ms)) return false;
    const d = new Date(ms);
    const mismoDia = d.getFullYear() === fechaAhora.getFullYear() &&
      d.getMonth() === fechaAhora.getMonth() &&
      d.getDate() === fechaAhora.getDate();
    return mismoDia && d.getHours() >= horaInicioVentana && d.getHours() < horaFinVentana;
  };

  const elegibles = jobs.filter((j) => (j?.status === "queued" || !j?.status) && esDeMadrugada(j));
  const ordenados = [...elegibles].sort((a, b) => puntuarClip(b) - puntuarClip(a));
  const corteAlcanzado = horaActual >= horaCorteTotal;
  const cupo = corteAlcanzado ? 0 : Math.max(0, Number(maxClipsImpacto) || 0);

  const seleccionados = ordenados.slice(0, cupo);
  const idsSeleccionados = new Set(seleccionados.map((j, idx) => j?.id ?? j?._id ?? j?.codigo ?? idx));
  const ahoraIso = new Date(ahoraMs).toISOString();

  const descartados = ordenados
    .filter((j, idx) => !idsSeleccionados.has(j?.id ?? j?._id ?? j?.codigo ?? idx))
    .map((j) => ({
      ...j,
      status: "cancelled",
      archivado: true,
      motivoArchivo: corteAlcanzado ? "corte_7am" : "bajo_impacto_madrugada",
      archivadoEn: ahoraIso,
    }));

  return {
    seleccionados,
    descartados,
    totalEvaluados: elegibles.length,
    corteAplicado: corteAlcanzado,
  };
}
