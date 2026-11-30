// Lógica de "cortes" de control presupuestal: cada corte es una foto
// congelada de lo ejecutado en un periodo (normalmente mensual, para la
// reunión de seguimiento de costos con el cliente). El periodo se define por
// la fecha de la Orden de Compra (oc.fecha): fecha_desde = día siguiente al
// fecha_hasta del corte anterior (o sin límite inferior para el Corte 1),
// fecha_hasta = fecha de cierre elegida por el usuario.
//
// Una vez cerrado, un corte NO se recalcula: sus valores (presupuesto_corte_items,
// presupuesto_corte_ocs y anticipos_pendientes) quedan fijos para siempre.
//
// Desde la migración 046 el corte en curso lo calcula la base de datos
// (corte_control_en_curso) como "lo vivo − lo ya congelado", línea por línea:
//   · NUEVO: líneas que nunca entraron a un corte (OC con fecha ≤ cierre).
//   · AJUSTE: líneas de OC ya cortadas cuyo valor cambió (con su motivo).
// Así la suma de los cortes siempre cuadra con el ejecutado vivo. El cierre lo
// hace cerrar_corte_control() en una sola transacción (solo admin), y las OC
// de un corte cerrado quedan blindadas en la base de datos.

// Construye, a partir de los capítulos/ítems ya cargados en la página, un
// mapa presupuesto_item_id -> { codigo, descripcion, capituloCodigo } para
// poder denormalizar el detalle de cada corte sin otra consulta.
export function mapaItemsPresupuesto(capitulos) {
  const mapa = {};
  (capitulos || []).forEach((cap) => {
    (cap.presupuesto_items || []).forEach((it) => {
      mapa[it.id] = { codigo: it.codigo, descripcion: it.descripcion, capituloCodigo: cap.codigo };
    });
  });
  return mapa;
}

// Trae las Órdenes de Compra vigentes del proyecto para la pestaña "Órdenes
// de Compra" de un corte. Se lee de la vista calculada (total, neto a pagar,
// estado, contrato) y se marca la imputación completa (✓).
//
// Desde el 29/10/2026 la pestaña lista las OC según el corte en que
// REALMENTE entraron sus líneas, no según su fecha (caso OC-02-0071: fecha
// 05/10, registrada el 09/10 después de cerrar el Corte 2 el 06/10; entró al
// Corte 3 pero la pestaña la buscaba por fecha en el Corte 2):
//   · OC con líneas en un corte cerrado (tipo NORMAL) → solo en ese corte.
//   · OC con líneas NUEVO en el corte en curso → solo en el corte en curso.
//   · OC sin líneas en ningún corte (anticipos, sin imputar) → por su fecha,
//     en el rango (fechaDesde, fechaHasta], como antes.
// Las líneas AJUSTE no mueven la OC: sigue en el corte donde entró.
// opciones: { numeroCorte (null = corte en curso), corteDeOC (Map oc → número
// de corte cerrado), idsEnCurso (Set de OC con líneas NUEVO en curso) }.
// Sin opciones, se comporta como antes (solo por fecha).
export async function obtenerOCsEnRango(supabase, proyectoId, fechaDesde, fechaHasta, opciones = null) {
  let consulta = supabase
    .from('v_ordenes_compra_calculadas')
    .select('id, folio, fecha, subtotal, subtotal_items, valor_iva, valor_aiu, descuento, valor_retenido, devolucion_retenido, total, neto_a_pagar, estado, tipo_pago, proveedores(nombre), contratos(numero_contrato)')
    .eq('proyecto_id', proyectoId)
    .neq('estado', 'ANULADA')
    .lte('fecha', fechaHasta)
    .order('fecha', { ascending: false });
  // Con opciones se trae todo hasta fechaHasta: una OC del corte puede tener
  // fecha anterior al inicio del periodo (registrada tarde).
  if (fechaDesde && !opciones) consulta = consulta.gt('fecha', fechaDesde);
  const { data, error } = await consulta;
  if (error) throw error;
  let ocs = data || [];
  if (opciones) {
    const { numeroCorte = null, corteDeOC = new Map(), idsEnCurso = new Set() } = opciones;
    const desde = fechaDesde ? String(fechaDesde).slice(0, 10) : null;
    ocs = ocs.filter((o) => {
      if (corteDeOC.has(o.id)) return corteDeOC.get(o.id) === numeroCorte;
      if (idsEnCurso.has(o.id)) return numeroCorte == null;
      return !desde || String(o.fecha).slice(0, 10) > desde;
    });
  }

  // Igual que en la pantalla de Órdenes de Compra: una OC queda "totalmente
  // imputada" cuando CADA uno de sus ítems tiene asignaciones al presupuesto
  // cuyo porcentaje suma 100% (ver calcularImputacionCompleta más abajo).
  // Se anota aquí, en cada fila, para que la pestaña "Órdenes de Compra" del
  // Excel pueda mostrar el mismo check ✓ que ve el usuario en pantalla.
  const mapaImputacion = await calcularImputacionCompleta(supabase, ocs.map((o) => o.id));
  ocs.forEach((o) => { o.imputacion_completa = mapaImputacion[o.id] || false; });
  return ocs;
}

// Réplica exacta de la lógica de app/ordenes-compra/page.js: una OC queda
// "totalmente imputada" cuando tiene ítems Y CADA ítem tiene asignaciones al
// presupuesto (items_oc_presupuesto) cuyo porcentaje suma >= 99.99%.
async function calcularImputacionCompleta(supabase, ordenIds) {
  if (!ordenIds || ordenIds.length === 0) return {};
  const { data: itemsData, error } = await supabase
    .from('items_oc')
    .select('orden_compra_id, items_oc_presupuesto(porcentaje)')
    .in('orden_compra_id', ordenIds);
  if (error) throw error;
  const itemsPorOC = {};
  (itemsData || []).forEach((it) => {
    if (!itemsPorOC[it.orden_compra_id]) itemsPorOC[it.orden_compra_id] = [];
    itemsPorOC[it.orden_compra_id].push(it);
  });
  const mapa = {};
  ordenIds.forEach((id) => {
    const itemsDeEstaOC = itemsPorOC[id] || [];
    mapa[id] = itemsDeEstaOC.length > 0 && itemsDeEstaOC.every((it) => {
      const suma = (it.items_oc_presupuesto || []).reduce((acc, a) => acc + Number(a.porcentaje || 0), 0);
      return suma >= 99.99;
    });
  });
  return mapa;
}

// Valor realmente ejecutado de un ítem de OC: su subtotal (cantidad × valor
// unitario) más la parte proporcional que le corresponde del IVA + AIU menos
// el Descuento y la Retención neta (retenido - devolución) de ESA orden
// completa, repartido según el peso de ese ítem dentro del subtotal_items de
// la orden (la misma proporción que ya se muestra en la columna "% Orden" del
// detalle de cada OC). Así, la suma de los ítems de una OC siempre coincide
// exactamente con el Total de esa OC, y el Ejecutado del Presupuesto (este
// archivo, para los cortes/Excel) cuadra con el Ejecutado que ya muestra la
// pantalla de Presupuesto (v_presupuesto_ejecutado en la base de datos).
function valorEjecutadoItem(item, oc) {
  const subtotalItem = Number(item.cantidad || 0) * Number(item.valor_unitario || 0);
  // OJO: el prorrateo es sobre subtotal_items (la suma cruda de los ítems de
  // la orden), NO sobre subtotal (que en una orden ANTICIPO con % ya viene
  // reducido) — igual que v_presupuesto_ejecutado desde la migración 023.
  // Usar subtotal aquí infla el ejecutado de una orden ANTICIPO con % y
  // descuadra el Excel contra la pantalla de Presupuesto.
  const subtotalOC = Number(oc?.subtotal_items || 0);
  if (!oc || subtotalOC <= 0) return subtotalItem;
  // La retención neta (retenido - devolución) se resta igual que en
  // v_presupuesto_ejecutado desde la migración 026: el Ejecutado real es lo
  // que de verdad se le debe/pagó al contratista, no el bruto antes de
  // retener.
  const ajusteOC = Number(oc.valor_iva || 0) + Number(oc.valor_aiu || 0) - Number(oc.descuento || 0)
    - (Number(oc.valor_retenido || 0) - Number(oc.devolucion_retenido || 0));
  const proporcion = subtotalItem / subtotalOC;
  return subtotalItem + proporcion * ajusteOC;
}

// Agrupa una lista de items_oc por ítem de presupuesto, sumando cantidad y
// valor total (incluyendo la parte proporcional de IVA/AIU/Descuento/
// Retención neta de cada orden — ver valorEjecutadoItem). ocPorId: mapa id
// de OC -> fila de v_ordenes_compra_calculadas.
export function agruparPorItemPresupuesto(itemsOC, ocPorId = {}) {
  const mapa = {};
  itemsOC.forEach((it) => {
    const id = it.presupuesto_item_id;
    if (!mapa[id]) mapa[id] = { cantidad: 0, valor: 0 };
    mapa[id].cantidad += Number(it.cantidad || 0);
    mapa[id].valor += valorEjecutadoItem(it, ocPorId[it.orden_compra_id]);
  });
  return mapa;
}

// Saldo pendiente de amortizar de los Anticipos del proyecto, a una fecha
// dada: Total de cada Anticipo (dado hasta esa fecha) - lo ya amortizado por
// Órdenes de Compra normales fechadas hasta esa misma fecha. Un Anticipo no
// se vincula a un ítem específico del presupuesto, así que este saldo se
// suma APARTE del ejecutado por ítem — y se reduce solo, automáticamente, a
// medida que OCs con ítems reales lo van amortizando. Ver conversación:
// "Total Control Presupuestal = ítems ejecutados + anticipos pendientes"
// siempre coincide con el efectivo realmente entregado al contratista.
export async function calcularAnticiposPendientes(supabase, proyectoId, fechaHasta) {
  const { data: anticipos, error } = await supabase
    .from('v_ordenes_compra_calculadas')
    .select('id, total')
    .eq('proyecto_id', proyectoId)
    .eq('tipo_pago', 'ANTICIPO')
    .neq('estado', 'ANULADA')
    .lte('fecha', fechaHasta);
  if (error) throw error;
  if (!anticipos || anticipos.length === 0) return 0;

  const { data: amortizaciones, error: errAmort } = await supabase
    .from('v_ordenes_compra_calculadas')
    .select('referencia_anticipo_id, valor_amortizacion')
    .eq('proyecto_id', proyectoId)
    .neq('estado', 'ANULADA')
    .lte('fecha', fechaHasta)
    .not('referencia_anticipo_id', 'is', null);
  if (errAmort) throw errAmort;

  const amortizadoPorAnticipo = {};
  (amortizaciones || []).forEach((a) => {
    amortizadoPorAnticipo[a.referencia_anticipo_id] =
      (amortizadoPorAnticipo[a.referencia_anticipo_id] || 0) + Number(a.valor_amortizacion || 0);
  });

  return anticipos.reduce((acc, a) => {
    const amortizado = amortizadoPorAnticipo[a.id] || 0;
    const saldo = Number(a.total || 0) - amortizado;
    return acc + Math.max(saldo, 0);
  }, 0);
}

// Mapa OC → número del corte cerrado en que entraron sus líneas (tipo NORMAL;
// los ajustes no cuentan). Base de la pestaña "Órdenes de Compra" del Excel.
export async function corteDeOCsCerradas(supabase, presupuestoId) {
  const { data, error } = await supabase
    .from('presupuesto_corte_ocs')
    .select('orden_compra_id, tipo, presupuesto_cortes!inner(numero, presupuesto_id)')
    .eq('presupuesto_cortes.presupuesto_id', presupuestoId);
  if (error) throw error;
  return mapaCorteDeOCs((data || []).map((x) => ({ ...x, numero: x.presupuesto_cortes?.numero })));
}

// Igual, a partir de los cortes ya cargados en la página (presupuesto_corte_ocs).
export function mapaCorteDeOCs(filas) {
  const mapa = new Map();
  (filas || []).forEach((x) => {
    if (!x.orden_compra_id || x.tipo === 'AJUSTE' || x.numero == null) return;
    if (!mapa.has(x.orden_compra_id) || x.numero < mapa.get(x.orden_compra_id)) mapa.set(x.orden_compra_id, x.numero);
  });
  return mapa;
}

// Corte en curso (vista previa): líneas NUEVO + AJUSTE calculadas en la base de
// datos (corte_control_en_curso, migración 046) a la fecha de hoy.
// anticiposPendientes es siempre "a hoy" (saldo acumulado, no flujo del periodo).
export async function calcularPendientePorCortar(supabase, proyectoId, ultimoCorte, presupuestoId) {
  const fechaDesde = ultimoCorte?.fecha_hasta || null;
  const fechaHasta = new Date().toISOString().slice(0, 10);
  const { data: lineas, error } = await supabase.rpc('corte_control_en_curso', {
    p_presupuesto: presupuestoId, p_fecha_hasta: fechaHasta,
  });
  if (error) throw error;
  const filas = lineas || [];
  const porItem = {};
  filas.forEach((l) => {
    if (!porItem[l.presupuesto_item_id]) porItem[l.presupuesto_item_id] = { cantidad: 0, valor: 0 };
    porItem[l.presupuesto_item_id].cantidad += Number(l.cantidad || 0);
    porItem[l.presupuesto_item_id].valor += Number(l.valor || 0);
  });
  const ajustes = filas.filter((l) => l.tipo === 'AJUSTE');
  const totalNuevo = filas.filter((l) => l.tipo === 'NUEVO').reduce((a, l) => a + Number(l.valor || 0), 0);
  const totalAjustes = ajustes.reduce((a, l) => a + Number(l.valor || 0), 0);
  // Resumen de Órdenes de Compra del periodo (pestaña "Órdenes de Compra" del Excel).
  const idsEnCurso = new Set(filas.filter((l) => l.tipo !== 'AJUSTE' && l.orden_compra_id).map((l) => l.orden_compra_id));
  const corteDeOC = await corteDeOCsCerradas(supabase, presupuestoId);
  const ocs = await obtenerOCsEnRango(supabase, proyectoId, fechaDesde, fechaHasta, { numeroCorte: null, corteDeOC, idsEnCurso });
  const anticiposPendientes = await calcularAnticiposPendientes(supabase, proyectoId, fechaHasta);
  // Cantidades medidas escritas para el corte en curso (052).
  const { data: cant } = await supabase.from('presupuesto_cantidades_en_curso')
    .select('presupuesto_item_id, cantidad, valor_directo').eq('presupuesto_id', presupuestoId);
  const cantidades = {};
  const directos = {}; // valor pagado directo por el cliente sin OC (053)
  (cant || []).forEach((c) => {
    if (c.cantidad != null) cantidades[c.presupuesto_item_id] = Number(c.cantidad);
    if (c.valor_directo != null) directos[c.presupuesto_item_id] = Number(c.valor_directo);
  });
  return { ocs, lineas: filas, porItem, ajustes, totalNuevo, totalAjustes, fechaDesde, fechaHasta, anticiposPendientes, cantidades, directos };
}

// Cierra un corte nuevo en una sola transacción en la base de datos
// (cerrar_corte_control, solo admin): congela las líneas NUEVO y AJUSTE, el
// ejecutado por ítem y el saldo de anticipos pendientes a la fecha de cierre.
export async function cerrarCorte(supabase, { presupuestoId, fechaHasta }) {
  const { data, error } = await supabase.rpc('cerrar_corte_control', {
    p_presupuesto: presupuestoId, p_fecha_hasta: fechaHasta,
  });
  if (error) throw error;
  return data;
}

// Construye el mismo "shape" que produce cerrarCorte (items + ocs), pero a
// partir de datos ya calculados en memoria (el resultado de
// calcularPendientePorCortar) y SIN escribir nada en la base de datos. Sirve
// para poder exportar el Control Presupuestal "a hoy" — con el mismo formato
// del Excel de un corte — sin necesidad de cerrar oficialmente el corte.
export function construirCorteVirtual(pendiente, mapaItems, numero) {
  const cantidades = pendiente.cantidades || {};
  const directos = pendiente.directos || {};
  const items = Object.entries(pendiente.porItem || {}).map(([presupuesto_item_id, v]) => ({
    presupuesto_item_id,
    cantidad_ejecutada: v.cantidad,
    valor_ejecutado: Number(v.valor || 0) + Number(directos[presupuesto_item_id] || 0),
    valor_directo: directos[presupuesto_item_id] ?? null,
    cantidad_medida: cantidades[presupuesto_item_id] ?? null,
  }));
  // Ítems con cantidad medida o valor directo pero sin OC en el periodo (052, 053).
  new Set([...Object.keys(cantidades), ...Object.keys(directos)]).forEach((presupuesto_item_id) => {
    if (!pendiente.porItem?.[presupuesto_item_id]) {
      items.push({
        presupuesto_item_id, cantidad_ejecutada: 0,
        valor_ejecutado: Number(directos[presupuesto_item_id] || 0),
        valor_directo: directos[presupuesto_item_id] ?? null,
        cantidad_medida: cantidades[presupuesto_item_id] ?? null,
      });
    }
  });
  // Las líneas ya vienen calculadas por la base de datos (NUEVO y AJUSTE).
  const ocs = (pendiente.lineas || []).map((l) => ({
    orden_compra_id: l.orden_compra_id,
    presupuesto_item_id: l.presupuesto_item_id,
    folio: l.folio,
    fecha: l.fecha,
    proveedor: l.proveedor,
    capitulo_codigo: l.capitulo_codigo,
    item_codigo: l.item_codigo,
    item_descripcion: l.item_descripcion,
    descripcion: l.descripcion,
    cantidad: Number(l.cantidad || 0),
    valor_unitario: Number(l.valor_unitario || 0),
    valor: Number(l.valor || 0),
    tipo: l.tipo === 'AJUSTE' ? 'AJUSTE' : 'NORMAL',
    corte_origen: l.corte_origen,
    motivo: l.motivo,
  }));
  return {
    numero,
    fecha_desde: pendiente.fechaDesde,
    fecha_hasta: pendiente.fechaHasta,
    anticipos_pendientes: pendiente.anticiposPendientes,
    items,
    ocs,
    ordenesResumen: pendiente.ocs || [],
  };
}

// Anticipos de la obra y las amortizaciones que los descuentan, para la
// pestaña "ANTICIPOS" del Excel del control presupuestal. Cada anticipo y
// cada amortización se asignan al corte por su fecha (igual que el saldo de
// anticipos pendientes que congela cada corte).
export async function obtenerAnticiposDelProyecto(supabase, proyectoId) {
  const [{ data: ocs, error: e1 }, { data: calc, error: e2 }] = await Promise.all([
    supabase.from('ordenes_compra')
      .select('id, folio, fecha, descripcion, tipo_pago, estado, excluir_control, referencia_anticipo_id, proveedores(nombre), contratos(numero_contrato)')
      .eq('proyecto_id', proyectoId).neq('estado', 'ANULADA'),
    supabase.from('v_ordenes_compra_calculadas')
      .select('id, subtotal, valor_amortizacion')
      .eq('proyecto_id', proyectoId).neq('estado', 'ANULADA'),
  ]);
  if (e1) throw e1;
  if (e2) throw e2;
  const valores = new Map((calc || []).map((v) => [v.id, v]));
  const anticipos = (ocs || [])
    .filter((o) => o.tipo_pago === 'ANTICIPO' && !o.excluir_control)
    .map((o) => ({
      id: o.id, folio: o.folio, fecha: o.fecha,
      contratista: (o.proveedores?.nombre || '').trim(),
      concepto: (o.descripcion || '').trim(),
      contrato: o.contratos?.numero_contrato || '',
      valor: Number(valores.get(o.id)?.subtotal || 0),
    }))
    .sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : a.folio.localeCompare(b.folio)));
  const ids = new Set(anticipos.map((a) => a.id));
  const amortizaciones = (ocs || [])
    .filter((o) => o.referencia_anticipo_id && ids.has(o.referencia_anticipo_id) && Number(valores.get(o.id)?.valor_amortizacion || 0) > 0)
    .map((o) => ({ folio: o.folio, fecha: o.fecha, anticipo_id: o.referencia_anticipo_id, valor: Number(valores.get(o.id).valor_amortizacion) }));
  return { anticipos, amortizaciones };
}
