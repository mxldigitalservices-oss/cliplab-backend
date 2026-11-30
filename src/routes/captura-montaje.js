import { Router } from 'express';
import { store } from '../storage/store.js';
import * as youtube from '../engine/youtube-buscador.js';
import * as cfgModulo from '../config/index.js';
import { requireMasterKey } from '../middleware/auth.js';
import { montarCaptura } from '../engine/captura-arranque.js';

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
