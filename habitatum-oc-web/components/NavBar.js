'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { useRouter, usePathname } from 'next/navigation';
import { crearClienteSupabase } from '@/lib/supabaseClient';

export default function NavBar({ usuario, proyecto }) {
  const router = useRouter();
  const pathname = usePathname() || '';
  const [abierto, setAbierto] = useState(false);
  const [menu, setMenu] = useState(null); // 'mas' | 'cuenta' | null (escritorio)
  const barra = useRef(null);
  useEffect(() => {
    const cerrar = (ev) => { if (barra.current && !barra.current.contains(ev.target)) setMenu(null); };
    document.addEventListener('mousedown', cerrar);
    return () => document.removeEventListener('mousedown', cerrar);
  }, []);
  useEffect(() => { setMenu(null); setAbierto(false); }, [pathname]);

  async function salir() {
    const supabase = crearClienteSupabase();
    await supabase.auth.signOut();
    router.push('/login');
  }

  const enlaces = [
    { href: '/dashboard', label: 'Resumen' },
    { href: '/ordenes-compra', label: 'Órdenes de Compra' },
    { href: '/contratos', label: 'Contratos' },
    { href: '/presupuesto', label: 'Presupuesto' },
    { href: '/bitacora', label: 'Avances de Obra' },
    ...(['admin', 'operativo'].includes(usuario?.rol) ? [{ href: '/comites', label: 'Comités de Obra' }] : []),
    { href: '/registro-fotografico', label: 'Registro Fotográfico' },
    { href: '/manual', label: 'Manual' },
    { href: '/proveedores', label: 'Proveedores' },
  ];
  // Caja: solo administradores y solo en proyectos Todo costo.
  if (usuario?.rol === 'admin' && proyecto?.modelo_contratacion === 'TODO_COSTO') {
    enlaces.splice(4, 0, { href: '/caja', label: 'Caja' });
  }
  const cuenta = usuario?.rol === 'admin' ? [{ href: '/usuarios', label: 'Usuarios' }, { href: '/mi-firma', label: 'Mi firma' }] : [];
  // Escritorio: los de uso diario a la vista; el resto en "Más" para que la barra nunca se desborde.
  const secundarios = ['/bitacora', '/comites', '/registro-fotografico', '/manual', '/proveedores'];
  const principales = enlaces.filter((e) => !secundarios.includes(e.href));
  const mas = enlaces.filter((e) => secundarios.includes(e.href));
  const activo = (href) => pathname === href || pathname.startsWith(`${href}/`);
  const claseEnlace = (href) => `text-sm transition-colors whitespace-nowrap hover:text-dorado ${activo(href) ? 'text-dorado' : 'text-gris-calido'}`;
  const Flecha = () => <svg xmlns="http://www.w3.org/2000/svg" className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}><path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" /></svg>;
  const Desplegable = ({ items, children, alinear = 'left' }) => (
    <div className={`absolute top-full mt-2 ${alinear === 'right' ? 'right-0' : 'left-0'} min-w-[200px] bg-carbon border border-dorado/30 rounded shadow-lg py-1`}>
      {items.map((e) => (
        <Link key={e.href} href={e.href} className={`block px-4 py-2 ${claseEnlace(e.href)} hover:bg-white/5`}>{e.label}</Link>
      ))}
      {children}
    </div>
  );

  return (
    <nav ref={barra} className="bg-carbon text-hueso border-b border-dorado/30 relative z-50">
      <div className="px-4 sm:px-6 py-3 flex items-center justify-between gap-4">
        <Link href="/dashboard" className="flex items-center gap-2 shrink-0" onClick={() => setAbierto(false)}>
          <Image src="/logo-habitatum.png" alt="HABITATUM" width={22} height={34} className="opacity-90" />
          <span className="font-semibold tracking-wide">HABITATUM</span>
        </Link>

        <div className="hidden lg:flex items-center gap-5 xl:gap-6 flex-1 min-w-0">
          {principales.map((e) => (
            <Link key={e.href} href={e.href} className={claseEnlace(e.href)}>{e.label}</Link>
          ))}
          {mas.length > 0 && (
            <div className="relative">
              <button type="button" onClick={() => setMenu(menu === 'mas' ? null : 'mas')}
                className={`flex items-center gap-1 text-sm whitespace-nowrap hover:text-dorado transition-colors ${mas.some((e) => activo(e.href)) ? 'text-dorado' : 'text-gris-calido'}`}>
                Más <Flecha />
              </button>
              {menu === 'mas' && <Desplegable items={mas} />}
            </div>
          )}
        </div>

        <div className="hidden lg:flex items-center gap-4 text-sm text-gris-calido shrink-0">
          {proyecto && (
            <Link
              href="/proyectos"
              className="flex items-center gap-2 border border-dorado/40 rounded px-3 py-1 hover:border-dorado transition-colors whitespace-nowrap"
            >
              <span className="text-dorado">●</span> <span className="max-w-[160px] xl:max-w-[240px] truncate">{proyecto.nombre}</span>
              <span className="text-xs text-gris-calido/70">Cambiar</span>
            </Link>
          )}
          <div className="relative">
            <button type="button" onClick={() => setMenu(menu === 'cuenta' ? null : 'cuenta')} className="flex items-center gap-1 whitespace-nowrap hover:text-dorado transition-colors">
              {usuario?.nombre?.split(' ')[0]} <span className="text-gris-calido/70">· {usuario?.rol}</span> <Flecha />
            </button>
            {menu === 'cuenta' && (
              <Desplegable items={cuenta} alinear="right">
                <div className="px-4 py-2 text-xs text-gris-calido/70 border-t border-dorado/10 mt-1">{usuario?.nombre}</div>
                <button onClick={salir} className="block w-full text-left px-4 py-2 text-sm text-gris-calido hover:text-dorado hover:bg-white/5">Salir</button>
              </Desplegable>
            )}
          </div>
        </div>

        <button
          onClick={() => setAbierto(!abierto)}
          className="lg:hidden p-2 -mr-2 text-hueso"
          aria-label="Abrir menú"
        >
          {abierto ? (
            <svg xmlns="http://www.w3.org/2000/svg" className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          ) : (
            <svg xmlns="http://www.w3.org/2000/svg" className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          )}
        </button>
      </div>

      {abierto && (
        <div className="lg:hidden border-t border-dorado/30 bg-carbon px-4 py-3 space-y-3 max-h-[calc(100vh-56px)] overflow-y-auto">
          {proyecto && (
            <Link
              href="/proyectos"
              onClick={() => setAbierto(false)}
              className="flex items-center gap-2 border border-dorado/40 rounded px-3 py-2 text-sm text-gris-calido"
            >
              <span className="text-dorado">●</span> {proyecto.nombre}
              <span className="text-xs text-gris-calido/70 ml-auto">Cambiar</span>
            </Link>
          )}
          <div className="flex flex-col">
            {[...enlaces, ...cuenta].map((e) => (
              <Link
                key={e.href}
                href={e.href}
                onClick={() => setAbierto(false)}
                className="text-sm text-gris-calido hover:text-dorado transition-colors py-2.5 border-b border-dorado/10 last:border-0"
              >
                {e.label}
              </Link>
            ))}
          </div>
          <div className="flex items-center justify-between pt-2 text-sm text-gris-calido">
            <span>{usuario?.nombre} · {usuario?.rol}</span>
            <button onClick={salir} className="text-dorado">Salir</button>
          </div>
        </div>
      )}
    </nav>
  );
}
