import fs from 'node:fs';
import path from 'node:path';

export function dentroDe(ruta, raices) {
  const r = path.resolve(ruta);
  return raices.some((raiz) => {
    const b = path.resolve(raiz);
    return r === b || r.startsWith(b + path.sep);
  });
}

// Borra un archivo solo si esta dentro de las raices permitidas.
export async function borrarArchivo(ruta, raices, rm = fs.promises.rm) {
  if (!ruta) return false;
  if (!dentroDe(ruta, raices)) return false;
  await rm(ruta, { force: true });
  return true;
}

function msDe(f) {
  if (!f) return 0; // sin fecha: elegible
  const n = f instanceof Date ? f.getTime() : typeof f === 'number' ? f : Date.parse(f);
  return Number.isFinite(n) ? n : 0;
}

// Elimina clips ya usados (publicados/archivados): .mp4 de clipsDir, registro en almacen y jobs
// terminados en cliplab_cola. Nunca toca clips con trabajo queued/running ni dentro de la gracia.
export async function limpiarUsados({
  repo, rm, log = () => {}, graciaMs = 10 * 60 * 1000, ahora = Date.now(),
}) {
  const res = { borrados: 0, saltados: 0, errores: 0 };
  for (const clip of await repo.clipsUsados()) {
    try {
      const fecha = msDe(clip.publicadoEn) || msDe(clip.archivadoEn);
      if (fecha && ahora - fecha < graciaMs) { res.saltados++; continue; }
      if (await repo.tieneTrabajoActivo(clip.id)) { res.saltados++; continue; }
      await borrarArchivo(repo.archivoDe(clip), [repo.clipsDir], rm);
      await repo.borrarClip(clip.id);
      res.borrados++;
    } catch (e) {
      res.errores++;
      log('captura.limpieza.error', { clip: String(clip.id), error: e.message });
    }
  }
  if (res.borrados || res.errores) log('captura.limpieza', res);
  return res;
}
