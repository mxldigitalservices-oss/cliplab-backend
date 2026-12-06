
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { planCortes } from './captura-cortes.js';
import { borrarArchivo } from './captura-limpieza.js';

export const TEMATICAS_DEF = {
  deportes: ['resumen goles highlights', 'mejores jugadas deportes'],
  noticias: ['noticias de ultima hora', 'noticiero resumen del dia'],
  espectaculos: ['espectaculos farandula noticias', 'entrevista artista'],
};

export function leerTematicas(env = process.env) {
  try {
    if (env.CAPTURA_TEMATICAS) return JSON.parse(env.CAPTURA_TEMATICAS);
  } catch (_) { /* usa defecto */ }
  return TEMATICAS_DEF;
}

// deps: { buscador, descargador, cortador, evaluador, repo, raices, rm, log, config }
// buscador.buscar({ q, vivo, max }) -> [{ id, url, titulo, vivo }]
// buscador.estado?() -> { frenado: bool }
// buscador.tendencias?(tema) -> [consulta, ...] (dinamicas; opcional, se anteponen a las fijas)
// descargador.descargar({ url, vivo }) -> { archivo, duracion }
// cortador.cortar(archivoFuente, { inicio, duracion, indice, fuenteId }) -> rutaClip
// evaluador.evaluar(rutaClip, corte) -> { ok, puntaje }
export function crearCaptura(deps) {
  const {
    buscador, descargador, cortador, evaluador, repo, raices,
    rm, log = () => {},
  } = deps;
  const cfg = {
    maxListos: 12,        // contrapresion: no captura si ya hay muchos 'listo'
    fuentesPorCiclo: 2,
    durMin: 20,
    durMax: 45,
    ...(deps.config || {}),
  };
  let ocupado = false;
  const estado = { ultimo: null, ciclos: 0, clipsCreados: 0, cortesDescartados: 0 };

  async function borrar(ruta) {
    try { await borrarArchivo(ruta, raices, rm); } catch (e) {
      log('captura.borrar.error', { ruta, error: e.message });
    }
  }

  function resolverDestinosPorTema(tema = "", titulo = "") {
  const txt = `${tema} ${titulo}`.toLowerCase();
  const esFb = /(noticia|politica|política|gobierno|debate|economia|economía|congreso|presidente|opinion|opinión|actualidad)/.test(txt);
  const esIg = /(fitness|gym|cuerpo|ejercicio|rutina|chisme|farandula|farándula|viral|disparate|humor|entretenimiento)/.test(txt);
  if (esFb && !esIg) return ["facebook"];
  if (esIg && !esFb) return ["instagram"];
  if (esFb && esIg) return ["facebook", "instagram"];
  return ["facebook", "instagram"];
}

async function procesarFuente(fuente, tema, origen) {
    const id = String(fuente.id);
    const r = { fuenteId: id, creados: 0, descartados: 0, motivo: null };
    let dl = null;
    try {
      dl = await descargador.descargar({ url: fuente.url, vivo: !!fuente.vivo });
      const plan = planCortes(dl.duracion, cfg);
      if (!plan.length) { r.motivo = 'fuente_corta'; return r; }
      for (const corte of plan) {
        let ruta = null;
        try {
          ruta = await cortador.cortar(dl.archivo, { ...corte, fuenteId: id });
          const ev = await evaluador.evaluar(ruta, corte);
          if (!ev || !ev.ok) {
            await borrar(ruta);
            r.descartados++;
            continue;
          }
          const destinos = resolverDestinosPorTema(tema, fuente.titulo);
      await repo.insertarClip({
        destinos,
        destinoSugerido: destinos[0],
            id: randomUUID(),
            estado: 'listo',
            url: `/clips/${path.basename(ruta)}`,
            creadoEn: new Date().toISOString(),
            origen: origen === 'enlace' ? 'enlace' : 'captura',
            tema,
            fuenteId: id,
            titulo: fuente.titulo || '',
            corte: corte.indice,
            puntaje: ev.puntaje ?? null,
          });
          r.creados++;
        } catch (e) {
          if (ruta) await borrar(ruta);
          r.descartados++;
          log('captura.corte.error', { fuente: id, corte: corte.indice, error: e.message });
        }
      }
      if (!r.creados) r.motivo = 'sin_cortes_buenos';
      return r;
    } catch (e) {
      r.motivo = 'error';
      log('captura.fuente.error', { fuente: id, error: e.message });
      return r;
    } finally {
      if (dl && dl.archivo) await borrar(dl.archivo); // la fuente completa nunca se conserva
      await repo.marcarFuente(id, { tema, origen, creados: r.creados, motivo: r.motivo });
      estado.clipsCreados += r.creados;
      if (r.creados && deps.alCapturar) {
        try { await deps.alCapturar(r); } catch (e) { log('captura.alCapturar.error', { error: e.message }); }
      }
      estado.cortesDescartados += r.descartados;
    }
  }

  async function exclusivo(fn) {
    if (ocupado) return { omitido: 'ocupado' };
    ocupado = true;
    try { return await fn(); } finally { ocupado = false; }
  }

  // Busqueda automatica por tematica (vivo + grabado).
  async function capturarTematica(tema, { max = cfg.fuentesPorCiclo } = {}) {
    return exclusivo(async () => {
      const fijas = leerTematicas()[tema];
      if (!fijas) return { omitido: 'tematica_desconocida', tema };
      if (buscador.estado && (buscador.estado() || {}).frenado) return { omitido: 'youtube_frenado' };
      const marcarActividad = (fase, mensaje, extra = {}) => {
      estado.actividad = {
        fase,
        mensaje,
        actualizadoEn: new Date().toISOString(),
        ...extra,
      };
      if (extra.error) estado.ultimoError = extra.error;
    };

    if ((await repo.contarListos()) >= cfg.maxListos) {
      marcarActividad('cola_llena', 'Cola llena: ya alcanzó el máximo de clips listos', { tema });
      return { omitido: 'cola_llena' };
    }

    marcarActividad('buscando', 'Buscando señales y tendencias...', { tema });
    let dinamicas = [];
    if (buscador.tendencias) {
      try {
        dinamicas = (await buscador.tendencias(tema)) || [];
      } catch (e) {
        log('captura.tendencias.error', { tema, error: e.message });
        marcarActividad('sin_senal', 'Sin señal al consultar tendencias', { tema, error: e.message });
      }
    }

    const consultas = [...dinamicas.slice(0, 3), ...fijas];
    const q = consultas[estado.ciclos % consultas.length];
    estado.ciclos++;
    marcarActividad('buscando', `Buscando señal: "${q}"`, { tema, consulta: q });

    const salida = [];
    let huboErrorSenal = false;
    let ultimoMotivoError = null;
    let totalCandidatos = 0;

    for (const vivo of [true, false]) {
      if (salida.length >= max) break;
      const etiquetaCanal = vivo ? 'En vivo' : 'Video';
      marcarActividad('buscando', `Rastreando ${etiquetaCanal}: "${q}"`, { tema, consulta: q, vivo });

      let items = [];
      try {
        items = (await buscador.buscar({ q, vivo, max: max * 3 })) || [];
        totalCandidatos += items.length;
        if (items.length > 0) {
          marcarActividad('senal_ok', `Señal activa (${etiquetaCanal}): ${items.length} encontrados`, {
            tema,
            consulta: q,
            vivo,
            encontrados: items.length,
          });
        }
      } catch (e) {
        huboErrorSenal = true;
        ultimoMotivoError = e.message;
        log('captura.buscar.error', { tema, vivo, error: e.message });
        marcarActividad('sin_senal', `Señal caída en ${etiquetaCanal}: ${e.message}`, {
          tema,
          consulta: q,
          vivo,
          error: e.message,
        });
      }

      for (const it of items) {
        if (salida.length >= max) break;
        if (!it || !it.id || (await repo.fuenteVista(String(it.id)))) continue;
        const tituloRaw = String(it.titulo || "");
    if (tema === "noticias") {
      const esRuido = /(alofoke|farandula|farándula|chisme|entretenimiento|reality|season|episode|chapter|capitulo|capítulo|comedia|humor|béisbol|beisbol|espn|concierto|música|musica)/i.test(tituloRaw);
      const esNoticia = /(noticia|noticias|prensa|diario|informe|reporte|denuncia|denuncias|corrupción|corrupcion|justicia|tribunal|fiscalía|fiscalia|gobierno|presidente|congreso|senado|política|politica|economía|economia|salud|seguridad|apagones|apagón|apagon|luz|electricidad|transporte|tránsito|transito|rd|república dominicana|republica dominicana|santo domingo|última hora|ultima hora|participación ciudadana|participacion ciudadana)/i.test(tituloRaw);
      if (esRuido || !esNoticia) {
        log("captura.filtrar.omitido", { tema, fuenteId: it.id, titulo: tituloRaw.slice(0, 80) });
        continue;
      }
    }
    const tituloCorto = String(it.titulo || it.id).slice(0, 70);
        marcarActividad('recortando', `Tomando y recortando (${etiquetaCanal}): ${tituloCorto}`, {
          tema,
          consulta: q,
          vivo,
          fuenteId: it.id,
          titulo: tituloCorto,
        });
        try {
          const procesada = await procesarFuente({ ...it, vivo }, tema, 'busqueda');
          salida.push(procesada);
          marcarActividad('senal_ok', `Clip procesado (${etiquetaCanal}): ${tituloCorto}`, {
            tema,
            consulta: q,
            vivo,
            fuentes: salida.length,
          });
        } catch (e) {
          huboErrorSenal = true;
          ultimoMotivoError = e.message;
          log('captura.procesar.error', { tema, vivo, fuenteId: it.id, error: e.message });
          marcarActividad('sin_senal', `Falló descarga/recorte: ${e.message}`, {
            tema,
            consulta: q,
            vivo,
            fuenteId: it.id,
            error: e.message,
          });
        }
      }
    }

    estado.ultimo = {
      tema,
      q,
      ts: new Date().toISOString(),
      fuentes: salida.length,
      candidatos: totalCandidatos,
      error: huboErrorSenal ? ultimoMotivoError : null,
    };

    if (salida.length > 0) {
      marcarActividad('senal_ok', `Listo: ${salida.length} clip(s) generados en "${q}"`, {
        tema,
        consulta: q,
        fuentes: salida.length,
      });
    } else if (huboErrorSenal) {
      marcarActividad('sin_senal', `Sin señal o error: ${ultimoMotivoError || 'sin respuesta'}`, {
        tema,
        consulta: q,
        error: ultimoMotivoError,
      });
    } else {
      marcarActividad(
        'sin_novedad',
        totalCandidatos > 0
          ? 'Sin videos nuevos (ya vistos o filtrados)'
          : `Sin videos encontrados para "${q}"`,
        { tema, consulta: q, candidatos: totalCandidatos }
      );
    }

    log('captura.tematica', { tema, q, fuentes: salida.length, candidatos: totalCandidatos });
    return { tema, q, fuentes: salida };
  });
}

  // Enlace directo opcional. force=true permite reprocesar una fuente ya vista.
  async function capturarEnlace({ url, id, titulo, vivo = false, tema = 'manual', force = false }) {
    if (!url) throw new Error('url requerida');
    return exclusivo(async () => {
      const fid = String(id || url);
      if (!force && (await repo.fuenteVista(fid))) return { omitido: 'ya_vista', fuenteId: fid };
      const r = await procesarFuente({ id: fid, url, titulo, vivo }, tema, 'enlace');
      log('captura.enlace', r);
      return r;
    });
  }

  async function capturarTodas() {
    const out = [];
    for (const tema of Object.keys(leerTematicas())) out.push(await capturarTematica(tema));
    return out;
  }

  return { capturarTematica, capturarEnlace, capturarTodas, estado: () => ({ ...estado, ocupado }), procesarFuente };
}
