-- Deploy the code supporting signed URLs before applying this migration.
BEGIN;

UPDATE storage.buckets
SET public = false
WHERE id IN ('delivery-proofs', 'service-photos');

DROP POLICY IF EXISTS "Public read delivery proofs" ON storage.objects;
DROP POLICY IF EXISTS "Drivers can upload delivery proofs" ON storage.objects;
DROP POLICY IF EXISTS "service-photos público lectura" ON storage.objects;
DROP POLICY IF EXISTS "service-photos authenticated read" ON storage.objects;
DROP POLICY IF EXISTS "service-photos authenticated list own" ON storage.objects;

COMMIT;
