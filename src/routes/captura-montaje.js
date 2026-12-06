import { Router } from 'express';
import { store } from '../storage/store.js';
import * as youtube from '../engine/youtube-buscador.js';
import * as cfgModulo from '../config/index.js';
import { requireMasterKey } from '../middleware/auth.js';
import { montarCaptura } from '../engine/captura-arranque.js';
import { agregarTrabajo } from '../engine/cola.js';

const config = cfgModulo.config ?? cfgModulo.default ?? cfgModulo;
const clipsCapturados = new Map();

const almacenConCaptura = {
  ...store,
  clipsDonde(pred) {
    const base = store.clipsDonde(pred);
    const idsBase = new Set(base.map((c) => c && c.id));
    const extras = Array.from(clipsCapturados.values()).filter((c) => !idsBase.has(c.id) && pred(c));
    return [...extras, ...base];
  },
};

let captura = null;
let errorMontaje = null;
try {
  captura = montarCaptura({
    almacen: almacenConCaptura,
    youtube,
    config,
      alCapturar: async (r) => {
        const { default: fsMod } = await import('node:fs');
        const { default: pathMod } = await import('node:path');
        const clipsDir = config.clipsDir || pathMod.join(process.env.DATA_DIR || '/home/mxl/cliplab-data', 'clips');
        if (!fsMod.existsSync(clipsDir)) return;
        const cantidad = Math.max(1, Number(r?.creados) || 1);
        const recientes = fsMod.readdirSync(clipsDir)
          .filter((f) => f.endsWith('.mp4'))
          .map((f) => {
            const full = pathMod.join(clipsDir, f);
            return { full, mtimeMs: fsMod.statSync(full).mtimeMs };
          })
          .sort((a, b) => b.mtimeMs - a.mtimeMs)
          .slice(0, cantidad)
          .reverse();
        for (const item of recientes) {
          const clip = almacenConCaptura.encolar(item.full, {
            origen: 'archivo',
            instruccion: r?.tema ? `Tema: ${r.tema}` : null,
            estiloSubtitulos: 'auto',
          });
          agregarTrabajo({
            id: clip.id,
            url: null,
            archivo: item.full,
            auto: true,
            inicio: 0,
            duracion: 30,
            modo: 'recorte',
            instruccion: r?.tema ? `Tema: ${r.tema}` : null,
            estiloSubtitulos: 'auto',
            ajustes: null,
          });
        }
      },
    requireMasterKey,
    opsAlmacen: {
      agregar: (clip) => {
        const normalizado = {
          plataformas: [],
          publicadoEn: null,
          archivadoEn: null,
          ...clip,
          jobId: clip.jobId || clip.id,
          creadoEn: clip.creadoEn || new Date().toISOString(),
          actualizadoEn: new Date().toISOString(),
        };
        clipsCapturados.set(normalizado.id, normalizado);
        store.guardarYa();
        return normalizado;
      },
      eliminar: (id) => {
        clipsCapturados.delete(id);
        return store.eliminarClips([id]);
      },
    },
  });
} catch (e) {
  errorMontaje = e.message;
  console.error(`[captura] desactivada: ${errorMontaje}`);
}

const router = Router();
if (captura) {
  router.use(captura.router);
} else {
  router.use(requireMasterKey);
  router.use((req, res) => res.status(503).json({ ok: false, error: `captura desactivada: ${errorMontaje}` }));
}

export { captura };
export default router;
