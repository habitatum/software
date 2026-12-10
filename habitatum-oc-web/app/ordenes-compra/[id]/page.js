'use client';
import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useUsuarioActual } from '@/lib/useUsuarioActual';
import { useProyectoActual } from '@/lib/useProyectoActual';
import { crearClienteSupabase } from '@/lib/supabaseClient';
import { formatoPesos, nombreCapitulo } from '@/lib/calculosOC';
import NavBar from '@/components/NavBar';
import BotonVolver from '@/components/BotonVolver';
import { BotonComprobante, BotonSubirSoporte, GastosCajaMenor } from '@/lib/Comprobantes';
import GastosLegalizacion from '@/lib/GastosLegalizacion';
import { compartirOAbrirArchivo } from '@/lib/compartirArchivo';
import { adjuntarComprobantesOC, fechaCorta, pesos } from '@/lib/adjuntarComprobantesOC';

export default function DetalleOrdenCompra() {
  const { id } = useParams();
  const router = useRouter();
  const { usuario, cargando } = useUsuarioActual();
  const { proyecto } = useProyectoActual();
  const [oc, setOc] = useState(null);
  const [items, setItems] = useState([]);
  const [acumulados, setAcumulados] = useState(null);
  const [anticipoPendienteContrato, setAnticipoPendienteContrato] = useState(0);
  const [auditoria, setAuditoria] = useState(null);
  const [anulando, setAnulando] = useState(false);
  const [eliminando, setEliminando] = useState(false);
  const [generandoPDF, setGenerandoPDF] = useState(false);
  // Alertas de amortización de esta orden (vista v_alertas_amortizacion,
  // migración 044). Solo informan: la corrección se hace en el chat de la obra.
  const [alertasAmortizacion, setAlertasAmortizacion] = useState([]);
  // Corte de cobro cerrado que incluye esta orden (046) y sus líneas cortadas.
  const [corteCerrado, setCorteCerrado] = useState(null);
  // Factura o comprobante original que llegó por el bot (almacenamiento soportes-oc).
  const [soportePath, setSoportePath] = useState(null);
  // OC de devolución de retenido: en el PDF va una sola línea; aquí se ve el reparto interno.
  const [esDevolucion, setEsDevolucion] = useState(false);

  async function cargar() {
    const supabase = crearClienteSupabase();
    const { data: ocData } = await supabase
      .from('v_ordenes_compra_calculadas')
      .select('*, proveedores(*), contratos(numero_contrato)')
      .eq('id', id).single();
    const { data: itemsData } = await supabase
      .from('items_oc')
      .select('*, items_oc_presupuesto(porcentaje, presupuesto_items(codigo, descripcion)), presupuesto_capitulos(codigo, nombre)')
      .eq('orden_compra_id', id).order('orden').order('id');
    setOc(ocData);
    setItems(itemsData || []);
    const { data: alertas } = await supabase
      .from('v_alertas_amortizacion')
      .select('problema, anticipo_folio, valor_amortizacion')
      .eq('oc_id', id);
    setAlertasAmortizacion(alertas || []);
    const { data: enCorte } = await supabase
      .from('v_oc_corte_cerrado')
      .select('corte_numero, item_oc_ids')
      .eq('orden_compra_id', id)
      .maybeSingle();
    setCorteCerrado(enCorte || null);
    const { data: base } = await supabase.from('ordenes_compra').select('soporte_path, es_devolucion_retenido').eq('id', id).maybeSingle();
    setSoportePath(base?.soporte_path || null);
    setEsDevolucion(!!base?.es_devolucion_retenido);
    if (ocData?.contrato_id) {
      const { data: acum } = await supabase.from('v_acumulados_contrato').select('*').eq('contrato_id', ocData.contrato_id).single();
      setAcumulados(acum);
      // Suma el saldo pendiente por amortizar de todos los Anticipos (vigentes)
      // que pertenecen a este mismo contrato, para mostrar cuánto anticipo
      // del contrato sigue sin cruzarse contra futuras Órdenes de Compra.
      const { data: anticiposContrato } = await supabase
        .from('v_ordenes_compra_calculadas')
        .select('saldo_anticipo_por_amortizar')
        .eq('contrato_id', ocData.contrato_id)
        .eq('tipo_pago', 'ANTICIPO')
        .neq('estado', 'ANULADA');
      const totalPendiente = (anticiposContrato || []).reduce(
        (acc, a) => acc + Number(a.saldo_anticipo_por_amortizar || 0), 0
      );
      setAnticipoPendienteContrato(totalPendiente);
    } else {
      setAcumulados(null);
      setAnticipoPendienteContrato(0);
    }
  }

  async function cargarAuditoria() {
    const supabase = crearClienteSupabase();
    const { data } = await supabase
      .from('ordenes_compra')
      .select('creado_en, modificado_en, creador:usuarios!ordenes_compra_creado_por_fkey(nombre), modificador:usuarios!ordenes_compra_modificado_por_fkey(nombre)')
      .eq('id', id)
      .single();
    setAuditoria(data);
  }

  useEffect(() => { if (usuario) cargar(); }, [usuario]); // eslint-disable-line
  useEffect(() => { if (usuario?.rol === 'admin') cargarAuditoria(); }, [usuario]); // eslint-disable-line

  async function anularOrden() {
    if (!window.confirm('¿Confirmas anular esta Orden de Compra? Esta acción debe ser excepcional.')) return;
    setAnulando(true);
    const supabase = crearClienteSupabase();
    const { error } = await supabase.from('ordenes_compra').update({ estado: 'ANULADA' }).eq('id', id);
    setAnulando(false);
    if (error) { alert('No se pudo anular: ' + error.message); return; }
    cargar();
    cargarAuditoria();
  }

  async function descargarPDF() {
    setGenerandoPDF(true);
    // Comprobantes de la OC (factura del bot y gastos de caja menor) al final del PDF, dos por hoja.
    const supabase = crearClienteSupabase();
    const { data: gastos } = await supabase.from('caja_menor_gastos')
      .select('fecha, valor, concepto, remitente, soporte_path, recibo_folio').eq('oc_id', id).order('fecha').order('creado_en');
    const comprobantes = [
      ...(soportePath ? [{ ruta: soportePath, leyenda: `Factura / comprobante · ${oc.folio}` }] : []),
      ...(gastos || []).filter((g) => g.soporte_path).map((g) => ({
        ruta: g.soporte_path,
        leyenda: `${fechaCorta(g.fecha)} · ${g.concepto || 'Gasto de caja menor'} · ${pesos(g.valor)}${g.recibo_folio && g.soporte_path.includes('/recibos/') ? ` · Recibo ${g.recibo_folio}` : ''}${g.remitente ? ` · ${g.remitente}` : ''}`,
      })),
    ];
    await compartirOAbrirArchivo(`/api/ordenes-compra/${id}/pdf`, `${oc.folio}.pdf`, comprobantes.length ? {
      transformar: (blob) => adjuntarComprobantesOC({ supabase, pdfBlob: blob, comprobantes, folio: oc.folio }),
    } : {});
    setGenerandoPDF(false);
  }

  async function eliminarOrden() {
    if (!window.confirm(
      `¿Eliminar definitivamente la Orden de Compra ${oc.folio}? Esta acción no se puede deshacer y se borrarán también sus ítems. El consecutivo de folio quedará libre para la próxima Orden de Compra.`
    )) return;
    setEliminando(true);
    const supabase = crearClienteSupabase();
    const { error } = await supabase.from('ordenes_compra').delete().eq('id', id);
    setEliminando(false);
    if (error) { alert('No se pudo eliminar: ' + error.message); return; }
    router.push('/ordenes-compra');
  }

  if (cargando || !usuario || !oc) return null;

  const esAnticipo = oc.tipo_pago === 'ANTICIPO';

  return (
    <div>
      <NavBar usuario={usuario} proyecto={proyecto} />
      <main className="p-4 sm:p-8 max-w-4xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <BotonVolver respaldo="/ordenes-compra" />
            <h1 className="text-2xl font-semibold">{oc.folio}</h1>
            {oc.estado === 'ANULADA' && <span className="text-xs font-medium text-red-600">ANULADA</span>}
            {corteCerrado && (
              <span className="inline-block mt-1 bg-neutral-200 text-neutral-700 text-xs font-semibold px-2 py-0.5 rounded"
                title="Incluida en un corte de cobro ya presentado al cliente">
                🔒 Corte de cobro {corteCerrado.corte_numero} (cerrado)
              </span>
            )}
            <div className="flex flex-wrap items-center gap-3 mt-1">
              {soportePath && <BotonComprobante ruta={soportePath} texto="Ver factura / comprobante" />}
              {['admin', 'contabilidad'].includes(usuario.rol) && (
                <BotonSubirSoporte tipo="OC" id={id} proyectoId={oc.proyecto_id || proyecto?.id} tieneSoporte={!!soportePath} onListo={setSoportePath}
                  texto={soportePath ? '📎 Reemplazar soporte' : '📎 Subir soporte (factura / comprobante)'} />
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {usuario.rol === 'admin' && oc.estado === 'VIGENTE' && (
              <button onClick={anularOrden} disabled={anulando}
                className="border border-red-300 text-red-700 px-4 py-2 rounded text-sm hover:bg-red-50 disabled:opacity-50">
                {anulando ? 'Anulando...' : 'Anular Orden de Compra'}
              </button>
            )}
            {usuario.rol === 'admin' && (
              <button onClick={eliminarOrden} disabled={eliminando}
                className="bg-red-700 text-white px-4 py-2 rounded text-sm hover:bg-red-800 disabled:opacity-50">
                {eliminando ? 'Eliminando...' : 'Eliminar OC'}
              </button>
            )}
            {['admin', 'operativo'].includes(usuario.rol) && oc.estado === 'VIGENTE' && esDevolucion && oc.contrato_id && (
              <Link href={`/contratos/${oc.contrato_id}`} title="Las devoluciones de retenido se corrigen desde su corte"
                className="border border-neutral-300 px-4 py-2 rounded text-sm hover:bg-neutral-50">
                Corregir desde el contrato
              </Link>
            )}
            {usuario.rol === 'admin' && oc.estado === 'VIGENTE' && esDevolucion && (
              <Link href={`/ordenes-compra/${id}/editar`} title="Solo se cambia la imputación de las líneas al presupuesto"
                className="border border-neutral-300 px-4 py-2 rounded text-sm hover:bg-neutral-50">
                Editar imputación
              </Link>
            )}
            {['admin', 'operativo'].includes(usuario.rol) && oc.estado === 'VIGENTE' && !esDevolucion && (
              <Link href={`/ordenes-compra/${id}/editar`}
                className="border border-neutral-300 px-4 py-2 rounded text-sm hover:bg-neutral-50">
                Editar
              </Link>
            )}
            <button onClick={descargarPDF} disabled={generandoPDF}
              className="bg-carbon text-hueso px-4 py-2 rounded text-sm disabled:opacity-50">
              {generandoPDF ? 'Generando...' : 'Descargar PDF'}
            </button>
          </div>
        </div>

        {alertasAmortizacion.map((a) => (
          <div key={a.problema} role="status" className="bg-amber-50 border border-amber-300 text-amber-900 rounded-lg p-4 text-sm">
            {a.problema === 'Anticipo sobreamortizado' ? (
              <p>Este anticipo está sobreamortizado en {formatoPesos(a.valor_amortizacion)}: las órdenes que lo amortizan suman más que su valor. Revíselo desde el chat de la obra.</p>
            ) : a.problema === 'Amortiza sin anticipo enlazado' ? (
              <p>Esta orden amortiza {formatoPesos(a.valor_amortizacion)} pero no tiene anticipo enlazado, así que ese valor no se descuenta del saldo de ningún anticipo. Corríjala desde el chat de la obra.</p>
            ) : (
              <p>Amortización con problema: {a.problema.toLowerCase()}{a.anticipo_folio ? ` (${a.anticipo_folio})` : ''}. Corríjala desde el chat de la obra.</p>
            )}
          </div>
        ))}

        {esDevolucion && (
          <p className="text-xs bg-hueso border border-gris-calido rounded p-3 text-neutral-600">
            Orden de devolución de retenido. Las líneas muestran el reparto interno del valor en el presupuesto;
            el PDF para el contratista muestra un solo valor total.
          </p>
        )}
        {/* Si es la OC de legalización de caja menor: cada gasto con su comprobante. */}
        <GastosCajaMenor key={`gcm-${oc.total}`} proyecto={proyecto} ocId={id} esAdmin={usuario?.rol === 'admin'} />
        {/* 082: gasto adicional a una legalización ya cerrada (operativo pide, admin aprueba). */}
        <GastosLegalizacion ocId={id} proyectoId={oc.proyecto_id || proyecto?.id} rol={usuario.rol} pagado={oc.pagado} onCambio={cargar} />

        {usuario.rol === 'admin' && auditoria && (
          <div className="bg-neutral-50 border border-neutral-200 rounded-lg p-3 text-xs text-neutral-500 space-y-0.5">
            <p>Creado por <span className="font-medium text-neutral-700">{auditoria.creador?.nombre ?? '—'}</span> el {new Date(auditoria.creado_en).toLocaleString('es-CO')}</p>
            {auditoria.modificado_en && (
              <p>Última modificación por <span className="font-medium text-neutral-700">{auditoria.modificador?.nombre ?? '—'}</span> el {new Date(auditoria.modificado_en).toLocaleString('es-CO')}</p>
            )}
          </div>
        )}

        <div className="rounded-lg border p-4 flex items-center justify-between bg-amber-50 border-amber-300 text-amber-900">
          <span className="font-medium text-sm">TOTAL A PAGAR</span>
          <span className="text-xl font-semibold">{formatoPesos(oc.neto_a_pagar)}</span>
        </div>

        <div className="bg-white rounded-lg shadow-sm border p-5 grid grid-cols-2 gap-3 text-sm">
          <Dato label="Proveedor" valor={oc.proveedores?.nombre} />
          <Dato label="NIT" valor={oc.proveedores?.nit} />
          <Dato
            label="Cuenta"
            valor={
              oc.proveedores?.numero_cuenta
                ? `${oc.proveedores.numero_cuenta}${oc.proveedores?.tipo_cuenta ? ` (${oc.proveedores.tipo_cuenta})` : ''}`
                : null
            }
          />
          <Dato label="Banco" valor={oc.proveedores?.banco} />
          <Dato label="Contrato" valor={oc.contratos?.numero_contrato ?? '—'} />
          <Dato label="Fecha" valor={oc.fecha} />
          <Dato label="Tipo de orden" valor={oc.tipo_orden} />
          <Dato label="Responsable" valor={oc.responsable} />
          <Dato label="Tipo de pago" valor={oc.tipo_pago} />
          {oc.descripcion && <div className="col-span-2"><Dato label="Descripción" valor={oc.descripcion} /></div>}
          {oc.notas && <div className="col-span-2"><Dato label="Notas" valor={oc.notas} /></div>}
        </div>

        {/* Ítems */}
        <div className="bg-white rounded-lg shadow-sm border p-5">
          <h2 className="font-medium mb-3">Ítems</h2>
          <div className="overflow-x-auto rounded-md border border-neutral-200">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="text-left text-xs text-neutral-500 bg-gris-calido/30">
                  <th className="py-2 px-3 font-medium border-b border-neutral-200">Descripción</th>
                  <th className="py-2 px-3 font-medium border-b border-neutral-200 w-20">Unidad</th>
                  <th className="py-2 px-3 font-medium border-b border-neutral-200 w-24 text-right">Cantidad</th>
                  <th className="py-2 px-3 font-medium border-b border-neutral-200 w-32 text-right">Precio unitario</th>
                  <th className="py-2 px-3 font-medium border-b border-neutral-200 w-32 text-right">Subtotal</th>
                  <th className="py-2 px-3 font-medium border-b border-neutral-200 w-20 text-right">% Orden</th>
                  <th className="py-2 px-3 font-medium border-b border-neutral-200">Ítem de Presupuesto</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it, i) => {
                  const subtotalItem = it.cantidad * it.valor_unitario;
                  const porcentaje = oc.subtotal_items > 0 ? (subtotalItem / oc.subtotal_items) * 100 : 0;
                  return (
                    <tr key={it.id} className={`${i % 2 === 1 ? 'bg-neutral-50/60' : ''} border-b border-neutral-100 last:border-b-0 hover:bg-hueso/60`}>
                      <td className="py-2 px-3">
                        {corteCerrado?.item_oc_ids?.includes(it.id) && (
                          <span className="mr-1" title={`Línea incluida en el corte de cobro ${corteCerrado.corte_numero}`} aria-label="Línea en corte cerrado">🔒</span>
                        )}
                        {it.descripcion}
                        {it.sin_iva && <span className="ml-1.5 text-xs text-neutral-400">(Sin IVA)</span>}
                      </td>
                      <td className="py-2 px-3">{it.unidad || '—'}</td>
                      <td className="py-2 px-3 text-right">{it.cantidad}</td>
                      <td className="py-2 px-3 text-right">{formatoPesos(it.valor_unitario)}</td>
                      <td className="py-2 px-3 text-right font-medium whitespace-nowrap">{formatoPesos(subtotalItem)}</td>
                      <td className="py-2 px-3 text-right text-neutral-500 whitespace-nowrap">{porcentaje.toFixed(1)}%</td>
                      <td className="py-2 px-3 text-neutral-500">
                        {imputacionTexto(it.items_oc_presupuesto, it.presupuesto_capitulos)}
                      </td>
                    </tr>
                  );
                })}
                {items.length === 0 && <tr><td className="py-3 px-3 text-neutral-400" colSpan={7}>Sin ítems.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        {/* Esta Orden: resumen completo, igual al sistema anterior */}
        <div className="bg-carbon text-hueso rounded-lg p-5">
          <h2 className="font-medium mb-3 text-gris-calido">Esta Orden</h2>
          <div className="text-sm space-y-1.5">
            {esAnticipo && Number(oc.porcentaje_anticipo) > 0 && (
              <FilaResumen label="Valor ítems (base del anticipo)" valor={oc.subtotal_items} sutil />
            )}
            <FilaResumen
              label={esAnticipo && Number(oc.porcentaje_anticipo) > 0 ? `Anticipo (${oc.porcentaje_anticipo}% de los ítems)` : 'Subtotal'}
              valor={oc.subtotal}
            />
            {Number(oc.descuento) > 0 && <FilaResumen label="- Descuento" valor={oc.descuento} negativo />}
            {esAnticipo && (
              <p className="text-xs text-gris-calido/80 -mt-0.5">
                Los impuestos (IVA / AIU) no aplican a un Anticipo: se cobran en la orden Normal que lo amortiza.
              </p>
            )}
            {!esAnticipo && oc.tipo_impuesto === 'CON_IVA' && (
              <FilaResumen label={`+ IVA (${oc.porcentaje_iva || 0}%)`} valor={oc.valor_iva} />
            )}
            {!esAnticipo && oc.tipo_impuesto === 'CON_IVA_UTILIDAD' && (
              <FilaResumen label={`+ IVA sobre la utilidad (${oc.porcentaje_iva || 0}% × U ${oc.porcentaje_utilidad || 0}%)`} valor={oc.valor_iva} />
            )}
            {!esAnticipo && oc.tipo_impuesto === 'CON_AIU' && (
              <>
                <FilaResumen label={`+ AIU (${oc.porcentaje_aiu || 0}%)`} valor={oc.valor_aiu} />
                {Number(oc.porcentaje_administracion) > 0 && (
                  <FilaResumen label={` · Administración (${oc.porcentaje_administracion}%)`} valor={oc.valor_administracion} sutil />
                )}
                {Number(oc.porcentaje_imprevistos) > 0 && (
                  <FilaResumen label={` · Imprevistos (${oc.porcentaje_imprevistos}%)`} valor={oc.valor_imprevistos} sutil />
                )}
                {Number(oc.porcentaje_utilidad) > 0 && (
                  <FilaResumen label={` · Utilidad (${oc.porcentaje_utilidad}%)`} valor={oc.valor_utilidad} sutil />
                )}
                {Number(oc.porcentaje_utilidad) > 0 && (
                  <FilaResumen label={`+ IVA sobre la Utilidad (${oc.porcentaje_iva || 0}%)`} valor={oc.valor_iva} />
                )}
              </>
            )}
            <FilaResumen label="TOTAL" valor={oc.total} destacado />
            {Number(oc.valor_retenido) > 0 && (
              <FilaResumen label={`- Retenido (${oc.porcentaje_retencion}%)`} valor={oc.valor_retenido} negativo />
            )}
            {/* Se muestra siempre que haya valor: los cortes de obra amortizan por valor fijo (sin %). */}
            {Number(oc.valor_amortizacion) > 0 && (
              <FilaResumen label={oc.tipo_amortizacion === 'VALOR_FIJO' || !(Number(oc.porcentaje_amortizacion) > 0) ? '- Amortización anticipo' : `- Amortización anticipo (${oc.porcentaje_amortizacion}%)`} valor={oc.valor_amortizacion} negativo />
            )}
            {Number(oc.devolucion_retenido) > 0 && (
              <FilaResumen label="+ Devolución retenido" valor={oc.devolucion_retenido} />
            )}
            <FilaResumen label="A PAGAR" valor={oc.neto_a_pagar} destacado grande />
            {esAnticipo && (
              <FilaResumen label="Saldo del anticipo por amortizar" valor={oc.saldo_anticipo_por_amortizar} destacado />
            )}
          </div>
        </div>

        {/* Acumulados del contrato */}
        {oc.contrato_id && acumulados && (
          <div className="bg-white rounded-lg shadow-sm border p-5 text-sm space-y-1">
            <h2 className="font-medium mb-2">Acumulados del contrato ({oc.contratos?.numero_contrato})</h2>
            <div className="flex justify-between"><span>Subtotal acumulado (excluye anticipos)</span><span>{formatoPesos(acumulados.subtotal_acumulado)}</span></div>
            <div className="flex justify-between"><span>Total acumulado (excluye anticipos)</span><span>{formatoPesos(acumulados.total_acumulado)}</span></div>
            <div className="flex justify-between"><span>Retenido acumulado</span><span>{formatoPesos(acumulados.retenido_acumulado)}</span></div>
            <div className="flex justify-between"><span>Amortizado acumulado</span><span>{formatoPesos(acumulados.amortizado_acumulado)}</span></div>
            <div className="flex justify-between"><span>Anticipo pendiente por amortizar</span><span>{formatoPesos(anticipoPendienteContrato)}</span></div>
            <div className="flex justify-between"><span>Devolución acumulada</span><span>{formatoPesos(acumulados.devolucion_acumulada)}</span></div>
          </div>
        )}
      </main>
    </div>
  );
}

function imputacionTexto(asignaciones, capitulo) {
  const validas = (asignaciones || []).filter((a) => a.presupuesto_items);
  // Línea imputada a un capítulo completo (todo costo: bot, caja menor o formulario).
  if (validas.length === 0 && capitulo) return `Cap. ${capitulo.codigo} · ${nombreCapitulo(capitulo.nombre)}`;
  if (validas.length === 0) return '—';
  if (validas.length === 1) {
    const p = validas[0].presupuesto_items;
    return `${p.codigo} · ${p.descripcion}`;
  }
  return validas.map((a) => `${a.presupuesto_items.codigo} (${Number(a.porcentaje || 0).toFixed(0)}%)`).join(', ');
}

function Dato({ label, valor }) {
  return <div><span className="text-neutral-500">{label}: </span><span className="font-medium">{valor ?? '—'}</span></div>;
}

function FilaResumen({ label, valor, destacado, grande, sutil, negativo }) {
  return (
    <div
      className={[
        'flex justify-between',
        destacado ? 'font-semibold border-t border-hueso/20 pt-1.5 mt-1' : '',
        grande ? 'text-lg text-dorado' : '',
        sutil ? 'text-gris-calido/80 text-xs' : '',
      ].join(' ')}
    >
      <span>{label}</span>
      <span>{negativo ? '-' : ''}{formatoPesos(valor)}</span>
    </div>
  );
}
