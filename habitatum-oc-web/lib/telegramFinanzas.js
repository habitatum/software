// ============================================================
// Bot de FINANZAS (Residente C automático) para proyectos todo costo.
//
// Flujo en el grupo de finanzas del proyecto:
//  1. Llega foto/PDF de factura, recibo o comprobante (con nota opcional).
//     - Nota con "CAJA MENOR" → gasto de caja menor (se acumula hasta el tope).
//     - Nota con "cap 7" / "capítulo 9.03" → fija el capítulo del presupuesto.
//  2. Gemini lee el documento y propone la OC (o el gasto). Se guarda como
//     borrador y el bot responde con el resumen y botones:
//        ✅ Confirmar · 📂 Capítulo · ❌ Descartar
//  3. Al confirmar, la base de datos crea la OC firmada por "Residente C"
//     (bot_crear_oc) o registra el gasto (bot_registrar_caja_menor), que al
//     alcanzar el tope genera la OC de legalización automáticamente.
// Comandos: /estado (caja menor acumulada) · /cerrarcaja (legalizar ya) · /ayuda
// ============================================================
import {
  telegramFetch, descargarArchivoTelegram, llamarGemini, parsearJSON, pesos, fechaColombia, escaparHTML, hayGemini,
} from './telegramComun';
import * as comun from './telegramComun';
import { generarReciboCajaMenor } from './reciboCajaMenor';

const RE_CAJA_MENOR = /caja\s*menor/i;
// "cap 7", "capítulo 7", "cap 19.09" o "ítem 19.09"
const RE_CAPITULO = /(?:\bcap(?:[íi]tulo)?|[íi]tem)\.?\s*(\d{1,2}(?:\.\d{1,2})?)/i;

// Concepto escrito por quien envía el soporte ("pago transporte madera"): la nota sin "cap 7"/"ítem 7.04",
// sin "CAJA MENOR" y sin valores en pesos. Manda sobre lo que lea la IA (los comprobantes de transferencia no
// dicen qué se pagó). Devuelve null si no queda texto útil.
export function conceptoDeNota(texto) {
  let t = String(texto || '')
    .replace(new RegExp(RE_CAPITULO.source, 'gi'), ' ')
    .replace(RE_CAJA_MENOR, ' ')
    .replace(/\$\s*[\d.,]+/g, ' ')
    .replace(/\b\d{1,3}(?:[.,]\d{3})+\b|\b\d{4,}\b/g, ' ')
    .replace(/\s+/g, ' ').replace(/^[\s,.;:\-–]+|[\s,.;:\-–]+$/g, '').trim();
  if (!/[a-záéíóúñ]{3,}/i.test(t)) return null;
  t = t.slice(0, 200);
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const AYUDA =
  '<b>Residente C · Finanzas</b>\n' +
  '• Envía la <b>foto o PDF de la factura</b> y creo la Orden de Compra.\n' +
  '• Si es un gasto pequeño o sin factura, escribe <b>CAJA MENOR</b> en la nota de la foto (o un mensaje como <i>CAJA MENOR 25000 transporte cap 7</i>).\n' +
  '• Caja menor <b>sin foto</b>: genero un <b>recibo de caja menor</b>. Indica a quién se le pagó (ej. <i>CAJA MENOR 120000 revisión citófono cap 5 a Giovanny CC 1036… Bancolombia ahorros</i>) o respóndeme el nombre cuando te lo pida.\n' +
  '• Para indicar el capítulo escribe <b>cap 7</b> (o el ítem: <b>ítem 19.09</b>) en la nota. Si no, lo sugiero yo. Al elegir el capítulo con 📂 puedes escoger su ítem o dejar <b>Todo el capítulo</b>.\n' +
  '• /estado → caja menor acumulada · /cerrarcaja → legalizar la caja menor ya.';

async function capitulosDelProyecto(supabase, proyectoId) {
  const { data: pres } = await supabase.from('presupuestos').select('id').eq('proyecto_id', proyectoId).maybeSingle();
  if (!pres) return [];
  const { data } = await supabase.from('presupuesto_capitulos').select('id, codigo, nombre, tipo_capitulo').eq('presupuesto_id', pres.id).order('orden');
  return data || [];
}

// En ADMINISTRACIÓN DELEGADA el control presupuestal solo cuenta OC imputadas a un ÍTEM del presupuesto,
// así que el bot trabaja por ítem; en TODO COSTO basta el capítulo.
async function contextoPresupuesto(supabase, proyectoId, modelo) {
  // ADMINISTRACIÓN DELEGADA: el bot NO imputa al presupuesto; el administrador imputa cada OC manualmente.
  if (modelo === 'ADMINISTRACION_DELEGADA') return { capitulos: [], items: [], porItem: false, sinImputacion: true };
  const capitulos = await capitulosDelProyecto(supabase, proyectoId);
  const porItem = false;
  let items = [];
  // Todo costo: el ítem es OPCIONAL. Al elegir el capítulo se ofrece su lista de ítems o "Todo el capítulo".
  if (capitulos.length) {
    const { data } = await supabase.from('presupuesto_items').select('id, codigo, descripcion, capitulo_id')
      .in('capitulo_id', capitulos.map((c) => c.id)).order('orden');
    items = data || [];
  }
  return { capitulos, items, porItem };
}

function listaPresupuesto(ctx) {
  if (ctx.sinImputacion) return 'capítulos: (no aplica, deja capitulo_codigo e item_codigo vacíos)';
  if (ctx.porItem && ctx.items.length) {
    return 'ítems del presupuesto (código = descripción):\n' +
      ctx.items.map((i) => `${i.codigo} = ${String(i.descripcion).slice(0, 70)}`).join('\n');
  }
  return 'capítulos del presupuesto:\n' + ctx.capitulos.map((c) => `${c.codigo} = ${c.nombre}`).join('\n');
}

// Destino presupuestal: la nota del usuario ("cap 7" / "19.09") manda; si no, la sugerencia de la IA.
function destinoPresupuesto(ctx, codigoNota, lectura) {
  if (ctx.sinImputacion) {
    return { capitulo_id: null, capitulo_codigo: null, capitulo_nombre: null, presupuesto_item_id: null, item_codigo: null, item_descripcion: null, sin_imputacion: true };
  }
  if (ctx.porItem) {
    const cod = (codigoNota && codigoNota.includes('.')) ? codigoNota : (lectura?.item_codigo || '');
    const it = ctx.items.find((i) => i.codigo === String(cod).trim());
    if (it) {
      const cap = ctx.capitulos.find((c) => c.id === it.capitulo_id);
      return { capitulo_id: cap?.id || null, capitulo_codigo: cap?.codigo || null, capitulo_nombre: cap?.nombre || null,
               presupuesto_item_id: it.id, item_codigo: it.codigo, item_descripcion: String(it.descripcion).slice(0, 80) };
    }
  }
  // Todo costo: si la nota trae un código de ítem ("7.04"), se imputa a ese ítem (y su capítulo).
  if (!ctx.porItem && codigoNota && codigoNota.includes('.')) {
    const it = (ctx.items || []).find((i) => i.codigo === String(codigoNota).trim());
    if (it) {
      const capI = ctx.capitulos.find((c) => c.id === it.capitulo_id);
      return { capitulo_id: capI?.id || null, capitulo_codigo: capI?.codigo || null, capitulo_nombre: capI?.nombre || null,
               presupuesto_item_id: it.id, item_codigo: it.codigo, item_descripcion: String(it.descripcion).slice(0, 80) };
    }
  }
  const cap = capituloPorCodigo(ctx.capitulos, codigoNota || lectura?.capitulo_codigo || lectura?.item_codigo);
  return { capitulo_id: cap?.id || null, capitulo_codigo: cap?.codigo || null, capitulo_nombre: cap?.nombre || null,
           presupuesto_item_id: null, item_codigo: null, item_descripcion: null };
}

function capituloPorCodigo(capitulos, codigo) {
  if (!codigo) return null;
  const c = String(codigo).trim().split('.')[0].replace(/^0+(?=\d)/, '');
  return capitulos.find((x) => String(x.codigo).replace(/^0+(?=\d)/, '') === c) || null;
}

// ---------- Lectura con IA ----------
function promptFactura(ctx, nota) {
  return (
    'Eres el residente de obra de una constructora colombiana y debes convertir una factura, recibo o comprobante ' +
    'de pago en una Orden de Compra. Lee el documento y responde SOLO un JSON con esta forma exacta:\n' +
    '{"es_documento_de_pago":true,"tipo_orden":"COMPRA|SERVICIO","proveedor_nombre":"","proveedor_nit":"",' +
    '"numero_factura":"","fecha":"YYYY-MM-DD","items":[{"descripcion":"","unidad":"","cantidad":1,"valor_unitario":0}],' +
    '"precios_incluyen_iva":false,"descuento":0,"iva_porcentaje":0,"total":0,"capitulo_codigo":"","item_codigo":"","concepto":"","sin_detalle":false}\n' +
    `Hoy es ${new Date().toISOString().slice(0, 10)}; si la fecha trae el año en dos dígitos (ej. 29/09/26), es 20xx. ` +
    'Reglas: valores numéricos sin puntos ni signos. "valor_unitario" tal como aparece en la factura. Si la factura ' +
    'discrimina IVA, pon iva_porcentaje (normalmente 19) y precios_incluyen_iva=false; si es un tiquete/recibo donde ' +
    'el precio ya trae el IVA incluido o no hay IVA, pon precios_incluyen_iva=true e iva_porcentaje=0. "total" es el ' +
    'valor final pagado. "tipo_orden": SERVICIO si es mano de obra, transporte, alquiler o servicio; si no, COMPRA. ' +
    '"concepto": resumen de 3 a 8 palabras; si quien lo envió escribió en la nota qué se pagó, usa esa nota como concepto. ' +
    '"sin_detalle": true si es un comprobante de transferencia, consignación o pago que NO dice qué se compró o pagó ' +
    '(en ese caso el único ítem lleva como descripción lo que diga la nota). ' +
    (ctx.porItem ? '"item_codigo": el código del ÍTEM del presupuesto que mejor corresponde (y "capitulo_codigo" su capítulo), elegido de estos ' : '"capitulo_codigo": el código del capítulo del presupuesto que mejor corresponde, elegido de estos ') +
    listaPresupuesto(ctx) +
    '\nSi el documento no es una factura/recibo/comprobante de pago, pon es_documento_de_pago=false.' +
    (nota ? `\nNota de quien lo envió: "${nota}"` : '')
  );
}

function promptCajaMenor(ctx, texto) {
  return (
    'Registra un gasto de CAJA MENOR de una obra en Colombia. Responde SOLO un JSON: ' +
    '{"valor":0,"concepto":"","fecha":"YYYY-MM-DD","capitulo_codigo":"","item_codigo":"","beneficiario_nombre":"","beneficiario_documento":"","beneficiario_cuenta":""}. ' +
    '"beneficiario_*": a quién se le pagó, su cédula o NIT y la cuenta o medio de pago (banco, tipo y número, Nequi…), SOLO si aparecen; si no, vacío. "valor" es el total pagado (número sin ' +
    'puntos). Hoy es ' + new Date().toISOString().slice(0, 10) + '; un año de dos dígitos (26) es 2026. "concepto": 3 a 8 palabras (qué se compró y a quién si se ve). "capitulo_codigo"' + (ctx.porItem ? ' e "item_codigo"' : '') + ' de estos ' +
    listaPresupuesto(ctx) +
    (texto ? `\nTexto de quien lo envió: "${texto}"` : '')
  );
}

// Ajusta ítems e impuesto para que la OC dé EXACTAMENTE el total pagado.
function cuadrarConTotal(l) {
  const items = (l.items || [])
    .map((i) => ({
      descripcion: String(i.descripcion || '').slice(0, 300) || 'Ítem',
      unidad: i.unidad || 'Un',
      cantidad: Number(i.cantidad) > 0 ? Number(i.cantidad) : 1,
      valor_unitario: Math.max(Number(i.valor_unitario) || 0, 0),
    }))
    .filter((i) => i.valor_unitario > 0);
  const total = Number(l.total) || 0;
  let descuento = Math.max(Number(l.descuento) || 0, 0);
  let iva = Number(l.iva_porcentaje) || 0;
  if (l.precios_incluyen_iva) iva = 0;
  const suma = () => items.reduce((a, i) => a + i.cantidad * i.valor_unitario, 0);
  const calcular = () => Math.round((suma() - descuento) * (1 + iva / 100) * 100) / 100;
  const nota = [];

  if (items.length === 0 && total > 0) items.push({ descripcion: l.concepto || 'Compra según factura', unidad: 'Glb', cantidad: 1, valor_unitario: total });
  if (total > 0 && Math.abs(calcular() - total) > 2 && iva > 0) {
    // Probar como "IVA incluido en los precios".
    const ivaPrevio = iva; iva = 0;
    if (Math.abs(calcular() - total) > 2) iva = ivaPrevio;
  }
  if (total > 0 && Math.abs(calcular() - total) > 2) {
    const dif = Math.round((total / (1 + iva / 100) + descuento - suma()) * 100) / 100;
    items.push({ descripcion: 'Ajuste para cuadrar con el total de la factura', unidad: 'Glb', cantidad: 1, valor_unitario: dif });
    nota.push(`Se agregó un ajuste de ${pesos(dif)} para que la OC cuadre con el total de la factura. Revisar.`);
  }
  return { items, descuento, iva_porcentaje: iva, total_calculado: calcular(), nota: nota.join(' ') };
}

// ---------- Resúmenes y botones ----------
function tecladoPrincipal(id, sinImputacion = false, pideBeneficiario = false, conCapitulo = false) {
  const botones = [{ text: '✅ Confirmar', callback_data: `c:${id}` }];
  if (!sinImputacion) botones.push({ text: '📂 Capítulo', callback_data: `k:${id}` });
  botones.push({ text: '❌ Descartar', callback_data: `x:${id}` });
  const filas = [botones];
  // Con capítulo ya elegido (por la IA o a mano): ir directo a sus ítems.
  if (!sinImputacion && conCapitulo) filas.push([{ text: '📌 Elegir ítem del capítulo', callback_data: `t:${id}` }]);
  if (pideBeneficiario) filas.unshift([{ text: '👤 Omitir beneficiario', callback_data: `o:${id}` }]);
  return { inline_keyboard: filas };
}

// 065: caja menor sin soporte y sin beneficiario (ni omitido) → hay que pedirlo antes de confirmar.
function pideBeneficiario(b) {
  return b.tipo === 'CAJA_MENOR' && !b.soporte_path && !b.datos?.beneficiario_nombre && !b.datos?.beneficiario_omitido;
}

// Lee la respuesta con el beneficiario: "Giovanny Pérez, CC 1.036.456.789, Bancolombia ahorros 123-456789-01".
function parsearBeneficiario(texto) {
  const partes = String(texto || '').split(/\n|,|;| - /).map((x) => x.trim()).filter(Boolean);
  const r = { beneficiario_nombre: '', beneficiario_documento: '', beneficiario_cuenta: '' };
  const RE_DOC = /^(?:c\.?\s?c\.?|nit|c[eé]dula|cc|ce)\b[\s.:#]*/i;
  const RE_CTA = /cuenta|ahorro|corriente|bancolombia|davivienda|bbva|banco|nequi|daviplata|bogot[aá]|occidente|av\s?villas|colpatria|scotiabank|caja social|transferencia|efectivo/i;
  for (const x of partes) {
    if (!r.beneficiario_documento && (RE_DOC.test(x) || (/^[\d.\-\s]{6,15}$/.test(x) && !RE_CTA.test(x)))) {
      r.beneficiario_documento = RE_DOC.test(x) ? x.replace(/^(c\.?\s?c\.?|cc)\b[\s.:#]*/i, 'CC ').replace(/^nit\b[\s.:#]*/i, 'NIT ').replace(/^c[eé]dula\b[\s.:#]*/i, 'CC ') : `CC ${x}`;
    } else if (RE_CTA.test(x)) {
      r.beneficiario_cuenta = r.beneficiario_cuenta ? `${r.beneficiario_cuenta} ${x}` : x;
    } else if (!r.beneficiario_nombre) {
      r.beneficiario_nombre = x;
    }
  }
  Object.keys(r).forEach((k) => { r[k] = r[k].slice(0, 120); });
  return r;
}

function tecladoCapitulos(id, capitulos) {
  const filas = [];
  for (let i = 0; i < capitulos.length; i += 2) {
    filas.push(capitulos.slice(i, i + 2).map((c) => ({
      text: `${c.codigo} · ${c.nombre}`.slice(0, 30),
      callback_data: `s:${id}:${c.codigo}`,
    })));
  }
  filas.push([{ text: '↩️ Volver', callback_data: `v:${id}` }]);
  return { inline_keyboard: filas };
}

function tecladoItems(id, items, todoCapitulo = false) {
  const filas = [];
  if (todoCapitulo) filas.push([{ text: '✅ Todo el capítulo (sin ítem)', callback_data: `a:${id}` }]);
  items.slice(0, 40).forEach((i) => filas.push([{
    text: `${i.codigo} · ${String(i.descripcion)}`.slice(0, 40),
    callback_data: `i:${id}:${i.codigo}`,
  }]));
  filas.push([{ text: '↩️ Capítulos', callback_data: `k:${id}` }]);
  return { inline_keyboard: filas };
}

function resumenBorrador(b) {
  const d = b.datos;
  let cap = d.sin_imputacion ? 'la asigna el administrador en la app'
    : d.capitulo_codigo ? `${d.capitulo_codigo} · ${escaparHTML(d.capitulo_nombre || '')}` : '⚠️ <b>sin capítulo</b> (toca 📂)';
  if (d.item_codigo) cap += `\nÍtem: <b>${escaparHTML(d.item_codigo)}</b> · ${escaparHTML(d.item_descripcion || '')}`;
  else if (d.capitulo_codigo && !d.sin_imputacion && !b.por_item) cap += ' <i>(todo el capítulo)</i>';
  else if (b.por_item) cap += '\n⚠️ <b>sin ítem del presupuesto</b> (toca 📂)';
  if (b.tipo === 'CAJA_MENOR') {
    // 065: sin foto ni PDF se genera un RECIBO DE CAJA MENOR; se pide el beneficiario antes de confirmar.
    const sinSoporte = !b.soporte_path;
    const benef = [d.beneficiario_nombre, d.beneficiario_documento].filter(Boolean).join(' · ');
    let lineaBenef = '';
    if (sinSoporte) {
      lineaBenef = benef
        ? `Beneficiario: <b>${escaparHTML(benef)}</b>${d.beneficiario_cuenta ? ` · ${escaparHTML(d.beneficiario_cuenta)}` : ''}\n`
        : d.beneficiario_omitido ? 'Beneficiario: <i>en blanco (se llena a mano en el recibo)</i>\n'
        : '👤 <b>¿A quién se le pagó?</b> Responde a ESTE mensaje con el nombre (y si quieres CC/NIT y cuenta), o toca <b>Omitir</b>.\n';
      lineaBenef += '📄 Sin foto: genero un <b>RECIBO DE CAJA MENOR</b> como soporte.\n';
    }
    return (
      '🧾 <b>Gasto de CAJA MENOR</b>\n' +
      `Concepto: ${escaparHTML(d.concepto)}\n` +
      `Valor: <b>${pesos(d.valor)}</b> · Fecha: ${d.fecha}\n` +
      `Capítulo: ${cap}\n` +
      lineaBenef +
      (b.remitente ? `Enviado por: ${escaparHTML(b.remitente)}\n` : '') +
      '\n¿Lo registro?'
    );
  }
  const lineas = (d.items || []).slice(0, 8).map((i) => `• ${escaparHTML(i.descripcion)} — ${i.cantidad} × ${pesos(i.valor_unitario)}`);
  if ((d.items || []).length > 8) lineas.push(`• … y ${(d.items || []).length - 8} ítems más`);
  return (
    `🧾 <b>Orden de Compra propuesta</b> (${d.tipo_orden === 'SERVICIO' ? 'servicio' : 'compra'})\n` +
    `Proveedor: <b>${escaparHTML(d.proveedor_nombre || 'Sin identificar')}</b>${d.proveedor_nit ? ` · NIT ${escaparHTML(d.proveedor_nit)}` : ''}\n` +
    `Factura: ${escaparHTML(d.numero_factura || '—')} · Fecha: ${d.fecha}\n` +
    (d.concepto ? `Concepto: <b>${escaparHTML(d.concepto)}</b>\n` : '') +
    lineas.join('\n') + '\n' +
    (Number(d.descuento) > 0 ? `Descuento: −${pesos(d.descuento)}\n` : '') +
    (Number(d.iva_porcentaje) > 0 ? `IVA ${d.iva_porcentaje}%\n` : '') +
    `<b>Total OC: ${pesos(d.total_calculado)}</b>${d.total_factura && Math.abs(d.total_factura - d.total_calculado) > 2 ? ` (factura: ${pesos(d.total_factura)})` : ''}\n` +
    `Capítulo: ${cap}\n` +
    (d.nota ? `⚠️ ${escaparHTML(d.nota)}\n` : '') +
    '\n¿Creo la OC?'
  );
}


const MENSAJE_SATURADO = (detalle) =>
  '⏳ <b>La IA de lectura (Gemini gratuito) está saturada en este momento.</b>\n' +
  'Guardé el documento. Toca <b>🔄 Reintentar</b> en un minuto y lo leo de nuevo, sin reenviarlo.' +
  (detalle ? `\n<i>${escaparHTML(detalle)}</i>` : '');

function tecladoReintentar(id) {
  return { inline_keyboard: [[
    { text: '🔄 Reintentar', callback_data: `r:${id}` },
    { text: '❌ Descartar', callback_data: `x:${id}` },
  ]] };
}

// Lee el documento con la IA y arma el borrador. No toca Telegram ni la base de datos.
async function leerDocumento(ctx, { texto, esCajaMenor, parteArchivo, fecha }) {
  const capNota = texto.match(RE_CAPITULO)?.[1] || null;
  // Con foto o PDF, la nota es el concepto del pago (en caja menor por texto, la IA separa valor y concepto).
  const conceptoNota = parteArchivo ? conceptoDeNota(texto) : null;
  const fallaIA = () => ({
    ok: false,
    reintentable: comun.geminiSaturado(),
    mensaje: comun.geminiSaturado()
      ? (comun.ultimoErrorGemini || '')
      : '❌ No pude leer el documento con la IA.\n<i>Detalle técnico: ' + escaparHTML(comun.ultimoErrorGemini || 'respuesta no válida') + '</i>',
  });
  // Fecha leída por la IA: se acepta solo si es coherente con la fecha del mensaje. Los recibos con
  // año de dos dígitos ("29/09/26") a veces se leen como otro año; si la fecha leída queda a más de
  // 90 días del envío (o en el futuro), se usa la fecha en que se envió el mensaje.
  const fechaValida = (f) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f || '')) return fecha;
    const dias = (new Date(fecha) - new Date(f)) / 86400000;
    return dias >= -1 && dias <= 90 ? f : fecha;
  };

  if (esCajaMenor) {
    const respuesta = await llamarGemini([{ text: promptCajaMenor(ctx, texto) }, ...(parteArchivo ? [parteArchivo] : [])], { json: true });
    if (!respuesta) return fallaIA();
    const lectura = parsearJSON(respuesta);
    if (!lectura || !(Number(lectura.valor) > 0)) {
      return { ok: false, mensaje: '❌ No pude identificar el valor del gasto. Escribe por ejemplo: <i>CAJA MENOR 25000 transporte cap 7</i>.' };
    }
    const destino = destinoPresupuesto(ctx, capNota, lectura);
    return {
      ok: true,
      tipo: 'CAJA_MENOR',
      datos: {
        valor: Math.round(Number(lectura.valor)),
        concepto: String(conceptoNota || lectura.concepto || 'Gasto de caja menor').slice(0, 200),
        fecha: fechaValida(lectura.fecha),
        beneficiario_nombre: String(lectura.beneficiario_nombre || '').slice(0, 120),
        beneficiario_documento: String(lectura.beneficiario_documento || '').slice(0, 40),
        beneficiario_cuenta: String(lectura.beneficiario_cuenta || '').slice(0, 120),
        ...destino,
      },
    };
  }

  const respuesta = await llamarGemini([{ text: promptFactura(ctx, texto) }, parteArchivo], { json: true });
  if (!respuesta) return fallaIA();
  const lectura = parsearJSON(respuesta);
  if (!lectura) return { ok: false, mensaje: '❌ La IA respondió, pero no en el formato esperado. Intenta reenviar el documento.' };
  if (lectura.es_documento_de_pago === false) {
    return { ok: false, mensaje: '🤔 Esto no parece una factura o comprobante de pago. Si es un gasto sin factura, reenvíalo con la nota <b>CAJA MENOR</b>.' };
  }
  // Comprobante de transferencia/pago sin detalle de lo comprado: el ítem toma el concepto de la nota.
  if (conceptoNota) {
    const its = Array.isArray(lectura.items) ? lectura.items : [];
    const generico = (d) => !String(d || '').trim() || /transferencia|consignaci[oó]n|comprobante|pago\b|env[ií]o de dinero|nequi|daviplata|bancolombia|transacci[oó]n/i.test(String(d));
    if (lectura.sin_detalle === true || its.length === 0 || (its.length === 1 && generico(its[0].descripcion))) {
      lectura.items = its.length ? [{ ...its[0], descripcion: conceptoNota }] : [];
      lectura.concepto = conceptoNota;
    }
  }
  const cuadre = cuadrarConTotal(lectura);
  const destino = destinoPresupuesto(ctx, capNota, lectura);
  return {
    ok: true,
    tipo: 'OC',
    datos: {
      tipo_orden: lectura.tipo_orden === 'SERVICIO' ? 'SERVICIO' : 'COMPRA',
      proveedor_nombre: String(lectura.proveedor_nombre || '').slice(0, 200),
      proveedor_nit: String(lectura.proveedor_nit || '').slice(0, 30),
      numero_factura: String(lectura.numero_factura || '').slice(0, 60),
      fecha: fechaValida(lectura.fecha),
      concepto: String(conceptoNota || lectura.concepto || '').slice(0, 200),
      items: cuadre.items,
      descuento: cuadre.descuento,
      iva_porcentaje: cuadre.iva_porcentaje,
      total_factura: Number(lectura.total) || null,
      total_calculado: cuadre.total_calculado,
      nota: cuadre.nota || null,
      ...destino,
    },
  };
}

// ---------- Mensajes ----------
export async function procesarMensajeFinanzas(supabase, mensaje, proyecto, threadId = null) {
  const chatId = String(mensaje.chat.id);
  const texto = (mensaje.caption || mensaje.text || '').trim();
  const remitente = [mensaje.from?.first_name, mensaje.from?.last_name].filter(Boolean).join(' ') || mensaje.from?.username || null;
  const responder = (html, extra = {}) =>
    telegramFetch('sendMessage', { chat_id: chatId, text: html, parse_mode: 'HTML', reply_to_message_id: mensaje.message_id, ...(threadId ? { message_thread_id: threadId } : {}), ...extra });

  // Comandos
  const comando = (mensaje.text || '').split(/[\s@]/)[0].toLowerCase();
  if (comando === '/ayuda' || comando === '/start' || comando === '/help') return responder(AYUDA);
  if (comando === '/estado') {
    const { data: g } = await supabase.from('caja_menor_gastos').select('valor').eq('proyecto_id', proyecto.id).is('oc_id', null);
    const acum = (g || []).reduce((a, x) => a + Number(x.valor), 0);
    return responder(`💰 Caja menor por legalizar: <b>${pesos(acum)}</b> de ${pesos(proyecto.tope_caja_menor)} (${(g || []).length} gastos).`);
  }
  if (comando === '/cerrarcaja') {
    const { data, error } = await supabase.rpc('legalizar_caja_menor', { p_proyecto: proyecto.id });
    if (error) return responder('❌ No pude legalizar la caja menor: ' + escaparHTML(error.message));
    if (!data?.legalizada) return responder('No hay gastos de caja menor por legalizar.');
    return responder(`✅ Caja menor legalizada en la <b>${data.folio}</b>: ${data.gastos} gastos por ${pesos(data.total)}.`);
  }

  const esCajaMenor = RE_CAJA_MENOR.test(texto);
  const foto = mensaje.photo?.length ? mensaje.photo[mensaje.photo.length - 1] : null;
  const doc = mensaje.document;
  const esImagenDoc = doc && /^image\//.test(doc.mime_type || '');
  const esPDF = doc && doc.mime_type === 'application/pdf';
  const esExcel = doc && /sheet|excel/.test(doc.mime_type || '');

  if (esExcel) {
    return responder('📊 Los cortes de obra en Excel se generan desde la app (módulo de cortes). Por aquí envíame facturas o recibos en foto o PDF.');
  }
  // 065: respuesta al mensaje del bot con el beneficiario de un gasto de caja menor sin soporte.
  if (mensaje.text && !esCajaMenor && mensaje.reply_to_message?.message_id) {
    const { data: bb } = await supabase.from('telegram_borradores').select('*')
      .eq('chat_id', chatId).eq('bot_mensaje_id', mensaje.reply_to_message.message_id).eq('estado', 'PENDIENTE').eq('tipo', 'CAJA_MENOR').maybeSingle();
    if (bb && !bb.soporte_path) {
      const benef = parsearBeneficiario(mensaje.text);
      if (!benef.beneficiario_nombre) return responder('No entendí el nombre. Responde así: <i>Giovanny Pérez, CC 1036456789, Bancolombia ahorros 123-456789-01</i>');
      const datos = { ...bb.datos, ...benef, beneficiario_omitido: false };
      await supabase.from('telegram_borradores').update({ datos }).eq('id', bb.id);
      const ctxB = await contextoPresupuesto(supabase, proyecto.id, proyecto.modelo_contratacion);
      await telegramFetch('editMessageText', {
        chat_id: chatId, message_id: bb.bot_mensaje_id, parse_mode: 'HTML',
        text: resumenBorrador({ ...bb, datos, por_item: ctxB.porItem }), reply_markup: tecladoPrincipal(bb.id, ctxB.sinImputacion, false, !!datos?.capitulo_id),
      });
      return;
    }
  }
  // Mensajes de texto que no son caja menor: conversación normal del grupo, se ignoran.
  if (!foto && !esImagenDoc && !esPDF && !(esCajaMenor && mensaje.text)) return;

  if (!hayGemini()) return responder('⚠️ La lectura automática no está configurada (falta GEMINI_API_KEY en Vercel).');

  const aviso = await responder(esCajaMenor ? '⏳ Registrando gasto de caja menor…' : '⏳ Leyendo el documento…');
  const avisoId = aviso?.result?.message_id;
  const editar = (html, markup) =>
    telegramFetch('editMessageText', { chat_id: chatId, message_id: avisoId, text: html, parse_mode: 'HTML', ...(markup ? { reply_markup: markup } : {}) });

  try {
    const ctx = await contextoPresupuesto(supabase, proyecto.id, proyecto.modelo_contratacion);
    const fecha = fechaColombia(mensaje.date);

    // Soporte (foto o PDF) a Storage privado.
    let soportePath = null;
    let parteArchivo = null;
    const archivoId = foto?.file_id || doc?.file_id;
    if (archivoId) {
      const archivo = await descargarArchivoTelegram(archivoId);
      if (archivo) {
        const mime = esPDF ? 'application/pdf' : (doc?.mime_type || 'image/jpeg');
        const ext = esPDF ? 'pdf' : (mime.split('/')[1] || 'jpg').replace('jpeg', 'jpg');
        soportePath = `${proyecto.id}/${fecha.slice(0, 7)}/${mensaje.message_id}.${ext}`;
        await supabase.storage.from('soportes-oc').upload(soportePath, archivo.buffer, { contentType: mime, upsert: true });
        parteArchivo = { inline_data: { mime_type: mime, data: archivo.buffer.toString('base64') } };
      }
    }

    const r = await leerDocumento(ctx, { texto, esCajaMenor, parteArchivo, fecha });
    if (!r.ok && !r.reintentable) return editar(r.mensaje);
    if (!r.ok) {
      // Gemini saturado: se guarda la foto y se ofrece reintentar con un toque.
      const { data: pend, error: errP } = await supabase.from('telegram_borradores').insert({
        proyecto_id: proyecto.id, chat_id: chatId, tipo: esCajaMenor ? 'CAJA_MENOR' : 'OC',
        datos: { lectura_pendiente: true, texto, fecha, mime: parteArchivo?.inline_data?.mime_type || null },
        soporte_path: soportePath, remitente, mensaje_id: mensaje.message_id, bot_mensaje_id: avisoId,
      }).select().single();
      if (errP) throw errP;
      return editar(MENSAJE_SATURADO(r.mensaje), tecladoReintentar(pend.id));
    }
    const { tipo, datos } = r;
    const { data: borrador, error } = await supabase.from('telegram_borradores').insert({
      proyecto_id: proyecto.id, chat_id: chatId, tipo, datos, soporte_path: soportePath, remitente,
      mensaje_id: mensaje.message_id, bot_mensaje_id: avisoId,
    }).select().single();
    if (error) throw error;
    await editar(resumenBorrador({ ...borrador, por_item: ctx.porItem }), tecladoPrincipal(borrador.id, ctx.sinImputacion, pideBeneficiario(borrador), !!borrador.datos?.capitulo_id));
  } catch (e) {
    console.error('Bot finanzas:', e);
    await editar('❌ Ocurrió un error procesando el documento: ' + escaparHTML(e.message || String(e)));
  }
}

// ---------- Botones ----------
export async function procesarCallbackFinanzas(supabase, cb) {
  const [accion, id, extra] = String(cb.data || '').split(':');
  const chatId = String(cb.message?.chat?.id || '');
  const msgId = cb.message?.message_id;
  const contestar = (texto) => telegramFetch('answerCallbackQuery', { callback_query_id: cb.id, ...(texto ? { text: texto } : {}) });
  const editar = (html, markup) =>
    telegramFetch('editMessageText', { chat_id: chatId, message_id: msgId, text: html, parse_mode: 'HTML', ...(markup ? { reply_markup: markup } : {}) });

  const { data: b } = await supabase.from('telegram_borradores').select('*').eq('id', id).maybeSingle();
  if (!b || b.chat_id !== chatId) return contestar('Este registro ya no existe.');
  if (b.estado !== 'PENDIENTE') {
    // Si el mensaje quedó sin actualizar (p. ej. Telegram no respondió al confirmar), se deja con el resultado.
    if (b.estado === 'CONFIRMADO' && accion === 'c') {
      const base = resumenBorrador(b).replace(/\n\n¿(Creo la OC|Lo registro)\?$/, '');
      if (b.tipo === 'CAJA_MENOR') {
        const { data: g } = await supabase.from('caja_menor_gastos').select('proyecto_id, recibo_folio').eq('borrador_id', id).maybeSingle();
        if (g) {
          const [{ data: pend }, { data: pr }] = await Promise.all([
            supabase.from('caja_menor_gastos').select('valor').eq('proyecto_id', g.proyecto_id).is('oc_id', null),
            supabase.from('proyectos').select('tope_caja_menor').eq('id', g.proyecto_id).single(),
          ]);
          const acum = (pend || []).reduce((a, x) => a + Number(x.valor), 0);
          await editar(base + `\n\n✅ Registrado en caja menor${g.recibo_folio ? ` (recibo <b>${g.recibo_folio}</b>)` : ''}. Caja menor por legalizar: <b>${pesos(acum)}</b> de ${pesos(pr?.tope_caja_menor)}.`);
        }
      } else {
        const { data: oc } = await supabase.from('ordenes_compra').select('folio').eq('id', b.datos?.oc_id || '00000000-0000-0000-0000-000000000000').maybeSingle();
        await editar(base + `\n\n✅ Ya registrado${oc?.folio ? ` en la <b>${oc.folio}</b>` : ''}.`);
      }
    }
    return contestar(b.estado === 'CONFIRMADO' ? 'Ya fue registrado.' : 'Ya fue descartado.');
  }

  const quien = cb.from?.first_name || cb.from?.username || 'alguien';

  if (b.datos?.lectura_pendiente) {
    if (accion === 'x') {
      await supabase.from('telegram_borradores').update({ estado: 'DESCARTADO' }).eq('id', id);
      await contestar('Descartado');
      return editar(`❌ <i>Documento descartado por ${escaparHTML(quien)}.</i>`);
    }
    if (accion !== 'r') return contestar('Primero toca 🔄 Reintentar');
    await contestar('Leyendo de nuevo…');
    await editar('⏳ Leyendo el documento de nuevo…');
    let parteArchivo = null;
    if (b.soporte_path) {
      const { data: blob } = await supabase.storage.from('soportes-oc').download(b.soporte_path);
      if (blob) parteArchivo = { inline_data: { mime_type: b.datos.mime || blob.type || 'image/jpeg', data: Buffer.from(await blob.arrayBuffer()).toString('base64') } };
    }
    const { data: pr } = await supabase.from('proyectos').select('modelo_contratacion').eq('id', b.proyecto_id).single();
    const ctxR = await contextoPresupuesto(supabase, b.proyecto_id, pr?.modelo_contratacion);
    const r = await leerDocumento(ctxR, {
      texto: b.datos.texto || '', esCajaMenor: b.tipo === 'CAJA_MENOR', parteArchivo, fecha: b.datos.fecha || fechaColombia(),
    });
    if (!r.ok && r.reintentable) return editar(MENSAJE_SATURADO(r.mensaje), tecladoReintentar(id));
    if (!r.ok) {
      await supabase.from('telegram_borradores').update({ estado: 'DESCARTADO' }).eq('id', id);
      return editar(r.mensaje);
    }
    const actualizado = { ...b, tipo: r.tipo, datos: r.datos };
    await supabase.from('telegram_borradores').update({ tipo: r.tipo, datos: r.datos }).eq('id', id);
    return editar(resumenBorrador({ ...actualizado, por_item: ctxR.porItem }), tecladoPrincipal(id, ctxR.sinImputacion, pideBeneficiario(actualizado), !!actualizado.datos?.capitulo_id));
  }
  const { data: proyecto } = await supabase.from('proyectos').select('id, tope_caja_menor, modelo_contratacion').eq('id', b.proyecto_id).single();
  const ctx = await contextoPresupuesto(supabase, b.proyecto_id, proyecto?.modelo_contratacion);
  const capitulos = ctx.capitulos;
  b.por_item = ctx.porItem;

  if (accion === 'x') {
    await supabase.from('telegram_borradores').update({ estado: 'DESCARTADO' }).eq('id', id);
    await contestar('Descartado');
    return editar(resumenBorrador(b).replace(/\n\n¿(Creo la OC|Lo registro)\?$/, '') + `\n\n❌ <i>Descartado por ${escaparHTML(quien)}</i>`);
  }
  if (accion === 'k') { await contestar(); return editar(resumenBorrador(b) + '\n\n📂 Elige el capítulo:', tecladoCapitulos(id, capitulos)); }
  if (accion === 'v') { await contestar(); return editar(resumenBorrador(b), tecladoPrincipal(id, ctx.sinImputacion, pideBeneficiario(b), !!b.datos.capitulo_id)); }
  // Ítems del capítulo ya elegido (todo costo), con la opción de dejarlo en todo el capítulo.
  if (accion === 't') {
    if (!b.datos.capitulo_id) { await contestar(); return editar(resumenBorrador(b) + '\n\n📂 Elige el capítulo:', tecladoCapitulos(id, capitulos)); }
    await contestar();
    return editar(resumenBorrador(b) + '\n\n📌 Elige el ítem del presupuesto o deja todo el capítulo:',
      tecladoItems(id, ctx.items.filter((i) => i.capitulo_id === b.datos.capitulo_id), true));
  }
  if (accion === 'a') {
    const datos = { ...b.datos, presupuesto_item_id: null, item_codigo: null, item_descripcion: null };
    await supabase.from('telegram_borradores').update({ datos }).eq('id', id);
    await contestar(`Todo el capítulo ${datos.capitulo_codigo || ''}`);
    return editar(resumenBorrador({ ...b, datos }), tecladoPrincipal(id, false, pideBeneficiario({ ...b, datos }), true));
  }
  if (accion === 'o') {
    const datos = { ...b.datos, beneficiario_omitido: true };
    await supabase.from('telegram_borradores').update({ datos }).eq('id', id);
    await contestar('Beneficiario en blanco');
    return editar(resumenBorrador({ ...b, datos }), tecladoPrincipal(id, ctx.sinImputacion, false, !!datos.capitulo_id));
  }
  if (accion === 's') {
    const cap = capituloPorCodigo(capitulos, extra);
    if (!cap) return contestar('Capítulo no encontrado');
    const datos = { ...b.datos, capitulo_id: cap.id, capitulo_codigo: cap.codigo, capitulo_nombre: cap.nombre };
    if (ctx.porItem) {
      // Administración delegada: después del capítulo se elige el ítem.
      Object.assign(datos, { presupuesto_item_id: null, item_codigo: null, item_descripcion: null });
      await supabase.from('telegram_borradores').update({ datos }).eq('id', id);
      await contestar(`Capítulo ${cap.codigo}`);
      return editar(resumenBorrador({ ...b, datos }) + '\n\n📌 Elige el ítem del presupuesto:', tecladoItems(id, ctx.items.filter((i) => i.capitulo_id === cap.id)));
    }
    // Todo costo: al elegir el capítulo se ofrece su lista de ítems o "Todo el capítulo".
    Object.assign(datos, { presupuesto_item_id: null, item_codigo: null, item_descripcion: null });
    await supabase.from('telegram_borradores').update({ datos }).eq('id', id);
    await contestar(`Capítulo ${cap.codigo}`);
    const delCapitulo = ctx.items.filter((i) => i.capitulo_id === cap.id);
    if (!delCapitulo.length) return editar(resumenBorrador({ ...b, datos }), tecladoPrincipal(id, false, pideBeneficiario({ ...b, datos }), false));
    return editar(resumenBorrador({ ...b, datos }) + '\n\n📌 Elige el ítem del presupuesto o deja todo el capítulo:', tecladoItems(id, delCapitulo, true));
  }
  if (accion === 'i') {
    const it = ctx.items.find((x) => x.codigo === extra);
    if (!it) return contestar('Ítem no encontrado');
    const cap = capitulos.find((c) => c.id === it.capitulo_id);
    const datos = { ...b.datos, capitulo_id: cap?.id || null, capitulo_codigo: cap?.codigo || null, capitulo_nombre: cap?.nombre || null,
                    presupuesto_item_id: it.id, item_codigo: it.codigo, item_descripcion: String(it.descripcion).slice(0, 80) };
    await supabase.from('telegram_borradores').update({ datos }).eq('id', id);
    await contestar(`Ítem ${it.codigo}`);
    return editar(resumenBorrador({ ...b, datos }), tecladoPrincipal(id, false, pideBeneficiario({ ...b, datos }), true));
  }
  if (accion === 'c') {
    if (!b.datos.capitulo_id && !ctx.sinImputacion) {
      await contestar('Primero elige el capítulo');
      return editar(resumenBorrador(b) + '\n\n📂 Elige el capítulo:', tecladoCapitulos(id, capitulos));
    }
    if (ctx.porItem && !b.datos.presupuesto_item_id) {
      await contestar('Primero elige el ítem del presupuesto');
      return editar(resumenBorrador(b) + '\n\n📌 Elige el ítem del presupuesto:', tecladoItems(id, ctx.items.filter((i) => i.capitulo_id === b.datos.capitulo_id)));
    }
    if (pideBeneficiario(b)) {
      await contestar('Primero indica el beneficiario o toca Omitir');
      return editar(resumenBorrador(b), tecladoPrincipal(id, ctx.sinImputacion, true));
    }
    const base = resumenBorrador(b).replace(/\n\n¿(Creo la OC|Lo registro)\?$/, '');
    if (b.tipo === 'OC') {
      const { data, error } = await supabase.rpc('bot_crear_oc', { p_borrador: id });
      if (error) { await contestar('Error'); return editar(base + '\n\n❌ No se pudo crear la OC: ' + escaparHTML(error.message)); }
      if (data?.duplicado) { await contestar('Factura duplicada'); return editar(base + `\n\n⚠️ Esta factura ya está registrada en la <b>${data.folio}</b>. No se creó otra OC.`); }
      await contestar(`${data.folio} creada`);
      return editar(base + `\n\n✅ <b>${data.folio}</b> creada por Residente C · ${pesos(data.total)} · confirmó ${escaparHTML(quien)}`);
    }
    const { data, error } = await supabase.rpc('bot_registrar_caja_menor', { p_borrador: id });
    if (error) { await contestar('Error'); return editar(base + '\n\n❌ No se pudo registrar: ' + escaparHTML(error.message)); }
    await contestar('Registrado');
    const leg = data?.legalizacion;
    // 065: sin soporte → se genera el recibo de caja menor y queda como soporte del gasto.
    let lineaRecibo = '';
    if (data?.recibo_folio && data?.gasto_id) {
      try {
        await generarReciboCajaMenor({ lectura: supabase, servicio: supabase, gastoId: data.gasto_id });
        lineaRecibo = `\n📄 Recibo <b>${data.recibo_folio}</b> generado como soporte (se ve en la app y en el PDF de la legalización).`;
      } catch (e) {
        console.error('Recibo caja menor:', e);
        lineaRecibo = `\n⚠️ El gasto quedó registrado, pero no pude generar el recibo ${data.recibo_folio}. Genéralo desde la app (Caja menor → Generar recibo).`;
      }
    }
    return editar(
      base + `\n\n✅ Registrado por ${escaparHTML(quien)}. Caja menor acumulada: <b>${pesos(data.acumulado)}</b> de ${pesos(data.tope)}.` + lineaRecibo +
      (leg?.legalizada ? `\n📑 Se alcanzó el tope: caja menor legalizada en la <b>${leg.folio}</b> (${leg.gastos} gastos, ${pesos(leg.total)}).` : '')
    );
  }
  return contestar();
}
