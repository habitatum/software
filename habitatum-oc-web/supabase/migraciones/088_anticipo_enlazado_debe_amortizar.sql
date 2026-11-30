-- 088 · Anticipos: guía y bloqueo (aprobado por Andrés, 30/11/2026). Caso de origen: OC-02-0091 (Casa 101, Cortinas y
-- Espacios YG): enlazada al anticipo OC-02-0033 ($1.036.464) con amortización 0 % y sin IVA; se corrigió a ítem
-- $1.480.663 + IVA 19 % = $1.761.989, amortización $1.036.464, a pagar $725.525.
-- 1) Trigger: una OC SIN contrato (servicio o compra) enlazada a un anticipo debe amortizar algo (> 0). En OC de
--    contrato no aplica (un corte puede no amortizar todavía). Solo al crear o al cambiar campos de amortización.
-- 2) Vista v_anticipos_sin_amortizar (security_invoker): anticipos con saldo > $100 cuyo proveedor (y contrato, si el
--    anticipo es de contrato) tiene OC posteriores vigentes sin amortización; se muestra como aviso en Órdenes de Compra.
-- En la app (FormularioOC): aviso "¿Esta compra lo cubre?" con Amortizar saldo / No, es otra compra, y el desglose
-- Total de la compra − pagado con el anticipo = se paga ahora.

create or replace function public.trg_oc_anticipo_debe_amortizar() returns trigger language plpgsql set search_path = public as $$
begin
  if new.tipo_pago = 'ANTICIPO' or new.contrato_id is not null or new.referencia_anticipo_id is null
     or coalesce(new.excluir_control, false) or new.estado = 'ANULADA' then
    return new;
  end if;
  if tg_op = 'UPDATE' and (new.referencia_anticipo_id, new.tipo_amortizacion, new.porcentaje_amortizacion, new.valor_amortizacion_manual, new.contrato_id, new.tipo_pago)
       is not distinct from (old.referencia_anticipo_id, old.tipo_amortizacion, old.porcentaje_amortizacion, old.valor_amortizacion_manual, old.contrato_id, old.tipo_pago) then
    return new;
  end if;
  if (new.tipo_amortizacion = 'VALOR_FIJO' and coalesce(new.valor_amortizacion_manual, 0) <= 0)
     or (new.tipo_amortizacion is distinct from 'VALOR_FIJO' and coalesce(new.porcentaje_amortizacion, 0) <= 0) then
    raise exception 'AMORTIZACION: Enlazaste el anticipo % pero no amortizas nada: escribe cuánto se descuenta o quita el anticipo.',
      coalesce((select folio from ordenes_compra where id = new.referencia_anticipo_id), '');
  end if;
  return new;
end $$;
revoke all on function public.trg_oc_anticipo_debe_amortizar() from public, anon, authenticated;
drop trigger if exists oc_anticipo_debe_amortizar on public.ordenes_compra;
create trigger oc_anticipo_debe_amortizar before insert or update on public.ordenes_compra
  for each row execute function public.trg_oc_anticipo_debe_amortizar();

create or replace view public.v_anticipos_sin_amortizar with (security_invoker = true) as
select a.id as anticipo_id, a.folio, a.fecha, a.proyecto_id, a.proveedor_id, a.contrato_id,
       round(a.saldo_anticipo_por_amortizar, 2) as saldo, p.nombre as proveedor,
       count(v.id) as n_ocs,
       string_agg(v.folio, ', ' order by v.fecha, v.folio) as ocs_sin_amortizar
from v_ordenes_compra_calculadas a
join ordenes_compra oa on oa.id = a.id
join proveedores p on p.id = oa.proveedor_id
join v_ordenes_compra_calculadas v on v.proyecto_id = a.proyecto_id and v.proveedor_id = a.proveedor_id
  and v.fecha >= a.fecha and v.estado = 'VIGENTE' and v.tipo_pago <> 'ANTICIPO'
  and (a.contrato_id is null or v.contrato_id = a.contrato_id)
  and coalesce(v.valor_amortizacion, 0) = 0
join ordenes_compra ov on ov.id = v.id and not coalesce(ov.excluir_control, false) and not coalesce(ov.es_devolucion_retenido, false)
where a.tipo_pago = 'ANTICIPO' and a.estado = 'VIGENTE' and a.saldo_anticipo_por_amortizar > 100
group by a.id, a.folio, a.fecha, a.proyecto_id, a.proveedor_id, a.contrato_id, a.saldo_anticipo_por_amortizar, p.nombre;
revoke all on public.v_anticipos_sin_amortizar from public, anon;
grant select on public.v_anticipos_sin_amortizar to authenticated, service_role;
