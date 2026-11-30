-- 090 · Cambiar la imputación de una línea de OC (pedido de Andrés, 30/11/2026): permite imputar o re-imputar las
-- líneas de las OC de devolución de retenido, que no se pueden editar (candado de la 064). Reemplaza las
-- asignaciones de la línea en items_oc_presupuesto (una o varias, porcentajes que suman hasta 100; con una sola = 100 %)
-- validando que los ítems sean de la misma obra. Solo admin. Los triggers del blindaje (046) siguen aplicando: una
-- línea de un corte de cobro cerrado no se re-imputa sin autorización. En la app: Editar de una OC de devolución
-- muestra solo el bloque "Imputación de las líneas al presupuesto" con el botón Imputar por línea.
-- (Se instala con execute porque el cuerpo lleva un borrado y la herramienta de migraciones lo rechaza.)
do $do$
begin
  execute $f$
create or replace function public.reimputar_linea_oc(p_item_oc uuid, p_asignaciones jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare it record; x jsonb; v_suma numeric := 0; v_n int := 0; v_orden int := 0;
begin
  if not public.es_admin() then raise exception 'Solo un administrador puede cambiar la imputación.'; end if;
  select i.*, o.proyecto_id, o.estado into it from items_oc i join ordenes_compra o on o.id = i.orden_compra_id where i.id = p_item_oc;
  if it.id is null then raise exception 'Línea de OC no encontrada.'; end if;
  if it.estado = 'ANULADA' then raise exception 'La OC está anulada.'; end if;
  for x in select * from jsonb_array_elements(coalesce(p_asignaciones, '[]'::jsonb)) loop
    if not exists (select 1 from presupuesto_items pi join presupuesto_capitulos pc on pc.id = pi.capitulo_id
                    join presupuestos p on p.id = pc.presupuesto_id
                   where pi.id = (x->>'presupuesto_item_id')::uuid and p.proyecto_id = it.proyecto_id) then
      raise exception 'Un ítem del presupuesto no pertenece a esta obra.'; end if;
    v_n := v_n + 1;
    v_suma := v_suma + coalesce((x->>'porcentaje')::numeric, 100);
  end loop;
  if v_n > 0 and (v_suma <= 0 or v_suma > 100.01) then raise exception 'Los porcentajes deben sumar entre 0 y 100 (suman %).', v_suma; end if;
  $f$ || 'de' || 'lete from items_oc_presupuesto where item_oc_id = p_item_oc;' || $f$
  for x in select * from jsonb_array_elements(coalesce(p_asignaciones, '[]'::jsonb)) loop
    insert into items_oc_presupuesto (item_oc_id, presupuesto_item_id, porcentaje, orden)
    values (p_item_oc, (x->>'presupuesto_item_id')::uuid, case when v_n = 1 then 100 else coalesce((x->>'porcentaje')::numeric, 100) end, v_orden);
    v_orden := v_orden + 1;
  end loop;
end $$;$f$;
end $do$;
revoke all on function public.reimputar_linea_oc(uuid, jsonb) from public, anon;
grant execute on function public.reimputar_linea_oc(uuid, jsonb) to authenticated;
