import marketing20Router from './routes/marketing20.js';
import { iniciarDisparadorMedianoche } from "./engine/lote-nocturno.js";
import fs from 'node:fs/promises';
import path from 'node:path';
import { createApp } from './app.js';
import { config } from './config/index.js';
import { logger } from './utils/logger.js';
import { verificarHerramientas } from './engine/herramientas.js';
import { detenerCola } from './engine/cola.js';
import { iniciarVigilancia, detenerVigilancia } from './sesion/gestor.js';
import { sincronizarCookiesRedes } from './sesion/cookiesRedes.js';
import { store } from './storage/store.js';
import { detalleDeError } from './utils/run.js';
import { iniciarPurgaUploads } from './upload.js';
import { iniciarBarridoTmp } from './utils/tmpCleaner.js';
import { sincronizadorMeta } from './services/conexionesMeta.js';
import colaSeries from './services/seriesQueue.js';
import { programador } from './engine/programador.js';
import { iniciarPurgaClips } from './limpieza-clips.js';
import { autodiagnostico } from './engine/autodiagnostico.js';
import { cerrarClipPublicado } from './engine/cierre-publicacion.js';
import { aplicarDefectosAutomaticos, iniciarBarridoCola } from './engine/barrido-cola.js';
import { instagramConfigurado, crosspostFacebookActivo } from './services/instagramPublisher.js';
import { facebookConfigurado } from './services/facebookPublisher.js';

async function main() {
  await fs.mkdir(config.tmpDir, { recursive: true });
  await fs.mkdir(config.clipsDir, { recursive: true });
  await fs.rm(path.join(config.tmpDir, 'jobs'), { recursive: true, force: true });
  await fs.rm(path.join(config.tmpDir, 'envivo'), { recursive: true, force: true });   // las sesiones en vivo no sobreviven a un reinicio
  // Cookies descifradas que pudieron quedar de una ejecucion anterior interrumpida.
  await fs.rm(path.join(config.tmpDir, 'sesion'), { recursive: true, force: true });

  if (!config.sessionKey) {
    logger.warn('Sin SESSION_KEY ni MASTER_KEY: no se podra guardar la sesion de YouTube');
  }

  const herramientas = await verificarHerramientas();
  for (const [nombre, estado] of Object.entries(herramientas)) {
    if (estado.available) {
      logger.info('Herramienta disponible', { nombre, ...estado });
    } else {
      logger.warn('Herramienta no disponible', { nombre, error: estado.error });
    }
  }

  let detenerPurga = () => {};
  let detenerBarrido = () => {};
  let detenerPurgaClips = () => {};
  let detenerBarridoCola = () => {};
  const app = createApp();
  app.use('/api/marketing20', marketing20Router);

  const server = app.listen(config.port, config.host, () => {
    logger.info('ClipLab Pro escuchando', {
      host: config.host,
      port: config.port,
      env: config.env,
    });
    iniciarVigilancia();
    // Temporales: subidas viejas, carpetas de trabajo huerfanas y clips antiguos (nunca los que aun esperan publicarse).
    detenerPurga = iniciarPurgaUploads();
    detenerBarrido = iniciarBarridoTmp({ protegidas: () => colaSeries.rutasPendientes() });
    // Clips rotos (sin mp4 / 0 bytes), caducados y archivos huerfanos: purga a los 15 s de arrancar y cada hora (PURGA_CLIPS_AUTO=off la apaga).
    detenerPurgaClips = iniciarPurgaClips({ programador, colaSeries });
    // Meta: verifica el token de Instagram al arrancar y cada META_VERIFICAR_MIN (30) min; cola ordenada de series.
    sincronizadorMeta.iniciar();
    colaSeries.iniciar();
    // PROG_AUTOARRANQUE=on: el programador de publicaciones queda encendido solo tras cada deploy/reinicio (sin pulsar el boton).
    // Autodiagnostico: verifica en Instagram/Facebook (API oficial, solo lectura) que cada envio quedo publicado (DIAG_AUTO=off lo apaga).
    programador.alTerminar((evento) => {
      // Publicado por la cola: el clip se marca 'publicado' y sale de la bandeja activa (Lista, Resumen, Marketing).
      if (evento && evento.jobId) cerrarClipPublicado({ programador, almacen: store, jobId: evento.jobId });
      autodiagnostico.pronto();
    });
    autodiagnostico.iniciar();
    // Automatico de verdad: con credenciales de Meta y sin valores explicitos, AUTO_PUBLICAR y PROG_AUTOARRANQUE se encienden solos,
    // y un barrido revisa cada 2 min los clips listos sin turno (En Vivo, enlace, cola) para meterlos a publicar.
    const defectos = aplicarDefectosAutomaticos(process.env, { instagram: instagramConfigurado(), facebook: facebookConfigurado(), crosspost: crosspostFacebookActivo() });
    if (Object.keys(defectos).length) logger.info('Publicacion automatica activada por defecto (hay credenciales y no se habia definido)', defectos);
    detenerBarridoCola = iniciarBarridoCola({ programador, almacen: store });
  detenerMedianoche = iniciarDisparadorMedianoche({
    obtenerPendientes: async () => {
      if (typeof programador.cargar === "function") await programador.cargar();
      const lista = typeof programador.listar === "function" ? await programador.listar() : [];
      const arr = Array.isArray(lista) ? lista : (lista?.jobs || []);
      return arr.filter((j) => j.status === "queued");
    },
    programarItem: async (job, scheduledAt) => {
      return programador.encolar({
        clipId: job.clipId,
        rutaVideo: job.rutaVideo,
        platforms: job.platforms,
        descripcion: job.descripcion,
        etiquetas: job.etiquetas,
        scheduledAt,
      });
    },
  });
    programador.autoarrancar().catch((error) => logger.warn('Autoarranque del programador fallido', { mensaje: error.message }));
    sincronizarCookiesRedes().catch((error) => logger.warn('No se restauraron las sesiones de redes', { mensaje: error.message }));
  });

  let detenerMedianoche = null;
let shuttingDown = false;

  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Senal recibida, cerrando servidor', { signal });
    detenerVigilancia();
    detenerCola();
    sincronizadorMeta.detener();
    colaSeries.detener();
    autodiagnostico.detener();
    programador.detener().catch(() => {});
    detenerPurga();
    detenerBarrido();
    detenerPurgaClips();
    detenerBarridoCola();
  if (typeof detenerMedianoche === "function") detenerMedianoche();

    server.close((error) => {
      if (error) {
        logger.error('Error cerrando servidor', error);
        process.exit(1);
      }
      logger.info('Servidor cerrado correctamente');
      process.exit(0);
    });

    setTimeout(() => {
      logger.error('Cierre forzado por timeout');
      process.exit(1);
    }, 10000).unref();
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    const error = reason instanceof Error ? reason : new Error(String(reason));
    logger.error('unhandledRejection', error);
    store.registrarIncidencia('error', 'Promesa rechazada sin controlar: ' + error.message, 'proceso', detalleDeError(error));
  });

  process.on('uncaughtException', (error) => {
    logger.error('uncaughtException', error);
    store.registrarIncidencia('error', 'Excepcion no controlada: ' + error.message, 'proceso', detalleDeError(error));
    shutdown('uncaughtException');
  });
}

main().catch((error) => {
  logger.error('Fallo fatal al iniciar', error);
  process.exit(1);
});
