-- 092 · Firma guardada del representante legal en contratos y otrosíes (aprobado por Andrés, 03/12/2026).
-- Firma electrónica (Ley 527 de 1999, Decreto 2364 de 2012): el admin firma con su firma guardada el bloque de
-- HABITATUM (contratante) de un contrato u otrosí GENERADO de una obra todo costo. El servidor arma el PDF con la
-- firma y el pie de auditoría, lo guarda congelado y registra quién, cuándo, IP, código (huella del contenido) y
-- hash SHA-256 del PDF. Estado nuevo FIRMADO_HABITATUM ("Firmado por HABITATUM, pendiente contratista"); pasa a
-- FIRMADO al subir el escaneado con las dos firmas (flujo actual). Si el documento vuelve a borrador o se regenera,
-- la firma deja de estar vigente (el registro se conserva) y hay que firmar otra vez.
--   · firmas_usuario + bucket privado `firmas`: solo el admin ve, sube o reemplaza su firma (guardar_mi_firma).
--   · firmas_electronicas: registro de auditoría (solo admin lee; se escribe solo con registrar_firma_habitatum).
--   · contrato_documentos / contrato_otrosies: estado FIRMADO_HABITATUM y firma_pdf_path / firma_id.

create table if not exists public.firmas_usuario (
  usuario_id uuid primary key,
  path text not null,
  actualizada_en timestamptz not null default now()
);
alter table public.firmas_usuario enable row level security;
create policy firmas_usuario_admin on public.firmas_usuario for select using (public.es_admin() and usuario_id = auth.uid());
revoke all on public.firmas_usuario from anon, authenticated;
grant select on public.firmas_usuario to authenticated;

create table if not exists public.firmas_electronicas (
  id uuid primary key default gen_random_uuid(),
  tipo text not null check (tipo in ('CONTRATO', 'OTROSI')),
  referencia_id uuid not null,          -- contrato_id (CONTRATO) u otrosí (OTROSI)
  contrato_id uuid not null references public.contratos(id),
  usuario_id uuid not null,
  firmante text not null,
  firmado_en timestamptz not null default now(),
  ip text,
  codigo text not null,                 -- huella del contenido firmado (se imprime al pie, 12 caracteres)
  hash_pdf text not null,               -- SHA-256 del PDF firmado
  pdf_path text not null,
  vigente boolean not null default true,
  anulada_en timestamptz
);
alter table public.firmas_electronicas enable row level security;
create policy firmas_electronicas_admin on public.firmas_electronicas for select using (public.es_admin());
revoke all on public.firmas_electronicas from anon, authenticated;
grant select on public.firmas_electronicas to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('firmas', 'firmas', false, 2097152, array['image/png'])
on conflict (id) do nothing;
create policy firmas_admin_leer on storage.objects for select using (bucket_id = 'firmas' and public.es_admin());
create policy firmas_admin_subir on storage.objects for insert with check (bucket_id = 'firmas' and public.es_admin());

alter table public.contrato_documentos drop constraint contrato_documentos_estado_check;
alter table public.contrato_documentos add constraint contrato_documentos_estado_check
  check (estado in ('BORRADOR', 'GENERADO', 'FIRMADO_HABITATUM', 'FIRMADO'));
alter table public.contrato_otrosies drop constraint contrato_otrosies_estado_check;
alter table public.contrato_otrosies add constraint contrato_otrosies_estado_check
  check (estado in ('BORRADOR', 'GENERADO', 'FIRMADO_HABITATUM', 'FIRMADO'));
alter table public.contrato_documentos add column if not exists firma_id uuid, add column if not exists firma_pdf_path text;
alter table public.contrato_otrosies add column if not exists firma_id uuid, add column if not exists firma_pdf_path text;

create or replace function public.guardar_mi_firma(p_path text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.es_admin() then raise exception 'Solo el administrador puede guardar su firma.'; end if;
  if coalesce(trim(p_path), '') = '' or p_path not like auth.uid()::text || '/%' then raise exception 'Ruta de firma no válida.'; end if;
  insert into firmas_usuario (usuario_id, path, actualizada_en) values (auth.uid(), p_path, now())
  on conflict (usuario_id) do update set path = excluded.path, actualizada_en = now();
end $$;

-- Registra la firma de HABITATUM (la llama la ruta del servidor después de guardar el PDF firmado).
create or replace function public.registrar_firma_habitatum(p_tipo text, p_id uuid, p_codigo text, p_hash text, p_ip text, p_path text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_estado text; v_contrato uuid; v_modelo text; v_id uuid; v_nombre text;
begin
  if not public.es_admin() then raise exception 'Solo el administrador puede firmar como representante legal.'; end if;
  if not exists (select 1 from firmas_usuario where usuario_id = auth.uid()) then raise exception 'Primero guarde su firma en Mi firma.'; end if;
  if p_tipo = 'CONTRATO' then
    select d.estado, d.contrato_id into v_estado, v_contrato from contrato_documentos d where d.contrato_id = p_id for update;
  elsif p_tipo = 'OTROSI' then
    select o.estado, o.contrato_id into v_estado, v_contrato from contrato_otrosies o where o.id = p_id for update;
  else raise exception 'Tipo no válido.'; end if;
  if v_contrato is null then raise exception 'Documento no encontrado.'; end if;
  if v_estado is distinct from 'GENERADO' then raise exception 'Solo se firma un documento en estado Generado.'; end if;
  select p.modelo_contratacion into v_modelo from contratos k join proyectos p on p.id = k.proyecto_id where k.id = v_contrato;
  if v_modelo is distinct from 'TODO_COSTO' then raise exception 'HABITATUM firma como contratante solo en obras todo costo.'; end if;
  if coalesce(p_codigo, '') = '' or coalesce(p_hash, '') = '' or coalesce(p_path, '') = '' then raise exception 'Faltan los datos de la firma.'; end if;
  select coalesce(nullif(trim(nombre), ''), 'Administrador') into v_nombre from usuarios where id = auth.uid();
  update firmas_electronicas set vigente = false, anulada_en = now() where tipo = p_tipo and referencia_id = p_id and vigente;
  insert into firmas_electronicas (tipo, referencia_id, contrato_id, usuario_id, firmante, ip, codigo, hash_pdf, pdf_path)
  values (p_tipo, p_id, v_contrato, auth.uid(), v_nombre, nullif(p_ip, ''), p_codigo, p_hash, p_path) returning id into v_id;
  if p_tipo = 'CONTRATO' then
    update contrato_documentos set estado = 'FIRMADO_HABITATUM', firma_id = v_id, firma_pdf_path = p_path where contrato_id = p_id;
  else
    update contrato_otrosies set estado = 'FIRMADO_HABITATUM', firma_id = v_id, firma_pdf_path = p_path where id = p_id;
  end if;
  return v_id;
end $$;

-- Si el documento deja de estar firmado por HABITATUM sin pasar a FIRMADO (vuelve a borrador o se regenera),
-- la firma deja de estar vigente y el PDF firmado ya no se entrega.
create or replace function public.trg_firma_habitatum_vigencia() returns trigger language plpgsql set search_path = public as $$
begin
  if old.estado = 'FIRMADO_HABITATUM' and new.estado in ('BORRADOR', 'GENERADO') then
    update firmas_electronicas set vigente = false, anulada_en = now() where id = old.firma_id and vigente;
    new.firma_id := null;
    new.firma_pdf_path := null;
  end if;
  return new;
end $$;
drop trigger if exists firma_habitatum_vigencia on public.contrato_documentos;
create trigger firma_habitatum_vigencia before update on public.contrato_documentos for each row execute function public.trg_firma_habitatum_vigencia();
drop trigger if exists firma_habitatum_vigencia on public.contrato_otrosies;
create trigger firma_habitatum_vigencia before update on public.contrato_otrosies for each row execute function public.trg_firma_habitatum_vigencia();

-- Subir el escaneado con las dos firmas también se puede desde FIRMADO_HABITATUM.
create or replace function pg_temp.parche(p_fn text, p_viejo text, p_nuevo text) returns void language plpgsql as $$
declare d text;
begin
  d := pg_get_functiondef(p_fn::regprocedure);
  if position(p_viejo in d) = 0 then raise exception '092: no se encontró en %: %', p_fn, left(p_viejo, 80); end if;
  execute replace(d, p_viejo, p_nuevo);
end $$;
select pg_temp.parche('public.firmar_documento_contrato(uuid, text)',
  $x$if v_estado is distinct from 'GENERADO' then$x$, $x$if v_estado not in ('GENERADO', 'FIRMADO_HABITATUM') then$x$);
select pg_temp.parche('public.firmar_otrosi(uuid, text)',
  $x$if o.estado is distinct from 'GENERADO' then$x$, $x$if o.estado not in ('GENERADO', 'FIRMADO_HABITATUM') then$x$);

revoke all on function public.guardar_mi_firma(text), public.registrar_firma_habitatum(text, uuid, text, text, text, text) from public, anon;
grant execute on function public.guardar_mi_firma(text), public.registrar_firma_habitatum(text, uuid, text, text, text, text) to authenticated;
revoke all on function public.trg_firma_habitatum_vigencia() from public, anon, authenticated;
