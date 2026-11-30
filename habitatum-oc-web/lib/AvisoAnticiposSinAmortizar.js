'use client';
import { useEffect, useState } from 'react';
import { crearClienteSupabase } from '@/lib/supabaseClient';
import { formatoPesos } from '@/lib/calculosOC';

// 088 · Aviso en Órdenes de Compra: anticipos con saldo cuyo proveedor ya tiene órdenes posteriores
// que no los amortizan (v_anticipos_sin_amortizar). Solo informa: en contratos puede ser intencional.
export default function AvisoAnticiposSinAmortizar({ proyectoId }) {
  const [lista, setLista] = useState([]);
  useEffect(() => {
    if (!proyectoId) return;
    crearClienteSupabase().from('v_anticipos_sin_amortizar').select('*').eq('proyecto_id', proyectoId).order('fecha')
      .then(({ data }) => setLista(data || []));
  }, [proyectoId]);
  if (!lista.length) return null;
  return (
    <div className="mb-4 bg-amber-50 border border-amber-300 rounded-lg p-3 text-sm space-y-1">
      <p className="font-medium text-amber-900">Anticipos con saldo y compras posteriores que no los amortizan</p>
      {lista.map((a) => (
        <p key={a.anticipo_id} className="text-amber-900">
          <b>{a.folio}</b> · {a.proveedor} · saldo {formatoPesos(a.saldo)} → sin amortizar en: {a.ocs_sin_amortizar}
          {a.contrato_id ? ' (contrato: revise si esos cortes debían amortizar)' : ''}
        </p>
      ))}
      <p className="text-xs text-amber-800">Si la compra cubría el anticipo, edite la orden y en Amortización use el anticipo con su valor.</p>
    </div>
  );
}
