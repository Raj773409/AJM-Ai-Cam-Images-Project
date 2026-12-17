-- Optional: FACE_INDEX_MODE=pgvector. Keeps a plaintext copy of each face template in a pgvector column
-- with an HNSW index so similarity search runs inside PostgreSQL. Use it only when the database itself
-- is encrypted at rest and the biometric schema is locked down (db/roles.sql). Switching back to
-- FACE_INDEX_MODE=encrypted clears the column on the next start.
create extension if not exists vector;
alter table biometric.faces add column if not exists embedding vector(128);
create index if not exists faces_embedding_hnsw on biometric.faces using hnsw (embedding vector_cosine_ops);
