'use client';
// 094 · Contabilidad de las OC: ventana flotante (sobre Órdenes de Compra) con todas las OC de la obra y sus
// facturas de proveedor. Una OC puede tener varias facturas; se van sumando. Solo admin y Contabilidad
// (la base de datos lo protege: tabla facturas_oc y almacén privado facturas-oc).
// Total de la factura = Subtotal + IVA (lo que dice la factura). Rete Renta se registra aparte.
import { Fragment, useEffect, useMemo, useState } from 'react';
import { crearClienteSupabase } from '@/lib/supabaseClient';
import { formatoPesos, mensajeErrorBD } from '@/lib/calculosOC';

const n = (v) => Number(v) || 0;
const TOL = 1; // tolerancia de $1 por redondeos

function fechaCorta(f) {
  if (!f) return '';
  const p = String(f).slice(0, 10).split('-');
  return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : String(f);
}
const hoy = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10); // fecha de Colombia

// "1.234.567,5" → 1234567.5
function aNumero(txt) {
  const limpio = String(txt ?? '').replace(/[^\d,]/g, '').replace(',', '.');
  const v = parseFloat(limpio);
  return Number.isFinite(v) ? v : 0;
}
function aTexto(v) {
  if (v === '' || v === null || v === undefined) return '';
  return Number(v).toLocaleString('es-CO', { maximumFractionDigits: 2 });
}

function CampoPesos({ etiqueta, valor, onCambio, ayuda, autoFocus }) {
  const [txt, setTxt] = useState(aTexto(valor));
  useEffect(() => { if (aNumero(txt) !== n(valor)) setTxt(aTexto(valor)); }, [valor]); // eslint-disable-line
  return (
    <label className="block">
      <span className="block text-xs text-neutral-500 mb-1">{etiqueta}</span>
      <div className="flex items-center border rounded bg-white focus-within:border-carbon">
        <span className="pl-2 text-neutral-400 text-sm">$</span>
        <input inputMode="decimal" autoFocus={autoFocus} value={txt} placeholder="0"
          onChange={(e) => { setTxt(e.target.value); onCambio(aNumero(e.target.value)); }}
          onBlur={() => setTxt(aTexto(aNumero(txt)))}
          className="w-full px-2 py-2 text-sm text-right outline-none rounded" />
      </div>
      {ayuda}
    </label>
  );
}

function estadoOC(totalOC, facturado) {
  if (facturado <= TOL) return { k: 'SIN', txt: 'Sin factura', cls: 'bg-red-100 text-red-800' };
  if (facturado > totalOC + TOL) return { k: 'SUPERA', txt: '⚠️ Supera la OC', cls: 'bg-amber-100 text-amber-900' };
  if (facturado >= totalOC - TOL) return { k: 'COMPLETA', txt: 'Completa', cls: 'bg-green-100 text-green-800' };
  return { k: 'PARCIAL', txt: 'Parcial', cls: 'bg-orange-100 text-orange-800' };
}

const VACIA = { numero: '', fecha: '', subtotal: 0, iva: 0, rete_renta: 0, observaciones: '' };

function FormFactura({ oc, inicial, onGuardada, onCancelar }) {
  const [f, setF] = useState(inicial ? { ...inicial } : { ...VACIA, fecha: hoy() });
  const [archivo, setArchivo] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const total = n(f.subtotal) + n(f.iva);
  const chip = (txt, fn) => <button type="button" onClick={fn} className="text-[11px] px-1.5 py-0.5 rounded border border-neutral-300 hover:border-carbon text-neutral-600">{txt}</button>;

  async function guardar(e) {
    e.preventDefault();
    setError('');
    if (!String(f.numero).trim()) return setError('Escriba el número de la factura.');
    if (!f.fecha) return setError('Escriba la fecha de la factura.');
    if (total <= 0) return setError('El subtotal o el IVA deben ser mayores que cero.');
    if (archivo && !/\.(pdf|jpe?g|png)$/i.test(archivo.name)) return setError('El archivo debe ser PDF, JPG o PNG.');
    if (archivo && archivo.size > 10 * 1024 * 1024) return setError('El archivo pesa más de 10 MB.');
    setGuardando(true);
    try {
      const s = crearClienteSupabase();
      let archivo_path = f.archivo_path || null;
      if (archivo) {
        const ext = archivo.name.split('.').pop().toLowerCase().replace('jpeg', 'jpg');
        archivo_path = `${oc.proyecto_id}/${oc.id}/factura-${Date.now()}.${ext}`;
        const { error: e1 } = await s.storage.from('facturas-oc').upload(archivo_path, archivo, { contentType: archivo.type || undefined });
        if (e1) throw e1;
      }
      const fila = {
        numero: String(f.numero).trim(), fecha: f.fecha, subtotal: n(f.subtotal), iva: n(f.iva), rete_renta: n(f.rete_renta),
        observaciones: f.observaciones?.trim() || null, archivo_path,
      };
      const { error: e2 } = inicial
        ? await s.from('facturas_oc').update(fila).eq('id', inicial.id)
        : await s.from('facturas_oc').insert({ ...fila, oc_id: oc.id, proyecto_id: oc.proyecto_id });
      if (e2) throw e2;
      onGuardada();
    } catch (err) { setError(mensajeErrorBD(err.message || String(err))); }
    setGuardando(false);
  }

  return (
    <form onSubmit={guardar} className="bg-white border border-dorado/40 rounded-lg p-4 space-y-3 shadow-sm">
      <p className="text-sm font-medium">{inicial ? `Editar factura ${inicial.numero}` : `Nueva factura · ${oc.folio}`}</p>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <label className="block col-span-1 sm:col-span-2">
          <span className="block text-xs text-neutral-500 mb-1">No. de factura</span>
          <input value={f.numero} onChange={(e) => set('numero', e.target.value)} autoFocus placeholder="Ej. FE-1234" className="w-full border rounded px-2 py-2 text-sm" />
        </label>
        <label className="block col-span-1 sm:col-span-2">
          <span className="block text-xs text-neutral-500 mb-1">Fecha de la factura</span>
          <input type="date" value={f.fecha} onChange={(e) => set('fecha', e.target.value)} className="w-full border rounded px-2 py-2 text-sm" />
        </label>
        <CampoPesos etiqueta="Subtotal" valor={f.subtotal} onCambio={(v) => set('subtotal', v)} />
        <CampoPesos etiqueta="IVA" valor={f.iva} onCambio={(v) => set('iva', v)}
          ayuda={<div className="flex gap-1 mt-1">{chip('19%', () => set('iva', Math.round(n(f.subtotal) * 0.19)))}{chip('0', () => set('iva', 0))}</div>} />
        <CampoPesos etiqueta="Rete Renta" valor={f.rete_renta} onCambio={(v) => set('rete_renta', v)}
          ayuda={<div className="flex gap-1 mt-1">{[2.5, 4, 11].map((p) => <Fragment key={p}>{chip(`${String(p).replace('.', ',')}%`, () => set('rete_renta', Math.round(n(f.subtotal) * p / 100)))}</Fragment>)}</div>} />
        <div>
          <span className="block text-xs text-neutral-500 mb-1">Total factura</span>
          <div className="border rounded px-2 py-2 text-sm text-right bg-hueso font-semibold">{formatoPesos(total)}</div>
          <span className="block text-[11px] text-neutral-400 mt-1">Subtotal + IVA</span>
        </div>
      </div>
      <div className="grid sm:grid-cols-2 gap-3">
        <label className="block">
          <span className="block text-xs text-neutral-500 mb-1">Archivo de la factura (PDF, JPG o PNG){f.archivo_path ? ' · ya tiene uno: elija otro solo para reemplazarlo' : ''}</span>
          <input type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setArchivo(e.target.files?.[0] || null)} className="text-sm w-full" />
        </label>
        <label className="block">
          <span className="block text-xs text-neutral-500 mb-1">Observaciones (opcional)</span>
          <input value={f.observaciones || ''} onChange={(e) => set('observaciones', e.target.value)} className="w-full border rounded px-2 py-2 text-sm" />
        </label>
      </div>
      {error && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-2">{error}</p>}
      <div className="flex gap-2 justify-end">
        <button type="button" onClick={onCancelar} className="px-3 py-2 text-sm rounded border">Cancelar</button>
        <button disabled={guardando} className="px-4 py-2 text-sm rounded bg-carbon text-hueso disabled:opacity-50">{guardando ? 'Guardando…' : 'Guardar factura'}</button>
      </div>
    </form>
  );
}

export default function ContabilidadOC({ proyecto, ordenes, onCerrar }) {
  const [facturas, setFacturas] = useState(null);
  const [abierta, setAbierta] = useState(null); // id de la OC desplegada
  const [form, setForm] = useState(null); // { ocId, factura? }
  const [busqueda, setBusqueda] = useState('');
  const [filtro, setFiltro] = useState('TODAS');
  const [verAnuladas, setVerAnuladas] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    (async () => {
      const s = crearClienteSupabase();
      const { data } = await s.from('facturas_oc').select('*').eq('proyecto_id', proyecto.id).order('fecha').order('creado_en');
      setFacturas(data || []);
    })();
  }, [proyecto.id, version]);

  useEffect(() => {
    const esc = (e) => { if (e.key === 'Escape') onCerrar(); };
    document.addEventListener('keydown', esc);
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', esc); document.body.style.overflow = ''; };
  }, [onCerrar]);

  const porOC = useMemo(() => {
    const m = {};
    (facturas || []).forEach((f) => { (m[f.oc_id] ||= []).push(f); });
    return m;
  }, [facturas]);

  const filas = useMemo(() => ordenes
    .filter((o) => o.estado !== 'ANULADA')
    .map((o) => {
      const lista = porOC[o.id] || [];
      const vigentes = lista.filter((f) => !f.anulada);
      const facturado = vigentes.reduce((a, f) => a + n(f.total), 0);
      return {
        o, lista, facturado,
        subtotal: vigentes.reduce((a, f) => a + n(f.subtotal), 0),
        iva: vigentes.reduce((a, f) => a + n(f.iva), 0),
        rete: vigentes.reduce((a, f) => a + n(f.rete_renta), 0),
        porFacturar: Math.max(0, n(o.total) - facturado),
        estado: estadoOC(n(o.total), facturado),
      };
    }), [ordenes, porOC]);

  const visibles = filas.filter((r) => {
    if (filtro !== 'TODAS' && r.estado.k !== filtro && !(filtro === 'PARCIAL' && r.estado.k === 'SUPERA')) return false;
    const t = `${r.o.folio} ${r.o.proveedores?.nombre || ''} ${r.o.contratos?.numero_contrato || ''} ${r.lista.map((f) => f.numero).join(' ')}`.toLowerCase();
    return !busqueda || t.includes(busqueda.toLowerCase());
  });
  const suma = (k) => visibles.reduce((a, r) => a + n(typeof k === 'function' ? k(r) : r[k]), 0);
  const cuenta = (k) => filas.filter((r) => r.estado.k === k).length;

  async function verArchivo(path) {
    const w = window.open('', '_blank');
    const { data, error } = await crearClienteSupabase().storage.from('facturas-oc').createSignedUrl(path, 300);
    if (error || !data?.signedUrl) { w?.close(); window.alert('No se pudo abrir el archivo.'); return; }
    if (w) w.location.href = data.signedUrl; else window.location.href = data.signedUrl;
  }

  async function anular(f, valor) {
    if (valor && !window.confirm(`¿Anular la factura ${f.numero} por ${formatoPesos(f.total)}? Deja de sumar en lo facturado (el registro queda guardado).`)) return;
    const { error } = await crearClienteSupabase().from('facturas_oc').update({ anulada: valor }).eq('id', f.id);
    if (error) window.alert(mensajeErrorBD(error.message)); else setVersion((v) => v + 1);
  }

  const guardada = () => { setForm(null); setVersion((v) => v + 1); };
  const Tarjeta = ({ t, v, cls = '', solo = '' }) => (
    <div className={`bg-white border rounded-lg px-2 sm:px-3 py-1.5 sm:py-2 min-w-0 ${solo}`}>
      <p className="text-[11px] text-neutral-500 truncate">{t}</p>
      <p className={`text-xs sm:text-base font-semibold truncate ${cls}`}>{v}</p>
    </div>
  );

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/40 sm:p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) onCerrar(); }}>
      <div className="bg-hueso w-full sm:max-w-6xl h-[94vh] sm:h-[88vh] rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Encabezado */}
        <div className="bg-carbon text-hueso px-4 sm:px-6 py-3 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <p className="text-xs text-dorado uppercase tracking-wider">Contabilidad · facturas de proveedores</p>
            <p className="font-semibold truncate">{proyecto.nombre}</p>
          </div>
          <button onClick={onCerrar} aria-label="Cerrar" className="text-2xl leading-none px-2 hover:text-dorado">×</button>
        </div>

        <div className="p-3 sm:p-5 space-y-3 shrink-0 border-b border-dorado/20">
          <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
            <Tarjeta t="Total OC" v={formatoPesos(suma((r) => r.o.total))} />
            <Tarjeta t="Facturado" v={formatoPesos(suma('facturado'))} cls="text-green-800" />
            <Tarjeta t="Por facturar" v={formatoPesos(suma('porFacturar'))} cls="text-red-800" />
            <Tarjeta t="IVA facturado" v={formatoPesos(suma('iva'))} solo="hidden sm:block" />
            <Tarjeta t="Rete Renta" v={formatoPesos(suma('rete'))} solo="hidden sm:block" />
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <input value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="Buscar folio, proveedor, contrato o No. de factura…" className="border rounded px-3 py-2 text-sm flex-1 bg-white" />
            <div className="flex gap-1 overflow-x-auto">
              {[['TODAS', `Todas (${filas.length})`], ['SIN', `Sin factura (${cuenta('SIN')})`], ['PARCIAL', `Parcial (${cuenta('PARCIAL') + cuenta('SUPERA')})`], ['COMPLETA', `Completa (${cuenta('COMPLETA')})`]].map(([k, t]) => (
                <button key={k} onClick={() => setFiltro(k)} className={`text-xs px-3 py-2 rounded whitespace-nowrap border ${filtro === k ? 'bg-carbon text-hueso border-carbon' : 'bg-white'}`}>{t}</button>
              ))}
            </div>
          </div>
        </div>

        {/* Lista de OC */}
        <div className="flex-1 overflow-y-auto px-3 sm:px-5 py-3">
          {facturas === null ? <p className="text-sm text-neutral-500 p-4">Cargando…</p> : (
            <>
              <div className="hidden md:grid grid-cols-[110px_110px_1fr_90px_120px_120px_120px_120px_120px] gap-2 px-3 py-2 text-[11px] uppercase tracking-wide text-neutral-500">
                <span>Folio</span><span>Contrato</span><span>Proveedor</span><span>Fecha</span><span className="text-right">Total</span><span className="text-right">A pagar</span><span className="text-right">Facturado</span><span className="text-right">Por facturar</span><span className="text-center">Estado</span>
              </div>
              <div className="space-y-2">
                {visibles.map((r) => {
                  const o = r.o; const ab = abierta === o.id;
                  const lista = verAnuladas ? r.lista : r.lista.filter((f) => !f.anulada);
                  return (
                    <div key={o.id} className={`bg-white border rounded-lg ${ab ? 'border-dorado shadow' : ''}`}>
                      <button onClick={() => { setAbierta(ab ? null : o.id); setForm(null); }} className="w-full text-left px-3 py-2.5 hover:bg-neutral-50 rounded-lg">
                        {/* Escritorio */}
                        <div className="hidden md:grid grid-cols-[110px_110px_1fr_90px_120px_120px_120px_120px_120px] gap-2 items-center text-sm">
                          <span className="font-medium">{ab ? '▾' : '▸'} {o.folio}</span>
                          <span className="text-neutral-600">{o.contratos?.numero_contrato || '—'}</span>
                          <span className="truncate">{o.proveedores?.nombre}</span>
                          <span className="text-neutral-600">{fechaCorta(o.fecha)}</span>
                          <span className="text-right">{formatoPesos(o.total)}</span>
                          <span className="text-right">{formatoPesos(o.neto_a_pagar)}</span>
                          <span className="text-right">{formatoPesos(r.facturado)}</span>
                          <span className="text-right">{formatoPesos(r.porFacturar)}</span>
                          <span className="text-center"><span className={`text-[11px] px-2 py-0.5 rounded-full ${r.estado.cls}`}>{r.estado.txt}{r.lista.filter((f) => !f.anulada).length > 1 ? ` · ${r.lista.filter((f) => !f.anulada).length}` : ''}</span></span>
                        </div>
                        {/* Celular */}
                        <div className="md:hidden text-sm">
                          <div className="flex justify-between gap-2"><span className="font-medium">{ab ? '▾' : '▸'} {o.folio}</span><span className={`text-[11px] px-2 py-0.5 rounded-full ${r.estado.cls}`}>{r.estado.txt}</span></div>
                          <p className="text-neutral-600 truncate">{o.proveedores?.nombre}{o.contratos?.numero_contrato ? ` · ${o.contratos.numero_contrato}` : ''} · {fechaCorta(o.fecha)}</p>
                          <div className="grid grid-cols-3 gap-1 mt-1 text-xs">
                            <span>Total<br /><b>{formatoPesos(o.total)}</b></span>
                            <span>Facturado<br /><b className="text-green-800">{formatoPesos(r.facturado)}</b></span>
                            <span>Por facturar<br /><b className="text-red-800">{formatoPesos(r.porFacturar)}</b></span>
                          </div>
                        </div>
                      </button>

                      {ab && (
                        <div className="px-3 pb-3 space-y-3">
                          {lista.length > 0 ? (
                            <>
                            <div className="md:hidden space-y-2">
                              {lista.map((f) => (
                                <div key={f.id} className={`border rounded p-2 text-xs ${f.anulada ? 'opacity-50 line-through' : ''}`}>
                                  <div className="flex justify-between gap-2 text-sm"><b>{f.numero}</b><span>{fechaCorta(f.fecha)}</span></div>
                                  {f.observaciones && <p className="text-neutral-500">{f.observaciones}</p>}
                                  <div className="grid grid-cols-2 gap-x-3 mt-1">
                                    <span>Subtotal</span><span className="text-right">{formatoPesos(f.subtotal)}</span>
                                    <span>IVA</span><span className="text-right">{formatoPesos(f.iva)}</span>
                                    <span>Rete Renta</span><span className="text-right">{formatoPesos(f.rete_renta)}</span>
                                    <b>Total</b><b className="text-right">{formatoPesos(f.total)}</b>
                                  </div>
                                  <div className="flex gap-3 mt-2 no-underline">
                                    {f.archivo_path ? <button onClick={() => verArchivo(f.archivo_path)} className="underline text-[#6b4a22]">📎 Ver factura</button> : <span className="text-red-700">Sin archivo</span>}
                                    <span className="flex-1" />
                                    {!f.anulada && <button onClick={() => setForm({ ocId: o.id, factura: f })} className="underline">Editar</button>}
                                    {f.anulada ? <button onClick={() => anular(f, false)} className="underline">Restaurar</button> : <button onClick={() => anular(f, true)} className="underline text-red-700">Anular</button>}
                                  </div>
                                </div>
                              ))}
                              <div className="bg-hueso rounded p-2 text-xs grid grid-cols-2 gap-x-3 font-semibold">
                                <span>Suma ({r.lista.filter((f) => !f.anulada).length})</span><span className="text-right">{formatoPesos(r.facturado)}</span>
                                <span className="font-normal">Rete Renta</span><span className="text-right font-normal">{formatoPesos(r.rete)}</span>
                                <span className="font-normal">{r.estado.k === 'SUPERA' ? 'Supera la OC en' : 'Falta'}</span><span className="text-right font-normal">{formatoPesos(r.estado.k === 'SUPERA' ? r.facturado - n(o.total) : r.porFacturar)}</span>
                              </div>
                            </div>
                            <div className="hidden md:block overflow-x-auto">
                              <table className="w-full text-sm min-w-[720px]">
                                <thead><tr className="text-[11px] uppercase text-neutral-500 border-b">
                                  <th className="text-left py-1.5">No. factura</th><th className="text-left">Fecha</th><th className="text-right">Subtotal</th><th className="text-right">IVA</th><th className="text-right">Rete Renta</th><th className="text-right">Total</th><th className="text-center">Archivo</th><th />
                                </tr></thead>
                                <tbody>
                                  {lista.map((f) => (
                                    <tr key={f.id} className={`border-b border-neutral-100 ${f.anulada ? 'text-neutral-400 line-through' : ''}`}>
                                      <td className="py-1.5">{f.numero}{f.observaciones ? <span className="block text-[11px] text-neutral-500 no-underline">{f.observaciones}</span> : null}</td>
                                      <td>{fechaCorta(f.fecha)}</td>
                                      <td className="text-right">{formatoPesos(f.subtotal)}</td>
                                      <td className="text-right">{formatoPesos(f.iva)}</td>
                                      <td className="text-right">{formatoPesos(f.rete_renta)}</td>
                                      <td className="text-right font-medium">{formatoPesos(f.total)}</td>
                                      <td className="text-center">{f.archivo_path ? <button onClick={() => verArchivo(f.archivo_path)} className="underline text-[#6b4a22]">📎 Ver</button> : <span className="text-[11px] text-red-700">Sin archivo</span>}</td>
                                      <td className="text-right whitespace-nowrap space-x-2 text-xs">
                                        {!f.anulada && <button onClick={() => setForm({ ocId: o.id, factura: f })} className="underline">Editar</button>}
                                        {f.anulada
                                          ? <button onClick={() => anular(f, false)} className="underline">Restaurar</button>
                                          : <button onClick={() => anular(f, true)} className="underline text-red-700">Anular</button>}
                                      </td>
                                    </tr>
                                  ))}
                                  <tr className="font-semibold bg-hueso/60">
                                    <td className="py-1.5" colSpan={2}>Suma ({r.lista.filter((f) => !f.anulada).length})</td>
                                    <td className="text-right">{formatoPesos(r.subtotal)}</td>
                                    <td className="text-right">{formatoPesos(r.iva)}</td>
                                    <td className="text-right">{formatoPesos(r.rete)}</td>
                                    <td className="text-right">{formatoPesos(r.facturado)}</td>
                                    <td colSpan={2} className="text-right text-xs font-normal">
                                      {r.estado.k === 'SUPERA' ? <span className="text-amber-800">Supera la OC en {formatoPesos(r.facturado - n(o.total))}</span> : <span className="text-neutral-600">Falta {formatoPesos(r.porFacturar)}</span>}
                                    </td>
                                  </tr>
                                </tbody>
                              </table>
                            </div>
                            </>
                          ) : <p className="text-sm text-neutral-500">Esta OC todavía no tiene facturas registradas.</p>}

                          {form?.ocId === o.id
                            ? <FormFactura oc={{ ...o, proyecto_id: o.proyecto_id || proyecto.id }} inicial={form.factura} onGuardada={guardada} onCancelar={() => setForm(null)} />
                            : (
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <button onClick={() => setForm({ ocId: o.id })} className="bg-carbon text-hueso px-4 py-2 rounded text-sm">+ Agregar factura</button>
                                {r.lista.some((f) => f.anulada) && (
                                  <label className="text-xs text-neutral-500 flex items-center gap-1">
                                    <input type="checkbox" checked={verAnuladas} onChange={(e) => setVerAnuladas(e.target.checked)} /> Ver facturas anuladas
                                  </label>
                                )}
                              </div>
                            )}
                        </div>
                      )}
                    </div>
                  );
                })}
                {visibles.length === 0 && <p className="text-sm text-neutral-500 p-4 text-center">No hay órdenes de compra con ese filtro.</p>}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
