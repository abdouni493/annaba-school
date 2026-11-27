-- =============================================================================
-- ALTECH SCHOOL — INDEX DE PERFORMANCE (ADDITIFS, NON DESTRUCTIFS)
-- =============================================================================
-- APPLICATION MANUELLE par l'administrateur, après sauvegarde, hors heures de
-- pointe. Rien ici ne touche aux DONNÉES métier :
--   • AUCUN INSERT / UPDATE / DELETE / TRUNCATE, aucun backfill.
--   • AUCUNE modification de RLS, de policy, de colonne ou de contrainte.
--   • Uniquement des CREATE INDEX idempotents (IF NOT EXISTS), gardés par une
--     vérification d'EXISTENCE de la table ET des colonnes.
--
-- CE QU'UN INDEX FAIT — ET NE FAIT PAS
--   • Il N'ALTÈRE AUCUNE DONNÉE, mais il AJOUTE un objet et CONSOMME du CPU et du
--     disque PENDANT SA CONSTRUCTION (bref sur une petite table ; sensible sur un
--     gros historique — d'où `CONCURRENTLY`).
--   • Il accélère les lectures FILTRÉES / TRIÉES ciblées.
--   • Il NE RÉDUIT PAS le volume JSON téléchargé au démarrage : cela ne vient que
--     de la SÉLECTION DE COLONNES, de la PAGINATION et des AGRÉGATS CÔTÉ SERVEUR.
--     Tant que l'application lit une table EN ENTIER (SELECT * sans WHERE), aucun
--     index n'accélère ce chargement.
--
-- ⚠️ CREATE INDEX CONCURRENTLY NE PEUT PAS TOURNER DANS UNE TRANSACTION.
--    L'éditeur SQL de Supabase enveloppe parfois le script dans une transaction.
--    => LANCER CHAQUE INSTRUCTION `CONCURRENTLY` SÉPARÉMENT (une à la fois).
--    Une variante NON concurrente (verrou bref), enveloppable dans une
--    transaction, est fournie plus bas pour une base encore petite.
--
-- DÉJÀ FOURNI AILLEURS (à appliquer AUSSI, ne pas redéfinir ici) :
--   • supabase/migrations/2026-11-07_performance_indexes.sql
--       idx_payments_date_desc, idx_cash_date_desc, idx_attendance_occurred_desc,
--       idx_attendance_student_occurred, idx_students_lastname_lower,
--       idx_students_firstname_lower
--   • supabase/phase2/03_targeted_indexes.sql
--       idx_students_name_keyset (last_name, first_name, id), idx_operation_log_created
--   Ce fichier n'ajoute QUE ce qui manque encore, mesuré sur le code actuel.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- 1. PRÉSENCES PAR SÉANCE + FENÊTRE DE DATE  (rafraîchissement « en direct »)
-- -----------------------------------------------------------------------------
-- Justification (mesurée sur le code) : lib/supabase/liveRefresh.ts relit la
-- feuille de présence d'une séance pour un jour :
--     WHERE session_id = X AND occurred_at >= start AND occurred_at < end
-- Les index présents ne couvrent PAS ce filtre :
--     • idx_attendance_session (session_id)            -> filtre la séance, puis
--       balaie toutes ses présences pour la fenêtre de date ;
--     • attendance_day_key (student_id, session_id, …) -> colonne de tête
--       student_id ABSENTE de ce filtre, donc inutilisable ici ;
--     • idx_attendance_occurred_desc (occurred_at)     -> sert le poll SANS
--       session, pas celui d'UNE séance.
-- Un composite (session_id, occurred_at) sert la séance ET la fenêtre de date en
-- une seule descente d'index. (Déjà pressenti dans
-- supabase/update-2026-08-20-paie-enseignant-par-mois.sql.)
--
-- Garde d'existence : ne crée l'index que si la table et les deux colonnes
-- existent (une mise à jour SQL pourrait ne pas être encore passée).
do $$
begin
  if to_regclass('public.attendance_records') is not null
     and exists (select 1 from information_schema.columns
                 where table_schema='public' and table_name='attendance_records'
                   and column_name='session_id')
     and exists (select 1 from information_schema.columns
                 where table_schema='public' and table_name='attendance_records'
                   and column_name='occurred_at')
  then
    raise notice 'OK : créer idx_attendance_session_occurred (lancer le CREATE CONCURRENTLY ci-dessous, SÉPARÉMENT).';
  else
    raise notice 'IGNORER : attendance_records(session_id, occurred_at) introuvable — ne pas créer l''index.';
  end if;
end $$;

-- À lancer SÉPARÉMENT (hors transaction) une fois le NOTICE « OK » obtenu :
create index concurrently if not exists idx_attendance_session_occurred
  on public.attendance_records (session_id, occurred_at);


-- -----------------------------------------------------------------------------
-- 2. (OPTIONNEL) RECHERCHE « CONTIENT » DU RÉPERTOIRE ÉLÈVE — pg_trgm
-- -----------------------------------------------------------------------------
-- Justification : lib/repo/students.ts cherche par ILIKE '%terme%' (CONTIENT,
-- pas préfixe) sur last_name, first_name, phone, phone2, email,
-- registration_number. Les index de préfixe (idx_students_lastname_lower, …) ne
-- servent PAS un `%terme%`. Seul un index GIN pg_trgm le sert.
--
-- COÛT/DÉPENDANCE : nécessite l'extension `pg_trgm` (vérifier le bloc C1 du
-- diagnostic). Un index trigram est plus lourd à construire et à maintenir. À
-- NE POSER QUE si la recherche du répertoire devient réellement lente sur une
-- grosse table d'élèves ; sinon s'en abstenir. Laissé EN COMMENTAIRE par
-- prudence (ne crée pas d'extension sans décision explicite).
--
-- -- create extension if not exists pg_trgm;   -- (DDL : décision explicite requise)
-- -- create index concurrently if not exists idx_students_lastname_trgm
-- --   on public.students using gin (lower(last_name) gin_trgm_ops);
-- -- create index concurrently if not exists idx_students_firstname_trgm
-- --   on public.students using gin (lower(first_name) gin_trgm_ops);
-- -- create index concurrently if not exists idx_students_registration_trgm
-- --   on public.students using gin (registration_number gin_trgm_ops);


-- =============================================================================
-- VARIANTE NON CONCURRENTE (staging / base petite / fenêtre de maintenance)
-- =============================================================================
-- Verrou bref ; peut tourner d'un bloc (transaction OK). N'utiliser QUE si une
-- courte pose de verrou en écriture est acceptable.
do $$
begin
  if to_regclass('public.attendance_records') is not null
     and exists (select 1 from information_schema.columns
                 where table_schema='public' and table_name='attendance_records'
                   and column_name='session_id')
     and exists (select 1 from information_schema.columns
                 where table_schema='public' and table_name='attendance_records'
                   and column_name='occurred_at')
  then
    execute 'create index if not exists idx_attendance_session_occurred
             on public.attendance_records (session_id, occurred_at)';
    raise notice 'idx_attendance_session_occurred : créé ou déjà présent.';
  else
    raise notice 'attendance_records(session_id, occurred_at) introuvable — rien fait.';
  end if;
end $$;


-- =============================================================================
-- VALIDATION (lecture seule — EXPLAIN n'exécute ni ne modifie rien)
-- =============================================================================
-- Attendu APRÈS création : un « Index Scan using idx_attendance_session_occurred »
-- (et non un « Seq Scan ») sur la requête de la feuille de présence du jour.
explain
select * from public.attendance_records
where session_id = '00000000-0000-0000-0000-000000000000'
  and occurred_at >= '2026-01-01T00:00:00.000Z'
  and occurred_at <  '2026-01-02T00:00:00.000Z'
order by id asc;

-- Contrôle des index invalides (une création CONCURRENTLY interrompue en laisse) :
-- attendu : 0 ligne.
select indexrelid::regclass as invalid_index
from pg_index
where not indisvalid;


-- =============================================================================
-- ROLLBACK (retire UNIQUEMENT les index ajoutés par CE fichier)
-- =============================================================================
-- DROP INDEX CONCURRENTLY ne tourne pas non plus en transaction : SÉPARÉMENT.
-- Ne supprime AUCUNE donnée — seulement l'objet index.
--
-- drop index concurrently if exists public.idx_attendance_session_occurred;
-- -- drop index concurrently if exists public.idx_students_lastname_trgm;
-- -- drop index concurrently if exists public.idx_students_firstname_trgm;
-- -- drop index concurrently if exists public.idx_students_registration_trgm;
-- =============================================================================
