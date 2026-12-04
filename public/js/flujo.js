// Flujo de trabajo de ClipLab: crear -> Proyectos -> Todos los clips. Solo pinta y reacciona; toda la
// logica de datos (agrupar, filtrar, puntajes, revision tecnica) vive en proyectos.js.
import { encolarVideo } from './api.js';
import { esc, formatoFecha } from './views.js';
import {
  ENCUADRES, ESTILOS_SUBTITULOS, ESTILO_DEFECTO, INSTRUCCION_MAX, agruparProyectos, filtrarProyectos, filtrarClipsFlujo, bloquesDe, revisionDe, nivelDe,
  puntajeDe, tituloDe, descripcionDe, ganchoDe, formatoSeg, slug, prepararEncolar, esTerminado,
  instruccionDe, coincideInstruccion, esArchivoLocal, estiloDe,
} from './proyectos.js';

const LS_FAV = 'cliplab.favoritos';
const LS_ED = 'cliplab.ediciones';
const CLASE_NIVEL = { alto: 'ok', medio: 'info', bajo: 'warn', sin: 'neutro' };

const $ = (id) => document.getElementById(id);

function leerLocal(clave, defecto) {
  try {
    const crudo = localStorage.getItem(clave);
    return crudo ? JSON.parse(crudo) : defecto;
  } catch {
    return defecto;
  }
}

function guardarLocal(clave, valor) {
  try {
    localStorage.setItem(clave, JSON.stringify(valor));
  } catch {
    // Sin almacenamiento disponible: favoritos y ediciones solo duran mientras la pestana siga abierta.
  }
}

const e = {
  datos: null,
  favoritos: new Set(leerLocal(LS_FAV, [])),
  ediciones: leerLocal(LS_ED, {}),
  textoProyectos: '',
  textoClips: '',
  soloFavoritos: false,
  orden: 'recientes',
  filtroProyecto: '',
  abierto: '',
  paneles: new Map(),
  revisiones: new Set(),
  html: { proyectos: '', clips: '' },
  editando: null,
  ayudas: null,
};

/* ---------- Piezas de HTML ---------- */

function urlLocal(url) {
  return typeof url === 'string' && /^(https?:\/\/|\/(?!\/))/i.test(url) ? url : '';
}

const badge = (texto, clase) => '<span class="badge badge-' + esc(clase) + '">' + esc(texto) + '</span>';
const vacio = (mensaje) => '<div class="vacio">' + esc(mensaje) + '</div>';

function insigniaPuntaje(clip) {
  const p = puntajeDe(clip);
  return p === null ? badge('Sin puntaje', 'neutro') : badge('★ ' + Math.round(p), CLASE_NIVEL[nivelDe(p)]);
}

function video(clip, clase, miniatura = false) {
  const url = urlLocal(clip.url);
  if (!url) return '<div class="sin-video">Archivo no disponible</div>';
  return miniatura
    ? '<video class="' + clase + '" src="' + esc(url) + '#t=0.2" preload="metadata" muted playsinline></video>'
    : '<video class="' + clase + '" src="' + esc(url) + '" controls preload="metadata" playsinline></video>';
}

function chipsBloques(clip) {
  return '<div class="chips-bloques">' + bloquesDe(clip).map((b) =>
    '<span class="chip-bloque nivel-' + b.nivel + '" title="' + esc(b.detalle) + '">' + esc(b.etiqueta) + ' <b>' +
    (b.puntaje === null ? '—' : Math.round(b.puntaje)) + '</b></span>'
  ).join('') + '</div>';
}

/** "Qué buscar" con el que se creó el proyecto (vacío si no hubo). */
function lineaInstruccion(texto, coinciden = null, total = 0) {
  if (!texto) return '';
  const resumen = coinciden === null ? '' : ' · ' + coinciden + (coinciden === 1 ? ' clip coincide' : ' clips coinciden') + (total ? ' de ' + total : '');
  return '<p class="instruccion-proyecto">Qué buscar: <b>' + esc(texto) + '</b>' + esc(resumen) + '</p>';
}

/** Insignia de un clip: coincide (o no) con la instruccion. Sin instruccion no muestra nada. */
function insigniaInstruccion(clip) {
  const c = coincideInstruccion(clip);
  if (c === null) return '';
  return c ? badge('Coincide con lo que buscabas', 'ok') : badge('Sin coincidencia directa', 'neutro');
}

/* ---------- Proyectos ---------- */

function tarjetaProyecto(p) {
  const estados = {
    procesando: badge('Procesando ' + p.enProceso, 'info'),
    listo: badge('Listo', 'ok'),
    parcial: badge('Con errores', 'warn'),
    error: badge('Con error', 'err'),
  };
  const mejor = p.mejorPuntaje === null ? '' : badge('★ ' + Math.round(p.mejorPuntaje), CLASE_NIVEL[nivelDe(p.mejorPuntaje)]);
  return '<article class="card proyecto">' +
    '<div class="miniatura" data-accion="abrir-proyecto" data-id="' + esc(p.id) + '">' +
      (p.miniatura ? video(p.miniatura, 'mini-video', true) : '<div class="sin-video">' + (p.estado === 'procesando' ? 'Procesando…' : 'Sin vista previa') + '</div>') +
    '</div>' +
    '<div class="card-cab"><h3>' + esc(p.titulo) + '</h3>' + mejor + '</div>' +
    '<div class="meta"><span>' + p.listos + (p.listos === 1 ? ' clip generado' : ' clips generados') + '</span>' +
      '<span>Duración ' + esc(formatoSeg(p.duracionTotal)) + '</span><span>' + esc(formatoFecha(p.creadoEn)) + '</span>' +
      (p.origen === 'archivo' ? '<span>Archivo local</span>' : '') + (p.estilo ? '<span>Subtítulos: ' + esc(p.estilo) + '</span>' : '') + '</div>' +
    lineaInstruccion(p.instruccion, p.instruccion ? p.coinciden : null, p.listos) +
    '<div class="card-acciones">' + (estados[p.estado] || '') +
      '<button class="btn btn-primario" type="button" data-accion="abrir-proyecto" data-id="' + esc(p.id) + '">Abrir proyecto</button></div>' +
  '</article>';
}

function miniClip(clip) {
  if (clip.estado === 'procesando') return '<div class="mini mini-estado"><span>Procesando…</span></div>';
  if (clip.estado === 'error') return '<div class="mini mini-estado"><span>Este clip falló</span></div>';
  return '<article class="mini">' +
    '<div class="visor visor-mini">' + video(clip, 'v916') + '<span class="dur">' + esc(formatoSeg(clip.duracion)) + '</span></div>' +
    '<div class="mini-cab"><strong>' + esc(tituloDe(clip, e.ediciones)) + '</strong>' + insigniaPuntaje(clip) + '</div>' +
    insigniaInstruccion(clip) +
    '<p class="mini-gancho">' + (ganchoDe(clip) ? '“' + esc(ganchoDe(clip)) + '”' : '<span class="suave">Sin gancho detectado</span>') + '</p>' +
    chipsBloques(clip) +
  '</article>';
}

function htmlProyectos(clips) {
  const proyectos = agruparProyectos(clips);
  const abierto = e.abierto && proyectos.find((p) => p.id === e.abierto);
  if (abierto) {
    return '<div class="detalle-cab"><button class="btn" type="button" data-accion="cerrar-proyecto">← Proyectos</button>' +
        '<div><h2>' + esc(abierto.titulo) + '</h2><div class="meta"><span>' + abierto.listos + ' de ' + abierto.total + ' clips listos</span>' +
        '<span>Duración ' + esc(formatoSeg(abierto.duracionTotal)) + '</span>' +
        (urlLocal(abierto.fuente) ? '<a href="' + esc(urlLocal(abierto.fuente)) + '" target="_blank" rel="noopener noreferrer">Ver video original</a>' : '') +
        (abierto.origen === 'archivo' ? '<span>Archivo local</span>' : '') + (abierto.estilo ? '<span>Subtítulos: ' + esc(abierto.estilo) + '</span>' : '') + '</div>' +
        lineaInstruccion(abierto.instruccion, abierto.instruccion ? abierto.coinciden : null, abierto.listos) + '</div>' +
        '<button class="btn" type="button" data-accion="ver-clips" data-id="' + esc(abierto.id) + '">Ver en Todos los clips</button></div>' +
      '<div class="fila-clips">' + abierto.clips.map(miniClip).join('') + '</div>';
  }
  const filtrados = filtrarProyectos(proyectos, e.textoProyectos);
  return filtrados.length
    ? '<div class="grid">' + filtrados.map(tarjetaProyecto).join('') + '</div>'
    : vacio(proyectos.length ? 'Ningún proyecto coincide con la búsqueda.' : 'Aún no hay proyectos. Pega un enlace arriba para crear el primero.');
}

/* ---------- Todos los clips ---------- */

function htmlPanel(clip, tipo) {
  if (tipo === 'descripcion') {
    const texto = descripcionDe(clip, e.ediciones);
    return '<div class="panel-extra"><strong>Descripción para publicar</strong><pre>' + esc(texto || 'Sin descripción generada.') + '</pre>' +
      (texto ? '<button class="btn" type="button" data-accion="copiar-desc" data-id="' + esc(clip.id) + '">Copiar</button>' : '') + '</div>';
  }
  if (tipo === 'dicho') {
    return '<div class="panel-extra"><strong>Lo que se dice</strong><pre>' + esc(clip.transcripcion || 'Sin voz detectada en este clip.') + '</pre></div>';
  }
  return '';
}

function tarjetaClip(clip) {
  const rev = revisionDe(clip);
  const fav = e.favoritos.has(clip.id);
  const url = urlLocal(clip.url);
  const proyecto = clip.jobId || clip.id;
  return '<article class="card clip" data-id="' + esc(clip.id) + '">' +
    '<div class="card-cab"><h3>' + esc(tituloDe(clip, e.ediciones)) + '</h3><div class="clip-der">' + insigniaPuntaje(clip) +
      '<button class="fav" type="button" data-accion="fav" data-id="' + esc(clip.id) + '" aria-pressed="' + fav + '" title="' + (fav ? 'Quitar de Me gustan' : 'Me gusta') + '">' + (fav ? '★' : '☆') + '</button></div></div>' +
    '<div class="visor">' + video(clip, 'v916') + '<span class="dur">' + esc(formatoSeg(clip.duracion)) + '</span></div>' +
    '<div class="meta"><span>' + esc(formatoFecha(clip.creadoEn)) + '</span><a href="#" data-accion="ver-clips" data-id="' + esc(proyecto) + '">Mismo proyecto</a></div>' +
    (instruccionDe(clip) ? '<div class="card-acciones">' + insigniaInstruccion(clip) + '</div>' + lineaInstruccion(instruccionDe(clip)) : '') +
    '<div class="bloques">' + bloquesDe(clip).map((b) =>
      '<div class="bloque nivel-' + b.nivel + '"><div class="bloque-cab"><strong>' + esc(b.etiqueta) + '</strong><span>' + (b.puntaje === null ? '—' : Math.round(b.puntaje)) + '</span></div>' +
      '<div class="barra"><span style="width:' + (b.puntaje === null ? 0 : Math.round(b.puntaje)) + '%"></span></div>' +
      (b.detalle ? '<p>' + esc(b.detalle) + '</p>' : '') + '</div>'
    ).join('') + '</div>' +
    '<details class="revision" data-id="' + esc(clip.id) + '"' + (e.revisiones.has(clip.id) ? ' open' : '') + '><summary>Revisión técnica ' + badge(rev.texto, rev.clase) + '</summary>' +
      (rev.filas.length ? '<dl>' + rev.filas.map(([k, v]) => '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>').join('') + '</dl>' : '<p class="suave">Sin datos de revisión.</p>') +
      (rev.alertas.length ? '<ul class="alertas">' + rev.alertas.map((a) => '<li>' + esc(a) + '</li>').join('') + '</ul>' : '') + '</details>' +
    '<div class="card-acciones">' +
      '<button class="btn" type="button" data-accion="panel" data-tipo="descripcion" data-id="' + esc(clip.id) + '">Descripción para publicar</button>' +
      '<button class="btn" type="button" data-accion="panel" data-tipo="dicho" data-id="' + esc(clip.id) + '">Lo que se dice</button>' +
      '<button class="btn" type="button" data-accion="editar" data-id="' + esc(clip.id) + '">Editar</button>' +
      (url ? '<a class="btn" href="' + esc(url) + '" download="' + esc(slug(tituloDe(clip, e.ediciones))) + '.mp4">Exportar</a>' : '') +
    '</div>' +
    '<div class="panel-slot">' + htmlPanel(clip, e.paneles.get(clip.id)) + '</div>' +
  '</article>';
}

function htmlClips(clips) {
  const lista = filtrarClipsFlujo(clips, {
    texto: e.textoClips, soloFavoritos: e.soloFavoritos, favoritos: e.favoritos,
    proyecto: e.filtroProyecto, orden: e.orden, ediciones: e.ediciones,
  });
  if (lista.length) return '<div class="grid grid-clips">' + lista.map(tarjetaClip).join('') + '</div>';
  if (e.soloFavoritos && e.favoritos.size === 0) return vacio('Aún no marcaste ningún clip con ★. Pulsa la estrella de un clip para guardarlo en Me gustan.');
  return vacio(clips.some(esTerminado) ? 'Ningún clip coincide con los filtros.' : 'Aún no hay clips listos.');
}

/* ---------- Pintado ---------- */

const hayReproduccion = (contenedor) => [...contenedor.querySelectorAll('video')].some((v) => !v.paused && !v.ended);

function pintar(contenedor, clave, html, forzar = false) {
  if (e.html[clave] === html) return;
  if (!forzar && hayReproduccion(contenedor)) return; // no cortar un video en reproduccion; se pinta en el siguiente sondeo
  contenedor.innerHTML = html;
  e.html[clave] = html;
}

export function contadores(datos) {
  if (!datos) return;
  $('n-proyectos').textContent = String(agruparProyectos(datos.clips).length);
}

function actualizarCabeceras(clips) {
  const proyectos = agruparProyectos(clips);
  $('proy-contador').textContent = proyectos.length + (proyectos.length === 1 ? ' proyecto' : ' proyectos');
  $('proy-toolbar').hidden = Boolean(e.abierto);
  const terminados = clips.filter(esTerminado).length;
  const proceso = clips.filter((c) => c.estado === 'procesando').length;
  $('clips-contador').textContent = terminados + (terminados === 1 ? ' clip' : ' clips') + (proceso ? ' · ' + proceso + ' en proceso' : '');
  $('clips-chip-proyecto').hidden = !e.filtroProyecto;
  document.querySelectorAll('[data-filtro]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.filtro === 'favoritos' === e.soloFavoritos)));
  $('clips-favs').textContent = String(e.favoritos.size);
}

export function render(vista, datos, forzar = false) {
  if (datos) e.datos = datos;
  if (!e.datos) return;
  const clips = e.datos.clips;
  contadores(e.datos);
  actualizarCabeceras(clips);
  if (vista === 'proyectos') pintar($('lista-proyectos'), 'proyectos', htmlProyectos(clips), forzar);
  if (vista === 'clips') pintar($('lista-flujo-clips'), 'clips', htmlClips(clips), forzar);
}

/* ---------- Acciones ---------- */

async function copiarTexto(texto) {
  try {
    await navigator.clipboard.writeText(texto);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = texto;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    return ok;
  }
}

const clipPorId = (id) => (e.datos ? e.datos.clips.find((c) => c.id === id) : null);

function alternarFavorito(id, boton) {
  if (e.favoritos.has(id)) e.favoritos.delete(id);
  else e.favoritos.add(id);
  guardarLocal(LS_FAV, [...e.favoritos]);
  const fav = e.favoritos.has(id);
  boton.setAttribute('aria-pressed', String(fav));
  boton.textContent = fav ? '★' : '☆';
  boton.title = fav ? 'Quitar de Me gustan' : 'Me gusta';
  $('clips-favs').textContent = String(e.favoritos.size);
  e.html.clips = ''; // el HTML guardado ya no coincide con el DOM: se repinta en el proximo cambio
  if (e.soloFavoritos) render('clips', null, true);
}

function alternarPanel(id, tipo, tarjeta) {
  const clip = clipPorId(id);
  if (!clip) return;
  if (e.paneles.get(id) === tipo) e.paneles.delete(id);
  else e.paneles.set(id, tipo);
  tarjeta.querySelector('.panel-slot').innerHTML = htmlPanel(clip, e.paneles.get(id));
  e.html.clips = '';
}

function abrirEditor(id) {
  const clip = clipPorId(id);
  if (!clip) return;
  e.editando = id;
  $('ed-titulo').value = tituloDe(clip, e.ediciones);
  $('ed-desc').value = descripcionDe(clip, e.ediciones);
  $('dlg-editar').showModal();
  $('ed-titulo').focus();
}

function cerrarEditor() {
  $('dlg-editar').close();
  e.editando = null;
}

function irAClips(proyecto) {
  e.filtroProyecto = proyecto;
  e.ayudas.activarVista('clips', false);
  render('clips', null, true);
}

function iniciarVistas() {
  $('vista-proyectos').addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-accion]');
    if (!el) return;
    ev.preventDefault();
    if (el.dataset.accion === 'abrir-proyecto') { e.abierto = el.dataset.id; render('proyectos', null, true); }
    if (el.dataset.accion === 'cerrar-proyecto') { e.abierto = ''; render('proyectos', null, true); }
    if (el.dataset.accion === 'ver-clips') irAClips(el.dataset.id);
  });

  $('vista-clips').addEventListener('click', async (ev) => {
    const el = ev.target.closest('[data-accion], [data-filtro]');
    if (!el) return;
    if (el.dataset.filtro) {
      e.soloFavoritos = el.dataset.filtro === 'favoritos';
      render('clips', null, true);
      return;
    }
    const tarjeta = el.closest('.clip');
    const id = el.dataset.id;
    switch (el.dataset.accion) {
      case 'fav': alternarFavorito(id, el); break;
      case 'panel': alternarPanel(id, el.dataset.tipo, tarjeta); break;
      case 'editar': abrirEditor(id); break;
      case 'ver-clips': ev.preventDefault(); irAClips(id); break;
      case 'quitar-proyecto': e.filtroProyecto = ''; render('clips', null, true); break;
      case 'copiar-desc': {
        const clip = clipPorId(id);
        const ok = clip ? await copiarTexto(descripcionDe(clip, e.ediciones)) : false;
        e.ayudas.mostrarAviso(ok ? 'Descripción copiada al portapapeles.' : 'No se pudo copiar la descripción.', ok ? 'ok' : 'error');
        break;
      }
      default: break;
    }
  });

  // <details> no propaga "toggle": se escucha en captura para recordar que revisiones estan abiertas.
  $('vista-clips').addEventListener('toggle', (ev) => {
    const d = ev.target;
    if (!d.classList || !d.classList.contains('revision')) return;
    if (d.open) e.revisiones.add(d.dataset.id);
    else e.revisiones.delete(d.dataset.id);
  }, true);

  let temporizador = null;
  const conRetardo = (fn) => (ev) => {
    clearTimeout(temporizador);
    const valor = ev.target.value;
    temporizador = setTimeout(() => fn(valor), 150);
  };
  $('proy-buscar').addEventListener('input', conRetardo((v) => { e.textoProyectos = v; render('proyectos', null, true); }));
  $('clips-buscar').addEventListener('input', conRetardo((v) => { e.textoClips = v; render('clips', null, true); }));
  $('clips-orden').addEventListener('change', (ev) => { e.orden = ev.target.value; render('clips', null, true); });
}

function iniciarEditor() {
  $('form-editar').addEventListener('submit', (ev) => {
    ev.preventDefault();
    if (!e.editando) return;
    const titulo = $('ed-titulo').value.trim();
    const descripcion = $('ed-desc').value.trim();
    if (titulo || descripcion) e.ediciones[e.editando] = { titulo, descripcion };
    else delete e.ediciones[e.editando];
    guardarLocal(LS_ED, e.ediciones);
    cerrarEditor();
    render('clips', null, true);
    e.ayudas.mostrarAviso('Cambios guardados en este navegador.', 'ok');
  });
  $('ed-restaurar').addEventListener('click', () => {
    if (e.editando) delete e.ediciones[e.editando];
    guardarLocal(LS_ED, e.ediciones);
    cerrarEditor();
    render('clips', null, true);
    e.ayudas.mostrarAviso('Se restauró el texto original del clip.', 'info');
  });
  $('ed-cancelar').addEventListener('click', cerrarEditor);
}

/* ---------- Creacion ---------- */

function iniciarCrear() {
  const select = $('sel-encuadre');
  select.innerHTML = Object.entries(ENCUADRES).map(([valor, texto]) => '<option value="' + esc(valor) + '">' + esc(texto) + '</option>').join('');
  const estilos = $('sel-subtitulos');
  estilos.innerHTML = Object.entries(ESTILOS_SUBTITULOS).map(([valor, texto]) => '<option value="' + esc(valor) + '">' + esc(texto) + '</option>').join('');
  estilos.value = ESTILO_DEFECTO;
  $('input-instruccion').maxLength = INSTRUCCION_MAX;

  // Enlace y archivo son excluyentes: con archivo elegido el enlace se deshabilita (y deja de ser obligatorio).
  const sincronizarOrigen = () => {
    const archivo = $('input-archivo').files[0] || null;
    const url = $('input-url');
    url.disabled = Boolean(archivo);
    url.required = !archivo;
    if (archivo) url.value = '';
    const info = $('archivo-info');
    info.hidden = !archivo;
    info.textContent = archivo ? 'Archivo elegido: ' + archivo.name + ' (' + (archivo.size / 1048576).toFixed(1) + ' MB). Para usar un enlace, quita el archivo.' : '';
  };
  $('input-archivo').addEventListener('change', sincronizarOrigen);

  
const btnModoInvitado = document.getElementById('btn-modo-invitado');
const btnPromoCliente = document.getElementById('btn-promo-cliente');
if (btnPromoCliente) {
  btnPromoCliente.addEventListener('click', () => {
    const activo = btnPromoCliente.getAttribute('aria-pressed') === 'true';
    const siguiente = !activo;
    btnPromoCliente.setAttribute('aria-pressed', String(siguiente));
    btnPromoCliente.classList.toggle('activo', siguiente);
  });
}
if (btnModoInvitado) {
  btnModoInvitado.addEventListener('click', () => {
    const activo = btnModoInvitado.getAttribute('aria-pressed') === 'true';
    const siguiente = !activo;
    btnModoInvitado.setAttribute('aria-pressed', String(siguiente));
    btnModoInvitado.classList.toggle('activo', siguiente);
  });
}

$('form-encolar').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const archivo = $('input-archivo').files[0] || null;
    const entrada = prepararEncolar({
      url: $('input-url').value,
      modo: select.value,
      cantidad: $('sel-cantidad').value,
      instruccion: $('input-instruccion').value,
          tipo: ($('sel-modo-campana') && $('sel-modo-campana').value) || 'tendencia',
          colaborador: ($('input-colaborador') && $('input-colaborador').value.trim().replace(/^@+/, '')) || null,
      estiloSubtitulos: estilos.value,
      archivo,
    });
    if (!entrada.ok) {
      e.ayudas.mostrarAviso(entrada.error, 'error', 6000);
      return;
    }
    const boton = $('btn-encolar');
    const textoBoton = boton.textContent;
    boton.disabled = true;
    if (entrada.archivo) {
      boton.textContent = 'Subiendo…';
      e.ayudas.mostrarAviso('Subiendo el archivo: no cierres esta pestaña hasta que termine.', 'info', 0);
    }
    try {
      const modoSerie = Boolean($("chk-modo-serie") && $("chk-modo-serie").checked);
        if (modoSerie) {
          const tituloSerie = ($("input-serie-titulo") && $("input-serie-titulo").value.trim()) || "";
          const intervaloRaw = $("input-serie-intervalo") && $("input-serie-intervalo").value.trim();
          const intervaloMin = intervaloRaw ? Number(intervaloRaw) : undefined;
          let respuestaSerie;
          if (entrada.archivo) {
            const fd = new FormData();
            fd.append("archivo", entrada.archivo);
            if (tituloSerie) fd.append("titulo", tituloSerie);
            if (Number.isFinite(intervaloMin) && intervaloMin > 0) fd.append("intervaloMin", String(intervaloMin));
            fd.append("publicar", "true");
            const r = await fetch("/api/series", { method: "POST", body: fd });
            respuestaSerie = await r.json();
            if (!r.ok || respuestaSerie.ok === false) throw new Error(respuestaSerie.error || "Error al crear serie");
          } else {
            const r = await fetch("/api/series", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                url: entrada.cuerpo.url,
                titulo: tituloSerie || undefined,
                intervaloMin: Number.isFinite(intervaloMin) && intervaloMin > 0 ? intervaloMin : undefined,
                publicar: true,
              }),
            });
            respuestaSerie = await r.json();
            if (!r.ok || respuestaSerie.ok === false) throw new Error(respuestaSerie.error || "Error al crear serie");
          }
          $("input-url").value = "";
          $("input-archivo").value = "";
          $("input-instruccion").value = "";
          if ($("input-colaborador")) $("input-colaborador").value = "";
          if ($("input-serie-titulo")) $("input-serie-titulo").value = "";
          if ($("input-serie-intervalo")) $("input-serie-intervalo").value = "";
          sincronizarOrigen();
          e.ayudas.mostrarAviso("Serie en cola: las partes se generarán en secuencia con contexto.", "ok");
          e.abierto = "";
          e.ayudas.activarVista("proyectos", false);
          e.ayudas.sondearYa();
          return;
        }
        const { url, ...opciones } = entrada.cuerpo;
      await encolarVideo(url, opciones, entrada.archivo || null);
      $('input-url').value = '';
      $('input-archivo').value = '';
      $('input-instruccion').value = '';
        if ($('input-colaborador')) $('input-colaborador').value = '';
      sincronizarOrigen();
      e.ayudas.mostrarAviso(
        entrada.cuerpo.instruccion
          ? 'Proyecto en cola: el sistema buscará lo que pediste y completará con los mejores momentos.'
          : 'Proyecto en cola: el sistema elegirá los mejores momentos.',
        'ok'
      );
      e.abierto = '';
      e.ayudas.activarVista('proyectos', false);
      e.ayudas.sondearYa();
    } catch (error) {
      if (error.status === 401) e.ayudas.abrirLlave();
      e.ayudas.mostrarAviso('No se pudo crear el proyecto: ' + error.message, 'error', 6000);
    } finally {
      boton.disabled = false;
      boton.textContent = textoBoton;
    }
  });
}

/** ayudas: { mostrarAviso, abrirLlave, sondearYa, activarVista } provistas por panel.js */
export function iniciar(ayudas) {
  e.ayudas = ayudas;
  iniciarCrear();
  iniciarVistas();
  iniciarEditor();
}

const LS_SERIE_FLUJO = 'cliplab.serie.flujo';

e.modoContenido = e.modoContenido || 'alternado';
e.ultimoTipoPublicado = e.ultimoTipoPublicado || null;
e.intencionSerie = e.intencionSerie || 'auto';
e.ultimoPunteroSerie = leerLocal(LS_SERIE_FLUJO, null);

export function siguienteTipoEnAlternancia(modo = 'alternado', ultimoTipo = null) {
  if (modo === 'serie' || modo === 'clip') return modo;
  return ultimoTipo === 'serie' ? 'clip' : 'serie';
}

export function formatearEstadoPunteroSerie(puntero, infoCorte = null) {
  if (!puntero) return 'Sin puntero activo para este enlace.';
  if (puntero.completado || Number(puntero.cursorSeg) >= Number(puntero.finTotalSeg)) {
    return `Completado (100%): el video entero (${puntero.finTotalSeg}s) ya termino en el corte ${puntero.corteActual}.`;
  }
  const finActual = infoCorte?.finSeg ?? puntero.cursorSeg;
  const restante = Math.max(0, Number(puntero.finTotalSeg) - Number(finActual));
  const tramo = infoCorte
    ? `Corte #${infoCorte.numero} [${infoCorte.inicioSeg}s - ${infoCorte.finSeg}s]`
    : `Cursor en ${puntero.cursorSeg}s`;
  return `${puntero.titulo || 'Serie'} — ${tramo} de ${puntero.finTotalSeg}s (restan ${restante}s).`;
}

export function registrarPunteroSerieEnPanel(puntero, infoCorte = null) {
  e.ultimoPunteroSerie = puntero || null;
  guardarLocal(LS_SERIE_FLUJO, e.ultimoPunteroSerie);
  const elEstado = $('estado-puntero-serie');
  if (elEstado) {
    elEstado.textContent = formatearEstadoPunteroSerie(puntero, infoCorte);
  }
}

function iniciarControlesSerieFlujo() {
  const btnAlternar = $('btn-alternar-serie-clip');
  if (btnAlternar) {
    btnAlternar.addEventListener('click', () => {
      const activo = btnAlternar.getAttribute('aria-pressed') === 'true';
      const siguiente = !activo;
      btnAlternar.setAttribute('aria-pressed', String(siguiente));
      btnAlternar.classList.toggle('activo', siguiente);
      e.modoContenido = siguiente ? 'alternado' : 'serie';
    });
  }

  const selIntencion = $('sel-intencion-serie');
  if (selIntencion) {
    selIntencion.value = e.intencionSerie;
    selIntencion.addEventListener('change', () => {
      e.intencionSerie = selIntencion.value || 'auto';
    });
  }

  if (e.ultimoPunteroSerie && $('estado-puntero-serie')) {
    $('estado-puntero-serie').textContent = formatearEstadoPunteroSerie(e.ultimoPunteroSerie);
  }
}
