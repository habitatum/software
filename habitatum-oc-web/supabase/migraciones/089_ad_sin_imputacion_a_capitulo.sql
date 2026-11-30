-- 089 · Administración delegada: ninguna línea de OC se imputa a un capítulo completo (orden de Andrés, 30/11/2026).
-- En AD el control presupuestal solo cuenta lo imputado a un ÍTEM; una línea "imputada" a un capítulo no suma y
-- confundía (chulo de imputación, p. ej. OC-02-0097 y OC-02-0100). Origen automático: cortes con ítems de contrato
-- enlazados a un capítulo, devoluciones de retenido que copian el capítulo de las líneas originales y legalizaciones
-- de caja menor con capítulo.
-- Regla: al crear una línea de OC en una obra que no es TODO_COSTO, items_oc.capitulo_id se deja vacío; la línea queda
-- en "Ejecutado sin imputar" para imputarla a un ítem (o a un adicional). Todo costo no cambia. Las líneas
-- existentes no se tocan (no cambia ningún valor del control).

create or replace function public.trg_items_oc_ad_sin_capitulo() returns trigger language plpgsql set search_path = public as $$
begin
  if new.capitulo_id is not null and exists (
       select 1 from ordenes_compra o join proyectos p on p.id = o.proyecto_id
        where o.id = new.orden_compra_id and p.modelo_contratacion is distinct from 'TODO_COSTO') then
    new.capitulo_id := null;
  end if;
  return new;
end $$;
revoke all on function public.trg_items_oc_ad_sin_capitulo() from public, anon, authenticated;
drop trigger if exists items_oc_ad_sin_capitulo on public.items_oc;
create trigger items_oc_ad_sin_capitulo before insert on public.items_oc
  for each row execute function public.trg_items_oc_ad_sin_capitulo();
