import path from "node:path";
import { Router } from "express";
import { normalizarRedes, ErrorRed, REDES, etiquetaRed } from "../utils/plataformas.js";
import { programador } from "../engine/programador.js";
import { publicarClip, REDES_SOPORTADAS } from "../engine/publicador.js";
import { adaptarCopyPorRed } from "../engine/marketing.js";
import { almacenRedis } from "../storage/redis-programador.js";
import { store } from "../storage/store.js";
import { config } from "../config/index.js";
import { requireMasterKey } from "../middleware/auth.js";
import { diagnosticar } from "../engine/diagnostico.js";
import { barrerClipsListos } from "../engine/barrido-cola.js";
import { diagnosticarPublicacion } from "../engine/diagnostico-publicacion.js";
import { estadoArchivo, listarPublicables } from "../limpieza-clips.js";
import { construirCalendario, construirBitacora } from "../engine/constancia.js";
import { autodiagnostico } from "../engine/autodiagnostico.js";

const TOPE_POR_HORA = Number(process.env.PUBLICADOR_TOPE_HORA) || 2;

class ErrorServicio extends Error {
  constructor(mensaje, status = 500) {
    super(mensaje);
    this.name = "ErrorServicio";
    this.status = status;
  }
}

const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const aviso = (...a) => console.warn("[programador]", ...a);

// Estas rutas publican en redes reales: exigen la misma llave maestra que /api/panel.
// Se aplica por prefijo (no a todo el router) para no intervenir en rutas ajenas, p. ej. el 404 de /api/*.
const router = Router();
router.use(["/api/programador", "/api/clips"], requireMasterKey);

function idDe(valor, etiqueta = "id") {
  const s = String(valor ?? "").trim();
  if (!s || s.length > 120) throw new ErrorServicio(`${etiqueta} inválido.`, 400);
  return s;
}

// Exige red explícita (plataformas.js). Sin red -> ErrorRed 400; nunca hay valor por defecto.
function redesDeBody(body) {
  return normalizarRedes(body?.redes ?? body?.red ?? body?.plataformas, { requerida: true });
}

function fechaDeBody(body) {
  const v = body?.fecha ?? body?.programarPara ?? body?.scheduledAt ?? null;
  if (v === null || v === undefined || v === "") return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) {
    throw new ErrorServicio("Fecha inválida. Usa formato ISO, por ejemplo 2026-11-20T15:30:00-04:00.", 400);
  }
  if (d.getTime() < Date.now() - 30_000) throw new ErrorServicio("La fecha ya pasó.", 400);
  return d.toISOString();
}

function mensajeError(e) {
  return String(e?.message || e || "Error desconocido").slice(0, 500);
}

// 200 todo bien · 207 éxito parcial (detalle por red) · 502 todas fallaron.
function codigoLote(resultados) {
  const ok = resultados.filter((r) => r.ok).length;
  if (ok === resultados.length) return 200;
  return ok === 0 ? 502 : 207;
}

// El clip SIEMPRE se lee del store (ficha, transcripción y copy persistidos); el body solo puede retocar texto.
// Nunca se acepta rutaVideo desde el cliente.
function clipDelStore(clipId, body = {}) {
  const guardado = store.buscar(clipId);
  if (!guardado) throw new ErrorServicio(`Clip ${clipId} no encontrado.`, 404);
  if (!["listo", "publicado"].includes(guardado.estado) || !guardado.url) {
    throw new ErrorServicio(`El clip ${clipId} aún no está listo para publicar.`, 409);
  }
  const retoques = body && typeof body.clip === "object" && body.clip ? body.clip : {};
  const f = guardado.ficha || {};
  const m = guardado.marketing || {};
  return {
    ...guardado,
    // Contexto para marketing.js: título/gancho/descripcion reales de la ficha (clip.titulo del store es la URL de origen).
    titulo: retoques.titulo ?? f.titulo ?? m.titulo ?? guardado.titulo ?? "",
    descripcion: retoques.descripcion ?? f.descripcion ?? guardado.copy ?? m.descripcion ?? "",
    gancho: retoques.gancho ?? f.gancho?.frase ?? undefined,
    rutaVideo: path.join(config.clipsDir, path.basename(guardado.url)),
  };
}

// Antes de publicar/programar se comprueba que el mp4 SIGA en disco (y no este vacio): tras un reinicio el registro puede sobrevivir sin el archivo.
async function exigirArchivo(clip) {
  const a = await estadoArchivo(clip);
  if (a.estado === "no_existe" || a.estado === "vacio") {
    throw new ErrorServicio(
      `El video del clip ${clip.id} ya no está en el servidor (${a.estado === "vacio" ? "el archivo está vacío" : "se perdió tras un reinicio o por antigüedad"}). Vuelve a generarlo o usa "Purgar clips rotos".`,
      409
    );
  }
}

async function invalidarCache(clipId) {
  try {
    if (typeof almacenRedis?.invalidarCache === "function") {
      await almacenRedis.invalidarCache("cola*");
      if (clipId) await almacenRedis.invalidarCache(`*${clipId}*`);
    }
  } catch (e) {
    aviso("no se pudo invalidar caché:", e.message);
  }
}

async function leerEstado() {
  await programador.cargar().catch(() => {});
  const e = typeof programador.estado === "function" ? programador.estado() : {};
  const hist = typeof programador.historial === "function" ? programador.historial(1) : [];
  const ultimo = hist[0] || null;
  return {
    activo: Boolean(e.activo),
    ejecutando: Boolean(e.ocupado),
    ultimaEjecucion: ultimo?.fin ?? ultimo?.inicio ?? null,
    ultimoError: ultimo?.error ?? null,
    proximaEjecucion: e.proximaEjecucionMin ?? null,
    tope: e.cupoHorario
      ? {
          porHora: e.cupoHorario.maximo ?? TOPE_POR_HORA,
          usadosUltimaHora: e.cupoHorario.usados ?? 0,
          disponibles: Math.max(0, (e.cupoHorario.maximo ?? TOPE_POR_HORA) - (e.cupoHorario.usados ?? 0)),
        }
      : null,
    enCola: e.enCola ?? 0,
    backend: e.backend ?? null,
  };
}

async function leerCola() {
  await programador.cargar().catch(() => {});
  const items = programador.listar();
  return Array.isArray(items) ? items : [];
}

// { tiktok: { estado: 'activa'|'expirada'|'sin_sesion', ... }, ... }
async function leerCookies() {
  const salida = Object.fromEntries(REDES.map((r) => [r, { estado: "desconocido" }]));
  try {
    const { listarCookiesRedes } = await import("../sesion/cookiesRedes.js");
    for (const x of await listarCookiesRedes()) {
      if (!REDES.includes(x.red)) continue;
      const vencida = x.vence && new Date(x.vence).getTime() < Date.now();
      salida[x.red] = {
        estado: !x.guardada ? "sin_sesion" : vencida ? "expirada" : "activa",
        vence: x.vence ?? null,
        ...(x.error ? { error: x.error } : {}),
      };
    }
  } catch (e) {
    aviso("cookies:", e.message);
  }
  return salida;
}

async function leerRedis() {
  try {
    return typeof almacenRedis?.estado === "function" ? await almacenRedis.estado() : { conectado: false, detalle: "sin estado" };
  } catch (e) {
    return { conectado: false, detalle: mensajeError(e) };
  }
}

async function leerMongo() {
  // Lo que cuenta es el almacen REAL del programador (mongo | json), no una variable suelta: ver config/mongo.js
  try {
    await programador.cargar();
    const e = programador.estado?.() ?? {};
    const m = e.mongo ?? { configurado: false, conectado: false };
    const detalle = m.conectado
      ? "conectado"
      : !m.configurado
        ? "sin URI (define MONGODB_URI o MONGO_URL); respaldo JSON activo"
        : "respaldo JSON activo" + (m.error ? " — " + m.error : "");
    return { ...m, backend: e.backend ?? null, detalle };
  } catch (e) {
    return { configurado: false, conectado: false, detalle: mensajeError(e) };
  }
}

function resultadoDeRed(red, r) {
  const rr = r?.resultados?.[red];
  const ok = Boolean(rr?.ok);
  return { ok, resultado: rr ?? null, error: ok ? null : mensajeError(rr?.error || rr?.detalle || r?.error || "Falló la publicación") };
}

router.get(
  "/api/programador/diagnostico",
  ah(async (req, res) => {
    const quiere = (v) => /^(1|true|si|sí)$/i.test(String(v ?? ""));
    const informe = await diagnosticar({ programador, chromium: quiere(req.query.chromium), almacen: quiere(req.query.almacen) });
    res.set("Cache-Control", "no-store");
    res.status(200).json({ success: informe.ok, data: informe, error: informe.ok ? null : "Hay bloques con problemas: revisa chromium, cola y mongo" });
  })
);

// Por que los clips no se publican solos: recorre la cadena render -> AUTO_PUBLICAR -> cola -> ritmo -> publicador (solo lectura).
router.get(
  "/api/programador/diagnostico-publicacion",
  ah(async (req, res) => {
    const informe = await diagnosticarPublicacion({});
    res.set("Cache-Control", "no-store");
    res.status(200).json({ success: informe.ok, data: informe, error: informe.ok ? null : informe.resumen });
  })
);

// Constancia del dashboard: calendario de turnos + bitacora historica (con el autodiagnostico guardado). Solo lectura, desde memoria.
async function leerConstancia({ limite = 200, red = null } = {}) {
  await programador.cargar().catch(() => {});
  const cfg = programador.config || {};
  const off = Number.isFinite(cfg.utcOffsetHoras) ? cfg.utcOffsetHoras : 0;
  const jobs = programador.listar();
  const historial = programador.historial(500);
  const e = typeof programador.estado === "function" ? programador.estado() : {};
  return {
    calendario: construirCalendario(jobs, { ahora: Date.now(), utcOffsetHoras: off, autoprogramar: Boolean(cfg.autoprogramar), proyeccion: typeof programador.proyectarCola === "function" ? programador.proyectarCola() : null }),
    bitacora: construirBitacora({ historial, jobs }, { limite, utcOffsetHoras: off, red }),
    codigosPublicados: e.codigosPublicados ?? null,
    caducidadDias: e.caducidadDias ?? null,
    autodiagnostico: autodiagnostico.estado(),
    generadoEn: new Date().toISOString(),
  };
}

router.get(
  "/api/programador/constancia",
  ah(async (req, res) => {
    const limite = Math.min(500, Math.max(1, Number(req.query.limite) || 100));
    const red = REDES.includes(String(req.query.red || "")) ? String(req.query.red) : null;
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, ...(await leerConstancia({ limite, red })) });
  })
);

router.get(
  "/api/programador/calendario",
  ah(async (req, res) => {
    const { calendario } = await leerConstancia({ limite: 1 });
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, ...calendario });
  })
);

router.get(
  "/api/programador/bitacora",
  ah(async (req, res) => {
    const limite = Math.min(500, Math.max(1, Number(req.query.limite) || 200));
    const red = REDES.includes(String(req.query.red || "")) ? String(req.query.red) : null;
    const { bitacora } = await leerConstancia({ limite, red });
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, ...bitacora });
  })
);

// Autodiagnostico a demanda: pregunta a Instagram/Facebook (API oficial, solo lectura) si lo enviado esta de verdad publicado.
router.post(
  "/api/programador/diagnosticar",
  ah(async (req, res) => {
    const jobId = req.body?.jobId ? idDe(req.body.jobId, "id del trabajo") : null;
    const r = await autodiagnostico.barrer({ jobId, forzar: true });
    if (!r.ok && r.motivo === "ocupado") return res.status(409).json({ ok: false, error: "Ya hay un diagnostico en curso: espera unos segundos." });
    if (!r.ok) return res.status(500).json({ ok: false, error: mensajeError(r.motivo) });
    res.json({ ok: true, diagnosticados: r.diagnosticados, diagnosticos: r.diagnosticos, ...(await leerConstancia({ limite: 100 })) });
  })
);

router.post(
  "/api/programador/mongo/reconectar",
  ah(async (req, res) => {
    try {
      const r = await programador.reconectarMongo();
      res.json({ ok: true, ...r, mongo: programador.estado().mongo });
    } catch (e) {
      const status = e?.codigo === "MONGO_NO_CONFIGURADO" ? 400 : 502;
      res.status(status).json({ ok: false, error: mensajeError(e), mongo: programador.estado().mongo });
    }
  })
);

// Clips que el selector del publicador puede ofrecer: solo con archivo real en disco (>0 bytes) y no caducados.
router.get(
  "/api/clips/publicables",
  ah(async (req, res) => {
    const r = await listarPublicables({});
    res.set("Cache-Control", "no-store");
    res.status(200).json({ ok: true, ...r });
  })
);

router.get(
  "/api/programador/cola",
  ah(async (req, res) => {
    const [estado, cola, cookiesRedes, redis, mongo] = await Promise.all([leerEstado(), leerCola(), leerCookies(), leerRedis(), leerMongo()]);
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, ...estado, cookiesRedes, redis, mongo, cola, totalCola: cola.length, redesDisponibles: REDES_SOPORTADAS || REDES });
  })
);

router.post(
  "/api/programador/activar",
  ah(async (req, res) => {
    await programador.iniciar();
    await invalidarCache("");
    res.json({ ok: true, ...(await leerEstado()) });
  })
);

router.post(
  "/api/programador/pausar",
  ah(async (req, res) => {
    await programador.detener();
    await invalidarCache("");
    res.json({ ok: true, ...(await leerEstado()) });
  })
);

router.post(
  "/api/clips/:id/publicar-ahora",
  ah(async (req, res) => {
    const clipId = idDe(req.params.id, "id de clip");
    const redes = redesDeBody(req.body);
    const clip = clipDelStore(clipId, req.body);
    await exigirArchivo(clip);
    const resultados = [];

    for (const red of redes) {
      try {
        const copy = adaptarCopyPorRed({ clip, red });
        const r = await publicarClip(
          { clipId, rutaVideo: clip.rutaVideo, plataformas: [red], descripcion: copy.descripcion, etiquetas: copy.hashtags },
          { modo: req.body?.modo }
        );
        const { ok, resultado, error } = resultadoDeRed(red, r);
        resultados.push({ red, etiqueta: etiquetaRed(red), ok, copy, resultado, ...(ok ? {} : { error }) });
      } catch (e) {
        aviso(`publicar-ahora ${clipId}/${red}:`, e.message);
        resultados.push({ red, etiqueta: etiquetaRed(red), ok: false, error: mensajeError(e) });
      }
    }

    if (resultados.some((r) => r.ok)) {
      store.actualizar(clipId, { estado: "publicado", etapa: "Publicado", publicadoEn: new Date().toISOString() });
    }
    // Constancia: el envio directo tambien queda en la bitacora (hora exacta + codigo) y el codigo cuenta como publicado.
    let publication_code = clip.publication_code ?? null;
    try {
      const guia = resultados.find((r) => r.red === "instagram" && r.copy) || resultados.find((r) => r.copy);
      // Un ensayo (modo seco) no es una publicacion real: no deja constancia ni bloquea el codigo.
      const simulado = String(req.body?.modo || process.env.PUBLICADOR_MODO || "").toLowerCase() === "seco" || (resultados.length > 0 && resultados.every((r) => r.ok && r.resultado?.simulado));
      const job = simulado ? null : await programador.registrarEnvioDirecto({
        clipId,
        rutaVideo: clip.rutaVideo,
        descripcion: guia?.copy?.descripcion ?? "",
        etiquetas: guia?.copy?.hashtags ?? [],
        plataformas: resultados.map((r) => r.red),
        resultados: Object.fromEntries(resultados.map((r) => [r.red, r.resultado ? { ...r.resultado, ok: r.ok } : { ok: false, error: r.error || "Falló la publicación", transitorio: false }])),
      });
      if (job) { publication_code = job.publication_code; autodiagnostico.pronto(); }
    } catch (e) {
      aviso(`constancia ${clipId}:`, e.message);
    }
    await invalidarCache(clipId);
    res.status(codigoLote(resultados)).json({ ok: resultados.every((r) => r.ok), clipId, publication_code, resultados });
  })
);

router.post(
  "/api/clips/:id/programar",
  ah(async (req, res) => {
    const clipId = idDe(req.params.id, "id de clip");
    const redes = redesDeBody(req.body);
    const fecha = fechaDeBody(req.body);
    const clip = clipDelStore(clipId, req.body);
    await exigirArchivo(clip);
    await programador.cargar();   // sin esto, encolar corría sin almacén: "Cannot read properties of null (reading 'tipo')"

    const resultados = [];
    for (const red of redes) {
      try {
        const copy = adaptarCopyPorRed({ clip, red });
        const item = await programador.encolar({
          clipId,
          porRed: true,                       // un trabajo por red, cada uno con su propio copy
          platforms: [red],
          descripcion: copy.descripcion,      // el copy adaptado a ESTA red (antes se perdía y salía el copy genérico)
          etiquetas: copy.hashtags,
          ...(fecha ? { scheduledAt: fecha } : {}),
        });
        resultados.push({ red, etiqueta: etiquetaRed(red), ok: true, copy, item: item ?? null });
      } catch (e) {
        aviso(`programar ${clipId}/${red}:`, e.message);
        resultados.push({ red, etiqueta: etiquetaRed(red), ok: false, error: mensajeError(e) });
      }
    }

    await invalidarCache(clipId);
    res.status(codigoLote(resultados)).json({ ok: resultados.every((r) => r.ok), clipId, fecha, resultados });
  })
);

// Borrar un clip cancela sus turnos pendientes (sin dejar referencias rotas), recalcula la cola y retira archivo y registro.
router.delete(
  "/api/clips/:id",
  ah(async (req, res) => {
    const clipId = idDe(req.params.id, "id de clip");
    await programador.cargar();
    const clip = store.buscar(clipId);
    const cascada = await programador.cancelarDeClip(clipId, { motivo: "clip_eliminado", detalle: "Clip eliminado manualmente" });
    if (cascada.enCurso.length) {
      throw new ErrorServicio("El clip se está publicando ahora mismo; espera a que termine para borrarlo.", 409);
    }
    let archivoBorrado = false;
    if (clip?.url) {
      const { borrarSeguro } = await import("../utils/tmpCleaner.js");
      archivoBorrado = await borrarSeguro(path.join(config.clipsDir, path.basename(String(clip.url))), [config.clipsDir]);
    }
    const registrosEliminados = clip ? store.eliminarClips([clipId]) : 0;
    await invalidarCache(clipId);
    res.json({ ok: true, clipId, turnosCancelados: cascada.cancelados, archivoBorrado, registrosEliminados });
  })
);

// Purga manual: turnos cuyo clip/archivo ya no existe -> cancelled/purgado, y reajuste de los vencidos.
router.post(
  "/api/programador/purgar-invalidos",
  ah(async (req, res) => {
    await programador.cargar();
    const purga = await programador.purgarInvalidos();
    const reajuste = await programador.reajustarVencidos(undefined, { motivo: "manual" });
    await invalidarCache("");
    res.json({ ok: true, purga, reajuste, ...(await leerEstado()) });
  })
);

router.post(
  "/api/programador/reajustar",
  ah(async (req, res) => {
    await programador.cargar();
    const cola = await programador.recalcularCola(undefined, { motivo: "manual" });
    await invalidarCache("");
    res.json({ ok: true, cola, ...(await leerEstado()) });
  })
);

// Barrido manual: mete en la cola los clips listos que no tienen turno (lo mismo que hace solo cada 2 min).
router.post(
  "/api/programador/barrer",
  ah(async (req, res) => {
    const barrido = await barrerClipsListos({ programador, almacen: store });
    res.json({ ok: true, barrido, ...(await leerEstado()) });
  })
);

const STATUS_POR_CODIGO = { NO_ENCONTRADO: 404, EN_CURSO: 409, NO_CANCELABLE: 409, NO_REINTENTABLE: 409 };
async function accionSobreTrabajo(id, accion) {
  await programador.cargar();
  try {
    return await programador[accion](id);
  } catch (e) {
    throw new ErrorServicio(mensajeError(e), STATUS_POR_CODIGO[e?.codigo] ?? 500);
  }
}

router.post(
  "/api/programador/:id/cancelar",
  ah(async (req, res) => {
    const id = idDe(req.params.id, "id de la cola");
    const r = await accionSobreTrabajo(id, "cancelar");
    await invalidarCache(r?.clipId ?? id);
    res.json({ ok: true, id, resultado: r });
  })
);

router.post(
  "/api/programador/:id/reintentar",
  ah(async (req, res) => {
    const id = idDe(req.params.id, "id de la cola");
    const r = await accionSobreTrabajo(id, "reintentar");
    await invalidarCache(r?.clipId ?? id);
    res.json({ ok: true, id, resultado: r });
  })
);

export { ErrorRed };
router.post(
  "/api/programador/constancia-externa",
  ah(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const clipId = String(body.clipId || body.codigo || body.id || "").trim();
    if (!clipId) {
      return res.status(400).json({ ok: false, error: "clipId o codigo es requerido" });
    }

    const rawPlats = Array.isArray(body.plataformas)
      ? body.plataformas
      : [body.red || body.plataforma || "facebook"];
    const plataformas = rawPlats.map((p) => String(p || "").trim().toLowerCase()).filter(Boolean);
    const origen = String(body.origen || "local-desktop").trim();
    const descripcion = String(body.descripcion || body.titulo || body.texto || clipId).trim();
    const fin = body.publicadoEn || body.fin || new Date().toISOString();

    const resultados = {};
    for (const p of plataformas) {
      const prev = body.resultados && typeof body.resultados === "object" ? body.resultados[p] : null;
      resultados[p] = prev && typeof prev === "object"
        ? { ok: prev.ok !== false, ...prev }
        : { ok: true, origen, timestamp: fin };
    }

    if (typeof programador.registrarEnvioDirecto !== "function") {
      return res.status(501).json({ ok: false, error: "registrarEnvioDirecto no disponible" });
    }

    const job = await programador.registrarEnvioDirecto({
      clipId,
      publication_code: body.publication_code || clipId,
      plataformas,
      resultados,
      descripcion,
      etiquetas: Array.isArray(body.etiquetas) ? body.etiquetas : [origen],
      fin
    });

    if (!job) {
      return res.status(400).json({ ok: false, error: "Plataforma no valida o vacia para registrarEnvioDirecto" });
    }

    if (typeof invalidarCache === "function") {
      await Promise.resolve(invalidarCache(clipId)).catch(() => {});
    }

    res.status(200).json({ ok: true, clipId, plataformas, job });
  })
);

export default router;
