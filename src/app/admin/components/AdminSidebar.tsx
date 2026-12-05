'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Icon } from '@/components/Icon';
import { supabase } from '@/lib/supabaseClient';
import { activeAdminLink, adminNavigation } from './adminNavigation';

type Props = {
  mobileOpen: boolean;
  onClose: () => void;
};

function normalize(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function Badge({ count }: { count: number }) {
  if (count <= 0) return null;
  return <span className="adm-nav-badge" aria-label={`${count} pendientes`}>{count > 99 ? '99+' : count}</span>;
}

export default function AdminSidebar({ mobileOpen, onClose }: Props) {
  const pathname = usePathname();
  const active = activeAdminLink(pathname);
  const [openSection, setOpenSection] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [criticalCounts, setCriticalCounts] = useState<Record<string, number>>({});
  const [badgesError, setBadgesError] = useState(false);

  useEffect(() => {
    setOpenSection(activeAdminLink(pathname)?.sectionId ?? null);
  }, [pathname]);

  useEffect(() => {
    let alive = true;
    const loadCriticalCounts = async () => {
      try {
        const { data: { session }, error } = await supabase.auth.getSession();
        if (error) throw error;
        if (!session?.access_token) throw new Error('Sesión no disponible');
        const res = await fetch('/api/admin/badges', {
          headers: { Authorization: `Bearer ${session.access_token}` },
          cache: 'no-store',
        });
        if (!res.ok) throw new Error(`Error HTTP ${res.status}`);
        const json = await res.json() as { counts?: Record<string, number> };
        if (!json.counts) throw new Error('Respuesta de indicadores incompleta');
        const requiredCounts = [
          '/admin/documentos',
          '/admin/reports',
          '/admin/vendors/productos',
          '/admin/finanzas/pagos-pendientes',
        ];
        const incomplete = requiredCounts.some(href => typeof json.counts?.[href] !== 'number');
        if (incomplete) console.error('[admin/sidebar] Algunos indicadores no están disponibles.');
        if (alive) {
          setCriticalCounts(json.counts);
          setBadgesError(incomplete);
        }
      } catch (error) {
        console.error('[admin/sidebar] No se pudieron cargar los indicadores:', error);
        if (alive) {
          setCriticalCounts({});
          setBadgesError(true);
        }
      }
    };
    void loadCriticalCounts();
    const refreshId = window.setInterval(() => { void loadCriticalCounts(); }, 60000);
    return () => {
      alive = false;
      window.clearInterval(refreshId);
    };
  }, []);

  const query = normalize(search);
  const hasMatches = adminNavigation.some(section =>
    section.links.some(link => normalize(`${section.label} ${link.label} ${link.note ?? ''}`).includes(query)),
  );
  const featuredLinks = adminNavigation.flatMap(section =>
    section.links
      .filter(link => link.featured && (!query || normalize(`${section.label} ${link.label} ${link.note ?? ''}`).includes(query)))
      .map(link => ({ link }))
  );

  return (
    <>
      {mobileOpen && <button className="adm-sidebar-backdrop" aria-label="Cerrar menú" onClick={onClose} />}
      <aside id="admin-navigation" className={`adm-sidebar${mobileOpen ? ' adm-sidebar-open' : ''}`}>
        <div className="adm-sidebar-brand">
          <div className="adm-brand-mark">T</div>
          <div><strong>Tukitask</strong><span>Panel de administración</span></div>
          <button type="button" className="adm-sidebar-close" onClick={onClose} aria-label="Cerrar menú">
            <Icon name="x" size={20} />
          </button>
        </div>
        <div className="adm-nav-search">
          <label htmlFor="admin-nav-search">Buscar en el menú</label>
          <input id="admin-nav-search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Buscar sección..." />
        </div>
        <nav className="adm-nav" aria-label="Navegación de administración">
          <Link href="/admin" onClick={onClose} className={`adm-nav-section${pathname === '/admin' ? ' is-active' : ''}`} aria-current={pathname === '/admin' ? 'page' : undefined}>
            <Icon name="home" size={19} /><span>Inicio</span>
          </Link>
          {featuredLinks.map(({ link }) => (
            <Link
              key={link.href}
              href={link.href}
              onClick={onClose}
              className={`adm-nav-section adm-nav-featured-link${active?.href === link.href ? ' is-active' : ''}`}
              aria-current={active?.href === link.href ? 'page' : undefined}
            >
              <Icon name="map" size={19} />
              <span>{link.label}</span>
              {link.live && <span className="adm-nav-live-pill"><span aria-hidden="true" />EN VIVO</span>}
            </Link>
          ))}
          {adminNavigation.map(section => {
            const links = section.links.filter(link =>
              !link.featured && (!query || normalize(`${section.label} ${link.label} ${link.note ?? ''}`).includes(query)),
            );
            if (!links.length) return null;
            const expanded = !!query || openSection === section.id;
            const sectionCount = section.links.reduce((sum, link) => sum + (criticalCounts[link.href] ?? 0), 0);
            return (
              <div key={section.id}>
                <button
                  type="button"
                  className={`adm-nav-section${active?.sectionId === section.id ? ' is-current' : ''}`}
                  aria-expanded={expanded}
                  disabled={!!query}
                  onClick={() => setOpenSection(expanded ? null : section.id)}
                >
                  <Icon name={section.icon} size={19} /><span>{section.label}</span>
                  <Badge count={sectionCount} />
                  <span className={`adm-nav-chevron${expanded ? ' is-open' : ''}`} aria-hidden="true">⌄</span>
                </button>
                {expanded && (
                  <div className="adm-nav-groups">
                    <div className="adm-nav-links">
                      {links.map(link => (
                        <Link
                          key={link.href}
                          href={link.href}
                          onClick={onClose}
                          className={`adm-nav-link${active?.href === link.href ? ' is-active' : ''}`}
                          aria-current={active?.href === link.href ? 'page' : undefined}
                        >
                          <span>{link.label}{link.note && <small>{link.note}</small>}</span>
                          <Badge count={criticalCounts[link.href] ?? 0} />
                        </Link>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {query && !hasMatches && <p className="adm-nav-empty">No se encontraron secciones.</p>}
        </nav>
        <div className="adm-sidebar-footer">
          {badgesError ? <span role="status">Algunos indicadores no están disponibles. Se reintentará automáticamente.</span> : <span>Administración de Tukitask</span>}
        </div>
      </aside>
    </>
  );
}
