import { filtrarSnapshot } from '../limpieza-clips.js';
import { Router } from 'express';
import { config } from '../config/index.js';
import { requireMasterKey } from '../middleware/auth.js';
import { store } from '../storage/store.js';
import { agregarTrabajo, cargaActual } from '../engine/cola.js';
import { parsearUrlYoutube, segundosDesdeUrl } from '../utils/youtube.js';
import { subidaOpcional, origenDeEncolar, descartarSubida } from '../upload.js';
import { sanear } from '../instruccion.js';
import { sanearAjustes } from '../ajustes.js';
import { AUTO, pedirEstilo, pedirModo } from '../engine/rotacion-flujo.js';

const router = Router();
const subida = subidaOpcional();

router.use(requireMasterKey);

function numeroOpcional(valor) {
  if (valor === undefined || valor === null || valor === '') return null;
  const numero = Number(valor);
  return Number.isFinite(numero) ? numero : NaN;
}

router.get('/estado', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    // Los clips listo/publicado cuyo mp4 ya no existe en disco (reinicio, caida, purga) no viajan al panel.
    res.status(200).json({ ok: true, ...(await filtrarSnapshot(store.snapshot())) });
  } catch (error) {
    next(error);
  }
});

// stderr completo de una incidencia (el sondeo de /estado solo lleva un resumen).
router.get('/incidencias/:id', (req, res) => {
  const incidencia = store.obtenerIncidencia(req.params.id);
  if (!incidencia) {
    res.status(404).json({ ok: false, error: 'Incidencia no encontrada' });
    return;
  }
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ ok: true, incidencia });
});

// Acepta JSON { url, ... } o multipart/form-data con el campo "archivo" (mp4, mov, mkv, webm) y los mismos campos de texto.
// Ademas: instruccion (que buscar, opcional), estiloSubtitulos (dinamico | clasico | minimal) y modo (recorte | blur).
// estiloSubtitulos y modo vacios o "auto" rotan de forma ciclica (sin repetir hasta agotar la tanda); un valor manual se respeta.
// `ajustes` (opcional): velocidad, tono, color, encuadre, espejo y logo propio (ver src/ajustes.js).
router.post('/encolar', subida, async (req, res, next) => {
  try {
    const cuerpo = req.body || {};
    const rechazar = async (mensaje) => {
      await descartarSubida(req);   // si ya se recibio un archivo y la peticion no es valida, no queda huerfano en disco
      res.status(400).json({ ok: false, error: mensaje });
    };

    const origen = origenDeEncolar(req);   // lanza ErrorSubida (400) si faltan ambos o vienen ambos
    const esArchivo = origen.tipo === 'archivo';

    const parsed = esArchivo ? null : parsearUrlYoutube(origen.url);
    if (!esArchivo && !parsed) return await rechazar('Solo se aceptan enlaces validos de YouTube');

    const inicioCuerpo = numeroOpcional(cuerpo.inicio);
    if (Number.isNaN(inicioCuerpo) || (inicioCuerpo !== null && inicioCuerpo < 0)) {
      return await rechazar('El inicio debe ser un numero de segundos mayor o igual a 0');
    }

    const duracionCuerpo = numeroOpcional(cuerpo.duracion);
    if (
      Number.isNaN(duracionCuerpo) ||
      (duracionCuerpo !== null && (duracionCuerpo < 1 || duracionCuerpo > config.maxClipSeconds))
    ) {
      return await rechazar('La duracion debe estar entre 1 y ' + config.maxClipSeconds + ' segundos');
    }

    const cantidadCuerpo = numeroOpcional(cuerpo.cantidad);
    if (
      Number.isNaN(cantidadCuerpo) ||
      (cantidadCuerpo !== null && (!Number.isInteger(cantidadCuerpo) || cantidadCuerpo < 1 || cantidadCuerpo > config.segmentsMax))
    ) {
      return await rechazar('La cantidad de clips debe ser un entero entre 1 y ' + config.segmentsMax);
    }

    let modo;
    let estiloSubtitulos;
    try {
      modo = pedirModo(cuerpo.modo);                       // AUTO (rota) | recorte | blur
      estiloSubtitulos = pedirEstilo(cuerpo.estiloSubtitulos);   // AUTO (rota) | dinamico | clasico | minimal
    } catch (error) {
      return await rechazar(error.message);
    }
    const instruccion = sanear(cuerpo.instruccion);
    let ajustes = null;
    try {
      ajustes = sanearAjustes(cuerpo.ajustes);             // velocidad, tono, color, encuadre, espejo, logo (opcional)
    } catch (error) {
      return await rechazar(error.message);
    }

    if (cargaActual() >= config.maxQueue) {
      await descartarSubida(req);
      res.status(429).json({ ok: false, error: 'La cola esta llena, espera a que terminen los trabajos en curso' });
      return;
    }

    // Por defecto el sistema elige solo 4-5 momentos distintos del video (modo automatico). Si la peticion
    // indica un inicio o una duracion concretos (o el enlace trae ?t=), se respeta como corte manual unico.
    const inicioUrl = esArchivo ? 0 : segundosDesdeUrl(parsed);
    const promoDirecta = Boolean(cuerpo.promoDirecta || cuerpo.clienteDirecto);
    const manual = inicioCuerpo !== null || duracionCuerpo !== null || inicioUrl > 0 || promoDirecta;

    // Modo del envio (tendencia | colaboracion) y a quien se etiqueta. Estas dos variables faltaban: sin ellas CADA enlace pegado o archivo
    // subido terminaba en ReferenceError (HTTP 500) antes de encolar.
    const tipoEnvio = cuerpo.tipo === 'colaboracion' ? 'colaboracion' : 'tendencia';
    const colaboradorLimpio = typeof cuerpo.colaborador === 'string' && cuerpo.colaborador.trim()
      ? cuerpo.colaborador.trim().replace(/^@+/, '')
      : null;

    const fuente = esArchivo ? origen.nombreOriginal || 'Archivo local' : parsed.toString();
    // Con rotacion el estilo concreto de cada clip se conoce cuando el pipeline planifica los cortes; mientras tanto va vacio.
    const clip = store.encolar(fuente, { origen: origen.tipo, instruccion,
      tipo: tipoEnvio,
      colaborador: colaboradorLimpio, estiloSubtitulos: estiloSubtitulos === AUTO ? null : estiloSubtitulos });
    if (ajustes) store.actualizar(clip.id, { ajustes });
    agregarTrabajo({
      id: clip.id,
      url: esArchivo ? null : parsed.toString(),
      archivo: esArchivo ? origen : null,
      auto: !manual,
      cantidad: cantidadCuerpo !== null ? cantidadCuerpo : undefined,
      inicio: inicioCuerpo !== null ? inicioCuerpo : inicioUrl,
      duracion: duracionCuerpo !== null ? duracionCuerpo : Math.min(config.defaultClipSeconds, config.maxClipSeconds),
      modo,
      instruccion,
      estiloSubtitulos,
      modoInvitado: Boolean(cuerpo?.modoInvitado),
      ajustes,
    });

    res.status(201).json({ ok: true, clip });
  } catch (error) {
    await descartarSubida(req);
    next(error);
  }
});


// === BORRADO DUAL PANEL ===
function quitarDeArregloStore(nombreCampo, ids) {
  const listaIds = Array.isArray(ids) ? ids.map(String) : [];
  if (!listaIds.length) return 0;
  const setIds = new Set(listaIds);
  const snap = store.snapshot ? store.snapshot() : {};
  const arr = Array.isArray(snap[nombreCampo]) ? snap[nombreCampo] : null;
  if (!arr) return 0;
  const antes = arr.length;
  for (let i = arr.length - 1; i >= 0; i--) {
    const item = arr[i];
    const idItem = String(item?.id ?? item?.loteId ?? item?.proyectoId ?? item?.incidenciaId ?? "");
    if (idItem && setIds.has(idItem)) {
      arr.splice(i, 1);
    }
  }
  const borrados = antes - arr.length;
  if (borrados > 0 && typeof store.guardarYa === "function") {
    store.guardarYa();
  }
  return borrados;
}

router.delete("/clips/:id", async (req, res, next) => {
  try {
    const id = String(req.params.id || "").trim();
    const n = typeof store.eliminarClips === "function" ? await store.eliminarClips([id]) : 0;
    if (typeof store.guardarYa === "function") await store.guardarYa();
    res.json({ ok: true, borrados: n });
  } catch (e) { next(e); }
});

router.post("/clips/borrar-lote", async (req, res, next) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const n = typeof store.eliminarClips === "function" ? await store.eliminarClips(ids) : 0;
    if (typeof store.guardarYa === "function") await store.guardarYa();
    res.json({ ok: true, borrados: n });
  } catch (e) { next(e); }
});

router.delete("/incidencias/:id", async (req, res, next) => {
  try {
    const n = quitarDeArregloStore("incidencias", [req.params.id]);
    res.json({ ok: true, borrados: n });
  } catch (e) { next(e); }
});

router.post("/incidencias/borrar-lote", async (req, res, next) => {
  try {
    const n = quitarDeArregloStore("incidencias", req.body?.ids || []);
    res.json({ ok: true, borrados: n });
  } catch (e) { next(e); }
});

router.delete("/lotes/:id", async (req, res, next) => {
  try {
    const n = quitarDeArregloStore("lotes", [req.params.id]);
    res.json({ ok: true, borrados: n });
  } catch (e) { next(e); }
});

router.post("/lotes/borrar-lote", async (req, res, next) => {
  try {
    const n = quitarDeArregloStore("lotes", req.body?.ids || []);
    res.json({ ok: true, borrados: n });
  } catch (e) { next(e); }
});

router.delete("/proyectos/:id", async (req, res, next) => {
  try {
    const n = quitarDeArregloStore("proyectos", [req.params.id]);
    res.json({ ok: true, borrados: n });
  } catch (e) { next(e); }
});

router.post("/proyectos/borrar-lote", async (req, res, next) => {
  try {
    const n = quitarDeArregloStore("proyectos", req.body?.ids || []);
    res.json({ ok: true, borrados: n });
  } catch (e) { next(e); }
});

router.delete("/marketing/:id", async (req, res, next) => {
  try {
    const n = quitarDeArregloStore("marketing", [req.params.id]);
    res.json({ ok: true, borrados: n });
  } catch (e) { next(e); }
});

router.post("/marketing/borrar-lote", async (req, res, next) => {
  try {
    const n = quitarDeArregloStore("marketing", req.body?.ids || []);
    res.json({ ok: true, borrados: n });
  } catch (e) { next(e); }
});


// === DESTRABAR TRABAJO ACTIVO ===
router.post("/trabajos/:id/destrabar", async (req, res, next) => {
  try {
    const id = String(req.params.id || "").trim();
    if (!id) return res.status(400).json({ ok: false, error: "ID requerido" });
    if (typeof store.fallar === "function") {
      await store.fallar(id, "Detenido manualmente desde el panel (30%)", { motivo: "destrabado_panel" });
    } else if (typeof store.actualizar === "function") {
      await store.actualizar(id, { estado: "error", etapa: "Detenido manualmente desde el panel", progreso: 100 });
    }
    if (typeof store.guardarYa === "function") await store.guardarYa();
    res.json({ ok: true, id });
  } catch (e) { next(e); }
});

export default router;
