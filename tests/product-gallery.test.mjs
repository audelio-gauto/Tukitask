import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

const source = await readFile(new URL('../src/app/tienda/producto/[id]/ProductGallery.tsx', import.meta.url), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

function gallery(images) {
  const slots = [];
  let cursor = 0;
  const react = {
    useState(initial) {
      const slot = cursor++;
      if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
      return [slots[slot], value => { slots[slot] = typeof value === 'function' ? value(slots[slot]) : value; }];
    },
    useRef(initial) {
      const slot = cursor++;
      if (!(slot in slots)) slots[slot] = { current: initial };
      return slots[slot];
    },
  };
  const element = (type, props) => ({ type, props: props ?? {} });
  const exports = {};
  vm.runInNewContext(code, {
    exports, Date, Set,
    require(name) {
      if (name === 'react') return react;
      if (name === 'react/jsx-runtime') return { jsx: element, jsxs: element, Fragment: 'fragment' };
      if (name === 'next/image') return { __esModule: true, default: 'Image' };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  const dialog = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  function render() {
    cursor = 0;
    const root = exports.default({ images, productName: 'Producto', negotiable: false });
    const nodes = [];
    function visit(node) {
      if (!node || typeof node !== 'object') return;
      nodes.push(node);
      if (node.type === 'dialog') node.props.ref.current = dialog;
      const children = node.props?.children;
      (Array.isArray(children) ? children : [children]).forEach(visit);
    }
    visit(root);
    return {
      nodes,
      labeled: label => nodes.find(node => node.props?.['aria-label'] === label),
      allLabeled: label => nodes.filter(node => node.props?.['aria-label'] === label),
      count: () => nodes.find(node => node.props?.className === 'tnd-pdp2-image-count')?.props.children,
    };
  }
  return { render, dialog };
}

test('sin imágenes o con una imagen no muestra controles de navegación', () => {
  const empty = gallery([]).render();
  assert.ok(empty.labeled('Producto sin imagen'));
  assert.equal(empty.labeled('Imagen siguiente'), undefined);
  const single = gallery(['one']).render();
  assert.ok(single.labeled('Ampliar imagen del producto'));
  assert.equal(single.labeled('Imagen siguiente'), undefined);
});

test('flechas, miniaturas y gestos mantienen el índice y permiten desplazamiento vertical', () => {
  const g = gallery(['one', 'two', 'three']);
  let ui = g.render();
  ui.labeled('Imagen anterior').props.onClick();
  ui = g.render();
  assert.deepEqual(Array.from(ui.count()), [3, ' / ', 3]);
  ui.allLabeled('Ver imagen 2')[1].props.onClick();
  ui = g.render();
  assert.deepEqual(Array.from(ui.count()), [2, ' / ', 3]);

  const touch = (x, y) => ({ clientX: x, clientY: y });
  let image = ui.labeled('Ampliar imagen del producto');
  image.props.onTouchStart({ touches: [touch(200, 100)] });
  image.props.onTouchEnd({ touches: [], changedTouches: [touch(180, 250)] });
  ui = g.render();
  assert.deepEqual(Array.from(ui.count()), [2, ' / ', 3]);
  image = ui.labeled('Ampliar imagen del producto');
  image.props.onTouchStart({ touches: [touch(200, 100)] });
  image.props.onTouchEnd({ touches: [], changedTouches: [touch(80, 110)] });
  ui = g.render();
  assert.deepEqual(Array.from(ui.count()), [3, ' / ', 3]);
  ui.labeled('Ampliar imagen del producto').props.onClick({ detail: 1 });
  assert.equal(g.dialog.open, false, 'un swipe no debe abrir el visor');
});

test('visor accesible navega con teclado y muestra fallos de imagen', () => {
  const g = gallery(['one', 'two']);
  let ui = g.render();
  ui.labeled('Ampliar imagen del producto').props.onClick({ detail: 0 });
  assert.equal(g.dialog.open, true);
  ui = g.render();
  const dialog = ui.nodes.find(node => node.type === 'dialog');
  let prevented = false;
  dialog.props.onKeyDown({ key: 'ArrowRight', preventDefault() { prevented = true; } });
  ui = g.render();
  assert.equal(prevented, true);
  assert.deepEqual(Array.from(ui.count()), [2, ' / ', 2]);
  assert.equal(ui.labeled('Ver imagen ampliada 2').props['aria-current'], 'true');
  ui.labeled('Ver imagen ampliada 1').props.onClick();
  ui = g.render();
  assert.deepEqual(Array.from(ui.count()), [1, ' / ', 2]);
  ui.labeled('Ver imagen ampliada 2').props.onClick();
  ui = g.render();
  const mainImage = ui.nodes.find(node => node.type === 'Image' && node.props.alt === 'Producto');
  mainImage.props.onError();
  ui = g.render();
  assert.ok(ui.labeled('Imagen no disponible'));
  ui.labeled('Cerrar imagen ampliada').props.onClick();
  assert.equal(g.dialog.open, false);
  ui.nodes.find(node => node.type === 'dialog').props.onClose();
});
