'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { crearClienteSupabase } from '@/lib/supabaseClient';
import { formatoPesos } from '@/lib/calculosOC';

// 086 · Aviso al admin: otrosíes enviados a aprobación por un operativo en el proyecto actual.
export default function AvisoOtrosies({ proyectoId }) {
  const [lista, setLista] = useState([]);
  useEffect(() => {
    if (!proyectoId) return;
    crearClienteSupabase().from('contrato_otrosies')
      .select('id, numero, total, contrato_id, contratos!inner(numero_contrato, proyecto_id)')
      .eq('estado', 'BORRADOR').not('solicitado_en', 'is', null).eq('contratos.proyecto_id', proyectoId)
      .then(({ data }) => setLista(data || []));
  }, [proyectoId]);
  if (!lista.length) return null;
  return (
    <div className="mb-4 bg-amber-50 border border-amber-300 rounded-lg p-3 text-sm space-y-1">
      <p className="font-medium text-amber-900">Otrosíes pendientes de tu aprobación</p>
      {lista.map((o) => (
        <Link key={o.id} href={`/contratos/${o.contrato_id}/otrosies/${o.id}`} className="block text-blue-700 hover:underline">
          Contrato {o.contratos?.numero_contrato} · Otrosí No. {o.numero} · {formatoPesos(o.total)}
        </Link>
      ))}
    </div>
  );
}
