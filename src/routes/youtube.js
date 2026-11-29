import { Router } from 'express';
import { config } from '../config/index.js';
import { requireMasterKey } from '../middleware/auth.js';
import { store } from '../storage/store.js';
import { agregarTrabajo, cargaActual } from '../engine/cola.js';
import { buscarVideosRecientes, triangularTendencias } from '../engine/youtube-buscador.js';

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

function extraerVideoId(url = '') {
  const s = String(url || '');
  const m1 = s.match(/[?&]v=([A-Za-z0-9_-]{6,})/);
  if (m1) return m1[1];
  const m2 = s.match(/youtu\.be\/([A-Za-z0-9_-]{6,})/);
  return m2 ? m2[1] : null;
}

function normalizarTexto(s = '') {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function esDuplicadoEnStore(vid) {
  const trabajos = typeof store.listar === 'function' ? store.listar() : [];
  const vidId = vid?.id || extraerVideoId(vid?.url);
  const vidUrlNorm = normalizarTexto(vid?.url);
  const vidTitNorm = normalizarTexto(vid?.titulo);

  return trabajos.some((t) => {
    const tId = t?.videoId || extraerVideoId(t?.url);
    if (vidId && tId && vidId === tId) return true;
    if (vidUrlNorm && normalizarTexto(t?.url) === vidUrlNorm) return true;
    if (vidTitNorm && vidTitNorm.length >= 18 && normalizarTexto(t?.titulo) === vidTitNorm) return true;
    return false;
  });
}

function obtenerSenalesRecientes(extra = []) {
  const trabajos = typeof store.listar === 'function' ? store.listar() : [];
  const delStore = trabajos.slice(0, 15).map((t) => ({
    titulo: t?.titulo || '',
    texto: t?.instruccion || t?.descripcion || '',
  }));
  return [...delStore, ...extra];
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

router.get(
  '/api/youtube/triangular',
  ah(async (req, res) => {
    const temas = req.query.temas
      ? String(req.query.temas).split(',').map((t) => t.trim()).filter(Boolean)
      : ['noticias', 'politica', 'deportes'];

    const extra = req.query.senales
      ? String(req.query.senales).split(',').map((s) => ({ texto: s.trim() }))
      : [];

    const resultado = await triangularTendencias({
      temas,
      maxPorTema: req.query.max || 2,
      horasAtras: req.query.horas || 36,
      publicacionesRecientes: obtenerSenalesRecientes(extra),
    });

    res.json({
      ok: true,
      ...resultado,
    });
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

    const usarTriangulacion = req.body?.triangular !== false;
    const temas = req.body?.temas || ['noticias', 'politica', 'deportes'];
    const maxPorTema = req.body?.maxPorTema ?? 2;
    const horasAtras = req.body?.horasAtras ?? 36;
    const limiteGanadores = Math.max(1, Number(req.body?.limite ?? 2));

    let candidatos = [];
    let metaTriangulacion = null;

    if (usarTriangulacion) {
      const extra = Array.isArray(req.body?.senales)
        ? req.body.senales.map((s) => (typeof s === 'string' ? { texto: s } : s))
        : [];
      const tri = await triangularTendencias({
        temas,
        maxPorTema,
        horasAtras,
        publicacionesRecientes: obtenerSenalesRecientes(extra),
      });
      candidatos = tri.ranking.slice(0, limiteGanadores);
      metaTriangulacion = {
        palabrasCalientes: tri.palabrasCalientes,
        totalEvaluados: tri.totalCandidatos,
      };
    } else {
      candidatos = await buscarVideosRecientes({
        temas,
        consulta: req.body?.q,
        maxPorTema,
        horasAtras,
      });
    }

    const instruccionBase = req.body?.instruccion || null;
    const estilosSubtitulos = req.body?.estilosSubtitulos || 'auto';
    const encolados = [];
    const omitidos = [];

    for (const vid of candidatos) {
      if (!vid?.url) continue;
      if (esDuplicadoEnStore(vid)) {
        omitidos.push({ url: vid.url, titulo: vid.titulo, motivo: 'Duplicado: ya existe en cola o historial' });
        continue;
      }
      if (cargaActual() >= config.maxQueue) {
        omitidos.push({ url: vid.url, titulo: vid.titulo, motivo: 'La cola esta llena' });
        continue;
      }

      const tags = Array.isArray(vid.hashtagsSugeridos) && vid.hashtagsSugeridos.length
        ? `Hashtags sugeridos: ${vid.hashtagsSugeridos.join(' ')}`
        : '';
      const instruccion = [instruccionBase, tags].filter(Boolean).join(' | ') || null;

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
        score: vid.score ?? null,
        hashtagsSugeridos: vid.hashtagsSugeridos ?? [],
      });
    }

    res.status(encolados.length ? 201 : 200).json({
      ok: true,
      publicadorActivo: true,
      modoTriangulacion: usarTriangulacion,
      triangulacion: metaTriangulacion,
      encontrados: candidatos.length,
      encolados,
      omitidos,
    });
  })
);

export default router;
