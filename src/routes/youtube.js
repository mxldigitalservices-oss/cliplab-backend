import { Router } from 'express';
import { config } from '../config/index.js';
import { requireMasterKey } from '../middleware/auth.js';
import { store } from '../storage/store.js';
import { agregarTrabajo, cargaActual } from '../engine/cola.js';
import { buscarVideosRecientes } from '../engine/youtube-buscador.js';

const router = Router();
router.use('/api/youtube', requireMasterKey);

const ah = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

let estadoAlimentador = {
  habilitado: true,
  actualizadoEn: new Date().toISOString(),
};

function estaPublicadorActivo(req) {
  if (!estadoAlimentador.habilitado) return false;
  const body = req.body || {};
  if (body.publicadorActivo === false || body.pausarPublicador === true) return false;
  if (String(process.env.PUBLICADOR_PAUSADO || '').toLowerCase() === 'true') return false;
  return true;
}

router.get(
  '/api/youtube/estado',
  ah(async (_req, res) => {
    res.json({
      ok: true,
      alimentador: estadoAlimentador,
      tieneApiKey: Boolean(process.env.YOUTUBE_API_KEY),
      colaActual: cargaActual(),
      maxQueue: config.maxQueue,
    });
  })
);

router.post(
  '/api/youtube/freno',
  ah(async (req, res) => {
    const activo = Boolean(req.body?.activo);
    estadoAlimentador = {
      habilitado: activo,
      actualizadoEn: new Date().toISOString(),
    };
    res.json({ ok: true, alimentador: estadoAlimentador });
  })
);

router.get(
  '/api/youtube/buscar',
  ah(async (req, res) => {
    const videos = await buscarVideosRecientes({
      temas: req.query.temas,
      consulta: req.query.q,
      maxPorTema: req.query.max,
      horasAtras: req.query.horas,
    });
    res.json({ ok: true, total: videos.length, videos });
  })
);

router.post(
  '/api/youtube/alimentar',
  ah(async (req, res) => {
    if (!estaPublicadorActivo(req)) {
      return res.status(200).json({
        ok: false,
        detenidoPorPublicador: true,
        mensaje: 'Publicador o alimentador detenido: no se buscaron ni encolaron videos.',
        encolados: [],
        omitidos: [],
      });
    }

    const videos = await buscarVideosRecientes({
      temas: req.body?.temas,
      consulta: req.body?.q,
      maxPorTema: req.body?.maxPorTema ?? 2,
      horasAtras: req.body?.horasAtras ?? 36,
    });

    const instruccion = req.body?.instruccion || null;
    const estilosSubtitulos = req.body?.estilosSubtitulos || 'auto';
    const encolados = [];
    const omitidos = [];

    for (const vid of videos) {
      if (!vid?.url) continue;
      if (cargaActual() >= config.maxQueue) {
        omitidos.push({ url: vid.url, titulo: vid.titulo, motivo: 'La cola esta llena' });
        continue;
      }

      const nuevo = store.encolar(vid.url, {
        origen: 'url',
        instruccion,
        estilosSubtitulos,
      });

      agregarTrabajo({
        id: nuevo.id,
        url: vid.url,
        archivo: null,
        auto: true,
        inicio: null,
        duracion: null,
        modo: 'recorte',
        instruccion,
        estilosSubtitulos,
      });

      encolados.push({
        id: nuevo.id,
        url: vid.url,
        titulo: vid.titulo,
        tema: vid.tema,
      });
    }

    res.status(encolados.length ? 201 : 200).json({
      ok: true,
      publicadorActivo: true,
      encontrados: videos.length,
      encolados,
      omitidos,
    });
  })
);

export default router;
