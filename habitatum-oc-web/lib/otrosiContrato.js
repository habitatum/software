// Otrosíes del contrato: cálculo de valores y modelo de impresión del PDF.
// El impuesto se calcula sobre el valor acumulado (contrato inicial + otrosíes) con la misma regla de
// _impuestos_regimen (SQL); el valor del otrosí es la diferencia entre el total vigente y el anterior.
// Así la suma de los valores cuadra al peso con el valor vigente.

const num = (v) => Number(v) || 0;
const r2 = (v) => Math.round(num(v) * 100) / 100;
const txt = (v) => (v === null || v === undefined ? '' : String(v).trim());
const pesos = (v) => `$ ${Math.round(num(v)).toLocaleString('es-CO')}`;
const pctTexto = (v) => `${num(v).toLocaleString('es-CO', { maximumFractionDigits: 4 })} %`;

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
export function fechaLarga(iso) {
  if (!iso) return '';
  const [a, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return `${d} de ${MESES[m - 1]} de ${a}`;
}

const ORDINALES = ['PRIMERA', 'SEGUNDA', 'TERCERA', 'CUARTA', 'QUINTA', 'SEXTA', 'SÉPTIMA', 'OCTAVA', 'NOVENA', 'DÉCIMA', 'UNDÉCIMA', 'DUODÉCIMA'];

/** Impuestos de una base según el régimen del contrato (igual a public._impuestos_regimen). */
export function impuestosRegimen(k, base) {
  const b = num(base);
  switch (k.regimen_impuesto) {
    case 'IVA': return r2(b * num(k.pct_iva) / 100);
    case 'AIU': return r2(b * num(k.pct_a) / 100) + r2(b * num(k.pct_i) / 100) + r2(b * num(k.pct_u) / 100)
      + r2(b * (num(k.pct_u) / 100) * (num(k.pct_iva) / 100));
    case 'IVA_UTILIDAD': return r2(b * (num(k.pct_u) / 100) * (num(k.pct_iva) / 100));
    default: return 0;
  }
}
const totalRegimen = (k, base) => Math.round(num(base) + impuestosRegimen(k, base));

/** Valor de un otrosí. k = contrato; previos = suma antes de impuestos de los otrosíes anteriores. */
export function valoresOtrosi(k, adicion, previos = 0) {
  const baseIni = num(k.valor_antes_impuestos ?? k.valor_inicial);
  const totalIni = num(k.valor_inicial);
  const baseAnt = baseIni + num(previos);
  const baseVig = baseAnt + num(adicion);
  const totalAnt = num(previos) ? totalRegimen(k, baseAnt) : totalIni;
  const totalVig = totalRegimen(k, baseVig);
  const total = totalVig - totalAnt;
  return {
    base_inicial: baseIni, total_inicial: totalIni,
    base_anteriores: num(previos), total_anteriores: totalAnt - totalIni,
    adicion: num(adicion), impuestos: total - num(adicion), total,
    base_gravable: k.regimen_impuesto === 'IVA_UTILIDAD' ? r2(num(adicion) * num(k.pct_u) / 100) : null,
    base_vigente: baseVig, total_vigente: totalVig,
  };
}

/** Suma antes de impuestos de los ítems y cambios del otrosí. */
export function adicionOtrosi(items = [], cambios = []) {
  const a = items.reduce((s, i) => s + num(i.cantidad) * num(i.valor_unitario), 0);
  const c = cambios.reduce((s, i) => s + num(i.cantidad_nueva) * num(i.valor_unitario_nuevo) - num(i.cantidad_anterior) * num(i.valor_unitario_anterior), 0);
  return r2(a + c);
}

const ETIQUETA_IMPUESTO = (k) => ({
  IVA: `IVA ${pctTexto(k.pct_iva)}`,
  AIU: `AIU (A ${pctTexto(k.pct_a)}, I ${pctTexto(k.pct_i)}, U ${pctTexto(k.pct_u)}) + IVA ${pctTexto(k.pct_iva)} sobre la U`,
  IVA_UTILIDAD: `IVA ${pctTexto(k.pct_iva)} sobre la utilidad (${pctTexto(k.pct_u)})`,
}[k.regimen_impuesto] || 'Impuestos');

/**
 * Modelo del PDF.
 * d = { P (contenido de la plantilla del contrato), campos (Condiciones particulares del contrato),
 *       contrato, fecha_firma_contrato, otrosi: { numero, fecha_firma, lugar_firma, motivo, items, cambios,
 *       nueva_fecha_terminacion, plazo_actual, anticipo: { pct, valor, folio }, garantias: [{ clave, pct, vigencia }],
 *       clausulas: [texto] }, previos }
 */
export function modeloOtrosi(d) {
  const { P, campos: c = {}, contrato: k, otrosi: o } = d;
  const items = o.items || [];
  const cambios = o.cambios || [];
  const v = valoresOtrosi(k, adicionOtrosi(items, cambios), d.previos || 0);
  const numero = txt(k.numero_contrato);
  const nOt = o.numero;
  const contratista = ((c.contratista_tipo_persona === 'JURIDICA' ? P.partes?.contratista_persona_juridica : P.partes?.contratista_persona_natural)
    || (c.contratista_tipo_persona === 'JURIDICA' ? '{{RAZON_SOCIAL}}, sociedad identificada con NIT {{nit}}, representada legalmente por {{rep_legal}}, identificado(a) con cédula de ciudadanía No. {{cc_rep_legal}}' : '{{NOMBRE_MAYUSCULAS}}, mayor de edad, identificado(a) con cédula de ciudadanía No. {{cedula}}, quien obra en nombre propio'))
    .replace('{{NOMBRE_MAYUSCULAS}}', txt(c.contratista_nombre).toUpperCase()).replace('{{RAZON_SOCIAL}}', txt(c.contratista_nombre).toUpperCase())
    .replace('{{cedula}}', txt(c.contratista_identificacion)).replace('{{nit}}', txt(c.contratista_identificacion))
    .replace('{{rep_legal}}', txt(c.contratista_rep_legal).toUpperCase()).replace('{{cc_rep_legal}}', txt(c.contratista_cc_rep));
  // Contratante: HABITATUM (todo costo, plantilla con contratante fijo) o los propietarios (administración delegada).
  const props = d.contratante || [];
  const parteProp = (x) => ((x.tipo_persona === 'JURIDICA' ? P.partes?.contratante_persona_juridica : P.partes?.contratante_persona_natural)
    || (x.tipo_persona === 'JURIDICA' ? '{{RAZON_SOCIAL}}, identificada con NIT {{nit}}, representada legalmente por {{rep_legal}}' : '{{NOMBRE_MAYUSCULAS}}, identificado(a) con cédula de ciudadanía No. {{cedula}}'))
    .replace('{{NOMBRE_MAYUSCULAS}}', txt(x.nombre).toUpperCase()).replace('{{RAZON_SOCIAL}}', txt(x.nombre).toUpperCase())
    .replace('{{cedula}}', txt(x.identificacion)).replace('{{nit}}', txt(x.identificacion))
    .replace('{{rep_legal}}', txt(x.representante_legal).toUpperCase()).replace('{{cc_rep_legal}}', txt(x.cc_representante));
  const unir = (l) => (l.length <= 1 ? l.join('') : `${l.slice(0, -1).join(', ')} y ${l[l.length - 1]}`);
  const contratante = P.contratante_fijo
    ? `HABITATUM S.A.S., sociedad identificada con NIT ${txt(P.contratante_fijo.nit) || '900.896.011-0'}, representada legalmente por `
      + `${txt(c.contratante_rep_legal || P.contratante_fijo.rep_legal).toUpperCase()}${txt(c.contratante_cc_rep) ? `, identificado con cédula de ciudadanía No. ${txt(c.contratante_cc_rep)}` : ''}`
    : `${unir(props.map(parteProp))}${props.length > 1 ? ', quienes obran en nombre propio' : ', quien obra en nombre propio'}`;
  const partes = `Entre los suscritos: de una parte, ${contratante} `
    + `(en adelante el "Contratante"); y de la otra, ${contratista} (en adelante el "Contratista"), y conjuntamente las "Partes", `
    + `hemos convenido celebrar el presente Otrosí No. ${nOt} (el "Otrosí") al Contrato de Obra No. ${numero} suscrito el ${fechaLarga(d.fecha_firma_contrato)} `
    + `(el "Contrato"), que se regirá por las cláusulas siguientes, previas estas consideraciones:`;

  const reg = k.regimen_impuesto;
  const conImp = ['IVA', 'AIU', 'IVA_UTILIDAD'].includes(reg);
  const txtImp = (base, total) => (conImp ? `${pesos(base)} antes de impuestos, más ${ETIQUETA_IMPUESTO(k)} de ${pesos(total - base)}, para un total de ${pesos(total)}` : pesos(total));
  const consideraciones = [
    `Que el ${fechaLarga(d.fecha_firma_contrato)} las Partes suscribieron el Contrato para la ${txt(k.concepto).toLowerCase()} en el proyecto ${txt(c.proyecto_nombre)}, por un valor de ${txtImp(v.base_inicial, v.total_inicial)}.`,
    ...(num(d.previos) ? [`Que el Contrato fue adicionado por otrosíes anteriores en ${pesos(v.total_anteriores)}.`] : []),
    txt(o.motivo) ? `Que ${txt(o.motivo).replace(/^que\s+/i, '').replace(/\.$/, '')}.` : null,
    'Que las Partes, de común acuerdo, deciden modificar el Contrato en los términos de este Otrosí, sin que ello constituya novación de las obligaciones pactadas.',
  ].filter(Boolean);

  const prorroga = txt(o.nueva_fecha_terminacion);
  const anticipo = o.anticipo && num(o.anticipo.valor) > 0 ? o.anticipo : null;
  const opciones = Object.fromEntries((P.garantias_exigidas?.opciones || []).map((g) => [g.clave, g]));
  const anticipoTotal = num(d.anticipos_previos) + num(anticipo?.valor);
  const garantias = (o.garantias || []).filter((g) => opciones[g.clave]).map((g) => {
    const op = opciones[g.clave];
    const base = g.clave === 'anticipo' ? anticipoTotal : v.total_vigente;
    return { amparo: op.amparo, pct: pctTexto(g.pct), base: g.clave === 'anticipo' ? 'Anticipos del contrato' : 'Valor vigente del contrato', valor: pesos(base * num(g.pct) / 100), vigencia: txt(g.vigencia) };
  });

  const cl = [];
  cl.push({ titulo: 'ADICIÓN DEL ALCANCE', parrafos: [
    items.length ? `Adicionar al Contrato ${items.length === 1 ? 'el ítem relacionado' : `los ${items.length} ítems relacionados`} en el Anexo 1 de este Otrosí, con sus cantidades y precios unitarios, que el Contratista ejecutará en las mismas condiciones técnicas, de calidad y de pago del Contrato.` : null,
    cambios.length ? `Modificar las cantidades o precios unitarios de los ítems del Contrato relacionados en la sección B del Anexo 1 de este Otrosí.` : null,
  ].filter(Boolean) });
  cl.push({ titulo: 'VALOR', parrafos: [
    `El valor de este Otrosí es de ${txtImp(v.adicion, v.total)}.`,
    `En consecuencia, el valor vigente del Contrato es de ${txtImp(v.base_vigente, v.total_vigente)}. El valor inicial del Contrato y los precios unitarios de sus ítems no se modifican.`,
  ] });
  cl.push({ titulo: 'PLAZO', parrafos: [prorroga
    ? `Prorrogar el plazo del Contrato hasta el ${fechaLarga(prorroga)}.`
    : txt(o.plazo_actual || c.plazo)
      ? `El plazo del Contrato no se modifica: ${txt(o.plazo_actual || c.plazo).replace(/\.$/, '')}. Los ítems de este Otrosí se ejecutarán dentro de ese plazo.`
      : 'El plazo del Contrato no se modifica. Los ítems de este Otrosí se ejecutarán dentro de ese plazo.'] });
  if (anticipo) cl.push({ titulo: 'ANTICIPO ADICIONAL', parrafos: [
    `El Contratante entregará al Contratista un anticipo adicional del ${pctTexto(anticipo.pct)} del valor antes de impuestos de este Otrosí, es decir ${pesos(anticipo.valor)}${anticipo.folio ? ` (Orden de Compra ${anticipo.folio})` : ''}, que se amortizará en los cortes de obra en la misma forma y proporción pactadas en el Contrato.`,
    `El giro del anticipo adicional está condicionado a la entrega y aprobación por el Contratante del anexo de modificación de las pólizas previsto en la cláusula siguiente.`,
  ] });
  if (garantias.length) cl.push({ titulo: 'GARANTÍAS', parrafos: [
    `Dentro de los cinco (5) días hábiles siguientes a la firma de este Otrosí, el Contratista entregará el anexo de modificación de las pólizas del Contrato expedido por la aseguradora, que amplíe los amparos al valor vigente del Contrato y, en su caso, al valor total de los anticipos (${pesos(anticipoTotal)}), así:`,
  ], tablaGarantias: true });
  const particulares = (o.clausulas || []).map(txt).filter(Boolean);
  if (particulares.length) cl.push({ titulo: 'CONDICIONES PARTICULARES DE ESTE OTROSÍ', parrafos: particulares });
  cl.push({ titulo: 'VIGENCIA DE LAS DEMÁS CLÁUSULAS', parrafos: [
    'Las demás cláusulas, condiciones y anexos del Contrato que no se modifican expresamente en este Otrosí se mantienen sin modificación y en plena vigencia. Este Otrosí y su Anexo 1 hacen parte integral del Contrato.',
  ] });
  cl.forEach((x, i) => { x.ordinal = ORDINALES[i] || String(i + 1); });

  const condiciones = [
    ['Contrato', `No. ${numero} · ${txt(c.contratista_nombre)}`],
    ['Lugar y fecha de firma', [txt(o.lugar_firma || c.lugar_firma), fechaLarga(o.fecha_firma)].filter(Boolean).join(', ')],
    ['Valor inicial del contrato', pesos(v.total_inicial)],
    ...(num(d.previos) ? [['Otrosíes anteriores', pesos(v.total_anteriores)]] : []),
    [`Valor de este Otrosí No. ${nOt}`, pesos(v.total)],
    ['Valor vigente del contrato', pesos(v.total_vigente)],
    ['Plazo', prorroga ? `Prorrogado hasta el ${fechaLarga(prorroga)}` : 'Sin prórroga'],
    ...(anticipo ? [['Anticipo adicional', `${pesos(anticipo.valor)} (${pctTexto(anticipo.pct)} de la adición antes de impuestos)`]] : []),
  ];

  const firmantesContratante = P.contratante_fijo ? [
    { rol: 'EL CONTRATANTE', nombre: txt(P.contratante_fijo.razon_social) || 'HABITATUM S.A.S.', id: `NIT ${txt(P.contratante_fijo.nit) || '900.896.011-0'}`,
      extra: `Rep. legal: ${txt(c.contratante_rep_legal || P.contratante_fijo.rep_legal)}${txt(c.contratante_cc_rep) ? ` · C.C. ${txt(c.contratante_cc_rep)}` : ''}` },
  ] : props.map((x) => ({ rol: 'EL CONTRATANTE', nombre: txt(x.nombre).toUpperCase(), id: `${x.tipo_persona === 'JURIDICA' ? 'NIT' : 'C.C.'} ${txt(x.identificacion)}`,
    extra: x.tipo_persona === 'JURIDICA' && txt(x.representante_legal) ? `Rep. legal: ${txt(x.representante_legal)}` : '' }));
  const firmas = [
    ...firmantesContratante.slice(0, 1),
    { rol: 'EL CONTRATISTA', nombre: txt(c.contratista_nombre).toUpperCase(),
      id: `${c.contratista_tipo_persona === 'JURIDICA' ? 'NIT' : 'C.C.'} ${txt(c.contratista_identificacion)}`,
      extra: c.contratista_tipo_persona === 'JURIDICA' && txt(c.contratista_rep_legal) ? `Rep. legal: ${txt(c.contratista_rep_legal)}` : '' },
    ...firmantesContratante.slice(1),
  ];

  const totales = [
    [conImp ? 'Subtotal de la adición (antes de impuestos)' : 'Valor de la adición', '', v.adicion],
    ...(reg === 'IVA_UTILIDAD' ? [['Base gravable (utilidad)', pctTexto(k.pct_u), v.base_gravable]] : []),
    ...(conImp ? [[reg === 'IVA_UTILIDAD' ? 'IVA sobre la base gravable' : ETIQUETA_IMPUESTO(k), reg === 'IVA_UTILIDAD' ? pctTexto(k.pct_iva) : '', v.impuestos]] : []),
  ];
  const resumen = [
    ['Contrato inicial', v.base_inicial, v.total_inicial - v.base_inicial, v.total_inicial],
    ...(num(d.previos) ? [['Otrosíes anteriores', v.base_anteriores, v.total_anteriores - v.base_anteriores, v.total_anteriores]] : []),
    [`Otrosí No. ${nOt}`, v.adicion, v.impuestos, v.total],
  ];

  return {
    numero, nOt, proyecto: txt(c.proyecto_nombre), municipio: txt(c.domicilio), actividad: txt(k.concepto).toUpperCase(),
    partes, consideraciones, condiciones, clausulas: cl, garantias, firmas, items, cambios, totales, resumen, v, conImp,
    pie: txt(P.documento?.pie_izquierdo) || 'HABITATUM S.A.S. · Contratante',
    nota_garantias: txt(P.garantias_exigidas?.nota_al_pie),
  };
}

/**
 * Entrada de modeloOtrosi a partir de otrosi_datos (o su foto fija). Si el contrato no tiene documento,
 * los datos del contratista salen del proveedor.
 */
export function entradaModelo(datos) {
  const doc = datos.documento || {};
  const pv = datos.proveedor || {};
  const ot = datos.otrosi || {};
  const campos = {
    proyecto_nombre: datos.proyecto?.nombre, domicilio: datos.proyecto?.ciudad, lugar_firma: ot.lugar_firma,
    contratista_nombre: pv.nombre, contratista_identificacion: pv.nit, contratista_tipo_persona: pv.tipo_persona,
    contratista_rep_legal: pv.representante_legal, contratista_cc_rep: pv.cc_representante,
    ...(doc.campos || {}),
  };
  const opciones = Object.fromEntries((datos.plantilla?.garantias_exigidas?.opciones || []).map((g) => [g.clave, g]));
  const adicion = adicionOtrosi(datos.items, ot.cambios);
  const anticipo = num(ot.anticipo_pct) > 0 || datos.anticipo_oc ? {
    pct: num(ot.anticipo_pct),
    valor: datos.anticipo_oc ? num(datos.anticipo_oc.valor) : Math.round(adicion * num(ot.anticipo_pct) / 100),
    folio: datos.anticipo_oc?.folio || '',
  } : null;
  return {
    P: datos.plantilla || {}, campos, contrato: datos.contrato || {}, contratante: datos.contratante || [],
    fecha_firma_contrato: doc.fecha_firma || datos.contrato?.fecha_contrato,
    previos: num(datos.previos), anticipos_previos: num(datos.anticipos_previos),
    otrosi: {
      numero: ot.numero, fecha_firma: ot.fecha_firma, lugar_firma: ot.lugar_firma, motivo: ot.motivo,
      items: datos.items || [], cambios: ot.cambios || [], nueva_fecha_terminacion: ot.nueva_fecha_terminacion,
      plazo_actual: campos.plazo || '', anticipo,
      garantias: (ot.garantias || []).filter((g) => g.activa !== false && opciones[g.clave]),
      clausulas: ot.clausulas || [],
    },
  };
}
