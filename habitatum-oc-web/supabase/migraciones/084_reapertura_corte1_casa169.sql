-- 084 · Reapertura del Corte 1 de cobro de administración por OC (Casa 169)
-- Ejecutado el 2026-11-28 con aprobación expresa de Andrés (admin), vía execute_sql.
-- Motivo: corregir la legalización de caja menor OC-01-0037 y agregar una OC nueva
-- antes de presentar el corte al cliente. El admin vuelve a cerrar el Corte 1 desde la app.
-- Cifras del corte reabierto: 39 OC (OC-01-0001 a OC-01-0039), total $47.894.614,
-- base $39.312.473,32, 12 % = $4.717.497, fecha de corte 2026-11-28.
-- Respaldo completo (cabecera + 39 líneas en jsonb) en public.respaldo_cobro_corte_reabierto
-- (RLS activo sin políticas: solo accesible con service role / SQL).

begin;
create table if not exists respaldo_cobro_corte_reabierto as
  select now() as respaldado_en, c.*,
         (select jsonb_agg(to_jsonb(l)) from cobro_corte_ocs l where l.corte_id = c.id) as lineas
    from cobro_cortes c
   where c.id = '86c3df06-ab5a-476a-a172-4e828990717c';
alter table respaldo_cobro_corte_reabierto enable row level security;
delete from cobro_corte_ocs where corte_id = '86c3df06-ab5a-476a-a172-4e828990717c';
delete from cobro_cortes    where id       = '86c3df06-ab5a-476a-a172-4e828990717c';
commit;
