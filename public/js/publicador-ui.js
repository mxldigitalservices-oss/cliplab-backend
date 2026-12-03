// Panel "Programar y Publicar": estado de las redes por API oficial (token), programacion guiada y cola legible.
// Uso:  import { montarPublicador } from "/js/publicador-ui.js";
//       const panel = montarPublicador(document.getElementById("publicador"), { obtenerClipId: () => id, infoClip: (id) => ({...}) });
// - Las redes se pintan con /api/connections/status (token / API oficial); las cookies son solo un respaldo colapsado.
// - Ninguna red viene marcada por defecto: hay que elegirla explicitamente.

import { leerLlave } from "./api.js";
import {
  REDES, viaDeRed, agruparCola, cuandoSale, resumenRitmo, validarEnvio, resumenEnvio, fechaLegible, enRelativo, formatoTamano, nombreRed,
  etiquetaDia, fechaHoraBitacora, resumenCalendario, resumenBitacora, enlaceSeguro,
} from "./publicador-estado.js";
import { etiquetaDiagnostico, etiquetaEnvio, etiquetaOrigen, etiquetaTurno, codigoCorto } from "./views.js";

const CSS = `
.pub{font-family:system-ui,sans-serif;color:#e8e8ee;background:#16161d;border:1px solid #2b2b38;border-radius:14px;padding:18px;max-width:980px}
.pub h2{margin:0;font-size:18px}.pub h3{margin:0 0 10px;font-size:14px;color:#cfd0ff}
.pub-cab{display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin-bottom:14px}
.pub-barra{display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin-bottom:12px}
.pub-toggle{font-size:15px;font-weight:700;padding:12px 20px;border:0;border-radius:12px;cursor:pointer;color:#fff;background:#2e7d32}
.pub-toggle.on{background:#c62828}.pub-toggle:disabled{opacity:.5;cursor:wait}
.pub-badge{font-weight:800;letter-spacing:.06em;padding:7px 13px;border-radius:999px;font-size:12px}
.pub-badge.on{background:#1b5e20;color:#b9f6ca}.pub-badge.off{background:#4a1f1f;color:#ffcdd2}
.pub-tag{font-size:12px;padding:4px 10px;border-radius:999px;background:#33334a;color:#cfd0ff}
.pub-redcards{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;margin-bottom:10px}
.pub-redcard{display:flex;gap:10px;align-items:flex-start;border:1px solid #2b2b38;border-radius:12px;padding:10px 12px;background:#1b1b25}
.pub-redcard.n-ok{border-color:#2e6b34}.pub-redcard.n-aviso{border-color:#8a6d1a}.pub-redcard.n-mal{border-color:#8a2b2b}
.pub-luz{width:12px;height:12px;border-radius:50%;background:#666;margin-top:4px;flex:none}
.pub-luz.ok{background:#43a047}.pub-luz.aviso{background:#fbc02d}.pub-luz.mal{background:#e53935}
.pub-redcard b{font-size:14px}.pub-sub{font-size:12px;color:#a9a9bd;margin-top:2px;word-break:break-word}
.pub-chip{display:inline-block;font-size:11px;padding:2px 8px;border-radius:999px;background:#33334a;color:#cfd0ff;margin-left:6px;vertical-align:middle}
.pub-chip.ok{background:#1b4d20;color:#b9f6ca}.pub-chip.mal{background:#5a2020;color:#ffcdd2}.pub-chip.aviso{background:#5a4a14;color:#ffe9a6}
.pub-resp{font-size:12.5px;color:#a9a9bd;margin-bottom:12px}.pub-resp summary{cursor:pointer;font-weight:600}
.pub-resp div{margin:6px 0 0 14px}
.pub-info{font-size:12.5px;color:#a9a9bd;margin-bottom:14px;display:flex;gap:6px 16px;flex-wrap:wrap}
.pub-info .on{color:#b9f6ca;font-weight:700}.pub-info .off{color:#ffcdd2;font-weight:700}
.pub-caja{border:1px solid #2b2b38;border-radius:12px;padding:14px;margin-bottom:14px}
.pub-paso{margin-bottom:14px}.pub-paso>label,.pub-paso>.pub-lbl{font-size:13px;color:#a9a9bd;display:block;margin-bottom:6px;font-weight:600}
.pub-paso>.pub-lbl b{color:#cfd0ff}
.pub-clipinfo{font-size:12.5px;color:#cfd0ff;background:#1f1f2b;border-radius:8px;padding:8px 10px;margin-top:8px;line-height:1.5}
.pub-clipinfo.vacio{color:#a9a9bd}
.pub-redes{display:flex;gap:10px;flex-wrap:wrap}
.pub-red{display:flex;align-items:center;gap:8px;padding:10px 16px;border-radius:10px;border:2px solid #3a3a4d;background:#1f1f2b;color:#e8e8ee;cursor:pointer;font-weight:600}
.pub-red[aria-pressed="true"]{border-color:#7c4dff;background:#3a2a73}
.pub-red .pub-luz{margin-top:0;width:10px;height:10px}
.pub-seg{display:flex;gap:8px;flex-wrap:wrap}
.pub-segbtn{padding:9px 14px;border-radius:10px;border:2px solid #3a3a4d;background:#1f1f2b;color:#e8e8ee;cursor:pointer;font-size:13px;font-weight:600}
.pub-segbtn[aria-pressed="true"]{border-color:#00897b;background:#0d4a43}
.pub input{background:#1f1f2b;border:1px solid #3a3a4d;color:#e8e8ee;border-radius:8px;padding:9px 10px}
.pub-fila{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:8px}
.pub-btn{padding:10px 18px;border-radius:10px;border:0;cursor:pointer;font-weight:700;color:#fff;background:#5e35b1}
.pub-btn.sec{background:#00695c}.pub-btn.peq{padding:5px 10px;font-size:12px;background:#444}.pub-btn.gr{padding:10px 24px;font-size:15px}
.pub-btn:disabled{opacity:.4;cursor:not-allowed}
.pub-resumen{font-size:13px;color:#e8e8ee;margin-top:8px}
.pub-avisos{margin:8px 0 0;padding-left:18px;font-size:12.5px;color:#ffe9a6}
.pub-msg{margin-top:10px;font-size:13px;min-height:18px;white-space:pre-line}.pub-msg.ok{color:#81c784}.pub-msg.err{color:#ff8a80}
.pub table{width:100%;border-collapse:collapse;font-size:13px}
.pub th,.pub td{text-align:left;padding:8px;border-bottom:1px solid #2b2b38;vertical-align:top}
.pub th{color:#a9a9bd;font-weight:600}
.pub td small{display:block;color:#8a8aa0;font-size:11px}
.pub-cuando.prog{color:#b3e5fc}.pub-cuando.espera{color:#ffe9a6}.pub-cuando.mal{color:#ff8a80}.pub-cuando.ok{color:#81c784}.pub-cuando.ahora{color:#b9f6ca;font-weight:700}
.pub-vacio{color:#a9a9bd;padding:12px 0}
.pub-subt{font-size:12.5px;color:#a9a9bd;margin:-4px 0 10px}
.pub-dia{font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:#9fa0ff;margin:12px 0 4px}
.pub-cod{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:11.5px;color:#b3e5fc;background:#1f1f2b;border-radius:6px;padding:2px 6px;white-space:nowrap}
.pub-hora{font-variant-numeric:tabular-nums;white-space:nowrap}
.pub-chip.neutro{background:#33334a;color:#cfd0ff}
.pub-filtro{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:0 0 10px}
.pub-filtro .pub-segbtn{padding:5px 10px;font-size:12px}
.pub-diag{font-size:12px;color:#c9c9d8;margin-top:3px;line-height:1.4}
.pub-diag a{color:#8ab4ff}
.pub-scroll{overflow-x:auto}
.pub-sec{margin-top:6px}.pub-sec summary{cursor:pointer;font-size:13px;color:#a9a9bd;margin:6px 0}
`;

function el(tag, props = {}, ...hijos) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, "");
    else if (v !== false && v != null) n.setAttribute(k, String(v));
  }
  for (const h of hijos.flat()) if (h != null) n.append(h.nodeType ? h : document.createTextNode(String(h)));
  return n;
}

function inyectarCSS() {
  const previo = document.getElementById("pub-css");
  if (previo) { previo.textContent = CSS; return; }
  document.head.append(el("style", { id: "pub-css", text: CSS }));
}

// Habla con la API con la llave maestra y desempaqueta el envelope { success, data, error }.
// Éxito parcial (207): success:true, data.parcial:true y data.resultados con el detalle real por red.
async function api(base, ruta, { method = "GET", body } = {}) {
  const cabeceras = { Accept: "application/json" };
  const llave = leerLlave();
  if (llave) cabeceras["x-master-key"] = llave;
  if (body) cabeceras["Content-Type"] = "application/json";
  let res;
  try {
    res = await fetch(base + ruta, { method, headers: cabeceras, body: body ? JSON.stringify(body) : undefined, cache: "no-store" });
  } catch {
    throw new Error("Sin conexión con el servidor");
  }
  let json = null;
  try { json = await res.json(); } catch { /* sin cuerpo JSON */ }
  if (res.status === 401) throw new Error("Falta o no coincide la llave maestra: ponla en la pestaña de acceso del panel.");
  if (!res.ok || (json && json.success === false)) throw new Error((json && json.error) || `Error ${res.status}`);
  if (json && typeof json === "object" && "success" in json) return { ...(json.data || {}), ...(json.error ? { error: json.error } : {}) };
  return json ?? {};
}

// Selector de red reutilizable. Sin selección por defecto. `marcarEstados({ instagram: { nivel, chip, detalle } })` pinta el punto de cada red.
export function crearSelectorRedes(onChange = () => {}) {
  const seleccion = new Set();
  const contenedor = el("div", { class: "pub-redes", role: "group", "aria-label": "Redes" });
  const botones = new Map();
  for (const r of REDES) {
    const luz = el("span", { class: "pub-luz" });
    const b = el("button", {
      type: "button", class: "pub-red", "aria-pressed": "false", "data-red": r.id,
      onclick: () => {
        if (seleccion.has(r.id)) seleccion.delete(r.id); else seleccion.add(r.id);
        b.setAttribute("aria-pressed", String(seleccion.has(r.id)));
        onChange([...seleccion]);
      },
    }, luz, r.nombre);
    botones.set(r.id, { b, luz });
    contenedor.append(b);
  }
  function marcarEstados(mapa = {}) {
    for (const [id, { b, luz }] of botones) {
      const e = mapa[id];
      luz.className = "pub-luz " + (e && e.nivel ? e.nivel : "");
      b.title = e ? `${e.chip || ""}${e.detalle ? " — " + e.detalle : ""}` : "";
    }
  }
  return { contenedor, seleccion: () => REDES.map((r) => r.id).filter((id) => seleccion.has(id)), marcarEstados };
}

export function montarPublicador(raiz, opciones = {}) {
  if (!raiz) throw new Error("montarPublicador: contenedor requerido");
  const { obtenerClipId = null, intervaloMs = 5000, base = "", infoClip = () => null } = opciones;
  inyectarCSS();

  let estado = { activo: false, ejecutando: false, cola: [], cookiesRedes: {} };
  let conexiones = null;
  let errorConexiones = null;
  let constancia = { calendario: null, bitacora: null };
  let filtroRed = "";
  let modo = "cola";
  let ocupado = false;
  let temporizador = null;
  let vueltas = 0;

  // ---- cabecera y estado de las redes ----
  const badge = el("span", { class: "pub-badge off", text: "DETENIDO" });
  const tagEjec = el("span", { class: "pub-tag", text: "ejecutando…", hidden: true });
  const toggle = el("button", { type: "button", class: "pub-toggle", text: "Encender Publicador", onclick: alternar });
  const btnVerificar = el("button", { type: "button", class: "pub-btn peq", text: "Verificar conexiones", onclick: () => verificarConexiones() });
  const tarjetas = el("div", { class: "pub-redcards" });
  const respaldo = el("details", { class: "pub-resp" }, el("summary", { text: "Respaldo con cookies (solo si falla la API)" }));
  const info = el("div", { class: "pub-info" });

  // ---- formulario guiado ----
  const campoClip = obtenerClipId ? null : el("input", { type: "text", placeholder: "ID del clip", "aria-label": "ID del clip", oninput: refrescarBotones });
  const clipInfo = el("div", { class: "pub-clipinfo vacio", text: "Elige un clip en la lista de arriba." });
  const selector = crearSelectorRedes(refrescarBotones);
  const segBtns = {
    ahora: el("button", { type: "button", class: "pub-segbtn", text: "Publicar ahora", title: "Se envía en este momento, sin esperar el ritmo del programador", onclick: () => elegirModo("ahora") }),
    cola: el("button", { type: "button", class: "pub-segbtn", text: "Poner en cola", title: "Sale cuando el ritmo del programador lo permita", onclick: () => elegirModo("cola") }),
    fecha: el("button", { type: "button", class: "pub-segbtn", text: "Programar fecha y hora", title: "Sale a la hora que indiques", onclick: () => elegirModo("fecha") }),
  };
  const campoFecha = el("input", { type: "datetime-local", "aria-label": "Fecha y hora", hidden: true, oninput: refrescarBotones });
  const resumen = el("div", { class: "pub-resumen" });
  const avisos = el("ul", { class: "pub-avisos" });
  const btnConfirmar = el("button", { type: "button", class: "pub-btn sec gr", text: "Confirmar", onclick: enviar });
  const msg = el("div", { class: "pub-msg", role: "status" });
  const colaWrap = el("div");
  const calResumen = el("div", { class: "pub-subt" });
  const calWrap = el("div", { class: "pub-scroll" });
  const bitResumen = el("div", { class: "pub-subt" });
  const bitFiltro = el("div", { class: "pub-filtro", role: "group", "aria-label": "Filtrar bitácora por red" });
  const btnDiag = el("button", { type: "button", class: "pub-btn peq", text: "Verificar ahora", title: "Pregunta a Instagram y Facebook (API oficial, solo lectura) si lo enviado quedó publicado", onclick: () => diagnosticarAhora() });
  const bitWrap = el("div", { class: "pub-scroll" });

  raiz.replaceChildren(el("section", { class: "pub" },
    el("div", { class: "pub-cab" }, el("h2", { text: "Programar y Publicar" }), btnVerificar),
    el("div", { class: "pub-barra" }, toggle, badge, tagEjec),
    tarjetas, respaldo, info,
    el("div", { class: "pub-caja" },
      el("div", { class: "pub-paso" },
        el("div", { class: "pub-lbl" }, el("b", { text: "1 · " }), "Clip"),
        campoClip, clipInfo),
      el("div", { class: "pub-paso" },
        el("div", { class: "pub-lbl" }, el("b", { text: "2 · " }), "¿Para qué red? (elige explícitamente; no hay selección automática)"),
        selector.contenedor),
      el("div", { class: "pub-paso" },
        el("div", { class: "pub-lbl" }, el("b", { text: "3 · " }), "¿Cuándo sale?"),
        el("div", { class: "pub-seg" }, segBtns.ahora, segBtns.cola, segBtns.fecha),
        el("div", { class: "pub-fila" }, campoFecha)),
      resumen, avisos,
      el("div", { class: "pub-fila" }, btnConfirmar),
      msg),
    el("div", { class: "pub-caja" }, el("h3", { text: "Cola de publicación" }), colaWrap),
    el("div", { class: "pub-caja", "data-seccion": "calendario" }, el("h3", { text: "Calendario automático" }), calResumen, calWrap),
    el("div", { class: "pub-caja", "data-seccion": "bitacora" },
      el("div", { class: "pub-cab", style: "margin-bottom:6px" }, el("h3", { text: "Bitácora de publicaciones", style: "margin:0" }), btnDiag),
      bitResumen, bitFiltro, bitWrap)));

  // ---- helpers ----
  function clipId() { return String((obtenerClipId ? obtenerClipId() : campoClip.value) ?? "").trim(); }
  const tituloDe = (id) => { const i = id ? infoClip(id) : null; return i && i.titulo ? i.titulo : (id || "—"); };

  function estadosPorRed() {
    const salida = {};
    for (const r of REDES) salida[r.id] = viaDeRed(r.id, { conexiones, cookies: estado.cookiesRedes?.[r.id] });
    return salida;
  }

  function elegirModo(nuevo) {
    modo = nuevo;
    if (modo === "fecha" && !campoFecha.value) {
      const d = new Date(Date.now() + 3600000);
      d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5, 0, 0);
      campoFecha.value = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    }
    refrescarBotones();
  }

  function refrescarBotones() {
    for (const [k, b] of Object.entries(segBtns)) b.setAttribute("aria-pressed", String(k === modo));
    campoFecha.hidden = modo !== "fecha";
    const ahoraLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    campoFecha.min = ahoraLocal;

    const id = clipId();
    const redes = selector.seleccion();
    const porRed = estadosPorRed();
    const i = id ? infoClip(id) : null;
    clipInfo.className = "pub-clipinfo" + (i ? "" : " vacio");
    clipInfo.textContent = i
      ? [i.titulo, i.duracion ? `${Math.round(i.duracion)} s` : "", formatoTamano(i.bytes), i.enRedes?.instagram ? "ya en Instagram" : "", i.enRedes?.facebook ? "ya en Facebook" : ""].filter(Boolean).join(" · ")
      : (id ? `Clip ${id}` : "Elige un clip en la lista de arriba.");

    const v = validarEnvio({ clipId: id, redes, modo, fechaLocal: campoFecha.value, redesEstado: porRed, enRedes: i?.enRedes || {} });
    resumen.textContent = resumenEnvio({ redes, modo, fechaLocal: campoFecha.value, redesEstado: porRed });
    avisos.replaceChildren(...v.avisos.map((t) => el("li", { text: t })));
    btnConfirmar.textContent = modo === "ahora" ? "Publicar ahora" : modo === "fecha" ? "Programar" : "Poner en cola";
    btnConfirmar.disabled = ocupado || !v.ok;
  }

  function mostrar(texto, tipo = "") { msg.className = `pub-msg ${tipo}`; msg.textContent = texto; }

  // ---- pintado ----
  function pintarRedes() {
    const porRed = estadosPorRed();
    tarjetas.replaceChildren(...REDES.map((r) => {
      const e = porRed[r.id];
      return el("div", { class: `pub-redcard n-${e.nivel || "neutro"}`, title: e.detalle },
        el("span", { class: `pub-luz ${e.nivel}` }),
        el("div", {},
          el("b", { text: r.nombre }), el("span", { class: `pub-chip ${e.nivel}`, text: e.chip }),
          el("div", { class: "pub-sub", text: e.cuenta ? `${e.cuenta} · ${e.detalle}` : e.detalle })));
    }));
    respaldo.replaceChildren(el("summary", { text: "Respaldo con cookies (solo si falla la API)" }),
      ...REDES.map((r) => el("div", { text: `${r.nombre}: ${porRed[r.id].respaldo.texto}` })));
    if (errorConexiones) tarjetas.append(el("div", { class: "pub-sub", text: `No se pudo leer /api/connections/status: ${errorConexiones}` }));
    selector.marcarEstados(porRed);
  }

  function pintarCola() {
    const g = agruparCola(estado.cola);
    const ahora = Date.now();
    const filas = (lista, conAcciones) => lista.map((it) => {
      const c = cuandoSale(it, estado, ahora);
      const acciones = el("td", {});
      if (it.status === "queued" && it.id != null) acciones.append(el("button", { type: "button", class: "pub-btn peq", text: "Cancelar", onclick: () => cancelar(it.id) }));
      if (it.status === "failed" && it.id != null) acciones.append(el("button", { type: "button", class: "pub-btn peq", text: "Reintentar", onclick: () => reintentar(it.id) }));
      const err = it.error ? String(it.error.mensaje ?? it.error).slice(0, 140) : "";
      return el("tr", {},
        el("td", {}, tituloDe(it.clipId), el("small", { text: it.clipId ?? "" })),
        el("td", {}, it.redes.map((r) => el("span", { class: "pub-chip", text: nombreRed(r) }))),
        el("td", {}, el("span", { class: `pub-cuando ${c.clase}`, text: c.texto }), err && conAcciones ? el("small", { text: err }) : null),
        acciones);
    });
    const tabla = (lista) => el("table", {}, el("thead", {}, el("tr", {}, ["Clip", "Redes", "Cuándo sale", ""].map((t) => el("th", { text: t })))), el("tbody", {}, filas(lista, true)));

    const partes = [];
    partes.push(el("h3", { text: `En cola y programados (${g.pendientes.length})` }));
    partes.push(g.pendientes.length ? tabla(g.pendientes) : el("div", { class: "pub-vacio", text: "No hay nada en cola. Elige un clip, una red y cuándo sale en el formulario de arriba." }));
    if (g.problemas.length) { partes.push(el("h3", { text: `Con problemas (${g.problemas.length})`, style: "margin-top:14px" })); partes.push(tabla(g.problemas)); }
    if (g.recientes.length) {
      partes.push(el("details", { class: "pub-sec" }, el("summary", { text: `Publicados recientemente (${g.recientes.length})` }), tabla(g.recientes)));
    }
    colaWrap.replaceChildren(...partes);
  }

  function chipNivel(nivel, texto, title) {
    return el("span", { class: `pub-chip ${nivel || "neutro"}`, text: texto, ...(title ? { title } : {}) });
  }

  function esTurnoPublicado(t) {
  if (!t || typeof t !== "object") return false;
  const est = String(t.estado || t.status || "").toLowerCase();
  if (["publicado", "published", "completado", "done"].includes(est)) return true;
  if (t.publicado === true || t.published === true) return true;
  if (t.publicadoEn || t.publishedAt) return true;
  return false;
}

function textoEstadoDirecto(t) {
  if (esTurnoPublicado(t)) return "Publicado";
  const est = String(t?.estado || t?.status || "").toLowerCase();
  if (est === "programado" || t?.programado === true || t?.scheduled_publish_time || t?.scheduledAt || t?.hora) {
    return "Programado";
  }
  if (["sin_turno", "no_programado", "unscheduled", "sin_programar"].includes(est)) {
    return "No programado";
  }
  return "No publicado";
}

function pintarCalendario() {
  const cal = constancia.calendario;
  const zona = cal && cal.zona ? ` · hora ${cal.zona}` : "";
  calResumen.textContent = resumenCalendario(cal) + zona + (cal && cal.autoprogramar ? " · autoprogramación ACTIVA" : "");
  const diasActivos = (cal && Array.isArray(cal.porDia) ? cal.porDia : [])
    .map((dia) => ({
      ...dia,
      turnos: (Array.isArray(dia.turnos) ? dia.turnos : []).filter((t) => !esTurnoPublicado(t)),
    }))
    .filter((dia) => dia.turnos.length > 0);

  if (!cal || diasActivos.length === 0) {
    calWrap.replaceChildren(el("div", { class: "pub-vacio", text: "No hay turnos pendientes. Todo lo publicado se limpia automáticamente del cuadro." }));
    return;
  }
  const partes = [];
  for (const dia of diasActivos) {
    partes.push(el("div", { class: "pub-dia", text: etiquetaDia(dia.fecha) + ` · ${dia.turnos.length} ${dia.turnos.length === 1 ? "turno" : "turnos"}` }));
    partes.push(el("table", {}, [
      el("thead", {}, el("tr", {}, ["Turno", "Hora", "Clip", "Redes", "Código", "Estado"].map((t) => el("th", { text: t })))),
      el("tbody", {}, dia.turnos.map((t) => {
        const estadoLabel = textoEstadoDirecto(t);
        const horaTexto = t.hora || (t.scheduledAt || t.programadoPara ? new Date(t.scheduledAt || t.programadoPara).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "No programado");
        return el("tr", { "data-turno": t.turno }, [
          el("td", { text: "#" + t.turno }),
          el("td", { class: "pub-hora", text: horaTexto }),
          el("td", {}, tituloDe(t.clipId), el("small", { text: t.resumen || t.clipId || "" })),
          el("td", {}, t.redes.map((r) => el("span", { class: "pub-chip", text: nombreRed(r) }))),
          el("td", {}, t.publication_code ? el("span", { class: "pub-cod", title: t.publication_code, text: codigoCorto(t.publication_code) }) : "—"),
          el("td", {},
            el("span", { class: `pub-cuando ${t.estado === "vencido" ? "espera" : t.estado === "publicando" ? "ahora" : t.estado === "reintento" ? "espera" : "prog"}`, text: estadoLabel }),
            el("small", { text: etiquetaOrigen(t.origen) + (t.proyectado ? " (estimado)" : "") + (Number.isFinite(t.enMinutos) && t.estado === "programado" ? " · " + enRelativo(Date.parse(t.estimadoEn || t.scheduledAt)) : "") + (t.error ? " · " + String(t.error).slice(0, 80) : "") })
          )
        ]);
      }))
    ]));
  }
  calWrap.replaceChildren(...partes);
}

  function pintarFiltroBitacora() {
    const opciones = [["", "Todas"], ...REDES.filter((r) => r.id !== "tiktok").map((r) => [r.id, r.nombre])];
    bitFiltro.replaceChildren(...opciones.map(([id, nombre]) => el("button", {
      type: "button", class: "pub-segbtn", "aria-pressed": String(filtroRed === id), "data-filtro": id || "todas", text: nombre,
      onclick: () => { filtroRed = id; pintarBitacora(); },
    })));
  }

  function esRegistroClipInexistente(item) {
  if (!item || typeof item !== "object") return false;
  const texto = [
    item.estado,
    item.status,
    item.motivo,
    item.razon,
    item.error,
    item.detalle,
    item.mensaje,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return (
    texto.includes("no existe") ||
    texto.includes("fue eliminado") ||
    texto.includes("clip no disponible") ||
    texto.includes("no disponible")
  );
}

function pintarBitacora() {
  const bit = constancia.bitacora;
  const entradasOriginales = Array.isArray(bit?.filas) ? bit.filas : (Array.isArray(bit?.entradas) ? bit.entradas : []);
  const entradasLimpias = entradasOriginales.filter((x) => !esRegistroClipInexistente(x));
  if (bit && Array.isArray(bit.entradas)) {
    bit.entradas = entradasLimpias;
  }
  const bitActiva = bit ? { ...bit, entradas: entradasLimpias } : bit;
  bitResumen.textContent = resumenBitacora(bitActiva) + (bit && bit.zona ? ` · hora ${bit.zona}` : "");
  const lista = (Array.isArray(bitActiva?.entradas) ? bitActiva.entradas : [])
    .filter((x) => !filtroRed || String(x.red || "").toLowerCase() === String(filtroRed).toLowerCase());
  if (!lista.length) {
    bitWrap.replaceChildren(el("div", { class: "pub-vacio", text: "Sin registros activos (los clips inexistentes se limpian automáticamente)." }));
    return;
  }
  bitWrap.replaceChildren(el("table", {}, [
    el("thead", {}, el("tr", {}, ["Fecha", "Red", "Clip", "Estado", "Diagnóstico"].map((t) => el("th", { text: t })))),
    el("tbody", {}, lista.map((f) => {
      const diagnosticoDe = (fila) => {
  if (!fila || typeof fila !== 'object') return null;
  if (fila.diagnostico && typeof fila.diagnostico === 'object') return fila.diagnostico;
  return null;
};
const d = diagnosticoDe(f);
      const dg = d ? etiquetaDiagnostico(d.estado) : (f.estado === "publicado" ? etiquetaDiagnostico("") : null);
      return el("tr", {}, [
        el("td", { class: "pub-hora", text: fechaCorta(f.ts) }),
        el("td", {}, el("span", { class: "pub-chip", text: nombreRed(f.red) })),
        el("td", {}, tituloDe(f.clipId), el("small", { text: f.clipId || "" })),
        el("td", {}, el("span", { class: `pub-estado ${f.estado === "publicado" ? "ok" : f.estado === "error" ? "err" : "canc"}`, text: etiquetaEstado(f.estado) }), el("small", { text: (f.intentos > 1 ? `intento ${f.intentos} · ` : "") + (f.via || "") })),
        el("td", { class: "pub-diag" },
          dg ? el("span", { class: `pub-dg ${dg.cls}`, title: dg.titulo, text: dg.texto }) : null,
          dg && d && d.detalle ? el("small", { class: "pub-dg-sub", text: d.detalle }) : null,
          f.url ? el("a", { class: "pub-link", href: f.url, target: "_blank", rel: "noopener", text: "Ver publicación" }) : null,
          f.motivo ? el("small", { text: f.motivo }) : null
        )
      ]);
    }))
  ]));
}

  function pintar() {
    const on = !!estado.activo;
    badge.className = `pub-badge ${on ? "on" : "off"}`;
    badge.textContent = on ? "ACTIVO" : "DETENIDO";
    tagEjec.hidden = !estado.ejecutando;
    toggle.className = `pub-toggle ${on ? "on" : ""}`;
    toggle.textContent = on ? "Pausar Publicador" : "Encender Publicador";

    pintarRedes();
    const ritmo = resumenRitmo(estado).map((t, i) => el("span", { class: i === 0 ? (on ? "on" : "off") : "", text: t }));
    const extra = [];
    const m = estado.mongo || {};
    extra.push(el("span", { text: `MongoDB: ${m.conectado ? "conectado" : !m.configurado ? "sin URI (cola en archivo local)" : "sin conexión (cola en archivo local)"}` }));
    if (estado.ultimaEjecucion) extra.push(el("span", { text: `Última ejecución: ${fechaLegible(estado.ultimaEjecucion)} (${enRelativo(estado.ultimaEjecucion)})` }));
    if (estado.ultimoError) extra.push(el("span", { text: `Último error: ${typeof estado.ultimoError === "string" ? estado.ultimoError : (estado.ultimoError.mensaje ?? estado.ultimoError.message ?? "ver logs")}` }));
    info.replaceChildren(...ritmo, ...extra);
    pintarCola();
    pintarCalendario();
    pintarBitacora();
    refrescarBotones();
  }

  // ---- datos ----
  async function cargarConexiones(forzar = false) {
    try {
      conexiones = await api(base, "/api/connections/status" + (forzar ? "?refrescar=1" : ""));
      errorConexiones = null;
    } catch (e) {
      errorConexiones = e.message;     // sin datos nuevos se conserva el ultimo estado conocido: no se pinta en rojo por un fallo de red
    }
    pintarRedes();
    refrescarBotones();
  }

  async function verificarConexiones() {
    btnVerificar.disabled = true;
    btnVerificar.textContent = "Verificando…";
    await cargarConexiones(true);
    btnVerificar.disabled = false;
    btnVerificar.textContent = "Verificar conexiones";
  }

  // Calendario + bitacora salen del mismo estado del programador: un solo sondeo los mantiene sincronizados con la cola.
  async function cargarConstancia() {
    try {
      const r = await api(base, "/api/programador/constancia?limite=100");
      constancia = { calendario: r.calendario || null, bitacora: r.bitacora || null };
    } catch { /* se conserva lo ultimo conocido: un fallo de red no borra la bitacora */ }
  }

  async function actualizar() {
    try {
      const [nuevo] = await Promise.all([api(base, "/api/programador/cola"), cargarConstancia()]);
      estado = nuevo;
      pintar();
    } catch (e) { mostrar(`No se pudo leer el estado: ${e.message}`, "err"); }
    refrescarBotones();   // el clip elegido fuera del módulo (select del panel) también habilita/deshabilita los botones
  }

  async function conBloqueo(fn) {
    if (ocupado) return;
    ocupado = true; toggle.disabled = true; refrescarBotones();
    try { await fn(); } catch (e) { mostrar(e.message, "err"); }
    finally { ocupado = false; toggle.disabled = false; await actualizar(); }
  }

  function alternar() {
    return conBloqueo(async () => {
      const r = await api(base, `/api/programador/${estado.activo ? "pausar" : "activar"}`, { method: "POST" });
      estado = { ...estado, ...r };
      mostrar(r.activo ? "Publicador encendido." : "Publicador pausado.", "ok");
      pintar();
    });
  }

  function enviar() {
    const redes = selector.seleccion();
    const id = clipId();
    const i = id ? infoClip(id) : null;
    const v = validarEnvio({ clipId: id, redes, modo, fechaLocal: campoFecha.value, redesEstado: estadosPorRed(), enRedes: i?.enRedes || {} });
    if (!v.ok) return mostrar(v.errores.join(" "), "err");
    const accion = modo === "ahora" ? "publicar-ahora" : "programar";
    const cuerpo = { redes };
    if (modo === "fecha") cuerpo.fecha = new Date(campoFecha.value).toISOString();
    return conBloqueo(async () => {
      const r = await api(base, `/api/clips/${encodeURIComponent(id)}/${accion}`, { method: "POST", body: cuerpo });
      const lista = r.resultados || [];
      const malas = lista.filter((x) => !x.ok);
      const buenas = lista.filter((x) => x.ok);
      if (malas.length) {
        const detalle = malas.map((x) => `${x.etiqueta}: ${x.error}`).join(" | ");
        mostrar((buenas.length ? `Parcial — OK en ${buenas.map((x) => x.etiqueta).join(", ")}. Falló: ` : "Falló: ") + detalle, "err");
      } else if (accion === "publicar-ahora") {
        mostrar(`Publicado en ${buenas.map((x) => x.etiqueta).join(", ")}.`, "ok");
      } else {
        const lineas = buenas.map((x) => {
          const t = x.item && x.item.scheduledAt;
          return `${x.etiqueta}: ${t ? (modo === "fecha" ? "sale " : "entra a la cola · sale a partir de ") + fechaLegible(t) : "en cola"}`;
        });
        mostrar("Programado.\n" + lineas.join("\n"), "ok");
      }
    });
  }

  async function diagnosticarAhora() {
    btnDiag.disabled = true;
    btnDiag.textContent = "Verificando…";
    try {
      const r = await api(base, "/api/programador/diagnosticar", { method: "POST", body: {} });
      constancia = { calendario: r.calendario || constancia.calendario, bitacora: r.bitacora || constancia.bitacora };
      pintarCalendario();
      pintarBitacora();
      mostrar(r.diagnosticados ? `Verificadas ${r.diagnosticados} publicación(es) en las redes.` : "No había publicaciones por verificar.", "ok");
    } catch (e) {
      mostrar(e.message, "err");
    } finally {
      btnDiag.disabled = false;
      btnDiag.textContent = "Verificar ahora";
    }
  }

  function cancelar(id) {
    return conBloqueo(async () => {
      await api(base, `/api/programador/${encodeURIComponent(id)}/cancelar`, { method: "POST" });
      mostrar("Cancelado.", "ok");
    });
  }

  function reintentar(id) {
    return conBloqueo(async () => {
      await api(base, `/api/programador/${encodeURIComponent(id)}/reintentar`, { method: "POST" });
      mostrar("Vuelto a encolar.", "ok");
    });
  }

  function iniciarSondeo() {
    detenerSondeo();
    temporizador = setInterval(() => {
      if (document.hidden || ocupado) return;
      actualizar();
      vueltas += 1;
      if (vueltas % 4 === 0) cargarConexiones();   // el estado de Meta cambia poco: cada ~20 s y desde cache del servidor
    }, intervaloMs);
  }
  function detenerSondeo() { if (temporizador) clearInterval(temporizador); temporizador = null; }

  pintar();
  actualizar();
  cargarConexiones();
  iniciarSondeo();

  return {
    actualizar,
    refrescarBotones,
    seleccion: selector.seleccion,
    destruir() { detenerSondeo(); raiz.replaceChildren(); },
  };
}
