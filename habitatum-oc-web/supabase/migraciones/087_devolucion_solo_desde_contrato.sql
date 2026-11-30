-- 087 · La devolución de retenido solo se registra con "Devolver retenido" del contrato (aprobado por Andrés, 30/11/2026).
-- Caso de origen: OC-02-0088 (Casa 101, ventana monumental): OC manual con una línea en $0 y $810.000 en el campo
-- devolucion_retenido; el control presupuestal reparte por líneas, así que la devolución no sumaba a ningún ítem
-- (el 23.01 quedaba en $7.290.000 en vez de $8.100.000). Fue el único caso; la OC se anuló.
-- Regla: una OC que no es de devolución (es_devolucion_retenido = false) no puede tener devolucion_retenido <> 0
-- al crearse ni al cambiar ese valor (anular u otros cambios de OC antiguas siguen permitidos).
-- En la app: el formulario de OC ya no tiene el campo (nota con enlace al contrato) y la ventana Devolver retenido
-- solo muestra "La paga el cliente directamente" en obras todo costo.

create or replace function public.trg_oc_devolucion_solo_contrato() returns trigger language plpgsql set search_path = public as $$
begin
  if coalesce(new.es_devolucion_retenido, false) then return new; end if;
  if coalesce(new.devolucion_retenido, 0) <> 0
     and (tg_op = 'INSERT' or new.devolucion_retenido is distinct from old.devolucion_retenido) then
    raise exception 'DEVOLUCION: La devolución de retenido se registra en el contrato con el botón Devolver retenido, para que entre al control presupuestal.';
  end if;
  return new;
end $$;
revoke all on function public.trg_oc_devolucion_solo_contrato() from public, anon, authenticated;
drop trigger if exists oc_devolucion_solo_contrato on public.ordenes_compra;
create trigger oc_devolucion_solo_contrato before insert or update on public.ordenes_compra
  for each row execute function public.trg_oc_devolucion_solo_contrato();
