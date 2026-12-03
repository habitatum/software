'use client';
import { useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useUsuarioActual } from '@/lib/useUsuarioActual';
import { useProyectoActual } from '@/lib/useProyectoActual';
import { crearClienteSupabase } from '@/lib/supabaseClient';
import { formatoPesos } from '@/lib/calculosOC';
import { compartirOAbrirArchivo } from '@/lib/compartirArchivo';
import { valoresOtrosi, adicionOtrosi, modeloOtrosi, entradaModelo } from '@/lib/otrosiContrato';
import NavBar from '@/components/NavBar';

// ============================================================
// 085 · Otrosí del contrato: Borrador → Generado (foto fija) → Firmado (escaneado subido).
// Solo admin edita. Ítems: adicionales asignados, ítems nuevos y cambios de ítems existentes.
// ============================================================

const CAMPO = 'border rounded px-3 py-2 text-sm w-full disabled:bg-neutral-50 disabled:text-neutral-600';
const ESTADOS = {
  BORRADOR: ['Borrador', 'bg-amber-100 text-amber-800'],
  GENERADO: ['Generado', 'bg-blue-100 text-blue-800'],
  FIRMADO_HABITATUM: ['Firmado por HABITATUM, pendiente contratista', 'bg-emerald-100 text-emerald-800'],
  FIRMADO: ['Firmado', 'bg-green-100 text-green-800'],
};
const num = (v) => Number(v) || 0;
const NUEVO = { codigo: '', descripcion: '', unidad: 'Un', cantidad: '', valor_unitario: '', presupuesto_item_id: '' };

function Seccion({ titulo, nota, children }) {
  return (
    <section className="bg-white rounded-lg shadow-sm border p-4 sm:p-5 space-y-3">
      <div>
        <h2 className="font-medium">{titulo}</h2>
        {nota && <p className="text-xs text-neutral-500 mt-0.5">{nota}</p>}
      </div>
      {children}
    </section>
  );
}

// Texto tal como sale en el PDF (automático: lo arma la App con los datos del contrato y de esta pantalla).
function EnPdf({ donde, children }) {
  return (
    <div className="bg-neutral-50 border border-dashed rounded p-3 text-xs text-neutral-700 space-y-1">
      <p className="text-[10px] uppercase tracking-wide text-neutral-500">Así sale en el PDF · {donde}</p>
      {children}
    </div>
  );
}

// Nombre único por descarga: evita abrir una copia vieja con el mismo nombre en Descargas.
const sello = () => new Date().toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).replace(/:/g, '');

export default function PaginaOtrosi() {
  const { id, otrosiId } = useParams();
  const router = useRouter();
  const { usuario, cargando } = useUsuarioActual();
  const { proyecto } = useProyectoActual();
  const [datos, setDatos] = useState(null);
  const [sucio, setSucio] = useState(false); // cambios en pantalla sin guardar
  const [f, setF] = useState(null);
  const [adicionales, setAdicionales] = useState([]);
  const [itemsContrato, setItemsContrato] = useState([]);
  const [ppto, setPpto] = useState([]);
  const [anticipos, setAnticipos] = useState([]);
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const [trabajando, setTrabajando] = useState('');
  const [archivoFirmado, setArchivoFirmado] = useState(null);
  const [archivoPolizas, setArchivoPolizas] = useState(null);

  const esAdmin = usuario?.rol === 'admin';
  const puedeEditar = esAdmin || usuario?.rol === 'operativo'; // 086: el operativo prepara; el admin aprueba (genera)

  async function cargar() {
    const s = crearClienteSupabase();
    const { data, error: err } = await s.rpc('otrosi_datos', { p_otrosi: otrosiId });
    if (err) { setError(err.message); return; }
    setDatos(data);
    const o = data.otrosi;
    const [{ data: its }, { data: ants }, { data: ots }] = await Promise.all([
      s.from('contrato_items').select('id, codigo, descripcion, unidad, cantidad, valor_unitario, es_adicional, otrosi_id, orden').eq('contrato_id', id).order('orden'),
      s.from('v_ordenes_compra_calculadas').select('id, folio, fecha, subtotal, estado').eq('contrato_id', id).eq('tipo_pago', 'ANTICIPO').eq('estado', 'VIGENTE').order('fecha'),
      s.from('contrato_otrosies').select('id, anticipo_oc_id').eq('contrato_id', id),
    ]);
    const usadas = new Set((ots || []).filter((x) => x.id !== otrosiId && x.anticipo_oc_id).map((x) => x.anticipo_oc_id));
    setAnticipos((ants || []).filter((a) => !usadas.has(a.id)));
    setItemsContrato(its || []);
    setAdicionales((its || []).filter((i) => i.es_adicional && (!i.otrosi_id || i.otrosi_id === otrosiId)));
    // Garantías: todas las opciones de la plantilla, marcadas las que trae el otrosí.
    const opciones = data.plantilla?.garantias_exigidas?.opciones || [];
    const gOt = Object.fromEntries((o.garantias || []).map((g) => [g.clave, g]));
    setSucio(false);
    setF({
      fecha_firma: o.fecha_firma || '', lugar_firma: o.lugar_firma || '', motivo: o.motivo || '',
      prorroga: !!o.nueva_fecha_terminacion, nueva_fecha_terminacion: o.nueva_fecha_terminacion || '',
      anticipo_pct: o.anticipo_pct ? String(o.anticipo_pct) : '', anticipo_oc_id: o.anticipo_oc_id || '',
      garantias: opciones.map((op) => ({
        clave: op.clave, amparo: op.amparo,
        activa: !!gOt[op.clave] && gOt[op.clave].activa !== false,
        pct: String(gOt[op.clave]?.pct ?? Math.round(num(op.pct) * 10000) / 100),
        vigencia: gOt[op.clave]?.vigencia ?? op.vigencia ?? '',
      })),
      clausulas: (o.clausulas || []).length ? o.clausulas : [''],
      asignados: (its || []).filter((i) => i.otrosi_id === otrosiId).map((i) => i.id),
      nuevos: [],
      cambios: (o.cambios || []).map((c) => ({ item_id: c.item_id, cantidad_nueva: String(c.cantidad_nueva), valor_unitario_nuevo: String(c.valor_unitario_nuevo) })),
    });
    if (proyecto?.id) {
      const { data: pres } = await s.from('presupuestos').select('id').eq('proyecto_id', proyecto.id).maybeSingle();
      if (pres) {
        const { data: caps } = await s.from('presupuesto_capitulos').select('id').eq('presupuesto_id', pres.id);
        const { data: pi } = await s.from('presupuesto_items').select('id, codigo, descripcion, unidad, valor_unitario, capitulo_id')
          .in('capitulo_id', (caps || []).map((c) => c.id)).order('codigo');
        setPpto(pi || []);
      }
    }
  }
  useEffect(() => { if (usuario) cargar(); }, [usuario, proyecto?.id]); // eslint-disable-line

  const estado = datos?.otrosi?.estado;
  const bloqueado = !puedeEditar || estado === 'FIRMADO' || (!esAdmin && (estado === 'GENERADO' || estado === 'FIRMADO_HABITATUM'));

  // Valores en vivo (mismo cálculo que la base de datos).
  const calc = useMemo(() => {
    if (!datos || !f) return null;
    const asignados = itemsContrato.filter((i) => f.asignados.includes(i.id));
    const nuevos = f.nuevos.filter((n) => num(n.cantidad) > 0 && num(n.valor_unitario) > 0);
    const cambios = f.cambios.map((c) => {
      const it = itemsContrato.find((i) => i.id === c.item_id);
      return it ? { cantidad_anterior: num(it.cantidad), valor_unitario_anterior: num(it.valor_unitario), cantidad_nueva: num(c.cantidad_nueva), valor_unitario_nuevo: num(c.valor_unitario_nuevo) } : null;
    }).filter(Boolean);
    const adicion = adicionOtrosi([...asignados, ...nuevos], estado === 'FIRMADO' ? datos.otrosi.cambios : cambios);
    return valoresOtrosi(datos.contrato, adicion, datos.previos);
  }, [datos, f, itemsContrato, estado]);

  // Vista previa del documento con lo que hay en pantalla (mismo modelo que el PDF).
  const m = useMemo(() => {
    if (!datos || !f) return null;
    try {
      if (estado !== 'BORRADOR' && datos.otrosi) return modeloOtrosi(entradaModelo(datos));
      const asignados = itemsContrato.filter((i) => f.asignados.includes(i.id));
      const nuevos = f.nuevos.filter((n) => String(n.descripcion).trim()).map((n) => ({ ...n, cantidad: num(n.cantidad), valor_unitario: num(n.valor_unitario) }));
      const cambios = f.cambios.map((c) => {
        const it = itemsContrato.find((i) => i.id === c.item_id);
        return it ? { item_id: it.id, codigo: it.codigo, descripcion: it.descripcion, unidad: it.unidad, cantidad_anterior: num(it.cantidad), valor_unitario_anterior: num(it.valor_unitario), cantidad_nueva: num(c.cantidad_nueva), valor_unitario_nuevo: num(c.valor_unitario_nuevo) } : null;
      }).filter(Boolean);
      const oc = anticipos.find((a) => a.id === f.anticipo_oc_id) || (datos.anticipo_oc?.id === f.anticipo_oc_id ? { ...datos.anticipo_oc, subtotal: datos.anticipo_oc.valor } : null);
      return modeloOtrosi(entradaModelo({
        ...datos,
        items: [...asignados, ...nuevos],
        anticipo_oc: oc ? { folio: oc.folio, valor: oc.subtotal } : null,
        anticipos_previos: num(datos.anticipos_previos) + (datos.anticipo_oc && datos.anticipo_oc.id !== f.anticipo_oc_id ? num(datos.anticipo_oc.valor) : 0) - (oc && oc.id !== datos.anticipo_oc?.id ? num(oc.subtotal) : 0),
        otrosi: {
          ...datos.otrosi, fecha_firma: f.fecha_firma, lugar_firma: f.lugar_firma, motivo: f.motivo, cambios,
          nueva_fecha_terminacion: f.prorroga ? f.nueva_fecha_terminacion : null, anticipo_pct: num(f.anticipo_pct),
          garantias: f.garantias.filter((g) => g.activa).map((g) => ({ ...g, pct: num(g.pct) })),
          clausulas: f.clausulas,
        },
      }));
    } catch { return null; }
  }, [datos, f, itemsContrato, anticipos, estado]);
  const cl = (t) => m?.clausulas.find((c) => c.titulo === t);
  const tituloCl = (t, alterno) => { const c = cl(t); return c ? `CLÁUSULA ${c.ordinal}. ${c.titulo}` : alterno; };

  if (cargando || !usuario) return null;
  if (!datos || !f) return (<div><NavBar usuario={usuario} proyecto={proyecto} /><main className="p-8">{error || 'Cargando…'}</main></div>);

  const o = datos.otrosi;
  const k = datos.contrato;
  const conImp = ['IVA', 'AIU', 'IVA_UTILIDAD'].includes(k.regimen_impuesto);
  const set = (campo, v) => { setSucio(true); setF((x) => ({ ...x, [campo]: v })); };
  const anticipoSugerido = Math.round((calc?.adicion || 0) * num(f.anticipo_pct) / 100);
  const ocAnticipo = anticipos.find((a) => a.id === f.anticipo_oc_id) || (datos.anticipo_oc?.id === f.anticipo_oc_id ? datos.anticipo_oc : null);
  const itemsCambiables = itemsContrato.filter((i) => i.otrosi_id !== otrosiId);

  async function token() {
    const { data: { session } } = await crearClienteSupabase().auth.getSession();
    return session?.access_token || '';
  }
  async function ejecutar(nombre, fn, ok) {
    setError(''); setAviso(''); setTrabajando(nombre);
    try { await fn(crearClienteSupabase()); if (ok) setAviso(ok); } catch (e) { setError(e.message || String(e)); }
    setTrabajando('');
  }
  function datosParaGuardar() {
    return {
      fecha_firma: f.fecha_firma || null, lugar_firma: f.lugar_firma, motivo: f.motivo,
      nueva_fecha_terminacion: f.prorroga ? (f.nueva_fecha_terminacion || null) : null,
      anticipo_pct: num(f.anticipo_pct), anticipo_oc_id: f.anticipo_oc_id || null,
      garantias: f.garantias.filter((g) => g.activa).map((g) => ({ clave: g.clave, activa: true, pct: num(g.pct), vigencia: String(g.vigencia || '').trim() })),
      clausulas: f.clausulas.map((c) => String(c).trim()).filter(Boolean),
      items_asignados: f.asignados,
      items_nuevos: f.nuevos.filter((n) => String(n.descripcion).trim()).map((n) => ({ ...n, cantidad: num(n.cantidad), valor_unitario: num(n.valor_unitario) })),
      cambios: f.cambios.filter((c) => c.item_id).map((c) => ({ item_id: c.item_id, cantidad_nueva: num(c.cantidad_nueva), valor_unitario_nuevo: num(c.valor_unitario_nuevo) })),
    };
  }
  async function guardarEn(s) {
    const { error: err } = await s.rpc('guardar_otrosi', { p_contrato: id, p_otrosi: otrosiId, p_datos: datosParaGuardar() });
    if (err) throw err;
    await cargar();
  }
  const guardar = () => ejecutar('guardar', guardarEn, 'Borrador guardado.');
  function solicitar() {
    if (!window.confirm(`¿Enviar el Otrosí No. ${o.numero} a aprobación del administrador?`)) return;
    ejecutar('solicitar', async (s) => {
      await guardarEn(s);
      const { error: err } = await s.rpc('solicitar_aprobacion_otrosi', { p_otrosi: otrosiId });
      if (err) throw err;
      await cargar();
    }, 'Enviado a aprobación. El administrador lo revisa y lo genera.');
  }
  async function abrirPdf() {
    await compartirOAbrirArchivo(`/api/contratos/${id}/otrosies/${otrosiId}/pdf`, `Otrosí No. ${o.numero} - Contrato ${k.numero_contrato} - ${(ESTADOS[estado]?.[0] || estado || '').replace(/,.*/, '')} ${sello()}.pdf`, {
      headers: { Authorization: `Bearer ${await token()}` },
    });
  }
  // Con cambios sin guardar sobre un otrosí Generado/Firmado por HABITATUM, el PDF saldría de la foto fija anterior:
  // se guardan primero (vuelve a Borrador) para que el PDF muestre lo que está en pantalla.
  const vistaPrevia = () => {
    if (!bloqueado && sucio && estado !== 'BORRADOR' && !window.confirm('Tiene cambios sin guardar. Para verlos en el PDF se guardan y el otrosí vuelve a Borrador (luego debe generarlo otra vez). ¿Continuar?')) return;
    ejecutar('vista', async (s) => { if (!bloqueado && (estado === 'BORRADOR' || sucio)) await guardarEn(s); await abrirPdf(); });
  };
  function generar() {
    if (!window.confirm(`¿Generar el Otrosí No. ${o.numero}? Queda guardada la foto fija del documento para firmar.`)) return;
    ejecutar('generar', async (s) => {
      await guardarEn(s);
      const { error: err } = await s.rpc('generar_otrosi', { p_otrosi: otrosiId });
      if (err) throw err;
      await cargar();
      await abrirPdf();
    }, 'Otrosí generado. Imprímalo, fírmenlo y suba el escaneado abajo.');
  }
  function crearAnticipo() {
    if (!(anticipoSugerido > 0)) { setError('Indique el % de anticipo adicional.'); return; }
    if (!window.confirm(`¿Crear la orden de anticipo por ${formatoPesos(anticipoSugerido)} (${f.anticipo_pct}% de la adición antes de impuestos)?`)) return;
    ejecutar('anticipo', async (s) => {
      const { data, error: err } = await s.rpc('crear_anticipo_contrato', { p_contrato: id, p_valor: anticipoSugerido, p_fecha: new Date().toISOString().slice(0, 10), p_notas: `Anticipo adicional del Otrosí No. ${o.numero}.` });
      if (err) throw err;
      const { error: e2 } = await s.rpc('guardar_otrosi', { p_contrato: id, p_otrosi: otrosiId, p_datos: { ...datosParaGuardar(), anticipo_oc_id: data.oc_id } });
      if (e2) throw e2;
      await cargar();
    }, 'Orden de anticipo creada y enlazada al otrosí.');
  }
  // 092: firma electrónica del representante legal (solo todo costo, otrosí Generado).
  function firmarHabitatum() {
    if (sucio) { setError('Tiene cambios sin guardar: lo que se firma es el otrosí generado. Guarde y vuelva a generar el otrosí antes de firmar.'); return; }
    if (!window.confirm(`Vas a firmar el Otrosí No. ${o.numero} del contrato ${k.numero_contrato} por ${formatoPesos(o.total)} como representante legal de HABITATUM S.A.S., con tu firma guardada.\n\nEl PDF queda congelado con tu firma y el pie de auditoría. ¿Firmar?`)) return;
    ejecutar('firmaH', async () => {
      const r = await fetch(`/api/contratos/${id}/otrosies/${otrosiId}/firmar`, { method: 'POST', headers: { Authorization: `Bearer ${await token()}` } });
      if (!r.ok) throw new Error(await r.text());
      await cargar();
    }, 'Otrosí firmado por HABITATUM. Descárguelo, hágalo firmar por el contratista y suba el escaneado abajo.');
  }

  function marcarFirmado() {
    if (!archivoFirmado || !/\.pdf$/i.test(archivoFirmado.name)) { setError('Elija el PDF escaneado del otrosí firmado.'); return; }
    if (!window.confirm(`¿Marcar el Otrosí No. ${o.numero} como FIRMADO? Quedará bloqueado y su valor se suma al valor vigente del contrato.`)) return;
    ejecutar('firmar', async (s) => {
      const ruta = `${id}/otrosi-${o.numero}-firmado-${Date.now()}.pdf`;
      const { error: e1 } = await s.storage.from('contratos-firmados').upload(ruta, archivoFirmado, { contentType: 'application/pdf' });
      if (e1) throw e1;
      const { error: e2 } = await s.rpc('firmar_otrosi', { p_otrosi: otrosiId, p_path: ruta });
      if (e2) throw e2;
      setArchivoFirmado(null);
      await cargar();
    }, 'Otrosí firmado: el valor vigente del contrato quedó actualizado.');
  }
  function subirPolizas() {
    if (!archivoPolizas || !/\.pdf$/i.test(archivoPolizas.name)) { setError('Elija el PDF del anexo de pólizas.'); return; }
    ejecutar('polizas', async (s) => {
      const ruta = `${id}/otrosi-${o.numero}-polizas-${Date.now()}.pdf`;
      const { error: e1 } = await s.storage.from('contratos-firmados').upload(ruta, archivoPolizas, { contentType: 'application/pdf' });
      if (e1) throw e1;
      const { error: e2 } = await s.rpc('asignar_polizas_otrosi', { p_otrosi: otrosiId, p_path: ruta });
      if (e2) throw e2;
      setArchivoPolizas(null);
      await cargar();
    }, 'Anexo de pólizas guardado.');
  }
  async function ver(path) {
    const { data, error: err } = await crearClienteSupabase().storage.from('contratos-firmados').createSignedUrl(path, 300);
    if (err) { setError(err.message); return; }
    window.open(data.signedUrl, '_blank', 'noopener');
  }
  function eliminar() {
    if (!window.confirm(`¿Eliminar el Otrosí No. ${o.numero}? Sus ítems quedan como adicionales del contrato, sin otrosí.`)) return;
    ejecutar('eliminar', async (s) => {
      const { error: err } = await s.rpc('eliminar_otrosi', { p_otrosi: otrosiId });
      if (err) throw err;
      router.push(`/contratos/${id}`);
    });
  }

  const [etq, clase] = ESTADOS[estado] || ['', ''];
  return (
    <div>
      <NavBar usuario={usuario} proyecto={proyecto} />
      <main className="p-4 sm:p-8 max-w-4xl mx-auto space-y-5 pb-44 sm:pb-32">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <Link href={`/contratos/${id}`} className="text-sm text-neutral-500 hover:underline">← Contrato {k.numero_contrato}</Link>
            <div className="flex items-center gap-3 mt-1">
              <h1 className="text-2xl font-semibold">Otrosí No. {o.numero}</h1>
              <span className={`text-xs font-semibold px-2 py-1 rounded ${clase}`}>{etq}</span>
            </div>
            <p className="text-sm text-neutral-500">{datos.proveedor?.nombre} · {k.concepto}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button onClick={vistaPrevia} disabled={!!trabajando} className="border px-3 py-2 rounded text-sm disabled:opacity-50">
              {trabajando === 'vista' ? 'Generando…' : (estado === 'BORRADOR' || sucio) ? 'Vista previa PDF' : 'Descargar PDF'}
            </button>
            {esAdmin && estado === 'GENERADO' && datos.plantilla?.contratante_fijo && (
              <button onClick={firmarHabitatum} disabled={!!trabajando} className="bg-emerald-700 text-white px-3 py-2 rounded text-sm disabled:opacity-50">
                {trabajando === 'firmaH' ? 'Firmando…' : 'Firmar con mi firma guardada'}
              </button>
            )}
            {o.firmado_path && <button onClick={() => ver(o.firmado_path)} className="border border-green-300 text-green-800 px-3 py-2 rounded text-sm">Ver firmado</button>}
          </div>
        </div>

        {!puedeEditar && <p className="text-xs text-neutral-600 bg-hueso border rounded p-3">Solo administradores y operativos preparan otrosíes. Usted puede ver y descargar.</p>}
        {estado === 'BORRADOR' && o.solicitado_en && (
          <p className="text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded p-3">
            {esAdmin ? 'Pendiente de tu aprobación: revisa el PDF y presiona "Aprobar y generar".' : 'Enviado a aprobación del administrador. Si lo editas, debes volver a enviarlo.'}
          </p>
        )}
        {estado === 'BORRADOR' && !esAdmin && puedeEditar && !o.solicitado_en && <p className="text-xs text-neutral-600 bg-hueso border rounded p-3">Prepare el otrosí y presione "Enviar a aprobación". El administrador lo aprueba, lo genera y lo firma.</p>}
        {estado === 'FIRMADO' && <p className="text-xs text-green-900 bg-green-50 border border-green-200 rounded p-3">Otrosí firmado: bloqueado. Su valor ya está sumado al valor vigente del contrato.</p>}
        {sucio && estado !== 'BORRADOR' && !bloqueado && <p className="text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded p-3">Tiene cambios sin guardar. El PDF generado todavía no los incluye: guarde y vuelva a generar el otrosí.</p>}
        {estado === 'FIRMADO_HABITATUM' && <p className="text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded p-3">Firmado electrónicamente por HABITATUM: el PDF quedó congelado con la firma y el pie de auditoría. Falta la firma del contratista: descárguelo, hágalo firmar y suba el escaneado abajo. Su valor suma al contrato cuando quede Firmado.</p>}
        {estado === 'GENERADO' && esAdmin && <p className="text-xs text-blue-900 bg-blue-50 border border-blue-200 rounded p-3">Generado. Si guarda cambios vuelve a Borrador y debe generarlo otra vez. Cuando esté firmado, suba el escaneado abajo.</p>}

        <p className="text-xs text-neutral-600 bg-hueso border rounded p-3">
          La pantalla sigue el orden del documento. Los campos en blanco los llena usted; los recuadros punteados muestran el texto
          que la App arma sola, tal como saldrá en el PDF.
        </p>

        <Seccion titulo="I. Partes" nota="Automático: sale del documento del contrato (contratante y contratista).">
          {m && <EnPdf donde="I. PARTES"><p>{m.partes}</p></EnPdf>}
        </Seccion>

        <Seccion titulo="II. Consideraciones" nota="La 1 y la última son automáticas. El motivo es la consideración 2 y se imprime precedido de “Que…”.">
          {m && <EnPdf donde="II. CONSIDERACIONES · punto 1"><p>1. {m.consideraciones[0]}</p></EnPdf>}
          <label className="text-sm space-y-1 block"><span className="text-xs text-neutral-500">Motivo (consideración 2). Escríbalo sin “Que”: la App lo agrega.</span>
            <textarea disabled={bloqueado} rows={3} value={f.motivo} onChange={(e) => set('motivo', e.target.value)} className={CAMPO}
              placeholder="el Contratante requiere ampliar el alcance del Contrato con …" /></label>
          {m && <EnPdf donde="II. CONSIDERACIONES · completo">{m.consideraciones.map((t, i) => <p key={i}>{i + 1}. {t}</p>)}</EnPdf>}
        </Seccion>

        <Seccion titulo="III. Condiciones del otrosí" nota="Usted pone el lugar y la fecha de firma; el resto del cuadro es automático.">
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="text-sm space-y-1"><span className="text-xs text-neutral-500">Fecha de firma</span>
              <input type="date" disabled={bloqueado} value={f.fecha_firma} onChange={(e) => set('fecha_firma', e.target.value)} className={CAMPO} /></label>
            <label className="text-sm space-y-1"><span className="text-xs text-neutral-500">Lugar de firma</span>
              <input disabled={bloqueado} value={f.lugar_firma} onChange={(e) => set('lugar_firma', e.target.value)} className={CAMPO} /></label>
          </div>
          {m && <EnPdf donde="III. CONDICIONES DEL OTROSÍ">{m.condiciones.map(([a, b]) => <p key={a}><span className="text-neutral-500">{a}:</span> {b}</p>)}</EnPdf>}
        </Seccion>

        <h2 className="text-sm font-semibold text-neutral-600 pt-2">IV. CLÁUSULAS</h2>

        <Seccion titulo={tituloCl('ADICIÓN DEL ALCANCE', 'Adición del alcance')} nota="Los ítems que marque o cree aquí forman la tabla del Anexo 1 (A: ítems que se adicionan; B: ítems del contrato que se modifican).">
          <div>
            <p className="text-xs font-medium text-neutral-600 mb-1">Adicionales del contrato</p>
            {adicionales.length === 0 ? <p className="text-xs text-neutral-500">No hay ítems adicionales libres en este contrato.</p> : (
              <div className="border rounded divide-y text-sm">
                {adicionales.map((i) => (
                  <label key={i.id} className="flex items-center gap-2 px-3 py-2">
                    <input type="checkbox" disabled={bloqueado} checked={f.asignados.includes(i.id)}
                      onChange={(e) => set('asignados', e.target.checked ? [...f.asignados, i.id] : f.asignados.filter((x) => x !== i.id))} />
                    <span className="w-12 text-neutral-500">{i.codigo}</span>
                    <span className="flex-1">{i.descripcion}</span>
                    <span className="text-neutral-500 whitespace-nowrap">{num(i.cantidad)} {i.unidad} × {formatoPesos(i.valor_unitario)}</span>
                    <span className="w-28 text-right">{formatoPesos(num(i.cantidad) * num(i.valor_unitario))}</span>
                  </label>
                ))}
              </div>
            )}
            {!bloqueado && adicionales.length > 0 && (
              <button type="button" onClick={() => set('asignados', adicionales.map((i) => i.id))} className="text-xs underline text-dorado mt-1">Marcar todos</button>
            )}
          </div>

          {!bloqueado && (
            <div>
              <p className="text-xs font-medium text-neutral-600 mb-1">Ítems nuevos (se crean al guardar)</p>
              {f.nuevos.map((n, j) => {
                const setN = (c, v) => set('nuevos', f.nuevos.map((x, q) => (q === j ? { ...x, [c]: v } : x)));
                return (
                  <div key={j} className="grid grid-cols-12 gap-1 mb-1 text-sm">
                    <select value={n.presupuesto_item_id} onChange={(e) => {
                      const p = ppto.find((x) => x.id === e.target.value);
                      set('nuevos', f.nuevos.map((x, q) => (q === j ? { ...x, presupuesto_item_id: e.target.value, ...(p ? { codigo: x.codigo || p.codigo, descripcion: x.descripcion || p.descripcion, unidad: p.unidad || x.unidad } : {}) } : x)));
                    }} className="col-span-12 sm:col-span-3 border rounded px-2 py-1">
                      <option value="">Ítem del presupuesto (opcional)</option>
                      {ppto.map((p) => <option key={p.id} value={p.id}>{p.codigo} · {p.descripcion}</option>)}
                    </select>
                    <input placeholder="Código" value={n.codigo} onChange={(e) => setN('codigo', e.target.value)} className="col-span-3 sm:col-span-1 border rounded px-2 py-1" />
                    <input placeholder="Descripción" value={n.descripcion} onChange={(e) => setN('descripcion', e.target.value)} className="col-span-9 sm:col-span-3 border rounded px-2 py-1" />
                    <input placeholder="Un" value={n.unidad} onChange={(e) => setN('unidad', e.target.value)} className="col-span-2 sm:col-span-1 border rounded px-2 py-1" />
                    <input type="number" placeholder="Cant." value={n.cantidad} onChange={(e) => setN('cantidad', e.target.value)} className="col-span-3 sm:col-span-1 border rounded px-2 py-1 text-right" />
                    <input type="number" placeholder={conImp ? 'V. unit. antes de imp.' : 'V. unitario'} value={n.valor_unitario} onChange={(e) => setN('valor_unitario', e.target.value)} className="col-span-5 sm:col-span-2 border rounded px-2 py-1 text-right" />
                    <button type="button" onClick={() => set('nuevos', f.nuevos.filter((_, q) => q !== j))} className="col-span-2 sm:col-span-1 text-red-600 text-xs">Quitar</button>
                  </div>
                );
              })}
              <button type="button" onClick={() => set('nuevos', [...f.nuevos, { ...NUEVO }])} className="text-xs border rounded px-2 py-1">+ Ítem nuevo</button>
            </div>
          )}

          <div>
            <p className="text-xs font-medium text-neutral-600 mb-1">Cambios de ítems existentes (se aplican al firmar)</p>
            {(estado === 'FIRMADO' ? o.cambios : f.cambios).length === 0 && <p className="text-xs text-neutral-500">Sin cambios.</p>}
            {estado === 'FIRMADO' ? o.cambios.map((c) => (
              <p key={c.item_id} className="text-sm">{c.codigo} · {c.descripcion}: {num(c.cantidad_anterior)} → {num(c.cantidad_nueva)} {c.unidad} · {formatoPesos(c.valor_unitario_anterior)} → {formatoPesos(c.valor_unitario_nuevo)}</p>
            )) : f.cambios.map((c, j) => {
              const it = itemsContrato.find((i) => i.id === c.item_id);
              const setC = (campo, v) => set('cambios', f.cambios.map((x, q) => (q === j ? { ...x, [campo]: v } : x)));
              return (
                <div key={j} className="grid grid-cols-12 gap-1 mb-1 text-sm items-center">
                  <select disabled={bloqueado} value={c.item_id} onChange={(e) => {
                    const x = itemsContrato.find((i) => i.id === e.target.value);
                    set('cambios', f.cambios.map((y, q) => (q === j ? { item_id: e.target.value, cantidad_nueva: String(x?.cantidad ?? ''), valor_unitario_nuevo: String(x?.valor_unitario ?? '') } : y)));
                  }} className="col-span-12 sm:col-span-5 border rounded px-2 py-1">
                    <option value="">Elija el ítem…</option>
                    {itemsCambiables.map((i) => <option key={i.id} value={i.id}>{i.codigo} · {i.descripcion}</option>)}
                  </select>
                  <span className="col-span-12 sm:col-span-2 text-xs text-neutral-500">{it ? `Hoy: ${num(it.cantidad)} × ${formatoPesos(it.valor_unitario)}` : ''}</span>
                  <input disabled={bloqueado} type="number" placeholder="Cant. nueva" value={c.cantidad_nueva} onChange={(e) => setC('cantidad_nueva', e.target.value)} className="col-span-4 sm:col-span-2 border rounded px-2 py-1 text-right" />
                  <input disabled={bloqueado} type="number" placeholder="V. unit. nuevo" value={c.valor_unitario_nuevo} onChange={(e) => setC('valor_unitario_nuevo', e.target.value)} className="col-span-5 sm:col-span-2 border rounded px-2 py-1 text-right" />
                  {!bloqueado && <button type="button" onClick={() => set('cambios', f.cambios.filter((_, q) => q !== j))} className="col-span-3 sm:col-span-1 text-red-600 text-xs">Quitar</button>}
                </div>
              );
            })}
            {!bloqueado && <button type="button" onClick={() => set('cambios', [...f.cambios, { item_id: '', cantidad_nueva: '', valor_unitario_nuevo: '' }])} className="text-xs border rounded px-2 py-1">+ Cambio de ítem</button>}
          </div>
          {cl('ADICIÓN DEL ALCANCE') && <EnPdf donde={tituloCl('ADICIÓN DEL ALCANCE')}>{cl('ADICIÓN DEL ALCANCE').parrafos.map((p, i) => <p key={i}>{p}</p>)}</EnPdf>}
        </Seccion>

        {calc && (
          <Seccion titulo={tituloCl('VALOR', 'Valor')} nota="Automático: sale de los ítems. El impuesto se calcula sobre el valor acumulado; el valor inicial no cambia.">
            <div className="text-sm space-y-1">
              <div className="flex justify-between"><span>Valor inicial del contrato</span><span>{formatoPesos(calc.total_inicial)}</span></div>
              {calc.total_anteriores !== 0 && <div className="flex justify-between"><span>Otrosíes anteriores</span><span>{formatoPesos(calc.total_anteriores)}</span></div>}
              <div className="flex justify-between border-t pt-1"><span>{conImp ? 'Adición antes de impuestos' : 'Valor de la adición'}</span><span>{formatoPesos(calc.adicion)}</span></div>
              {conImp && <div className="flex justify-between"><span>Impuestos ({k.regimen_impuesto === 'IVA_UTILIDAD' ? `IVA ${k.pct_iva}% sobre la utilidad ${k.pct_u}%` : k.regimen_impuesto})</span><span>{formatoPesos(calc.impuestos)}</span></div>}
              <div className="flex justify-between font-semibold"><span>Valor de este otrosí</span><span>{formatoPesos(calc.total)}</span></div>
              <div className="flex justify-between font-semibold bg-hueso rounded px-2 py-1"><span>Valor vigente del contrato</span><span>{formatoPesos(calc.total_vigente)}</span></div>
            </div>
            {cl('VALOR') && <EnPdf donde={tituloCl('VALOR')}>{cl('VALOR').parrafos.map((p, i) => <p key={i}>{p}</p>)}</EnPdf>}
          </Seccion>
        )}

        <Seccion titulo={tituloCl('PLAZO', 'Plazo')}>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" disabled={bloqueado} checked={f.prorroga} onChange={(e) => set('prorroga', e.target.checked)} /> Prorrogar el plazo
          </label>
          {f.prorroga ? (
            <label className="text-sm space-y-1 block max-w-xs"><span className="text-xs text-neutral-500">Nueva fecha de terminación</span>
              <input type="date" disabled={bloqueado} value={f.nueva_fecha_terminacion} onChange={(e) => set('nueva_fecha_terminacion', e.target.value)} className={CAMPO} /></label>
          ) : null}
          {cl('PLAZO') && <EnPdf donde={tituloCl('PLAZO')}>{cl('PLAZO').parrafos.map((p, i) => <p key={i}>{p}</p>)}</EnPdf>}
        </Seccion>

        <Seccion titulo={tituloCl('ANTICIPO ADICIONAL', 'Anticipo adicional (opcional)')} nota="% sobre la adición antes de impuestos. Si lo deja en 0 y sin orden, esta cláusula no sale en el documento.">
          <div className="grid sm:grid-cols-3 gap-3 items-end">
            <label className="text-sm space-y-1"><span className="text-xs text-neutral-500">% anticipo adicional</span>
              <input type="number" disabled={bloqueado} value={f.anticipo_pct} onChange={(e) => set('anticipo_pct', e.target.value)} className={CAMPO} placeholder="0" /></label>
            <div className="text-sm"><span className="text-xs text-neutral-500 block">Valor</span>{formatoPesos(ocAnticipo ? ocAnticipo.subtotal ?? ocAnticipo.valor : anticipoSugerido)}</div>
            <label className="text-sm space-y-1"><span className="text-xs text-neutral-500">Orden de anticipo</span>
              <select disabled={bloqueado} value={f.anticipo_oc_id} onChange={(e) => set('anticipo_oc_id', e.target.value)} className={CAMPO}>
                <option value="">Sin enlazar</option>
                {anticipos.map((a) => <option key={a.id} value={a.id}>{a.folio} · {formatoPesos(a.subtotal)} · {a.fecha}</option>)}
              </select></label>
          </div>
          {ocAnticipo && Math.abs(num(ocAnticipo.subtotal ?? ocAnticipo.valor) - anticipoSugerido) > 1 && num(f.anticipo_pct) > 0 && (
            <p className="text-xs text-amber-800">La orden enlazada ({formatoPesos(ocAnticipo.subtotal ?? ocAnticipo.valor)}) no coincide con el {f.anticipo_pct}% de la adición ({formatoPesos(anticipoSugerido)}). El otrosí imprime el valor de la orden.</p>
          )}
          {esAdmin && !bloqueado && !f.anticipo_oc_id && anticipoSugerido > 0 && (
            <button type="button" onClick={crearAnticipo} disabled={!!trabajando} className="text-xs border rounded px-2 py-1">
              {trabajando === 'anticipo' ? 'Creando…' : `Crear orden de anticipo por ${formatoPesos(anticipoSugerido)}`}
            </button>
          )}
          {cl('ANTICIPO ADICIONAL') && <EnPdf donde={tituloCl('ANTICIPO ADICIONAL')}>{cl('ANTICIPO ADICIONAL').parrafos.map((p, i) => <p key={i}>{p}</p>)}</EnPdf>}
        </Seccion>

        <Seccion titulo={tituloCl('GARANTÍAS', 'Garantías (pólizas)')} nota="Marque los amparos que se amplían: salen en la tabla de esta cláusula con el nuevo valor asegurado. Si no marca ninguno, la cláusula no sale.">
          <div className="space-y-1">
            {f.garantias.map((g, j) => {
              const setG = (c, v) => set('garantias', f.garantias.map((x, q) => (q === j ? { ...x, [c]: v } : x)));
              return (
                <div key={g.clave} className="grid grid-cols-12 gap-2 items-center text-sm">
                  <label className="col-span-12 sm:col-span-6 flex items-center gap-2">
                    <input type="checkbox" disabled={bloqueado} checked={g.activa} onChange={(e) => setG('activa', e.target.checked)} />{g.amparo}
                  </label>
                  <input disabled={bloqueado || !g.activa} type="number" value={g.pct} onChange={(e) => setG('pct', e.target.value)} className="col-span-3 sm:col-span-1 border rounded px-2 py-1 text-right" />
                  <span className="col-span-1 text-xs">%</span>
                  <input disabled={bloqueado || !g.activa} value={g.vigencia} onChange={(e) => setG('vigencia', e.target.value)} className="col-span-8 sm:col-span-4 border rounded px-2 py-1" />
                </div>
              );
            })}
          </div>
          {cl('GARANTÍAS') && (
            <EnPdf donde={tituloCl('GARANTÍAS')}>
              {cl('GARANTÍAS').parrafos.map((p, i) => <p key={i}>{p}</p>)}
              {m.garantias.map((g) => <p key={g.amparo}>· {g.amparo}: {g.pct} de {g.base.toLowerCase()} = {g.valor} · {g.vigencia}</p>)}
            </EnPdf>
          )}
          <div className="flex flex-wrap items-center gap-2 border-t pt-3">
            {o.polizas_path ? <button onClick={() => ver(o.polizas_path)} className="text-sm border border-green-300 text-green-800 rounded px-3 py-1.5">Ver anexo de pólizas</button>
              : <span className="text-xs text-amber-800">Anexo de pólizas pendiente.</span>}
            {esAdmin && (
              <>
                <input type="file" accept="application/pdf" onChange={(e) => setArchivoPolizas(e.target.files?.[0] || null)} className="text-xs" />
                <button onClick={subirPolizas} disabled={!archivoPolizas || !!trabajando} className="text-sm border rounded px-3 py-1.5 disabled:opacity-50">
                  {trabajando === 'polizas' ? 'Subiendo…' : o.polizas_path ? 'Reemplazar anexo' : 'Subir anexo'}
                </button>
              </>
            )}
          </div>
        </Seccion>

        <Seccion titulo={tituloCl('CONDICIONES PARTICULARES DE ESTE OTROSÍ', 'Condiciones particulares (opcional)')} nota="Cada recuadro es un párrafo de esta cláusula. Si los deja vacíos, la cláusula no sale.">
          {f.clausulas.map((c, j) => (
            <div key={j} className="flex gap-2">
              <textarea disabled={bloqueado} rows={3} value={c} onChange={(e) => set('clausulas', f.clausulas.map((x, q) => (q === j ? e.target.value : x)))} className={CAMPO} />
              {!bloqueado && <button type="button" onClick={() => set('clausulas', f.clausulas.filter((_, q) => q !== j))} className="text-red-600 text-xs">Quitar</button>}
            </div>
          ))}
          {!bloqueado && <button type="button" onClick={() => set('clausulas', [...f.clausulas, ''])} className="text-xs border rounded px-2 py-1">+ Párrafo</button>}
        </Seccion>

        <Seccion titulo={tituloCl('VIGENCIA DE LAS DEMÁS CLÁUSULAS', 'Vigencia de las demás cláusulas')} nota="Automática, siempre sale. Después van las firmas y el Anexo 1 con la tabla de ítems y el valor vigente.">
          {cl('VIGENCIA DE LAS DEMÁS CLÁUSULAS') && <EnPdf donde={tituloCl('VIGENCIA DE LAS DEMÁS CLÁUSULAS')}>{cl('VIGENCIA DE LAS DEMÁS CLÁUSULAS').parrafos.map((p, i) => <p key={i}>{p}</p>)}</EnPdf>}
        </Seccion>

        {esAdmin && (estado === 'GENERADO' || estado === 'FIRMADO_HABITATUM') && (
          <Seccion titulo="Otrosí firmado" nota="Suba el PDF escaneado con todas las firmas. Al marcarlo como firmado queda bloqueado y su valor se suma al valor vigente.">
            <div className="flex flex-wrap items-center gap-2">
              <input type="file" accept="application/pdf" onChange={(e) => setArchivoFirmado(e.target.files?.[0] || null)} className="text-sm" />
              <button onClick={marcarFirmado} disabled={!archivoFirmado || !!trabajando} className="bg-green-700 text-white px-4 py-2 rounded text-sm disabled:opacity-50">
                {trabajando === 'firmar' ? 'Subiendo…' : 'Marcar como firmado'}
              </button>
            </div>
          </Seccion>
        )}

        {error && <p className="text-red-600 text-sm bg-red-50 border border-red-200 rounded p-3">{error}</p>}
        {aviso && <p className="text-green-800 text-sm bg-green-50 border border-green-200 rounded p-3">{aviso}</p>}

        {!bloqueado && (
          <div className="fixed bottom-0 inset-x-0 bg-white border-t p-3 flex flex-wrap gap-2 justify-center z-10">
            <button onClick={guardar} disabled={!!trabajando} className="border px-4 py-2 rounded text-sm disabled:opacity-50">{trabajando === 'guardar' ? 'Guardando…' : 'Guardar borrador'}</button>
            {!esAdmin && estado === 'BORRADOR' && (
              <button onClick={solicitar} disabled={!!trabajando} className="bg-carbon text-hueso px-4 py-2 rounded text-sm disabled:opacity-50">{trabajando === 'solicitar' ? 'Enviando…' : o.solicitado_en ? 'Reenviar a aprobación' : 'Enviar a aprobación'}</button>
            )}
            {esAdmin && (
              <button onClick={generar} disabled={!!trabajando} className="bg-carbon text-hueso px-4 py-2 rounded text-sm disabled:opacity-50">{trabajando === 'generar' ? 'Generando…' : estado === 'GENERADO' ? 'Volver a generar' : o.solicitado_en ? 'Aprobar y generar' : 'Generar otrosí'}</button>
            )}
            {esAdmin && <button onClick={eliminar} disabled={!!trabajando} className="border border-red-300 text-red-700 px-4 py-2 rounded text-sm disabled:opacity-50">Eliminar</button>}
          </div>
        )}
      </main>
    </div>
  );
}
