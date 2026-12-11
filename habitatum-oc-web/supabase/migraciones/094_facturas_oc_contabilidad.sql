-- 094 · Contabilidad: facturas de proveedores asociadas a cada OC (una OC puede tener varias).
-- Solo admin y Contabilidad (RLS). Total = Subtotal + IVA (lo que dice la factura); Rete Renta se registra aparte.
-- Sin borrado: las facturas se anulan (anulada = true) y dejan de sumar.
create or replace function public.es_contabilidad_o_admin() returns boolean
language sql stable security definer set search_path to 'public' as $$
  select coalesce(public.rol_actual()::text in ('admin', 'contabilidad'), false)
$$;
revoke all on function public.es_contabilidad_o_admin() from public;
grant execute on function public.es_contabilidad_o_admin() to authenticated;

create table public.facturas_oc (
  id uuid primary key default gen_random_uuid(),
  oc_id uuid not null references public.ordenes_compra(id),
  proyecto_id uuid not null references public.proyectos(id),
  numero text not null check (btrim(numero) <> ''),
  fecha date not null,
  subtotal numeric(16,2) not null default 0 check (subtotal >= 0),
  iva numeric(16,2) not null default 0 check (iva >= 0),
  rete_renta numeric(16,2) not null default 0 check (rete_renta >= 0),
  total numeric(16,2) generated always as (subtotal + iva) stored,
  archivo_path text,
  observaciones text,
  anulada boolean not null default false,
  anulada_en timestamptz,
  anulada_por uuid references auth.users(id),
  creado_por uuid references auth.users(id) default auth.uid(),
  creado_en timestamptz not null default now(),
  actualizado_por uuid references auth.users(id),
  actualizado_en timestamptz
);
create index facturas_oc_oc_idx on public.facturas_oc(oc_id);
create index facturas_oc_proyecto_idx on public.facturas_oc(proyecto_id);

create or replace function public.trg_facturas_oc_completar() returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  select proyecto_id into new.proyecto_id from ordenes_compra where id = new.oc_id;
  if new.proyecto_id is null then raise exception 'Orden de compra no encontrada'; end if;
  if tg_op = 'UPDATE' then
    if new.oc_id <> old.oc_id then raise exception 'No se puede mover una factura a otra OC'; end if;
    new.creado_por := old.creado_por; new.creado_en := old.creado_en;
    new.actualizado_por := auth.uid(); new.actualizado_en := now();
    if new.anulada and not old.anulada then new.anulada_en := now(); new.anulada_por := auth.uid(); end if;
    if not new.anulada then new.anulada_en := null; new.anulada_por := null; end if;
  end if;
  return new;
end $$;
create trigger trg_facturas_oc_completar before insert or update on public.facturas_oc
  for each row execute function public.trg_facturas_oc_completar();

alter table public.facturas_oc enable row level security;
create policy facturas_oc_leer on public.facturas_oc for select to authenticated using (public.es_contabilidad_o_admin());
create policy facturas_oc_crear on public.facturas_oc for insert to authenticated with check (public.es_contabilidad_o_admin());
create policy facturas_oc_editar on public.facturas_oc for update to authenticated using (public.es_contabilidad_o_admin()) with check (public.es_contabilidad_o_admin());
revoke all on public.facturas_oc from anon;
grant select, insert, update on public.facturas_oc to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('facturas-oc', 'facturas-oc', false, 10485760, array['application/pdf','image/jpeg','image/png'])
on conflict (id) do nothing;
create policy facturas_oc_archivo_leer on storage.objects for select to authenticated
  using (bucket_id = 'facturas-oc' and public.es_contabilidad_o_admin());
create policy facturas_oc_archivo_subir on storage.objects for insert to authenticated
  with check (bucket_id = 'facturas-oc' and public.es_contabilidad_o_admin());
