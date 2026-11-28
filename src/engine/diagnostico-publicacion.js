// ---------------------------------------------------------------------------
// Diagnostico de la cadena de publicacion automatica:
//   render -> autopublicar (AUTO_PUBLICAR) -> cola del programador -> ritmo del programador -> publicador -> Graph API
// Responde "por que mis clips no se estan publicando solos" con datos reales de ESTE servidor. Solo lectura: no publica ni
// ejecuta nada, y no devuelve tokens (solo si estan o no configurados).
// GET /api/programador/diagnostico-publicacion
// ---------------------------------------------------------------------------
import { programador as programadorDefecto } from './programador.js';
import { store as almacenDefecto } from '../storage/store.js';
import { redesAutoPublicar } from './autopublicar.js';
import { autoarranqueActivo } from './programador.js';
import { modoFacebookEfectivo } from './publicador.js';
import * as igDefecto from '../services/instagramPublisher.js';
import * as fbDefecto from '../services/facebookPublisher.js';

const hhmm = (iso) => (iso ? String(iso).replace('T', ' ').slice(0, 16) + ' UTC' : null);

/** Traduce el motivo del programador a una frase accionable. */
export function explicarMotivo(m, env = process.env) {
  switch (m.motivo) {
    case 'apagado': return 'El programador esta APAGADO: ningun trabajo en cola se publica. Define PROG_AUTOARRANQUE=on y redespliega, o activalo en el panel.';
    case 'no-iniciado': return 'El programador aun no cargo su almacen.';
    case 'cupo-horario': return 'Tope por hora alcanzado (' + m.cupoHorario.usados + '/' + m.cupoHorario.maximo + '). El maximo duro es 2 por hora.';
    case 'dia-inactivo': return 'Hoy es un dia de descanso del plan semanal (PROG_PROB_DIA_INACTIVO=' + (env.PROG_PROB_DIA_INACTIVO ?? '0.12') + '): no publica nada hoy.';
    case 'fuera-de-horario': return 'Fuera de la ventana de publicacion (' + m.horario.desde + ':00-' + m.horario.hasta + ':00, UTC' + m.horario.utcOffsetHoras + ') o antes de la hora de arranque del dia' + (m.planHoy.desde ? ' (' + hhmm(m.planHoy.desde) + ')' : '') + '.';
    case 'cupo-diario': return 'Objetivo diario cumplido: ' + m.planHoy.ejecutados + ' de ' + m.planHoy.objetivo + ' envios (PROG_ENVIOS_DIA_MIN/MAX = ' + m.enviosPorDia.min + '/' + m.enviosPorDia.max + '). Cada ejecucion, reintentos incluidos, cuenta como un envio.';
    case 'espera-cadencia': return 'Pausa aleatoria entre envios (' + m.cadenciaMin.gapMin + '-' + m.cadenciaMin.gapMax + ' min). Proxima ejecucion posible: ' + hhmm(m.proximaEjecucionMin) + '.';
    case 'sin-pendientes': return 'No hay trabajos vencidos en la cola.';
    case 'listo': return 'Listo: el siguiente ciclo ejecuta el trabajo mas antiguo de la cola.';
    default: return String(m.motivo || 'desconocido');
  }
}

export async function diagnosticarPublicacion({
  env = process.env, programador = programadorDefecto, almacen = almacenDefecto, ig = igDefecto, fb = fbDefecto, desde = Date.now,
} = {}) {
  const hallazgos = [];
  const marca = (nivel, mensaje, accion) => hallazgos.push({ nivel, mensaje, ...(accion ? { accion } : {}) });

  // 1) Disparadores
  const redes = redesAutoPublicar(env);
  const crosspost = ig.crosspostFacebookActivo();
  const igOk = ig.instagramConfigurado();
  const fbOk = fb.facebookConfigurado();
  const modoFb = fbOk || crosspost ? modoFacebookEfectivo(ig, fb) : null;
  const urlPublica = ig.baseUrlPublica ? ig.baseUrlPublica(env) : '';
  const autoarranque = autoarranqueActivo(env);

  if (redes.length === 0) marca('error', 'AUTO_PUBLICAR esta vacio o apagado: ningun clip se encola solo al terminar el render.', 'Define AUTO_PUBLICAR=instagram,facebook en Railway (solo afecta a clips renderizados despues del cambio).');
  else marca('ok', 'AUTO_PUBLICAR activo para: ' + redes.join(', ') + '.');
  if (redes.includes('instagram') && !igOk) marca('error', 'Instagram esta en AUTO_PUBLICAR pero faltan IG_ACCESS_TOKEN / IG_USER_ID: el publicador caeria al flujo de cookies.');
  if (redes.includes('facebook') && !fbOk && !crosspost) marca('aviso', 'Facebook esta en AUTO_PUBLICAR sin credenciales de Pagina ni reenvio activo: iria por cookies.');
  if ((igOk || fbOk) && !urlPublica) marca('error', 'Falta PUBLIC_BASE_URL (o RAILWAY_PUBLIC_DOMAIN): Meta descarga el video desde una URL publica y sin ella la API oficial falla.', 'Define PUBLIC_BASE_URL=https://<tu-dominio>.up.railway.app');
  if (crosspost && fbOk && modoFb !== 'respaldo' && modoFb !== 'directo') marca('aviso', 'Hay reenvio y token de Pagina pero FB_PUBLICAR_DIRECTO=off: si Instagram falla, Facebook NO usa el token de Pagina (sin Plan B).', 'Pon FB_PUBLICAR_DIRECTO=respaldo (o quitalo).');
  if (modoFb === 'directo' && crosspost) marca('aviso', 'FB_PUBLICAR_DIRECTO=on con reenvio activo: el Reel puede salir DOS veces en la Pagina.', 'Usa FB_PUBLICAR_DIRECTO=respaldo.');

  // 2) Programador
  let ritmo = { motivo: 'desconocido' };
  let estado = {};
  try { await programador.cargar(); } catch { /* se informa abajo */ }
  try { estado = programador.estado(); } catch { estado = {}; }
  try { ritmo = typeof programador.motivoEspera === 'function' ? programador.motivoEspera() : { motivo: 'desconocido' }; } catch { ritmo = { motivo: 'desconocido' }; }
  if (!estado.activo) marca('error', 'El programador esta apagado' + (autoarranque ? ' (PROG_AUTOARRANQUE=on, pero no llego a encenderse: revisa los logs de arranque y MongoDB)' : ' y PROG_AUTOARRANQUE no esta en on') + '.', 'Define PROG_AUTOARRANQUE=on y redespliega, o activalo con el boton del panel.');
  else marca('ok', 'El programador esta activo.');
  if (ritmo.motivo && ritmo.motivo !== 'listo' && ritmo.motivo !== 'sin-pendientes' && estado.enCola > 0) marca('aviso', 'Hay ' + estado.enCola + ' trabajo(s) en cola pero no se ejecutan ahora: ' + explicarMotivo(ritmo, env));
  if (ritmo.enviosPorDia && ritmo.enviosPorDia.max <= 3) marca('aviso', 'Ritmo por defecto: solo ' + ritmo.enviosPorDia.min + '-' + ritmo.enviosPorDia.max + ' envios al dia (un trabajo Instagram+Facebook cuenta como 1). Con 4-5 clips por video, el resto espera dias.', 'Sube PROG_ENVIOS_DIA_MIN / PROG_ENVIOS_DIA_MAX, baja PROG_PROB_DIA_INACTIVO=0 y reduce PROG_GAP_MIN_MIN / PROG_GAP_MAX_MIN (ver .env.example).');
  if (ritmo.timeoutPublicacionMin && ritmo.timeoutPublicacionMin <= 10 && igOk) marca('aviso', 'PROG_TIMEOUT_PUBLICACION_MIN=' + ritmo.timeoutPublicacionMin + ' coincide con el tiempo maximo que Instagram puede tardar en procesar un video (IG_PUBLISH_TIMEOUT_MIN=10) y el modo respaldo suma tiempo de verificacion.', 'Pon PROG_TIMEOUT_PUBLICACION_MIN=20.');

  // 3) Cola y clips
  let trabajos = [];
  try { trabajos = [...(programador.listar() || [])].sort((a, b) => Date.parse(b.creadoEn) - Date.parse(a.creadoEn)).slice(0, 15); } catch { trabajos = []; }
  const resumen = trabajos.slice(0, 15).map((j) => ({
    id: j.id, clipId: j.clipId, plataformas: j.platforms, estado: j.status, programadoPara: j.scheduledAt, intentos: j.attempts,
    ultimoError: j.lastError || null,
    resultados: Object.fromEntries(Object.entries(j.resultados || {}).map(([r, x]) => [r, { ok: Boolean(x.ok), codigo: x.codigo || null, via: x.via || null, error: x.ok ? null : String(x.error || '').slice(0, 200), transitorio: x.transitorio ?? null }])),
  }));
  const fallidos = resumen.filter((j) => j.estado === 'failed');
  if (fallidos.length) marca('error', fallidos.length + ' trabajo(s) fallaron definitivamente. Ultimo: ' + (Object.values(fallidos[0].resultados).find((r) => !r.ok)?.error || fallidos[0].ultimoError || 'sin detalle'), 'Revisa "trabajos" abajo y reintenta con POST /api/programador/reintentar/<id>.');

  let clips = [];
  try { clips = (almacen.snapshot().clips || []).filter((c) => c.estado === 'listo' || c.estado === 'publicado').slice(0, 15); } catch { clips = []; }
  const sinCola = clips.filter((c) => c.estado === 'listo' && !c.autoPublicar);
  if (redes.length && sinCola.length) marca('aviso', sinCola.length + ' clip(s) listos nunca pasaron por la autopublicacion (se renderizaron antes de definir AUTO_PUBLICAR, o el encolado fallo).', 'Publicalos con POST /api/clips/<id>/programar o vuelve a renderizar.');
  const conErrorCola = clips.filter((c) => c.autoPublicar && c.autoPublicar.errores > 0);
  if (conErrorCola.length) marca('error', conErrorCola.length + ' clip(s) no pudieron encolarse en el programador (campo autoPublicar.errores). Mira la incidencia "Autopublicacion" del panel.');

  const errores = hallazgos.filter((h) => h.nivel === 'error').length;
  return {
    ok: errores === 0,
    resumen: errores === 0 ? 'La cadena esta completa' + (ritmo.motivo && !['listo', 'sin-pendientes'].includes(ritmo.motivo) && estado.enCola > 0 ? ', pero el ritmo del programador esta reteniendo trabajos: ' + explicarMotivo(ritmo, env) : '.') : errores + ' problema(s) bloquean la publicacion automatica.',
    hallazgos,
    disparadores: {
      AUTO_PUBLICAR: redes, PROG_AUTOARRANQUE: autoarranque, programadorActivo: Boolean(estado.activo),
      instagramConfigurado: igOk, facebookPaginaConfigurada: fbOk, reenvioFacebookActivo: crosspost,
      facebookModo: modoFb, verificarReenvio: Boolean(fb.ajustesRespaldo && fb.ajustesRespaldo(env).verificar), urlPublicaConfigurada: Boolean(urlPublica),
    },
    ritmo: { ...ritmo, explicacion: explicarMotivo(ritmo, env), enCola: estado.enCola ?? null },
    trabajos: resumen,
    clipsRecientes: clips.map((c) => ({ id: c.id, estado: c.estado, autoPublicar: c.autoPublicar || null, instagram: c.instagram ? { mediaId: c.instagram.mediaId } : null, facebook: c.facebook ? { videoId: c.facebook.videoId, via: c.facebook.via } : null })),
    generadoEn: new Date(desde()).toISOString(),
  };
}
