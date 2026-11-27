-- =============================================================================
-- ALTECH SCHOOL — DIAGNOSTIC DE PERFORMANCE (STRICTEMENT LECTURE SEULE)
-- =============================================================================
-- À coller dans Supabase → SQL Editor. AUCUNE requête ici ne modifie la base :
-- pas d'INSERT / UPDATE / DELETE, pas de DDL, pas de VACUUM, pas d'ANALYZE.
-- Sûr à lancer en production, de préférence aux heures creuses.
--
-- POURQUOI « BLOC PAR BLOC »
--   Sur une base chargée ou une instance « nano », l'éditeur SQL de Supabase
--   expire (« connection timeout »). EXÉCUTER UN SEUL BLOC À LA FOIS (le
--   sélectionner, puis « Run »), et conserver chaque sortie. On privilégie
--   `pg_catalog` à `information_schema` (ce dernier, très lent sur une base
--   occupée, peut faire expirer la requête).
--
-- CE FICHIER CONSOLIDE ET COMPLÈTE :
--   • supabase/performance/01_diagnostics_read_only.sql (sizes/index/bloat/RLS)
--   • supabase/phase2/00_read_only_diagnostics.sql
--   Il AJOUTE les contrôles d'INFRASTRUCTURE (taille de base, connexions,
--   réglages, temps réel) qui manquaient — souvent la VRAIE cause de lenteur sur
--   une petite instance, bien plus que le volume de données.
-- =============================================================================


-- #############################################################################
-- PARTIE A — INFRASTRUCTURE (la cause la plus fréquente sur une petite instance)
-- #############################################################################
-- Leçon d'une application sœur : ~30 Mo de données faisaient tomber l'instance
-- « nano » en « 522 / unhealthy » — PAS par le volume, mais par SATURATION
-- CPU + plafond de connexions (rafraîchissements de jeton + lectures répétées).
-- Les blocs A1–A5 vérifient donc l'instance, pas seulement le schéma.


-- -----------------------------------------------------------------------------
-- A1. TAILLE TOTALE DE LA BASE
-- -----------------------------------------------------------------------------
-- But : confirmer que le volume est PETIT (souvent quelques dizaines de Mo). Si
-- c'est le cas, la lenteur ne vient pas de la taille des données mais du
-- téléchargement intégral côté navigateur et/ou de la saturation de l'instance.
select
  pg_database.datname                              as database,
  pg_size_pretty(pg_database_size(pg_database.datname)) as size
from pg_database
where datname = current_database();


-- -----------------------------------------------------------------------------
-- A2. CONNEXIONS OUVERTES vs PLAFOND (saturation du pool)
-- -----------------------------------------------------------------------------
-- But : une instance « nano » plafonne les connexions. Si `used` approche
-- `max_connections`, de nouvelles requêtes attendent (ou échouent) : l'écran
-- paraît « bloqué » alors que le réseau va bien. Comparer aussi au pooler.
select
  (select count(*) from pg_stat_activity)                          as total_connections,
  (select count(*) from pg_stat_activity where state = 'active')   as active,
  (select count(*) from pg_stat_activity where state = 'idle')     as idle,
  (select count(*) from pg_stat_activity
     where state = 'idle in transaction')                          as idle_in_transaction,
  (select setting::int from pg_settings where name = 'max_connections') as max_connections,
  round(100.0 * (select count(*) from pg_stat_activity)
        / nullif((select setting::int from pg_settings where name = 'max_connections'), 0), 1)
                                                                    as pct_used;


-- -----------------------------------------------------------------------------
-- A3. CONNEXIONS PAR APPLICATION / UTILISATEUR / ÉTAT
-- -----------------------------------------------------------------------------
-- But : voir QUI occupe les connexions. Beaucoup de lignes `idle` d'un même
-- client peut signaler des connexions non refermées. `wait_event` non nul en
-- masse = contention.
select
  usename,
  application_name,
  state,
  wait_event_type,
  count(*) as connections
from pg_stat_activity
group by usename, application_name, state, wait_event_type
order by connections desc;


-- -----------------------------------------------------------------------------
-- A4. REQUÊTES EN COURS LES PLUS LONGUES (instantané, lecture seule)
-- -----------------------------------------------------------------------------
-- But : une requête qui tourne depuis longtemps (ou « idle in transaction »)
-- retient des verrous et une connexion. On NE tue RIEN ici (lecture seule) ;
-- on CONSTATE. Les requêtes du diagnostic lui-même sont exclues.
select
  pid,
  usename,
  state,
  now() - query_start as running_for,
  wait_event_type,
  left(regexp_replace(query, '\s+', ' ', 'g'), 120) as query
from pg_stat_activity
where state <> 'idle'
  and pid <> pg_backend_pid()
order by running_for desc nulls last
limit 20;


-- -----------------------------------------------------------------------------
-- A5. RÉGLAGES QUI PÈSENT SUR LE DÉBIT ET LES DÉLAIS
-- -----------------------------------------------------------------------------
-- But : repérer un `statement_timeout` trop court (lecture coupée « 57014 »),
-- un `work_mem` faible (tris sur disque), l'état de l'autovacuum. Ces valeurs
-- se lisent sans rien modifier.
--   NB : la DURÉE D'EXPIRATION DU JETON D'ACCÈS (JWT) et la TAILLE DE COMPUTE de
--   l'instance NE sont PAS dans pg_settings : elles se lisent dans le Dashboard
--   (Authentication → Sessions / JWT expiry, et Settings → Compute). Un JWT à
--   durée courte fait marteler /auth/v1/token — à vérifier côté Dashboard.
select name, setting, unit, source
from pg_settings
where name in (
  'max_connections', 'shared_buffers', 'work_mem', 'maintenance_work_mem',
  'effective_cache_size', 'statement_timeout', 'idle_in_transaction_session_timeout',
  'autovacuum', 'autovacuum_naptime', 'random_page_cost', 'jit'
)
order by name;


-- -----------------------------------------------------------------------------
-- A6. TEMPS RÉEL (Realtime) — combien de canaux / publications
-- -----------------------------------------------------------------------------
-- But : un abonnement temps réel par table ouvre un canal par session et peut
-- saturer une petite instance. CONSTAT pour CETTE application : le code
-- n'ouvre AUCUN canal temps réel (`supabase.channel(...)` absent) — le
-- rafraîchissement se fait par relecture ciblée. Ce bloc confirme qu'aucune
-- publication inattendue n'est en place.
select
  p.pubname,
  p.puballtables,
  count(pr.prrelid) as tables_in_publication
from pg_publication p
left join pg_publication_rel pr on pr.prpubid = p.oid
group by p.pubname, p.puballtables
order by p.pubname;


-- #############################################################################
-- PARTIE B — SCHÉMA, TAILLES ET INDEX
-- #############################################################################


-- -----------------------------------------------------------------------------
-- B1. TAILLE DES TABLES ET DE LEURS INDEX (ce qui est gros)
-- -----------------------------------------------------------------------------
-- But : les tables volumineuses (présences, versements, caisse) sont celles que
-- le navigateur télécharge EN ENTIER au démarrage. Un ratio index/table élevé
-- sur une table peu lue = sur-indexage (écritures ralenties).
select
  c.relname                                     as table_name,
  pg_size_pretty(pg_total_relation_size(c.oid)) as total_size,
  pg_size_pretty(pg_table_size(c.oid))          as table_size,
  pg_size_pretty(pg_indexes_size(c.oid))        as indexes_size,
  c.reltuples::bigint                           as est_rows
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
order by pg_total_relation_size(c.oid) desc;


-- -----------------------------------------------------------------------------
-- B2. NOMBRE DE LIGNES EXACT DES TABLES « LOURDES »
-- -----------------------------------------------------------------------------
-- But : mesurer combien de lignes chaque poste télécharge aujourd'hui au
-- démarrage. Ces tables grossissent avec l'historique (présences, versements).
select 'attendance_records' as t, count(*) from public.attendance_records
union all select 'payments',               count(*) from public.payments
union all select 'teacher_payments',       count(*) from public.teacher_payments
union all select 'cash_transactions',      count(*) from public.cash_transactions
union all select 'student_charges',        count(*) from public.student_charges
union all select 'enrollments',            count(*) from public.enrollments
union all select 'students',               count(*) from public.students
union all select 'unpaid_teacher_sessions', count(*) from public.unpaid_teacher_sessions
order by 2 desc;


-- -----------------------------------------------------------------------------
-- B3. INDEX EXISTANTS (pour NE PAS en recréer un en double)
-- -----------------------------------------------------------------------------
-- But : inventaire avant toute proposition. Tout index déjà présent ici ne doit
-- PAS être recréé par supabase/optimizations/performance_indexes.sql.
select
  schemaname, tablename, indexname, indexdef
from pg_indexes
where schemaname = 'public'
order by tablename, indexname;


-- -----------------------------------------------------------------------------
-- B4. UTILISATION DES INDEX — lesquels ne servent à RIEN
-- -----------------------------------------------------------------------------
-- But : idx_scan = 0 => index jamais utilisé, coût en écriture/espace sans
-- bénéfice (candidat au retrait, à confirmer dans la durée).
select
  relname      as table_name,
  indexrelname as index_name,
  idx_scan     as times_used,
  pg_size_pretty(pg_relation_size(indexrelid)) as index_size
from pg_stat_user_indexes
where schemaname = 'public'
order by idx_scan asc, pg_relation_size(indexrelid) desc;


-- -----------------------------------------------------------------------------
-- B5. LECTURES SÉQUENTIELLES vs INDEX — qui se fait balayer en entier
-- -----------------------------------------------------------------------------
-- But : seq_scan >> idx_scan sur une grosse table = accès « full scan ». Le
-- chargement intégral actuel (SELECT * sans WHERE) en est la cause ; aucun index
-- ne l'accélère (il faut filtrer/paginer côté application).
select
  relname      as table_name,
  seq_scan,
  seq_tup_read,
  idx_scan,
  n_live_tup
from pg_stat_user_tables
where schemaname = 'public'
order by seq_tup_read desc;


-- -----------------------------------------------------------------------------
-- B6. SANTÉ DES TABLES — morts-vivants (bloat) et autovacuum
-- -----------------------------------------------------------------------------
-- But : un fort n_dead_tup ralentit les lectures séquentielles. Si
-- last_autovacuum est ancien et dead_pct élevé, planifier un VACUUM (hors de ce
-- fichier : il écrit).
select
  relname    as table_name,
  n_live_tup as live_rows,
  n_dead_tup as dead_rows,
  case when n_live_tup > 0
       then round(100.0 * n_dead_tup / n_live_tup, 1) else 0 end as dead_pct,
  last_autovacuum,
  last_autoanalyze
from pg_stat_user_tables
where schemaname = 'public'
order by n_dead_tup desc;


-- #############################################################################
-- PARTIE C — COLONNES FILTRÉES/TRIÉES PAR LE CODE (candidats d'index)
-- #############################################################################
-- Les accès CIBLÉS réellement émis par l'application (hors chargement intégral),
-- croisés avec les index présents — voir B3 pour ce qui existe déjà :
--
--   • lib/repo/students.ts (répertoire /students) :
--       ORDER BY (last_name, first_name, id) + keyset  → idx_students_name_keyset
--       recherche: ILIKE '%terme%' sur last_name/first_name/phone/phone2/email/
--       registration_number (CONTIENT, pas préfixe) → nécessite pg_trgm (GIN)
--   • lib/supabase/liveRefresh.ts (feuille de présence du jour) :
--       WHERE session_id = X AND occurred_at >= start AND occurred_at < end
--                                                   → idx_attendance_session_occurred
--   • lib/repo/studentLedger.ts, fiche élève à la demande :
--       WHERE student_id = X ORDER BY occurred_at DESC → idx_attendance_student_occurred
--   • Caisse / Versements paginés par date DESC → idx_payments_date_desc, idx_cash_date_desc


-- -----------------------------------------------------------------------------
-- C1. PRÉSENCE DE L'EXTENSION pg_trgm (recherche « contient »)
-- -----------------------------------------------------------------------------
-- But : la recherche du répertoire élève est un ILIKE '%terme%'. Un index
-- classique ne la sert PAS ; seul un index GIN pg_trgm le fait. Vérifier si
-- l'extension est disponible AVANT de proposer un tel index.
select
  exists(select 1 from pg_extension where extname = 'pg_trgm')          as trgm_installed,
  exists(select 1 from pg_available_extensions where name = 'pg_trgm')  as trgm_available;


-- -----------------------------------------------------------------------------
-- C2. REQUÊTES LES PLUS COÛTEUSES — nécessite pg_stat_statements
-- -----------------------------------------------------------------------------
-- But : classer les requêtes par temps cumulé. Lancer le SELECT seulement si le
-- NOTICE confirme l'extension.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_stat_statements') then
    raise notice 'pg_stat_statements actif : lancer le SELECT ci-dessous.';
  else
    raise notice 'pg_stat_statements ABSENT : Database -> Extensions pour l''activer.';
  end if;
end $$;

-- À lancer seulement si le NOTICE confirme l'extension :
select
  calls,
  round(total_exec_time::numeric, 1) as total_ms,
  round(mean_exec_time::numeric, 2)  as mean_ms,
  rows,
  left(query, 140)                   as query
from pg_stat_statements
where query not ilike '%pg_stat_statements%'
order by total_exec_time desc
limit 25;


-- -----------------------------------------------------------------------------
-- C3. POLITIQUES RLS EN PLACE — confidentialité et coût par ligne
-- -----------------------------------------------------------------------------
-- But : repérer les policies qui appellent une fonction par ligne (candidat à
-- l'optimisation « InitPlan » : envelopper l'appel dans (select ...)). NE PAS
-- toucher aux policies ici : simple revue.
select
  schemaname, tablename, policyname, cmd,
  qual       as using_expr,
  with_check as check_expr
from pg_policies
where schemaname = 'public'
order by tablename, policyname;


-- -----------------------------------------------------------------------------
-- C4. PLANS D'EXÉCUTION REPRÉSENTATIFS (EXPLAIN SANS ANALYZE = lecture seule)
-- -----------------------------------------------------------------------------
-- But : voir si Postgres utilise un index ou balaie la table. EXPLAIN (sans
-- ANALYZE) n'exécute RIEN et ne modifie RIEN. Si une instance chargée le permet,
-- EXPLAIN (ANALYZE, BUFFERS) donne les temps réels — à réserver aux heures
-- creuses (il exécute réellement la requête, en lecture seule ici).

-- Page du chargement intégral actuel (tri sur la PK + LIMIT 1000) :
explain
select * from public.attendance_records
order by id asc
limit 1000;

-- Feuille de présence du jour (session + fenêtre de date) — vise idx_attendance_session_occurred :
explain
select * from public.attendance_records
where session_id = '00000000-0000-0000-0000-000000000000'
  and occurred_at >= '2026-01-01T00:00:00.000Z'
  and occurred_at <  '2026-01-02T00:00:00.000Z'
order by id asc;

-- Présences d'un élève, du plus récent (fiche élève à la demande) :
explain
select * from public.attendance_records
where student_id = '00000000-0000-0000-0000-000000000000'
order by occurred_at desc
limit 100;

-- =============================================================================
-- FIN. Conserver chaque sortie : elles justifient les index de
-- supabase/optimizations/performance_indexes.sql et le constat d'infrastructure
-- du rapport.
-- =============================================================================
