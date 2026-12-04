'use client';
import Link from 'next/link';
import { Icon, type IconName } from '@/components/Icon';

const SECTIONS: Array<{
  href: string;
  icon: IconName;
  iconClass: string;
  title: string;
  desc: string;
  border: string;
}> = [
  {
    href: '/admin/drivers/driver',
    icon: 'car',
    iconClass: 'text-emerald-600',
    title: 'Lista de conductores',
    desc: 'Ver todos los usuarios con rol de conductor.',
    border: 'rgba(74,222,128,0.3)',
  },
  {
    href: '/admin/drivers/commission',
    icon: 'money',
    iconClass: 'text-amber-600',
    title: 'Comisiones & Suscripciones',
    desc: 'Ajustar comisión por conductor y gestionar suscripciones.',
    border: 'rgba(245,197,24,0.35)',
  },
  {
    href: '/admin/drivers/pricing',
    icon: 'clipboard',
    iconClass: 'text-blue-600',
    title: 'Tarifas & Precios',
    desc: 'Configurar multiplicadores de paquetes, recargos y tarifas base.',
    border: 'rgba(96,165,250,0.3)',
  },
  {
    href: '/admin/drivers/rates',
    icon: 'money',
    iconClass: 'text-amber-600',
    title: 'Rentabilidad Gs/km',
    desc: 'Umbrales de Gs por km por tipo de vehículo — ayuda al driver a decidir si aceptar o contra-ofertar.',
    border: 'rgba(245,197,24,0.3)',
  },
];

export default function DriversPage() {
  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Conductores</h1>
        <p className="text-gray-500 text-sm mt-1">Gestión de conductores y configuración de tarifas</p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {SECTIONS.map(s => (
          <Link key={s.href} href={s.href}
            className="block rounded-xl border bg-white p-6 hover:shadow-md transition-shadow"
            style={{ borderColor: s.border }}
          >
            <div className="mb-3">
              <Icon name={s.icon} size={28} className={s.iconClass} />
            </div>
            <h3 className="font-bold text-gray-900 text-base mb-1">{s.title}</h3>
            <p className="text-gray-500 text-sm leading-relaxed">{s.desc}</p>
          </Link>
        ))}
      </div>
    </div>
  );
}
