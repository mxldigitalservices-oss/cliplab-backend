
// Control real de apagado/encendido del autorradar y captura
const radarDesactivado = () => /^(0|off|false|no)$/i.test(String(process.env.CAPTURA_AUTO ?? '0').trim()) || Boolean(globalThis.__cliplabRadarApagado);
globalThis.__cliplabSetRadar = (activo) => {
  globalThis.__cliplabRadarApagado = !activo;
  return { activo: Boolean(activo), desactivado: Boolean(!activo) };
};

// Cableado unico del modulo de captura. Ver INTEGRACION-CAPTURA.md.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crearCaptura } from './captura.js';
import { crearRepo } from './captura-repo.js';
import { crearFuentes } from './captura-fuentes.js';
import { crearMedios } from './captura-medios.js';
import { iniciarAuto } from './captura-auto.js';
import { crearBuscadorYoutube } from './captura-buscador.js';
import { crearRutaCaptura } from '../routes/captura.js';

// almacen: el almacen real (clipsDonde + escritura). bd: Mongo (opcional; habilita cliplab_cola y fuentes_vistas).
// youtube: import * as youtube from './youtube-buscador.js'. requireMasterKey: middleware existente.
// alCapturar: opcional, se llama tras crear clips (p. ej. para pedir un barrido); no cambia la cadencia.
export function montarCaptura({
  almacen, bd, config, youtube, estadoFn, requireMasterKey, bitacora, alCapturar, opsAlmacen, env = process.env,
}) {
  if (radarDesactivado()) {
    console.log("[captura] Autorradar apagado (CAPTURA_AUTO=0 / desactivado)");
  }
  if (!config || !config.clipsDir) throw new Error('config.clipsDir requerido');
  const medios = crearMedios({ clipsDir: config.clipsDir, env });
  const log = (evento, datos) => {
    try { if (bitacora) bitacora(evento, datos); else console.log(`[captura] ${evento}`, datos || ''); } catch { /* no rompe */ }
  };
  const rm = fs.promises.rm;
  const fuentes = crearFuentes({ bd, archivo: path.join(env.DATA_DIR || os.tmpdir(), 'cliplab-captura-fuentes.json') });
  const repo = crearRepo({ almacen, bd, clipsDir: config.clipsDir, fuentes, opsAlmacen });
  const captura = crearCaptura({
    repo, raices: [config.clipsDir, medios.dir], rm, log, alCapturar,
    buscador: crearBuscadorYoutube(youtube, {
      estadoFn,
      maxPorTema: Number(env.CAPTURA_MAX_POR_TEMA) || 8,
      horasAtras: Number(env.CAPTURA_HORAS_ATRAS) || 48,
    }),
    descargador: medios.descargador,
    cortador: medios.cortador,
    evaluador: medios.evaluador,
    config: { maxListos: Number(env.CAPTURA_MAX_LISTOS) || 500 },
  });
  const auto = iniciarAuto({ captura, repo, rm, log, env });
  const router = crearRutaCaptura({ captura, repo, rm, log, proteger: requireMasterKey });
  return { captura, repo, router, auto };
}
