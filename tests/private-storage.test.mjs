import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const storageSource = await readFile(new URL('../src/lib/privateStorage.ts', import.meta.url), 'utf8');
const storage = {};
vm.runInNewContext(compile(storageSource), {
  exports: storage, URL, process: { env: { NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.co' } },
});

const publicUrl = (bucket, path) => `https://project.supabase.co/storage/v1/object/public/${bucket}/${path}`;
const signedUrl = (bucket, path) => `https://project.supabase.co/storage/v1/object/sign/${bucket}/${path}?token=example`;

function fakeStorage() {
  const signed = [];
  return {
    signed,
    storage: {
      from(bucket) {
        return {
          getPublicUrl(path) { return { data: { publicUrl: publicUrl(bucket, path) } }; },
          async createSignedUrl(path, seconds) {
            signed.push({ bucket, path, seconds });
            return { data: { signedUrl: signedUrl(bucket, path) }, error: null };
          },
        };
      },
    },
  };
}

test('signs old public and new signed references only in the intended private bucket', async () => {
  const db = fakeStorage();
  const original = {
    payment_proof_url: publicUrl('delivery-proofs', 'market-checkout/receipt.jpg'),
    delivery_photo_url: publicUrl('delivery-proofs', 'delivery.jpg'),
  };
  const result = await storage.signOrderProofs(db, original);
  assert.equal(result.payment_proof_url, signedUrl('delivery-proofs', 'market-checkout/receipt.jpg'));
  assert.equal(original.payment_proof_url, publicUrl('delivery-proofs', 'market-checkout/receipt.jpg'));
  assert.equal(db.signed.length, 2);
  assert.equal(db.signed[0].seconds, 3600);
  assert.equal(storage.privateObjectPath('service-photos', signedUrl('service-photos', 'service/user/a.jpg')), 'service/user/a.jpg');
  for (const bad of [
    'https://other.example/storage/v1/object/public/service-photos/a.jpg',
    publicUrl('delivery-proofs', 'a.jpg'),
    publicUrl('service-photos', 'service/%2e%2e%2fother.jpg'),
  ]) assert.throws(() => storage.privateObjectPath('service-photos', bad));
});

test('surfaces storage signing errors instead of returning a public URL', async () => {
  const db = { storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: new Error('storage unavailable') }) }) } };
  await assert.rejects(storage.signedPrivateUrl(db, 'delivery-proofs', publicUrl('delivery-proofs', 'a.jpg')), /storage unavailable/);
});

const jobsSource = await readFile(new URL('../src/app/api/tecnico/jobs/route.ts', import.meta.url), 'utf8');

function jobsApi() {
  const db = fakeStorage();
  let inserted;
  db.from = table => {
    assert.equal(table, 'tecnico_jobs');
    return {
      insert(row) {
        inserted = row;
        return { select: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) };
      },
    };
  };
  const exports = {};
  vm.runInNewContext(compile(jobsSource), {
    exports, URL, Date, console, process: { env: {} },
    require: name => ({
      'next/server': { NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) } },
      '@supabase/supabase-js': { createClient: () => db },
      '@/lib/cache': {},
      '@/lib/notificationEmitter': {},
      '@/lib/apiAuth': { getAuthUser: async () => ({ id: 'my-user', email: 'client@test' }), unauthorized: () => ({ status: 401 }) },
      '@/lib/apiError': { serverError: () => ({ status: 500 }) },
      '@/lib/rateLimit': { allowRequest: async () => true },
      '@/lib/privateStorage': storage,
    })[name],
  });
  return { ...exports, inserted: () => inserted };
}

test('service creation accepts own uploads but cannot attach another user’s photos', async () => {
  const api = jobsApi();
  const request = photos => new Request('https://test.local/api/tecnico/jobs', {
    method: 'POST', body: JSON.stringify({ action: 'create', service_type: 'plomeria', photos }),
  });
  const own = signedUrl('service-photos', 'service/my-user/image.jpg');
  assert.equal((await api.POST(request([own]))).status, 200);
  assert.equal(api.inserted().photos[0], publicUrl('service-photos', 'service/my-user/image.jpg'));
  assert.equal((await api.POST(request([signedUrl('service-photos', 'service/other-user/image.jpg')]))).status, 400);
  assert.equal((await api.POST(request([publicUrl('delivery-proofs', 'a.jpg')]))).status, 400);
});

const marketDetailSource = await readFile(new URL('../src/app/api/tienda/mis-pedidos/[id]/route.ts', import.meta.url), 'utf8');

function marketDetailApi(email) {
  const db = fakeStorage();
  db.from = table => {
    assert.equal(table, 'market_orders');
    return {
      select() { return this; },
      eq() { return this; },
      async maybeSingle() {
        return { data: { id: 'order', client_email: 'owner@test', vendor_id: null, payment_proof_url: publicUrl('delivery-proofs', 'proof.jpg') }, error: null };
      },
    };
  };
  const exports = {};
  vm.runInNewContext(compile(marketDetailSource), {
    exports, URL, console,
    require: name => ({
      'next/server': { NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) } },
      '@/lib/apiAuth': { getAuthUser: async () => email ? { email } : null, sbAdmin: () => db, unauthorized: () => ({ status: 401 }) },
      '@/lib/apiError': { serverError: () => ({ status: 500 }) },
      '@/lib/privateStorage': storage,
    })[name],
  });
  return { ...exports, signed: db.signed };
}

test('market order proof is signed only for the authenticated buyer who owns the order', async () => {
  const req = new Request('https://test.local/api/tienda/mis-pedidos/order');
  const params = { params: Promise.resolve({ id: 'order' }) };
  const owner = marketDetailApi('owner@test');
  const result = await owner.GET(req, params);
  assert.equal(result.body.payment_proof_url, signedUrl('delivery-proofs', 'proof.jpg'));
  assert.equal(owner.signed.length, 1);
  const other = marketDetailApi('other@test');
  assert.equal((await other.GET(req, params)).status, 403);
  assert.equal(other.signed.length, 0);
  assert.equal((await marketDetailApi(null).GET(req, params)).status, 401);
});
