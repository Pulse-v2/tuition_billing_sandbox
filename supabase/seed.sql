-- Local / demo seed. The dataset lives in private.seed_demo() (migration 0012_demo.sql) so the nightly demo reset
-- and the first seed of a cloud project share one source. Deterministic: every id is derived from a stable key with
-- md5(...)::uuid, so ids are identical after every `supabase db reset` (and every demo reset).
--
-- Two schools; per school: 1 admin, 1 accountant, 9 families (14 students, 4 families with siblings), 3 fee plans,
-- a 10% sibling discount (2nd+ child) and one 25% scholarship. Every user's password is `Password123!` (demo only):
--   admin@maple.test, accountant@maple.test, parent1..parent9@maple.test
--   admin@riverside.test, accountant@riverside.test, parent1..parent9@riverside.test
select private.seed_demo();
