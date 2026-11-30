// Puente con el almacen real: clips en `almacen` (+ .mp4 en clipsDir) y trabajos en `cliplab_cola` (via bd).
import path from 'node:path';
import { crearFuentes } from './captura-fuentes.js';

export const ESTADOS_ACTIVOS_COLA = ['queued', 'running'];

// Escritura en el almacen (store.js). clipsDonde ya es conocido. `lote: true` = la funcion recibe un ARREGLO.
// Si tu store usa otro nombre, pasa opsAlmacen: { agregar(clip), eliminar(id) } a crearRepo.
export const CANDIDATOS_ALMACEN = {
  agregar: [
    { n: 'agregarClip' }, { n: 'guardarClip' }, { n: 'crearClip' }, { n: 'registrarClip' }, { n: 'addClip' },
    { n: 'upsertClip' }, { n: 'agregarClips', lote: true }, { n: 'guardarClips', lote: true },
    { n: 'registrarClips', lote: true }, { n: 'addClips', lote: true },
  ],
  eliminar: [
    { n: 'eliminarClips', lote: true }, { n: 'eliminarClip' }, { n: 'borrarClip' }, { n: 'removerClip' },
    { n: 'quitarClip' }, { n: 'deleteClip' },
  ],
};

function resolverOp(almacen, clave, opsAlmacen) {
  if (opsAlmacen && typeof opsAlmacen[clave] === 'function') return opsAlmacen[clave];
  for (const { n, lote } of CANDIDATOS_ALMACEN[clave]) {
    if (typeof almacen[n] === 'function') {
      const fn = almacen[n].bind(almacen);
      return lote ? (x) => fn([x]) : fn;
    }
  }
  const disponibles = Object.keys(almacen).filter((k) => typeof almacen[k] === 'function').join(', ');
  throw new Error(
    `almacen no expone ninguno de [${CANDIDATOS_ALMACEN[clave].map((c) => c.n).join(', ')}] ` +
    `(pasa opsAlmacen.${clave}). Funciones disponibles: ${disponibles}`,
  );
}

export const esUsado = (c) =>
  c.estado === 'publicado' || c.estado === 'archivado' || !!c.publicadoEn || !!c.archivadoEn;

export function crearRepo({ almacen, bd, clipsDir, fuentes, opsAlmacen, colaNombre = 'cliplab_cola' }) {
  if (!almacen || typeof almacen.clipsDonde !== 'function') throw new Error('almacen.clipsDonde requerido');
  if (!clipsDir) throw new Error('clipsDir requerido');
  const agregar = resolverOp(almacen, 'agregar', opsAlmacen);
  const eliminar = resolverOp(almacen, 'eliminar', opsAlmacen);
  const cola = () => (bd && typeof bd.collection === 'function' ? bd.collection(colaNombre) : null);
  const reg = fuentes || crearFuentes({ bd });

  return {
    clipsDir,
    fuentes: reg,
    fuenteVista: (id) => reg.vista(id),
    marcarFuente: (id, datos) => reg.marcar(id, datos),
    podarFuentes: (antesDe) => reg.podar(antesDe),

    // mismo criterio base que barrido-cola.js para clips candidatos
    async contarListos() {
      const l = await almacen.clipsDonde((c) => c.estado === 'listo' && c.url && !c.archivadoEn && !c.publicadoEn);
      return l.length;
    },
    async insertarClip(clip) {
      const r = await agregar(clip);
      return (r && r.id) || clip.id;
    },
    async clipsUsados() {
      return almacen.clipsDonde(esUsado);
    },
    archivoDe(clip) {
      return clip && clip.url ? path.join(clipsDir, path.basename(String(clip.url))) : null;
    },
    async tieneTrabajoActivo(clipId) {
      const c = cola();
      if (!c) return false; // sin bd solo rige el periodo de gracia
      return !!(await c.findOne({ clipId, estado: { $in: ESTADOS_ACTIVOS_COLA } }));
    },
    async borrarClip(clipId) {
      const c = cola();
      if (c) await c.deleteMany({ clipId, estado: { $nin: ESTADOS_ACTIVOS_COLA } });
      await eliminar(clipId);
    },
  };
}
