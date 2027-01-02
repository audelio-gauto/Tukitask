import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

function contrast(first, second) {
  const luminance = hex => {
    const channels = hex.match(/../g).map(channel => {
      const value = parseInt(channel, 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  };
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test('panel accents and profile text remain legible on their theme backgrounds', () => {
  for (const [text, background] of [
    ['1658a6', 'ffffff'],
    ['f5c518', '111827'],
    ['172033', 'f5c518'],
    ['172033', 'f58a07'],
    ['28354a', 'f5c518'],
    ['28354a', 'f58a07'],
    ['526174', 'ffffff'],
    ['a7b3c5', '1c1c2e'],
  ]) {
    assert.ok(contrast(text, background) >= 4.5, `#${text} on #${background}`);
  }
});

test('client and worker panels use the same theme-aware navigation accent', async () => {
  for (const path of ['src/app/cliente/cliente.css', 'src/app/driver/driver.css']) {
    const css = await read(path);
    assert.match(css, /--panel-accent:\s*#f5c518/i);
    assert.match(css, /\[data-theme="light"\][^{]+\{[^}]*--panel-accent:\s*#1658a6/is);
  }
  for (const role of ['driver', 'tecnico']) {
    const layout = await read(`src/app/${role}/layout.tsx`);
    assert.match(layout, /<BottomNav[^\r\n]+accent="var\(--panel-accent\)"/);
  }
});

test('service steps use page content and a fixed action bar without obscuring it', async () => {
  const page = await read('src/app/cliente/servicio/page.tsx');
  const css = await read('src/app/cliente/cliente.css');
  assert.match(page, /<section className="servicio-category-content"/);
  assert.doesNotMatch(page, /<dialog|showModal\(/);
  assert.match(page, /servicio-inline-back[\s\S]*?servicio-action-bar/);
  const actionBar = page.slice(page.indexOf('<div className="enviar-step-actions servicio-action-bar">'), page.indexOf('</form>'));
  assert.doesNotMatch(actionBar, /enviar-back-btn/);
  assert.match(page, /servicio-action-bar[\s\S]*?step < 3[\s\S]*?Continuar[\s\S]*?type="submit"[\s\S]*?Solicitar servicio/);
  assert.match(page, /disabled=\{step === 1 \? !locationLat[\s\S]*?: !category\}/);
  assert.match(page, /disabled=\{sending \|\| photosUploading \|\| !category \|\| \(!details\.trim\(\) && !audioBlob\)\}/);
  assert.match(css, /\.servicio-category-content \.servicio-category-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/s);
  assert.match(css, /\.servicio-page \.servicio-action-bar\s*\{[^}]*position:\s*fixed;[^}]*bottom:\s*0/s);
  assert.match(css, /\.servicio-page \.enviar-page-body\s*\{[^}]*padding-bottom:\s*calc\(120px \+ env\(safe-area-inset-bottom,\s*0px\)\)/s);
});

test('selecting any service reveals its message card above the action bar', async () => {
  const page = await read('src/app/cliente/enviar/page.tsx');
  assert.match(page, /setServiceSelection\(n => n \+ 1\)/);
  assert.match(page, /ref=\{serviceDetailsRef\} className="enviar-contact-card"/);
  assert.match(page, /ref=\{actionBarRef\} className="enviar-step-actions"/);

  const effect = page.match(/useEffect\(\(\) => \{(\s*if \(!serviceSelection[\s\S]*?)\}, \[serviceSelection, showServicePicker\]\)/);
  assert.ok(effect);
  const runEffect = (overrides = {}) => {
    const scrolls = [];
    const context = {
      serviceSelection: 1,
      showServicePicker: false,
      serviceDetailsRef: { current: { getBoundingClientRect: () => ({ bottom: 500 }) } },
      actionBarRef: { current: { getBoundingClientRect: () => ({ top: 400 }) } },
      requestAnimationFrame: callback => { callback(); return 1; },
      cancelAnimationFrame: () => {},
      window: {
        scrollBy: options => scrolls.push({ ...options }),
        matchMedia: () => ({ matches: false }),
      },
      ...overrides,
    };
    runInNewContext(`(() => {${effect[1]}})()`, context);
    return scrolls;
  };

  assert.deepEqual(runEffect(), [{ top: 116, behavior: 'smooth' }]);
  assert.deepEqual(runEffect({ showServicePicker: true }), []);
  assert.deepEqual(runEffect({ serviceSelection: 0 }), []);
  assert.deepEqual(runEffect({ serviceDetailsRef: { current: { getBoundingClientRect: () => ({ bottom: 380 }) } } }), []);
  const reducedMotionScrolls = [];
  runEffect({ window: { scrollBy: options => reducedMotionScrolls.push({ ...options }), matchMedia: () => ({ matches: true }) } });
  assert.deepEqual(reducedMotionScrolls, [{ top: 116, behavior: 'instant' }]);
});

test('selected service panels span the viewport and keep the action bar in the content flow', async () => {
  const page = await read('src/app/cliente/enviar/page.tsx');
  const css = await read('src/app/cliente/cliente.css');
  assert.match(page, /!showServicePicker \? 'enviar-page-selected'/);
  assert.match(css, /\.enviar-page-bolt\.enviar-page-selected \.enviar-page-body\s*\{[^}]*max-width:\s*none;[^}]*padding:\s*0 var\(--enviar-edge-right\) 0 var\(--enviar-edge-left\)/s);
  assert.match(css, /\.enviar-page-bolt\.enviar-page-selected \.enviar-page-body::before\s*\{[^}]*left:\s*0;[^}]*right:\s*0/s);
  assert.match(css, /\.enviar-page-bolt\.enviar-page-selected \.enviar-step-actions:has\(\.enviar-submit-final\)\s*\{[^}]*position:\s*sticky;[^}]*width:\s*calc\(100% \+ var\(--enviar-edge-left\) \+ var\(--enviar-edge-right\)\)/s);
  assert.match(page, /showServicePicker && orderType !== 'viaje' && <div style=\{\{ height: '1rem' \}\}/);
});

test('service suggestions preserve the message and never exceed the server limit', async () => {
  const page = await read('src/app/cliente/enviar/page.tsx');
  const addSuggestion = page.match(/const addServiceSuggestion = \(suggestion: string\) => \{([\s\S]*?)\n  \};/);
  assert.ok(addSuggestion);
  assert.match(page, /SERVICE_NOTE_MAX_LENGTH = 1000/);
  assert.match(page, /maxLength=\{SERVICE_NOTE_MAX_LENGTH\}/);
  assert.match(page, /!showServicePicker && form\.instructions\.length > SERVICE_NOTE_MAX_LENGTH/);
  assert.match(page, /instructions: form\.instructions/);
  assert.match(page, /aria-describedby="service-note-help service-note-count"/);

  let form = { instructions: 'Espero en la entrada', other: 'conservar' };
  const add = runInNewContext(`(suggestion => {${addSuggestion[1]}})`, {
    setForm: update => { form = update(form); },
    SERVICE_NOTE_MAX_LENGTH: 1000,
  });
  add('Llevo equipaje');
  assert.equal(form.instructions, 'Espero en la entrada\nLlevo equipaje');
  assert.equal(form.other, 'conservar');
  add('Llevo equipaje');
  assert.equal(form.instructions, 'Espero en la entrada\nLlevo equipaje');
  form = { instructions: 'a'.repeat(999) };
  add('Llevo equipaje');
  assert.equal(form.instructions, 'a'.repeat(999));
  form = { instructions: '' };
  add('Llevo equipaje');
  assert.equal(form.instructions, 'Llevo equipaje');
});

test('switching vehicle categories keeps the message and offers relevant suggestions', async () => {
  const page = await read('src/app/cliente/enviar/page.tsx');
  const selection = page.match(/onClick=\{\(\) => \{\s*(setOrderType\(cat\.orderType\);[\s\S]*?setServiceSelection\(n => n \+ 1\);)\s*\}\}/);
  assert.ok(selection);
  const notes = page.match(/const SERVICE_NOTES = (\{[\s\S]*?\n\}) as const;/);
  const motoNote = page.match(/const REMIS_MOTO_NOTE = (\{[\s\S]*?\n\}) as const;/);
  assert.ok(notes && motoNote);
  const serviceNotes = runInNewContext(`(${notes[1]})`);
  const moto = runInNewContext(`(${motoNote[1]})`);
  assert.ok(serviceNotes.envio.suggestions.includes('Paquete frágil'));
  assert.ok(serviceNotes.flete.suggestions.includes('Necesito ayuda para cargar'));
  assert.ok(serviceNotes.viaje.suggestions.includes('Somos 2 pasajeros'));
  assert.ok(!moto.suggestions.includes('Somos 2 pasajeros'));
  assert.match(page, /orderType === 'viaje' && form\.vehicleType === 'moto'\s*\? REMIS_MOTO_NOTE\s*: SERVICE_NOTES\[orderType\]/);

  let form = { instructions: 'Mensaje que no se debe perder', vehicleType: 'moto' };
  let orderType = 'viaje';
  let count = 0;
  const select = runInNewContext(`(cat => {${selection[1]}})`, {
    setOrderType: value => { orderType = value; },
    setShowServicePicker() {},
    setSubmitError() {},
    update: (field, value) => { form = { ...form, [field]: value }; },
    setServiceSelection: update => { count = update(count); },
  });
  for (const cat of [
    { orderType: 'envio', vehicle: 'moto' },
    { orderType: 'envio', vehicle: 'auto' },
    { orderType: 'flete', vehicle: 'motocarro' },
    { orderType: 'flete', vehicle: 'camion2t' },
    { orderType: 'viaje', vehicle: 'auto' },
    { orderType: 'viaje', vehicle: 'moto' },
  ]) {
    select(cat);
    assert.equal(orderType, cat.orderType);
    assert.equal(form.vehicleType, cat.vehicle);
    assert.equal(form.instructions, 'Mensaje que no se debe perder');
  }
  assert.equal(count, 6);
});

test('editing a service note keeps it above the keyboard and action bar', async () => {
  const page = await read('src/app/cliente/enviar/page.tsx');
  const effect = page.match(/useEffect\(\(\) => \{(\s*if \(!editingServiceNote[\s\S]*?)\}, \[editingServiceNote\]\)/);
  assert.ok(effect);
  const runEffect = ({ viewportBottom = 500, barTop = 400, noteBottom = 450, focused = true } = {}) => {
    const scrolls = [];
    const note = { getBoundingClientRect: () => ({ bottom: noteBottom }) };
    const viewport = { offsetTop: 0, height: viewportBottom, addEventListener() {}, removeEventListener() {} };
    const context = {
      editingServiceNote: true,
      serviceNoteRef: { current: note },
      actionBarRef: { current: { getBoundingClientRect: () => ({ top: barTop, bottom: barTop + 100 }) } },
      document: { activeElement: focused ? note : null },
      window: {
        visualViewport: viewport,
        addEventListener() {},
        removeEventListener() {},
        scrollBy: options => scrolls.push({ ...options }),
      },
      requestAnimationFrame: callback => { callback(); return 1; },
      cancelAnimationFrame() {},
    };
    runInNewContext(`(() => {${effect[1]}})()`, context);
    return scrolls;
  };
  assert.deepEqual(runEffect(), [{ top: 66, behavior: 'instant' }]);
  assert.deepEqual(runEffect({ viewportBottom: 300, barTop: 700 }), [{ top: 166, behavior: 'instant' }]);
  assert.deepEqual(runEffect({ noteBottom: 350 }), []);
  assert.deepEqual(runEffect({ focused: false }), []);
});

test('service categories expose selection and loading errors', async () => {
  const page = await read('src/app/cliente/servicio/page.tsx');
  assert.match(page, /aria-pressed=\{genderPreference === pref\.key\}/);
  assert.match(page, /aria-pressed=\{category === cat\.key\}/);
  assert.match(page, /categoriesStatus === 'error'[^<]*<p[^>]*role="alert"/);
  assert.match(page, /if \(!newCats\.find\(c => c\.key === category\)\) setCategory\(null\)/);
});

test('service request keeps all steps and address search readable in both themes', async () => {
  const page = await read('src/app/cliente/servicio/page.tsx');
  const css = await read('src/app/cliente/cliente.css');
  assert.match(page, /className="enviar-page servicio-page"/);
  assert.match(page, /className="enviar-search-overlay">/);
  assert.doesNotMatch(page, /enviar-search-overlay" style=\{\{ background: '#fff' \}\}/);
  assert.match(css, /\.servicio-page\s*\{[^}]*color-scheme:\s*dark/s);
  assert.match(css, /\[data-theme="light"\] \.servicio-page\s*\{[^}]*color-scheme:\s*light/s);
  assert.match(css, /\.servicio-page \.servicio-mode-btn\.active\s*\{[^}]*color:\s*var\(--panel-accent\)/s);
  assert.match(css, /\.servicio-page \.servicio-summary-text\s*\{[^}]*color:\s*var\(--client-text\)/s);
  assert.match(css, /\.servicio-page \.si-input-row,[\s\S]*?background:\s*var\(--client-input-bg\)/);
  assert.match(css, /\.servicio-page \.enviar-pay-pill\.active\s*\{[^}]*color:\s*var\(--client-text\)/s);
  assert.match(css, /\.servicio-page \.enviar-accordion-feedback\.error\s*\{[^}]*color:\s*var\(--alert-error-text\)/s);
});

test('shared headers preserve navigation and provide labeled controls', async () => {
  const client = await read('src/app/cliente/components/ClientScreenLayout.tsx');
  const worker = await read('src/app/driver/components/DriverScreenLayout.tsx');
  assert.match(client, /href="\/cliente"[^>]+aria-label="Volver"/);
  assert.match(client, /onClick=\{openDrawer\} aria-label="Menú"/);
  assert.match(worker, /href=\{backHref \?\? '\/driver'\}[^>]+aria-label="Volver"/);
  assert.match(worker, /onClick=\{openDrawer\} aria-label="Menú"/);
});

test('technician acceptance uses theme surfaces without changing its back action', async () => {
  const page = await read('src/app/tecnico/aceptacion/page.tsx');
  assert.match(page, /onClick=\{\(\) => router\.back\(\)\}/);
  assert.match(page, /background: 'var\(--content-bg\)'/);
  assert.match(page, /background: 'var\(--surface-1\)'/);
  assert.match(page, /fill="var\(--text-primary\)"/);
  assert.doesNotMatch(page, /background: '#f8fafc'/);
});

test('technician documents use theme-aware cards and inputs', async () => {
  const page = await read('src/app/tecnico/settings/page.tsx');
  assert.match(page, /background: 'var\(--doc-card-bg\)'/);
  assert.match(page, /border: '1px solid var\(--doc-card-border\)'/);
  assert.match(page, /color: 'var\(--input-text\)', background: 'var\(--input-bg\)'/);
});

test('admin panel maps Tailwind and inline colors to both themes', async () => {
  const css = await read('src/app/admin/admin.css');
  assert.match(css, /\[data-theme="dark"\] \.adm-content \.bg-white/);
  assert.match(css, /\[data-theme="dark"\] \.adm-content input/);
  assert.match(css, /\[data-theme="dark"\] \.adm-content \[style\*="background:#fff"\]/);
  assert.match(css, /--adm-success-bg:/);
  // El sidebar y las tarjetas de color también cambian de tema.
  assert.match(css, /--adm-sidebar-bg:\s+#ffffff/);
  assert.match(css, /--adm-sidebar-bg:\s+#0b1220/);
  assert.match(css, /--adm-sidebar-text:\s+#334155/);
  assert.match(css, /--adm-sidebar-text:\s+#cbd5e1/);
  assert.match(css, /\.bg-amber-50/);
  assert.match(css, /\.bg-sky-50/);
  assert.match(css, /\[style\*="background:#fee2e2"\]/);
  const promos = await read('src/app/admin/promos/page.tsx');
  assert.doesNotMatch(promos, /bg-\[#13131F\]/);
  assert.match(promos, /var\(--adm-surface\)/);
});

test('admin notification bell sits next to the theme toggle and follows the theme', async () => {
  const header = await read('src/app/admin/components/AdminHeader.tsx');
  assert.match(header, /adm-header-tools[\s\S]*adm-theme-btn[\s\S]*NotificationBell/);
  assert.match(header, /NotificationBell[^>]*variant="admin"/);
  const bell = await read('src/components/NotificationBell.tsx');
  assert.match(bell, /adm-notification-bell/);
  assert.match(bell, /var\(--adm-surface-2\)/);
  assert.match(bell, /var\(--adm-border\)/);
  assert.match(bell, /var\(--adm-text-primary\)/);
});

test('admin dark theme covers opacity variants, inline colors and accent surfaces', async () => {
  const css = await read('src/app/admin/admin.css');
  for (const snippet of [
    '.bg-gray-50\\/30',
    '.bg-gray-50\\/60',
    '.bg-white\\/92',
    '.divide-gray-50',
    '.hover\\:bg-red-50:hover',
    '.hover\\:bg-amber-50:hover',
    '.hover\\:text-red-600:hover',
    '.hover\\:text-blue-600:hover',
    '.focus\\:ring-gray-900\\/10:focus',
    '--adm-purple-bg:',
    '[style*="background:#f0fdf4"]',
    '[style*="background:#fff5f5"]',
    '[style*="background:#f3e8ff"]',
    '[style*="background:#fef9c3"]',
    '[style*="color:#b45309"]',
    '[style*="color:#2563eb"]',
    '[style*="color:#111827"]',
    '[style*="color:#0f172a"]',
    '[style*="color:#1e293b"]',
    '[style*="color:#1f2937"]',
    '[style*="color:#334155"]',
    '[style*="color:#374151"]',
    '[style*="color:#475569"]',
    '[style*="color:#64748b"]',
    '[style*="color:#6b7280"]',
    '[style*="color:#94a3b8"]',
    '[style*="color:#9ca3af"]',
    '[style*="color:#f87171"]',
    '[style^="color: rgb(17, 24, 39)"]',
    '[style^="color: rgb(248, 113, 113)"]',
    '.bg-\\[\\#FEF9E7\\]',
    '.hover\\:bg-\\[\\#FDF3C0\\]:hover',
    '.adm-btn-outline-accent',
    '.adm-keep-light.bg-white',
  ]) {
    assert.ok(css.includes(snippet), `admin.css debe incluir ${snippet}`);
  }

  const commissionTabs = await read('src/app/admin/services/commission/page.tsx');
  assert.match(commissionTabs, /border: '1px solid var\(--adm-border\)'/);
  assert.match(commissionTabs, /borderBottomColor: 'var\(--adm-surface\)'/);
  assert.doesNotMatch(commissionTabs, /border-b-\[var\(--adm-surface\)\]/);

  const driverCommission = await read('src/app/admin/drivers/commission/page.tsx');
  assert.match(driverCommission, /adm-btn-outline-accent/);

  const vendorOrders = await read('src/app/admin/vendors/pedidos/page.tsx');
  assert.match(vendorOrders, /bg-\[#F5C518\] text-\[#1d2327\]/);

  const reports = await read('src/app/admin/reports/page.tsx');
  assert.match(reports, /color: 'var\(--adm-warning-text\)'/);
  assert.match(reports, /bg: 'var\(--adm-danger-bg\)'|bg: 'var\(--adm-warning-bg\)'/);
  assert.match(reports, /saveMsg === 'Guardado' \? 'var\(--adm-success\)' : 'var\(--adm-danger\)'/);

  const bell = await read('src/components/NotificationBell.tsx');
  assert.match(bell, /variant === 'admin' \? 'var\(--adm-danger\)'/);
  assert.match(bell, /variant === 'admin' \? 'var\(--adm-danger-bg\)'/);

  const ruta = await read('src/app/admin/ruta/page.tsx');
  assert.match(ruta, /adm-keep-light bg-white text-gray-900/);
});
