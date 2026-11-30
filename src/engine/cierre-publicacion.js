// ---------------------------------------------------------------------------
// Cierre de un clip publicado por la COLA del programador.
// Hasta ahora solo las rutas directas de Instagram y la cola de series marcaban el clip como 'publicado' y lo archivaban; el camino
// principal (programador -> publicador) dejaba el clip en estado 'listo' y a la vista en la Lista de publicacion, el Resumen y
// Marketing, dando la impresion de que nada salia. Este gancho corre tras cada envio del programador.
// ---------------------------------------------------------------------------
import { logger } from '../utils/logger.js';

/**
 * @returns {{ cerrado:boolean, motivo?:string }}
 * Cierra el clip solo cuando el trabajo termino en 'published' y NO queda otro turno pendiente del mismo clip
 * (autopublicar crea un trabajo por red: el clip no se archiva mientras falte una red por salir).
 */
export function cerrarClipPublicado({ programador, almacen, jobId, ahora = () => new Date().toISOString() }) {
  const job = typeof programador.obtener === 'function' ? programador.obtener(jobId) : null;
  if (!job || job.status !== 'published' || !job.clipId) return { cerrado: false, motivo: 'no-publicado' };
  const pendiente = programador.listar().some((j) => j.clipId === job.clipId && (j.status === 'queued' || j.status === 'running'));
  if (pendiente) return { cerrado: false, motivo: 'quedan-turnos' };
  try {
    const clip = almacen.buscar(job.clipId);
    if (!clip) return { cerrado: false, motivo: 'clip-inexistente' };
    almacen.actualizar(job.clipId, { estado: 'publicado', etapa: 'Publicado', publicadoEn: clip.publicadoEn || ahora() });
    if (typeof almacen.archivar === 'function') almacen.archivar([job.clipId]);
    return { cerrado: true };
  } catch (error) {
    logger.warn('No se pudo cerrar el clip publicado', { clipId: job.clipId, mensaje: error.message });
    return { cerrado: false, motivo: 'error' };
  }
}
