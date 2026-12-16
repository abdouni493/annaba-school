-- =============================================================================
--  ALTECH SCHOOL — INSTALLATION COMPLÈTE D'UN NOUVEAU PROJET SUPABASE
--  Projet : https://nxbdvyfmtksknbvfcfdk.supabase.co
--
--  Corrige : « Base de données non initialisée. Exécutez supabase/schema.sql »
--  Cause : l'application pointe vers le nouveau projet, qui est vide.
--
--  À coller EN ENTIER dans Supabase → SQL Editor → Run (une seule fois).
--  Fichier généré : schema.sql puis toutes les mises à jour update-*.sql dans
--  l'ordre chronologique. Tous les scripts sont idempotents.
--  Les scripts purge-* / reparation-* ne sont PAS inclus (corrections de
--  données d'une ancienne base, inutiles sur une base neuve).
--  Après : supabase/migrations/2026-11-07_rls_initplan_optimization.sql et
--  2026-11-07_performance_indexes.sql (index CONCURRENTLY, à lancer à part).
-- =============================================================================



-- >>>>>>>>>>>>>>>>>>>> schema.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  ALTECH SCHOOL — schéma complet (Supabase / PostgreSQL)
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter TEL QUEL dans le SQL Editor de Supabase (une seule fois).
--  Le script est idempotent : il peut être relancé sans casser les données.
--
--  Contenu :
--    1. Extensions, table `profiles` et helpers de rôle
--    2. Fonctions d'authentification (création de comptes)
--         - public.admin_exists()        -> le bouton "créer un admin" se cache
--         - public.bootstrap_admin(...)  -> création de l'admin depuis /login
--         - public.admin_create_user(...)-> enseignants / travailleurs / élèves
--         - public.admin_set_password(...)
--       Toutes écrivent dans auth.users + auth.identities : les comptes créés
--       se connectent directement avec email + mot de passe, sans confirmation.
--    3. Les 35 tables métier (une par collection de l'application)
--    4. Index
--    5. RLS : lecture pour tout compte connecté, écriture pour le personnel
--    6. Storage : buckets "logos" et "subjects"
--    7. La ligne unique de configuration de l'école
--
--  CONVENTION IMPORTANTE
--  --------------------
--  Toutes les clés primaires sont en `text` : l'application génère ses propres
--  identifiants ("cls-…", "ses-…") et, pour les personnes, réutilise l'UUID du
--  compte auth. Toutes les dates/horodatages sont eux aussi en `text`
--  (YYYY-MM-DD ou ISO 8601) : l'application les compare en chaînes, ce typage
--  garantit un aller-retour sans perte. Les champs tableaux/objets sont `jsonb`.
-- =============================================================================


-- =============================================================================
--  1. EXTENSIONS, PROFILS ET HELPERS DE RÔLE
-- =============================================================================

-- pgcrypto fournit crypt()/gen_salt() pour hacher les mots de passe. Sur un
-- projet Supabase il est déjà présent dans le schéma `extensions` ; les
-- fonctions qui s'en servent l'ont sur leur search_path, donc l'appel non
-- qualifié le trouve quel que soit le schéma où il est installé.
create extension if not exists pgcrypto with schema extensions;

-- La table des profils vient en PREMIER : les fonctions ci-dessous sont en
-- `language sql`, donc PostgreSQL analyse leur corps dès leur création et
-- exige que la table qu'elles lisent existe déjà.
-- Un profil par compte auth. `entity_id` pointe la ligne métier correspondante
-- (teachers / students / parents / reception_staff) — l'application crée ces
-- lignes avec le MÊME identifiant que le compte, donc entity_id = id.
create table if not exists public.profiles (
  id          text primary key,
  role        text not null check (role in ('admin','reception','teacher','student','parent')),
  full_name   text not null default '',
  username    text,
  email       text not null,
  entity_id   text,
  created_at  timestamptz not null default now()
);

create unique index if not exists profiles_email_key on public.profiles (lower(email));

-- Rôle du compte connecté (lu depuis profiles, sans déclencher la RLS).
create or replace function public.my_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select p.role from public.profiles p where p.id = auth.uid()::text
$$;

-- Personnel : administration + réception. Ce sont les seuls comptes autorisés
-- à écrire dans la quasi-totalité des tables.
create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.my_role() in ('admin', 'reception'), false)
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.my_role() = 'admin', false)
$$;

-- Personnel OU enseignant : présences, matières, séances libres.
create or replace function public.is_staff_or_teacher()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.my_role() in ('admin', 'reception', 'teacher'), false)
$$;


-- =============================================================================
--  2. COMPTES — création dans la table d'authentification
-- =============================================================================

-- ---------------------------------------------------------------------------
--  Création d'un utilisateur directement dans la table d'authentification.
--
--  Écrit auth.users + auth.identities avec un mot de passe bcrypt et un email
--  déjà confirmé : le compte peut se connecter immédiatement via
--  supabase.auth.signInWithPassword(), sans email de confirmation.
--
--  Interne : les fonctions publiques ci-dessous l'appellent après leurs propres
--  contrôles d'autorisation.
-- ---------------------------------------------------------------------------
create or replace function public._create_auth_user(
  p_email     text,
  p_password  text,
  p_role      text,
  p_full_name text,
  p_username  text default null,
  p_entity_id text default null
)
returns text
language plpgsql
security definer
set search_path = public, auth, extensions
as $$
declare
  v_id    uuid := gen_random_uuid();
  v_email text := lower(trim(p_email));
begin
  if v_email is null or v_email = '' then
    raise exception 'EMAIL_REQUIRED';
  end if;
  if p_password is null or length(p_password) < 6 then
    raise exception 'PASSWORD_TOO_SHORT';
  end if;
  if p_role not in ('admin','reception','teacher','student','parent') then
    raise exception 'INVALID_ROLE';
  end if;
  if exists (select 1 from auth.users u where lower(u.email) = v_email) then
    raise exception 'EMAIL_ALREADY_EXISTS';
  end if;

  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at,
    confirmation_token, recovery_token,
    email_change, email_change_token_new, email_change_token_current
  ) values (
    '00000000-0000-0000-0000-000000000000',
    v_id,
    'authenticated',
    'authenticated',
    v_email,
    crypt(p_password, gen_salt('bf')),
    now(),
    jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email')),
    jsonb_build_object('role', p_role, 'full_name', coalesce(p_full_name, ''), 'username', p_username),
    now(),
    now(),
    '', '', '', '', ''
  );

  -- GoTrue exige une identité "email" pour autoriser la connexion par mot de passe.
  insert into auth.identities (
    id, provider_id, user_id, identity_data, provider,
    last_sign_in_at, created_at, updated_at
  ) values (
    gen_random_uuid(),
    v_id::text,
    v_id,
    jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true, 'phone_verified', false),
    'email',
    now(), now(), now()
  );

  insert into public.profiles (id, role, full_name, username, email, entity_id)
  values (v_id::text, p_role, coalesce(p_full_name, ''), p_username, v_email,
          coalesce(p_entity_id, v_id::text));

  return v_id::text;
end;
$$;

revoke all on function public._create_auth_user(text, text, text, text, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
--  A-t-on déjà un administrateur ? La page de connexion appelle cette fonction
--  pour AFFICHER ou CACHER le bouton "Créer un compte administrateur".
-- ---------------------------------------------------------------------------
create or replace function public.admin_exists()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.profiles p where p.role = 'admin')
$$;

grant execute on function public.admin_exists() to anon, authenticated;

-- ---------------------------------------------------------------------------
--  Création du TOUT PREMIER administrateur, depuis la page de connexion.
--  Refusée dès qu'un administrateur existe — le bouton disparaît alors côté UI.
-- ---------------------------------------------------------------------------
create or replace function public.bootstrap_admin(
  p_full_name text,
  p_username  text,
  p_email     text,
  p_password  text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text;
begin
  if public.admin_exists() then
    raise exception 'ADMIN_ALREADY_EXISTS';
  end if;

  v_id := public._create_auth_user(p_email, p_password, 'admin', p_full_name, p_username, null);
  return v_id;
end;
$$;

grant execute on function public.bootstrap_admin(text, text, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
--  Création d'un compte enseignant / travailleur / élève / parent par le
--  personnel. Renvoie l'identifiant du compte : l'application l'utilise comme
--  clé primaire de la ligne métier qu'elle crée juste après.
-- ---------------------------------------------------------------------------
create or replace function public.admin_create_user(
  p_email     text,
  p_password  text,
  p_role      text,
  p_full_name text default '',
  p_username  text default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_staff() then
    raise exception 'NOT_ALLOWED';
  end if;
  if p_role = 'admin' and not public.is_admin() then
    raise exception 'NOT_ALLOWED';
  end if;

  return public._create_auth_user(p_email, p_password, p_role, p_full_name, p_username, null);
end;
$$;

grant execute on function public.admin_create_user(text, text, text, text, text) to authenticated;


-- -----------------------------------------------------------------------------
--  LES COMPTES DES TRAVAILLEURS — activés APRÈS coup, sur une fiche existante
--
--  Un travailleur créé sans compte porte un identifiant à lui (« wrk-… »). Le
--  jour où l'administration lui ouvre un accès, l'ancienne fonction
--  `admin_create_user` rendait un identifiant TOUT NEUF : il aurait fallu
--  déplacer la fiche, ses pointages, ses acomptes et ses règlements sous ce
--  nouvel identifiant. On garde donc la fiche là où elle est, et c'est le PROFIL
--  qui pointe vers elle (`entity_id`) — exactement ce que l'application lit
--  pour retrouver les droits d'un compte.
-- -----------------------------------------------------------------------------

-- Crée le compte d'une fiche DÉJÀ EN BASE, sans déplacer la fiche.
create or replace function public.admin_create_user_for(
  p_entity_id text,
  p_email     text,
  p_password  text,
  p_role      text,
  p_full_name text default '',
  p_username  text default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_staff() then
    raise exception 'NOT_ALLOWED';
  end if;
  if p_role = 'admin' and not public.is_admin() then
    raise exception 'NOT_ALLOWED';
  end if;

  return public._create_auth_user(
    p_email, p_password, p_role, p_full_name, p_username, p_entity_id);
end;
$$;

grant execute on function public.admin_create_user_for(text, text, text, text, text, text)
  to authenticated;

-- Le compte qui pilote une fiche, quand il en existe un. C'est lui qu'il faut
-- viser pour changer un mot de passe ou un email : l'identifiant de la fiche
-- n'est PAS forcément celui du compte.
create or replace function public.account_for_entity(p_entity_id text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select p.id from public.profiles p where p.entity_id = p_entity_id limit 1
$$;

grant execute on function public.account_for_entity(text) to authenticated;

-- Le nom d'utilisateur affiché sur un compte. `profiles` n'est modifiable que
-- par un administrateur ; la réception, qui gère pourtant les fiches, passe donc
-- par ici.
create or replace function public.admin_set_username(
  p_user_id  text,
  p_username text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_staff() then
    raise exception 'NOT_ALLOWED';
  end if;

  update public.profiles
     set username = nullif(trim(p_username), '')
   where id = p_user_id;
end;
$$;

grant execute on function public.admin_set_username(text, text) to authenticated;


-- ---------------------------------------------------------------------------
--  Réinitialisation du mot de passe de quelqu'un d'autre, par le personnel.
-- ---------------------------------------------------------------------------
create or replace function public.admin_set_password(
  p_user_id  text,
  p_password text
)
returns void
language plpgsql
security definer
set search_path = public, auth, extensions
as $$
begin
  if not public.is_staff() then
    raise exception 'NOT_ALLOWED';
  end if;
  if p_password is null or length(p_password) < 6 then
    raise exception 'PASSWORD_TOO_SHORT';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user_id::uuid) then
    raise exception 'NO_ACCOUNT';
  end if;

  update auth.users
     set encrypted_password = crypt(p_password, gen_salt('bf')),
         updated_at = now()
   where id = p_user_id::uuid;
end;
$$;

grant execute on function public.admin_set_password(text, text) to authenticated;

-- ---------------------------------------------------------------------------
--  Mise à jour de l'email de connexion quand le personnel modifie une fiche.
-- ---------------------------------------------------------------------------
create or replace function public.admin_set_email(
  p_user_id text,
  p_email   text
)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_email text := lower(trim(p_email));
begin
  if not public.is_staff() then
    raise exception 'NOT_ALLOWED';
  end if;
  if v_email is null or v_email = '' then
    raise exception 'EMAIL_REQUIRED';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user_id::uuid) then
    return; -- fiche sans compte de connexion : rien à faire
  end if;
  if exists (select 1 from auth.users u where lower(u.email) = v_email and u.id <> p_user_id::uuid) then
    raise exception 'EMAIL_ALREADY_EXISTS';
  end if;

  update auth.users set email = v_email, updated_at = now() where id = p_user_id::uuid;
  update auth.identities
     set identity_data = identity_data || jsonb_build_object('email', v_email),
         updated_at = now()
   where user_id = p_user_id::uuid and provider = 'email';
  update public.profiles set email = v_email where id = p_user_id;
end;
$$;

grant execute on function public.admin_set_email(text, text) to authenticated;

-- ---------------------------------------------------------------------------
--  Suppression d'un compte quand le personnel supprime la fiche associée.
-- ---------------------------------------------------------------------------
create or replace function public.admin_delete_user(p_user_id text)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if not public.is_staff() then
    raise exception 'NOT_ALLOWED';
  end if;
  delete from public.profiles where id = p_user_id;
  delete from auth.users where id = p_user_id::uuid;
exception
  when invalid_text_representation then
    return; -- identifiant non-UUID : la fiche n'avait pas de compte
end;
$$;

grant execute on function public.admin_delete_user(text) to authenticated;


-- =============================================================================
--  3. TABLES MÉTIER
--     Une table par collection du store (lib/store/data.ts -> Database).
-- =============================================================================

-- --- Établissement (ligne unique) -------------------------------------------
-- Écran : Paramètres. Actions : enregistrer les informations, téléverser le
-- logo, activer la facturation automatique des absences.
create table if not exists public.schools (
  id                        text primary key,
  name                      text not null default '',
  description               text not null default '',
  phone                     text not null default '',
  email                     text not null default '',
  logo                      text,
  address                   text not null default '',
  article_fiscal            text,
  registre_commerce         text,
  nif                       text,
  nis                       text,
  registration_fee          numeric,          -- frais d'inscription, une seule fois par élève
  -- QUI doit les frais d'inscription : 'all' (tout le monde, le défaut),
  -- 'levels' (tout un niveau : « tout le secondaire »), 'classes' (des classes
  -- précises) ou 'sessions' (des emplois du temps précis).
  registration_fee_scope       text check (registration_fee_scope in ('all','levels','classes','sessions')),
  registration_fee_levels      jsonb,         -- scope 'levels'   : les niveaux concernés
  registration_fee_class_ids   jsonb,         -- scope 'classes'  : les classes concernées
  registration_fee_session_ids jsonb,         -- scope 'sessions' : les emplois du temps concernés
  absence_penalty_enabled   boolean,          -- interrupteur général de la facturation des absences
  absence_penalty_since     text,             -- plancher YYYY-MM-DD : jamais de rattrapage rétroactif
  absence_week_start_day    integer           -- 0 = dimanche … 5 = vendredi
);

-- --- Référentiels pédagogiques ----------------------------------------------
-- Écran : Classes. Actions : créer / modifier / supprimer.
create table if not exists public.class_categories (
  id    text primary key,
  name  text not null default '',
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

create table if not exists public.modules (
  id    text primary key,
  name  text not null default '',
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

create table if not exists public.class_groups (          -- collection `groups`
  id    text primary key,
  name  text not null default '',
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

create table if not exists public.salles (
  id    text primary key,
  -- Deux salles ne peuvent pas porter le même nom : l'écran Emploi du temps
  -- choisit une salle par son nom, et deux « Salle 3 » rendraient ce choix
  -- indécidable. L'unicité ignore la casse et les espaces de bord.
  name  text not null default '',
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);
create unique index if not exists idx_salles_name_unique
  on public.salles (lower(btrim(name)));

create table if not exists public.classes (
  id              text primary key,
  type            text not null default 'cours' check (type in ('cours','formation')),
  name            text not null default '',
  description     text not null default '',
  cours_level     text check (cours_level in ('maternelle','primaire','moyen','lycee')),
  year            text,
  category_id     text references public.class_categories (id) on delete set null,
  formation_level text check (formation_level in ('A1','A2','B1','B2','C1','C2')),
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- --- Enseignants -------------------------------------------------------------
-- Écran : Enseignants. Actions : créer (avec compte), créer un passager (sans
-- compte), modifier, supprimer, régler, avances, dépenses, absences.
create table if not exists public.teachers (
  id             text primary key,
  first_name     text not null default '',
  last_name      text not null default '',
  phone          text not null default '',
  email          text not null default '',
  -- 'per_group' : la paie n'est PAS sur la fiche, chaque emploi du temps porte
  -- son tarif (part de l'enseignant du mois ÷ séances) via subscriptions.
  payment_type   text not null default 'percentage'
                 check (payment_type in ('monthly','percentage','per_group')),
  monthly_amount numeric,
  start_date     text,
  percentage     numeric,
  is_passager    boolean,                      -- intervenant sans compte de connexion
  -- création de la fiche : c'est ce qui met les derniers arrivés en tête de la
  -- liste des enseignants, sans dépendre de l'ordre de lecture de la table.
  created_at     text,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- Règlement d'un enseignant : ce qu'il a touché, et tout ce qui a été déduit.
create table if not exists public.teacher_payments (
  id             text primary key,
  teacher_id     text not null references public.teachers (id) on delete cascade,
  amount         numeric not null default 0,   -- net réellement versé
  -- 'group' : le règlement a simplement additionné les tarifs des emplois du temps
  method         text not null default 'percent'
                 check (method in ('fixed','percent','group')),
  percentage     numeric,
  students_count integer not null default 0,
  sessions_count integer not null default 0,
  description    text not null default '',
  details        jsonb not null default '[]'::jsonb,  -- créneaux figés, pour réimprimer le reçu
  gross          numeric,                              -- brut, avant déductions
  expenses       jsonb,                                -- dépenses soldées par ce règlement
  acomptes       jsonb,                                -- acomptes soldés par ce règlement
  child_charges  jsonb,                                -- enfants réglés sur le salaire du père
  -- Scolarités déjà créditées aux enfants et PORTÉES sur ce salaire, retenues
  -- par ce règlement (voir teacher_child_debts) : elles ne reviennent jamais
  -- sur le suivant.
  child_debts    jsonb,
  -- Mois d'emploi du temps soldés par ce règlement (M1, M2 …) : la paie se fait
  -- mois par mois, un mois se ferme sur la séance qui complète le pack.
  months         jsonb,
  -- LES ARRIÉRÉS DÉBLOQUÉS payés par ce règlement : des parts d'un mois DÉJÀ
  -- réglé, retenues à l'époque parce que l'élève n'avait pas payé, et libérées
  -- depuis. Figées ici pour que la fiche de paie les imprime avec leur mois
  -- d'origine, sans les confondre avec le mois courant.
  arrears        jsonb,
  -- LA PHOTOGRAPHIE FIGÉE de l'écran de règlement d'un mois : ses trois tables
  -- (élèves du mois, arriérés rattrapés, retenues) et leurs totaux. Relue telle
  -- quelle par « voir le détail », la réimpression et les rapports — jamais
  -- recalculée, pour qu'un tarif corrigé depuis ne contredise pas ce qui a été
  -- versé. NULL = règlement antérieur à cet écran.
  board          jsonb,
  -- Le mouvement de caisse écrit par ce règlement : annuler l'un annule l'autre.
  cash_id        text,
  paid_at        text not null default '',
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- Avance versée à un enseignant, déduite une seule fois du règlement suivant.
create table if not exists public.teacher_acomptes (
  id          text primary key,
  teacher_id  text not null references public.teachers (id) on delete cascade,
  amount      numeric not null default 0,
  description text not null default '',
  date        text not null default '',
  paid        boolean not null default false,
  payment_id  text references public.teacher_payments (id) on delete set null,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- Frais avancés par l'école pour un enseignant, déduits une seule fois.
create table if not exists public.teacher_expenses (
  id          text primary key,
  teacher_id  text not null references public.teachers (id) on delete cascade,
  name        text not null default '',
  amount      numeric not null default 0,
  description text,
  date        text not null default '',
  paid        boolean not null default false,
  payment_id  text references public.teacher_payments (id) on delete set null,
  created_at  text,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- --- Scolarités d'enfants portées sur le salaire de leur père -----------------
-- Écran : feuille de présence d'un groupe (bouton « Fils d'enseignant »).
--
-- Un fils d'enseignant n'a pas à attendre la paie de son père pour être en
-- règle. La réception solde son mois depuis la feuille du groupe et choisit
-- comment :
--   * la FAMILLE paie au guichet  -> un versement ordinaire (`payments`,
--     paid_from = 'cash'), une entrée en caisse, et RIEN n'est retenu au père ;
--   * à PORTER sur le SALAIRE du père -> le solde de l'enfant est crédité tout
--     de suite (paid_from = 'teacher_debt', aucun mouvement de caisse) et le
--     montant est inscrit ICI, en attente. Le prochain règlement du père le
--     retient sur son net et le passe à `paid` : jamais deux fois.
--
-- La différence est capitale à la lecture : dans les deux cas l'enfant est en
-- règle et la part que ses séances rapportent à l'enseignant se débloque, mais
-- seul le second ampute le salaire.
create table if not exists public.teacher_child_debts (
  id              text primary key,
  teacher_id      text not null references public.teachers (id) on delete cascade,
  student_id      text not null references public.students (id) on delete cascade,
  subscription_id text,                          -- l'emploi du temps crédité
  emploi          text,                          -- SON NOM, recopié : c'est ce que
                                                 -- le père lit sur sa paie — pour
                                                 -- quel cours de son fils on le retient
  month_code      text,                          -- le mois de cet emploi (M1, M2 …)
  label           text not null default '',      -- ce que la fiche de paie affiche
  amount          numeric not null default 0,
  date            text not null default '',
  paid            boolean not null default false,
  payment_id      text references public.teacher_payments (id) on delete set null,
  created_at      text,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

create index if not exists teacher_child_debts_open_key
  on public.teacher_child_debts (teacher_id) where paid = false;

create table if not exists public.teacher_absences (
  id          text primary key,
  teacher_id  text not null references public.teachers (id) on delete cascade,
  cost        numeric not null default 0,
  description text not null default '',
  date        text not null default '',
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- --- Métiers du personnel -----------------------------------------------------
-- Écran : Travailleurs. L'école nomme elle-même ses métiers ; les trois
-- d'origine gardent leur identifiant historique.
create table if not exists public.worker_roles (
  id         text primary key,
  name       text not null default '',
  created_at text,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

insert into public.worker_roles (id, name, created_at) values
  ('reception', 'Réception',         '2020-01-01T00:00:00.000Z'),
  ('security',  'Agent de sécurité', '2020-01-01T00:00:01.000Z'),
  ('menage',    'Ménage',            '2020-01-01T00:00:02.000Z')
on conflict (id) do nothing;

-- --- Travailleurs -------------------------------------------------------------
-- Écran : Travailleurs. Actions : créer (avec ou sans compte de connexion),
-- modifier, supprimer, attribuer les droits d'accès, badger, geler les
-- journées ouvertes, verser un acompte, retenir une absence, régler la paie.
create table if not exists public.reception_staff (
  id           text primary key,
  first_name   text not null default '',
  last_name    text not null default '',
  phone        text not null default '',
  email        text not null default '',
  payment_type text not null default 'monthly' check (payment_type in ('daily','monthly','half_day','hourly')),
  start_date   text not null default '',
  salary       numeric not null default 0,
  role         text,                            -- un identifiant de worker_roles
  rfid         text,                            -- badge du pointage
  hourly_rate  numeric,                         -- contrat horaire : prix d'une heure
  -- Les jours de la semaine où il travaille (mensuel / journalier / demi-journée).
  -- NULL ou vide = tous les jours ; sinon, seules ces journées sont dues à la paie.
  work_days    text[],
  has_account  boolean not null default false,  -- peut-il se connecter ?
  username     text,
  -- Les écrans de SA barre latérale. NULL = fiche antérieure aux droits (elle
  -- garde l'ancien menu de la réception) ; tableau vide = aucun écran.
  nav_keys     text[],
  -- Les boutons qu'il voit, sous la forme « écran:action ».
  action_keys  text[],
  created_at   text,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- Une journée travaillée (pointage entrée / sortie).
create table if not exists public.worker_shifts (
  id         text primary key,
  worker_id  text not null references public.reception_staff (id) on delete cascade,
  work_date  text not null default '',
  start_at   text,
  end_at     text,
  minutes    integer not null default 0,
  frozen     boolean not null default false,    -- journée close sans sortie
  paid       boolean not null default false,
  payment_id text,
  created_at text not null default '',
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- Une avance sur salaire versée à un travailleur. Elle sort de la caisse le jour
-- où elle est versée, puis elle est RETENUE sur son prochain règlement — une
-- fois, et une seule.
--
-- Ces lignes vivaient autrefois dans `teacher_acomptes`, dont la clé étrangère
-- exige pourtant un ENSEIGNANT : la base refusait la ligne, et l'avance n'était
-- jamais enregistrée. D'où leur propre table, avec la bonne clé étrangère.
create table if not exists public.worker_acomptes (
  id          text primary key,
  worker_id   text not null references public.reception_staff (id) on delete cascade,
  amount      numeric not null default 0,
  description text not null default '',
  date        text not null default '',
  paid        boolean not null default false,  -- déjà retenu sur un règlement
  payment_id  text,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- Une absence retenue sur la paie d'un travailleur. Contrairement à l'acompte,
-- elle ne sort AUCUN argent : elle dit ce qui sera déduit le jour de la paie.
create table if not exists public.worker_absences (
  id          text primary key,
  worker_id   text not null references public.reception_staff (id) on delete cascade,
  cost        numeric not null default 0,
  description text not null default '',
  date        text not null default '',
  paid        boolean not null default false,
  payment_id  text,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- Un règlement versé à un travailleur : ce qu'il solde, ce qui en a été retenu,
-- et ce qui est sorti de la caisse. La question « ce mois est-il payé ? » se
-- lisait autrefois dans le LIBELLÉ des mouvements de caisse.
create table if not exists public.worker_payments (
  id          text primary key,
  worker_id   text not null references public.reception_staff (id) on delete cascade,
  kind        text not null default 'monthly',
  period_keys text[] not null default '{}',   -- « 08/2026 », « 2026-08-14 », …
  shift_ids   text[],                         -- contrat horaire : journées réglées
  gross       numeric not null default 0,
  acomptes    numeric not null default 0,
  absences    numeric not null default 0,
  net         numeric not null default 0,
  amount      numeric not null default 0,     -- ce qui est réellement sorti
  date        text not null default '',       -- YYYY-MM-DD, corrigeable
  description text,
  cash_id     text,
  created_at  text,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- --- Emplois du temps ---------------------------------------------------------
-- Écran : Planning. Actions : créer / modifier / supprimer un créneau,
-- créer une séance libre.
create table if not exists public.schedule_sessions (
  id           text primary key,
  class_id     text not null default '',
  module_id    text not null default '',
  group_id     text not null default '',
  salle_id     text not null default '',
  teacher_id   text not null default '',
  days         jsonb not null default '[]'::jsonb,
  start_time   text not null default '',        -- horaire par défaut de l'emploi
  end_time     text not null default '',
  day_times    jsonb,                            -- horaires jour par jour : {"saturday":{"startTime":"08:00","endTime":"10:00"}}
  day_salles   jsonb,                            -- salle jour par jour : {"saturday":"salle-1","tuesday":"salle-2"}
  -- Emploi du temps MULTI-NIVEAUX : les groupes de CHAQUE classe,
  -- {"cls-4am":["grp-a","grp-b"],"cls-3as":["grp-c"]}. class_id garde la
  -- première classe et group_ids l'union de tous les groupes, pour que le scan,
  -- les présences et la paie lisent les mêmes colonnes qu'avant.
  class_groups jsonb,
  is_open      boolean,                          -- séance libre
  title        text,
  period_start text,
  period_end   text,
  class_ids    jsonb,
  group_ids    jsonb,
  salle_ids    jsonb,
  open_price   numeric,
  archived_at  text,                             -- emploi SUPPRIMÉ : archivé, jamais effacé
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- Supprimer un emploi du temps l'ARCHIVE : `archived_at` porte le jour où la
-- réception l'a retiré, et la ligne reste en base avec son tarif. Tout ce qui
-- s'y rattache — présences pointées, soldes et paiements des élèves, parts dues
-- à l'enseignant — garde donc un nom sur les écrans d'historique, au lieu de se
-- réduire à un tiret. L'emploi disparaît seulement des écrans de travail
-- (grille, feuille de présence, catalogue d'inscription, tarifs).
comment on column public.schedule_sessions.archived_at is
  'Jour de suppression (YYYY-MM-DD). NULL = emploi du temps vivant. Archivé, la ligne reste lisible par tout l''historique.';

-- --- Tarifs (abonnements) ------------------------------------------------------
-- Écran : Abonnements. Actions : fixer le tarif d'un cours (tous groupes),
-- définir la formule au mois, supprimer le tarif.
create table if not exists public.subscriptions (
  id                 text primary key,
  session_id         text not null references public.schedule_sessions (id) on delete cascade,
  price_per_session  numeric not null default 0,
  level_price        numeric,                    -- formations : prix du niveau
  period_months      integer,                    -- formations : durée, pilote l'expiration
  monthly_seances    integer,                    -- formule mensuelle : séances comprises
  monthly_price      numeric,                    -- prix du pack mensuel
  school_month_share numeric,                    -- part que l'école garde sur le mois
  teacher_per_seance numeric,                    -- part enseignant pour UNE séance
  archived_at        text,                       -- archivé avec son emploi du temps
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- Périodes gratuites : la présence est écrite, le solde n'est pas débité.
-- Écran : Abonnements / Périodes gratuites.
create table if not exists public.free_periods (
  id           text primary key,
  name         text not null default '',
  description  text not null default '',
  start_date   text not null default '',
  end_date     text not null default '',
  all_classes  boolean not null default true,
  class_ids    jsonb not null default '[]'::jsonb,
  pay_teachers boolean not null default true,    -- l'enseignant est payé quand même
  active       boolean not null default true,
  created_at   text,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- Facturation automatique des absences, module par module.
create table if not exists public.module_absence_rules (
  module_id   text primary key references public.modules (id) on delete cascade,
  enabled     boolean not null default false,
  days_window integer not null default 7
);

-- --- Élèves --------------------------------------------------------------------
-- Écran : Élèves. Actions : créer, modifier, supprimer, inscrire aux modules,
-- remises, cas particuliers, recharger le solde, régler la dette, imprimer.
create table if not exists public.students (
  id                     text primary key,
  registration_number    text,                  -- numéro d'inscription imprimé sur la carte
  first_name             text not null default '',
  last_name              text not null default '',
  birth_date             text not null default '',
  phone                  text not null default '',
  -- Le SECOND numéro de la famille : celui qu'on compose quand le premier ne
  -- répond pas. Facultatif, et recherché comme le premier.
  phone2                 text,
  email                  text not null default '',
  rfid                   text not null default '',
  is_free                boolean not null default false,
  student_case           text check (student_case in ('normal','special','teacher_child','reduction','school_only')),
  free_subscription_ids  jsonb,                 -- cas spécial : les abonnements OFFERTS (null = tous)
  teacher_father_id      text references public.teachers (id) on delete set null,
  -- La remise GÉNÉRALE des fiches d'avant : une seule, valable sur tous les
  -- emplois du temps. Elle ne se saisit plus (voir `subscription_reductions`),
  -- mais elle reste lue tant qu'une fiche n'a pas été rouverte.
  case_reduction         jsonb,                 -- remise partagée école / enseignant
  -- « RÉDUCTION », EMPLOI PAR EMPLOI : { "<subscription_id>": {type, schoolValue,
  -- teacherValue} }. L'emploi qui n'y figure pas se calcule NORMALEMENT — tarif
  -- entier pour la famille, part entière pour l'enseignant ; celui qui y figure
  -- porte SA remise, l'école retirant la sienne de sa part et l'enseignant la
  -- sienne de la sienne. NULL = fiche d'avant, pilotée par `case_reduction`
  -- seule ; une table PRÉSENTE fait foi, même vide (= aucun emploi réduit).
  subscription_reductions jsonb,
  unpaid_teacher_ids     jsonb,                 -- school_only : enseignants NON payés
  -- « École seulement », EMPLOI PAR EMPLOI : les abonnements sur lesquels
  -- l'option est ACTIVE (la famille n'y verse que la part de l'école,
  -- l'enseignant n'est pas payé et l'élève ne figure pas sur sa fiche de paie).
  -- NULL = fiche d'avant, pilotée par `unpaid_teacher_ids` seul.
  school_only_subscription_ids jsonb,
  -- Où la réception en était dans le catalogue quand elle a créé la fiche :
  -- un élève peut être inscrit « 4AP » SANS emploi du temps, et l'écran de
  -- modification doit rouvrir là plutôt que sur un primaire/1AP arbitraire.
  enrollment_level       text,
  enrollment_year        text,
  parent_id              text,
  subscription_ids       jsonb not null default '[]'::jsonb,
  subscription_dates     jsonb,                 -- dates + point d'entrée par abonnement
  subscription_discounts jsonb,                 -- remises par abonnement
  registration_due       numeric,               -- frais d'inscription encore dus
  -- Les frais d'inscription lui ont-ils DÉJÀ été réclamés ? Un élève créé sans
  -- emploi du temps n'en doit aucun : le jour où la réception lui en coche un,
  -- l'écran de modification doit les demander — une fois, et une seule.
  registration_fee_assessed boolean not null default false,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

create index if not exists students_rfid_key
  on public.students (rfid) where rfid <> '';

-- `free_subscription_ids` est la GRATUITÉ, emploi du temps par emploi du temps :
-- un « cas spécial » liste ici les abonnements qui lui sont offerts (ni l'école
-- ni l'enseignant ne sont payés pour eux), les autres étant facturés au tarif
-- ordinaire. NULL = toute la scolarité est offerte, ce qui est exactement la
-- façon dont le cas se lisait avant d'être détaillé.

-- Le bloc `subscription_dates` porte, abonnement par abonnement :
--   {subscribedAt, startDate, expiryDate, plan,
--    joinMonthCode, joinSlotIndex}
-- `subscribedAt` est le JOUR de l'inscription — le jour, et JAMAIS l'heure :
-- un élève inscrit à 10 h 30 sur un emploi qui tournait de 8 h à 10 h prend
-- quand même la séance de ce jour-là.
-- `joinMonthCode` / `joinSlotIndex` sont le POINT D'ENTRÉE de l'élève sur cet
-- emploi du temps : « M2 » + 2 = inscrit au 2e mois de l'emploi, sur sa 3e
-- séance (index 0). Ils se lisent sur le CALENDRIER de l'emploi du temps — la
-- séance tenue ce jour-là est la n-ième depuis son ouverture — et non sur le
-- mois que vit la majorité du groupe. Les séances tenues avant lui ne sont pas
-- les siennes, et les mois précédents ne le comptent pas.
-- Absent = M1 · séance 1.
comment on column public.students.subscription_reductions is
  'Réduction PAR EMPLOI DU TEMPS : {"<subscription_id>":{type,schoolValue,teacherValue}} — un emploi absent de la table se calcule normalement (tarif entier, part enseignant entière). NULL = fiche d''avant, pilotée par case_reduction seule.';

comment on column public.students.subscription_dates is
  'Par abonnement : {subscribedAt,startDate,expiryDate,plan,joinMonthCode,joinSlotIndex} — subscribedAt = le JOUR de l''inscription, jamais l''heure (il décide de la séance rejointe) ; joinMonthCode/joinSlotIndex = le mois et la séance où l''élève entre dans le groupe';

-- Mot de passe du portail, imprimé sur le reçu. Table réservée au personnel.
create table if not exists public.student_credentials (
  student_id text primary key references public.students (id) on delete cascade,
  password   text not null default '',
  updated_at text not null default ''
);

-- Une inscription : UN élève sur UN emploi du temps. Compte les séances ET
-- porte le SOLDE en dinars (il peut devenir négatif = la dette sur ce module).
create table if not exists public.enrollments (
  id                text primary key,
  student_id        text not null references public.students (id) on delete cascade,
  subscription_id   text not null references public.subscriptions (id) on delete cascade,
  paid_seances      integer not null default 0,
  consumed_seances  integer not null default 0,
  discount          jsonb,
  start_date        text,
  expiry_date       text,
  plan              text check (plan in ('seance','month')),
  month_seances     integer,
  balance           numeric not null default 0,
  created_at        text not null default '',
  unique (student_id, subscription_id),
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- Mouvement d'argent d'un élève : achat de séances, recharge de solde, ou
-- règlement d'une dette antérieure.
create table if not exists public.payments (
  id                 text primary key,
  student_id         text not null references public.students (id) on delete cascade,
  enrollment_id      text,
  subscription_id    text,
  month_code         text,                      -- mois PROPRE à l'emploi du temps : M1, M2 …
  seances_purchased  integer not null default 0,
  unit_price         numeric not null default 0,
  gross_total        numeric not null default 0,
  plan               text check (plan in ('seance','month')),
  discount_type      text check (discount_type in ('percent','amount')),
  discount_value     numeric,
  net_total          numeric not null default 0,
  amount_paid        numeric not null default 0,
  rest               numeric not null default 0, -- net − payé : la dette laissée
  type               text not null default 'subscription_payment'
                       check (type in ('subscription_payment','debt_payment')),
  paid_from          text                       -- d'où vient l'argent (null = la famille)
                       check (paid_from is null or paid_from in
                              ('cash','teacher_salary','teacher_debt','school_cash')),
  charge_id          text,                      -- le FRAIS réglé (student_charges)
  date               text not null default '',
  description        text,
  -- La cloche du tableau de bord : un encaissement saisi par un TRAVAILLEUR y
  -- reste jusqu'à ce que la direction le marque comme lu.
  alert_read         boolean not null default false,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- `paid_from` distingue trois provenances qui ne se lisent pas de la même façon
-- dans la caisse :
--   * `cash` / null       — la famille a payé au guichet : une entrée en caisse.
--   * `teacher_salary`    — retenu sur la paie d'un enseignant père : AUCUN
--                           mouvement de caisse, l'école est payée en versant
--                           moins à l'enseignant.
--   * `teacher_debt`      — la scolarité de l'enfant a été SOLDÉE D'AVANCE au
--                           guichet et PORTÉE sur le salaire du père : aucun
--                           mouvement de caisse non plus, l'école sera payée le
--                           jour de la paie. La retenue en attente vit dans
--                           `teacher_child_debts`, et le prochain règlement du
--                           père la prend — une fois et une seule.
--   * `school_cash`       — l'école a avancé la dette de l'élève sur sa propre
--                           caisse pour ne pas faire attendre l'enseignant : la
--                           caisse porte le `student_payment` porté au crédit de
--                           l'élève ET le `student_debt` qui l'a financé.
-- C'est elle qui permet de distinguer, sur la paie, un mois qu'un fils
-- d'enseignant a réglé LUI-MÊME avant la paie de son père d'un mois retenu sur
-- le salaire : le premier reste affiché avec son statut mais n'est plus retenu.

-- --- Dettes & frais divers d'un élève ------------------------------------------
-- Écrans : fiche élève (« Nouveau frais » / « Ses frais »), écran « Payer &
--          recharger », feuille de présence d'un groupe.
--
-- TOUT CE QU'UN ÉLÈVE DOIT À L'ÉCOLE SANS QUE CE SOIT DE LA SCOLARITÉ : un
-- livre, une tenue de sport, une sortie, un transport, un dégât matériel. La
-- réception tape un nom, un montant, une description facultative et une date.
--
-- Le frais se règle EN UNE OU PLUSIEURS FOIS : `paid_amount` cumule ce qui a
-- été versé, et `amount − paid_amount` est ce qui reste dû. Chaque versement
-- écrit sa propre ligne dans `payments` (type `debt_payment`, `charge_id`
-- renseigné) et sa propre entrée en caisse, si bien que l'historique de l'élève
-- le lit comme n'importe quel autre mouvement et qu'un reçu se réimprime.
--
-- DEUX ORIGINES, ET LA DIFFÉRENCE COMPTE :
--   * `manual`         — la réception l'a saisi ;
--   * `school_advance` — l'école a réglé une dette de SCOLARITÉ de sa propre
--                        caisse pour débloquer la part de l'enseignant. La
--                        scolarité est soldée, la part se paie… mais l'argent
--                        est sorti sans jamais entrer : la FAMILLE le doit
--                        maintenant à l'école, et c'est cette ligne qui le dit.
--                        Sans elle, la dette s'évaporait à la seconde où
--                        l'école la couvrait.
--
-- CE QU'UN FRAIS NE FAIT PAS : retenir la paie d'un enseignant. Seule la
-- scolarité (les soldes dans le rouge, les restes d'anciens paiements et les
-- frais d'inscription) le fait. Un livre impayé ne regarde pas le professeur de
-- mathématiques — c'est pourquoi les règlements de frais portent toujours
-- `rest = 0` : leur reste vit ici, pas sur le versement.
create table if not exists public.student_charges (
  id                text primary key,
  student_id        text not null references public.students (id) on delete cascade,
  name              text not null default '',
  amount            numeric not null default 0,
  description       text,
  date              text not null default '',      -- YYYY-MM-DD : le jour du frais
  origin            text not null default 'manual'
                      check (origin in ('manual','school_advance')),
  source_payment_id text,                          -- avance : le versement d'origine
  subscription_id   text,                          -- avance : l'emploi du temps couvert
  month_code        text,                          -- avance : le mois couvert
  paid_amount       numeric not null default 0,    -- ce qui a DÉJÀ été versé dessus
  paid              boolean not null default false,
  payment_id        text,                          -- le dernier versement qui l'a soldé
  created_at        text,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

comment on table public.student_charges is
  'Dettes d''un élève HORS scolarité : livres, tenues, sorties, dégâts, et les avances de l''école. Réglables en plusieurs fois ; ne retiennent jamais la paie d''un enseignant.';

-- --- Présence ------------------------------------------------------------------
-- Écrans : Présence (feuille partagée), scan RFID, fiche élève.
create table if not exists public.attendance_records (
  id               text primary key,
  student_id       text not null references public.students (id) on delete cascade,
  session_id       text not null,
  occurred_at      text not null default '',    -- champ `timestamp` côté application
  amount_deducted  numeric not null default 0,
  status           text not null default 'present'
                     check (status in ('present','late','absent','cancelled')),
  substitute_group boolean,                     -- rattrapage dans un autre groupe
  free_period_id   text,
  pre_start        boolean,                     -- séance avant la date de début
  waived_amount    numeric,                     -- prix NON facturé
  no_charge        boolean,                     -- ne consomme rien, n'avance pas le mois
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

create index if not exists attendance_day_key
  on public.attendance_records (student_id, session_id, occurred_at);

-- Facturation automatique d'une semaine d'absence sur un module.
create table if not exists public.absence_penalties (
  id              text primary key,
  student_id      text not null references public.students (id) on delete cascade,
  subscription_id text,
  session_id      text,
  module_id       text,
  period_start    text not null default '',
  period_end      text not null default '',
  amount          numeric not null default 0,
  remaining_after integer not null default 0,
  created_at      text not null default '',
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- Part enseignant due sur la présence d'un élève, tant qu'elle n'est pas réglée.
create table if not exists public.unpaid_teacher_sessions (
  id         text primary key,
  teacher_id text not null references public.teachers (id) on delete cascade,
  session_id text not null default '',
  student_id text not null default '',
  amount     numeric not null default 0,
  date       text not null default '',
  paid       boolean not null default false,
  -- LE RÈGLEMENT QUI L'A SOLDÉE. Annuler ce règlement rend la part à nouveau
  -- due : sans ce lien, une annulation ne saurait pas quoi rouvrir.
  payment_id text references public.teacher_payments (id) on delete set null,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- --- Contenus ------------------------------------------------------------------
-- Écran : Matières (cours déposés). Actions : créer, modifier, supprimer, image.
create table if not exists public.subjects (
  id          text primary key,
  title       text not null default '',
  description text not null default '',
  image       text,
  session_id  text not null default '',
  date        text not null default '',
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- Écran : Annonces. Actions : publier, cibler des groupes, inclure les parents.
create table if not exists public.announcements (
  id               text primary key,
  title            text not null default '',
  description      text not null default '',
  audience         text not null default 'all' check (audience in ('students','teachers','parents','all')),
  end_date         text not null default '',
  date             text not null default '',
  target_group_ids jsonb,
  include_parents  boolean,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- --- Finances --------------------------------------------------------------------
-- Écran : Dépenses. Actions : créer une catégorie, enregistrer une dépense.
create table if not exists public.expense_categories (
  id   text primary key,
  name text not null default '',
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

create table if not exists public.expenses (
  id          text primary key,
  name        text not null default '',
  category_id text references public.expense_categories (id) on delete set null,
  amount      numeric not null default 0,
  date        text not null default '',
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- Écran : Caisse. Actions : entrée, sortie ; alimentée automatiquement par les
-- paiements élèves, les règlements enseignants et les acomptes.
create table if not exists public.cash_transactions (
  id          text primary key,
  type        text not null check (type in ('deposit','withdraw','expense','student_payment','teacher_payment','acompte','student_debt')),
  amount      numeric not null default 0,       -- signé
  date        text not null default '',
  description text not null default '',
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- --- Parents ---------------------------------------------------------------------
-- Écran : Parents. Actions : créer (avec compte), rattacher des enfants,
-- modifier, supprimer, notifier.
create table if not exists public.parents (
  id         text primary key,
  first_name text not null default '',
  last_name  text not null default '',
  phone      text not null default '',
  email      text not null default '',
  child_ids  jsonb not null default '[]'::jsonb,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

alter table public.students
  drop constraint if exists students_parent_id_fkey;
alter table public.students
  add constraint students_parent_id_fkey
  foreign key (parent_id) references public.parents (id) on delete set null;

create table if not exists public.notifications (
  id          text primary key,
  parent_id   text not null references public.parents (id) on delete cascade,
  title       text not null default '',
  description text not null default '',
  date        text not null default '',
  read        boolean not null default false,
  auto        boolean not null default false,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- --- Travaux et séances libres -----------------------------------------------------
-- Écran : Indépendant. Actions : créer un stage, enregistrer un passager.
create table if not exists public.coursework (
  id                text primary key,
  name              text not null default '',
  type              text not null default 'single' check (type in ('single','period')),
  dates             jsonb not null default '[]'::jsonb,
  price_per_session numeric not null default 0,
  total             numeric not null default 0,
  teacher_id        text references public.teachers (id) on delete set null,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- Une séance libre se vend comme un mois : `price` est ce que la personne verse,
-- `school_share` ce que l'école garde dessus, et la différence est la part de
-- l'enseignant — celle que la paie du mois où la séance tombe lui règle.
-- `school_share` NULL = séance d'avant ce découpage : l'école gardait tout.
create table if not exists public.independent_sessions (
  id            text primary key,
  student_id    text references public.students (id) on delete set null,
  passager_name text,
  item_label    text not null default '',
  price         numeric not null default 0,
  school_share  numeric,
  teacher_id    text references public.teachers (id) on delete set null,
  date          text not null default '',
  session_id    text,
  start_time    text,
  end_time      text,
  created_at    text,
  teacher_paid  boolean not null default false,
  -- La direction a-t-elle vu passer cette séance ? Une séance libre vendue
  -- depuis la feuille de présence d'un groupe fait entrer de l'argent sans
  -- qu'aucun reçu ne parte : elle remonte donc dans la cloche du tableau de
  -- bord, comme un versement, jusqu'à ce qu'elle y soit imprimée ou classée.
  alert_read    boolean not null default false,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);

-- Séance libre vendue à un GROUPE d'élèves : personne n'est nommé, on saisit
-- le nombre d'élèves, le prix par élève et la part de l'école ; la part de
-- l'enseignant et les totaux s'en déduisent. Les deux mouvements de caisse
-- (recette et paie de l'enseignant) sont référencés ici, pour que modifier ou
-- supprimer la séance les emporte avec elle.
create table if not exists public.group_seances (
  id                 text primary key,
  teacher_id         text not null references public.teachers (id) on delete cascade,
  title              text not null default '',
  description        text,
  date               text not null default '',
  start_time         text not null default '',
  end_time           text not null default '',
  students_count     integer not null default 0,
  price_per_student  numeric not null default 0,
  school_per_student numeric not null default 0,
  cash_in_id         text,
  cash_out_id        text,
  created_at         text,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);


-- =============================================================================
--  LES SÉANCES LIBRES **SOLO** — des élèves NOMMÉS, hors de tout groupe.
--
--  Troisième forme de séance ponctuelle, et la seule qui ne dépende d'aucun
--  emploi du temps : la réception choisit l'enseignant, la salle et les
--  horaires, désigne les élèves un par un (fiche de l'école ou simple nom), et
--  fixe le prix d'un élève ainsi que la part que l'école garde dessus.
--
--  `teacher_paid` porte tout le sel de la table : tant qu'il est faux, la part
--  de l'enseignant est DUE et se signale en alerte sur le tableau de bord, sur
--  sa carte et sur sa fiche. Elle ne passe JAMAIS par son écran de paie
--  mensuelle — cette séance-là n'appartient à aucun mois.
-- =============================================================================
create table if not exists public.solo_seances (
  id                 text primary key,
  teacher_id         text not null references public.teachers (id) on delete cascade,
  salle_id           text references public.salles (id) on delete set null,
  title              text not null default '',
  description        text,
  date               text not null default '',
  start_time         text not null default '',
  end_time           text not null default '',
  attendees          jsonb not null default '[]'::jsonb,   -- [{studentId?, name}]
  price_per_student  numeric not null default 0,
  school_per_student numeric not null default 0,
  teacher_paid       boolean not null default false,       -- sa part est-elle versée ?
  teacher_paid_at    text,
  cash_in_id         text,
  cash_out_id        text,
  created_at         text,
  created_by         text,                       -- qui a écrit la ligne
  created_by_name    text,                       -- son nom, recopié à l'écriture
  created_by_role    text
);


-- =============================================================================
--  QUI A FAIT L'OPÉRATION
--
--  Chaque table ci-dessous se termine par les trois mêmes colonnes :
--
--      created_by         l'identifiant de la FICHE qui a écrit la ligne
--      created_by_name    son nom, RECOPIÉ au moment de l'écriture
--      created_by_role    son rôle au moment de l'écriture
--
--  Le nom est recopié plutôt que relu plus tard : un travailleur qui quitte
--  l'école, et dont la fiche disparaît, laisse quand même un historique
--  lisible. C'est ce qui permet à la direction de voir, sur son tableau de
--  bord, les encaissements saisis par les travailleurs, et de lire l'historique
--  de travail de chacun.
-- =============================================================================

-- =============================================================================
--  4. INDEX
-- =============================================================================

create index if not exists idx_classes_category         on public.classes (category_id);
create index if not exists idx_sessions_class           on public.schedule_sessions (class_id);
create index if not exists idx_sessions_teacher         on public.schedule_sessions (teacher_id);
create index if not exists idx_sessions_module          on public.schedule_sessions (module_id);
create index if not exists idx_subscriptions_session    on public.subscriptions (session_id);
create index if not exists idx_students_parent          on public.students (parent_id);
create index if not exists idx_students_teacher_father  on public.students (teacher_father_id);
create index if not exists idx_enrollments_student      on public.enrollments (student_id);
create index if not exists idx_enrollments_subscription on public.enrollments (subscription_id);
create index if not exists idx_payments_student         on public.payments (student_id);
create index if not exists idx_payments_subscription    on public.payments (subscription_id);
create index if not exists idx_attendance_student       on public.attendance_records (student_id);
create index if not exists idx_attendance_session       on public.attendance_records (session_id);
create index if not exists idx_penalties_student        on public.absence_penalties (student_id);
create index if not exists idx_unpaid_teacher           on public.unpaid_teacher_sessions (teacher_id, paid);
create index if not exists idx_acomptes_teacher         on public.teacher_acomptes (teacher_id, paid);
create index if not exists idx_student_charges_student   on public.student_charges (student_id, paid);
create index if not exists idx_student_charges_origin    on public.student_charges (origin, paid);
create index if not exists idx_payments_charge           on public.payments (charge_id);
create index if not exists idx_texpenses_teacher        on public.teacher_expenses (teacher_id, paid);
create index if not exists idx_tpayments_teacher        on public.teacher_payments (teacher_id);
create index if not exists idx_shifts_worker            on public.worker_shifts (worker_id, paid);
create index if not exists idx_worker_payments_worker   on public.worker_payments (worker_id, date desc);
create index if not exists idx_worker_acomptes_open     on public.worker_acomptes (worker_id, paid);
create index if not exists idx_worker_absences_open     on public.worker_absences (worker_id, paid);
create index if not exists idx_payments_alert           on public.payments (alert_read, date desc);
create index if not exists idx_payments_author          on public.payments (created_by);
create index if not exists idx_attendance_author        on public.attendance_records (created_by);
create index if not exists idx_cash_author              on public.cash_transactions (created_by);
create index if not exists idx_charges_author           on public.student_charges (created_by);
create index if not exists idx_notifications_parent     on public.notifications (parent_id, read);
create index if not exists idx_independent_session      on public.independent_sessions (session_id);
create index if not exists idx_group_seances_teacher     on public.group_seances (teacher_id);
create index if not exists idx_group_seances_date        on public.group_seances (date);
create index if not exists idx_solo_seances_teacher      on public.solo_seances (teacher_id);
create index if not exists idx_solo_seances_date         on public.solo_seances (date);
create index if not exists idx_solo_seances_unpaid       on public.solo_seances (teacher_paid);
create index if not exists idx_profiles_entity          on public.profiles (entity_id);


-- =============================================================================
--  5. RLS
--     Lecture : tout compte connecté (les portails élève / parent / enseignant
--               recalculent leurs vues à partir de la base complète).
--     Écriture : administration + réception ; enseignants sur la présence, les
--               matières et les séances libres.
--     Exceptions : `schools` est lisible sans compte (la page de connexion
--               affiche le nom et le logo), `student_credentials` est réservée
--               au personnel, et chacun peut corriger SA propre fiche depuis
--               son espace (nom, prénom, téléphone) — jamais celle d'un autre.
-- =============================================================================

do $$
declare
  t text;
  staff_write text[] := array[
    'schools','class_categories','modules','class_groups','salles','classes',
    'teachers','teacher_payments','teacher_acomptes','teacher_expenses','teacher_absences',
    'teacher_child_debts',
    'worker_roles','reception_staff','worker_shifts',
    'worker_acomptes','worker_absences','worker_payments',
    'schedule_sessions','subscriptions','free_periods',
    'module_absence_rules','students','payments','student_charges','absence_penalties',
    'announcements','expense_categories','expenses',
    'cash_transactions','parents','notifications','coursework','group_seances',
    'solo_seances'
  ];
  -- L'enseignant remplit la feuille de présence : cela écrit la présence, mais
  -- aussi le solde de l'inscription et sa propre part à payer.
  teacher_write text[] := array[
    'attendance_records','enrollments','unpaid_teacher_sessions',
    'subjects','independent_sessions'
  ];
begin
  -- Toutes les tables : RLS active + lecture pour les comptes connectés.
  foreach t in array staff_write || teacher_write || array['profiles','student_credentials']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('drop policy if exists %I on public.%I', t || '_write', t);
  end loop;

  foreach t in array staff_write
  loop
    execute format(
      'create policy %I on public.%I for select to authenticated using (true)',
      t || '_read', t);
    execute format(
      'create policy %I on public.%I for all to authenticated using (public.is_staff()) with check (public.is_staff())',
      t || '_write', t);
  end loop;

  foreach t in array teacher_write
  loop
    execute format(
      'create policy %I on public.%I for select to authenticated using (true)',
      t || '_read', t);
    execute format(
      'create policy %I on public.%I for all to authenticated using (public.is_staff_or_teacher()) with check (public.is_staff_or_teacher())',
      t || '_write', t);
  end loop;
end;
$$;

-- Mots de passe du portail : personnel uniquement, en lecture comme en écriture.
drop policy if exists student_credentials_staff on public.student_credentials;
create policy student_credentials_staff on public.student_credentials
  for all to authenticated using (public.is_staff()) with check (public.is_staff());

-- Profils : lisibles par tout compte connecté. Cette policy ne DOIT PAS
-- appeler is_staff(), qui lit lui-même profiles : la policy se rappellerait
-- elle-même. Les écrans du personnel listent de toute façon déjà les fiches
-- correspondantes, profiles n'expose rien de plus.
create policy profiles_read on public.profiles
  for select to authenticated
  using (true);

create policy profiles_write on public.profiles
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- Chacun peut corriger son propre nom depuis son espace. Le déclencheur
-- ci-dessous empêche d'en profiter pour se changer de rôle.
drop policy if exists profiles_self_update on public.profiles;
create policy profiles_self_update on public.profiles
  for update to authenticated
  using (id = auth.uid()::text) with check (id = auth.uid()::text);

create or replace function public.profiles_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if not public.is_admin() then
    new.role      := old.role;
    new.entity_id := old.entity_id;
  end if;
  return new;
end;
$fn$;

drop trigger if exists profiles_guard_trg on public.profiles;
create trigger profiles_guard_trg
  before update on public.profiles
  for each row execute function public.profiles_guard();

-- Espaces enseignant / élève / parent : chacun corrige son nom et son
-- téléphone sur SA fiche. L'identifiant de la fiche est celui du compte, donc
-- la comparaison suffit à interdire de toucher celle d'un autre.
do $$
declare
  t text;
begin
  foreach t in array array['teachers','students','parents']
  loop
    execute format('drop policy if exists %I on public.%I', t || '_self_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_self_insert', t);
    execute format(
      'create policy %I on public.%I for update to authenticated using (id = auth.uid()::text) with check (id = auth.uid()::text)',
      t || '_self_update', t);
    -- L'application enregistre une ligne modifiée par UPSERT ; PostgreSQL
    -- vérifie alors AUSSI la policy d'insertion, même quand c'est la branche
    -- "mise à jour" qui s'exécute. La ligne existant déjà, cette policy
    -- n'ouvre rien de plus que la précédente.
    execute format(
      'create policy %I on public.%I for insert to authenticated with check (id = auth.uid()::text)',
      t || '_self_insert', t);
  end loop;
end;
$$;

-- …mais rien d'autre : sans ce garde-fou, la policy ci-dessus laisserait un
-- élève réécrire ses propres frais dus ou un enseignant son pourcentage, car
-- l'application enregistre la ligne entière. Hors personnel, seuls le prénom,
-- le nom et le téléphone bougent ; tout le reste est remis à sa valeur d'avant.
create or replace function public.self_fiche_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_first text := new.first_name;
  v_last  text := new.last_name;
  v_phone text := new.phone;
begin
  if public.is_staff() then
    return new;
  end if;
  new := old;
  new.first_name := v_first;
  new.last_name  := v_last;
  new.phone      := v_phone;
  return new;
end;
$fn$;

do $$
declare
  t text;
begin
  foreach t in array array['teachers','students','parents']
  loop
    execute format('drop trigger if exists %I on public.%I', t || '_self_guard', t);
    execute format(
      'create trigger %I before update on public.%I for each row execute function public.self_fiche_guard()',
      t || '_self_guard', t);
  end loop;
end;
$$;

-- La page de connexion lit le nom et le logo de l'école avant toute connexion.
drop policy if exists schools_public_read on public.schools;
create policy schools_public_read on public.schools
  for select to anon using (true);


-- =============================================================================
--  6. STORAGE — logo de l'école et images des matières
-- =============================================================================

-- Selon le projet, storage.objects appartient à supabase_storage_admin et
-- refuse un CREATE POLICY lancé depuis l'éditeur SQL. Le bloc est donc protégé :
-- si les droits manquent, le script continue et il suffit de créer les deux
-- buckets publics "logos" et "subjects" depuis Dashboard > Storage.
do $$
begin
  insert into storage.buckets (id, name, public)
  values ('logos', 'logos', true), ('subjects', 'subjects', true)
  on conflict (id) do update set public = true;

  execute 'drop policy if exists "school assets public read"  on storage.objects';
  execute 'drop policy if exists "school assets staff write"  on storage.objects';
  execute 'drop policy if exists "school assets staff update" on storage.objects';
  execute 'drop policy if exists "school assets staff delete" on storage.objects';

  execute $p$create policy "school assets public read" on storage.objects
    for select to anon, authenticated
    using (bucket_id in ('logos', 'subjects'))$p$;

  execute $p$create policy "school assets staff write" on storage.objects
    for insert to authenticated
    with check (bucket_id in ('logos', 'subjects') and public.is_staff_or_teacher())$p$;

  execute $p$create policy "school assets staff update" on storage.objects
    for update to authenticated
    using (bucket_id in ('logos', 'subjects') and public.is_staff_or_teacher())$p$;

  execute $p$create policy "school assets staff delete" on storage.objects
    for delete to authenticated
    using (bucket_id in ('logos', 'subjects') and public.is_staff_or_teacher())$p$;
exception
  when others then
    raise notice 'Storage ignoré (%). Créez les buckets publics "logos" et "subjects" depuis Dashboard > Storage.', sqlerrm;
end;
$$;


-- =============================================================================
--  7. LA LIGNE DE CONFIGURATION DE L'ÉCOLE
--     Seule ligne créée par ce script : l'application a besoin d'un
--     établissement à afficher. Tout se remplit ensuite depuis Paramètres.
--     AUCUNE donnée de démonstration n'est insérée.
-- =============================================================================

insert into public.schools (id, name, description, phone, email, address, absence_week_start_day)
values ('school', 'École', '', '', '', '', 0)
on conflict (id) do nothing;


-- =============================================================================
--  8. DROITS
--     Les policies RLS ci-dessus restent le vrai filtre : ces GRANT ne font
--     qu'ouvrir les tables aux deux rôles PostgREST.
-- =============================================================================

grant usage on schema public to anon, authenticated;
grant all on all tables in schema public to authenticated;
grant all on all sequences in schema public to authenticated;
grant select on public.schools to anon;


-- >>>>>>>>>>>>>>>>>>>> update-2026-08-19-emploi-horaires-par-jour.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — Horaires jour par jour + création sans champs obligatoires
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter TEL QUEL dans le SQL Editor de Supabase, UNE SEULE FOIS, APRÈS
--  `update-2026-08-19-teacher-per-group.sql`. Le script est idempotent.
--
--  Ce qu'il change
--  ---------------
--   1. `schedule_sessions.day_times` : les horaires JOUR PAR JOUR d'un emploi
--      du temps. Un emploi peut tourner Samedi 08:00–10:00 et Mardi
--      14:00–16:00 : chaque jour porte son créneau.
--
--        {"saturday": {"startTime": "08:00", "endTime": "10:00"},
--         "tuesday":  {"startTime": "14:00", "endTime": "16:00"}}
--
--      `start_time` / `end_time` restent l'horaire PAR DÉFAUT : un jour absent
--      de `day_times` tourne dessus. Les emplois existants ne changent donc
--      pas de comportement — ils gardent simplement le même horaire partout.
--
--   2. Un emploi du temps se crée avec les seuls JOURS : classe, module,
--      groupe, salle et enseignant peuvent être complétés plus tard. Les
--      colonnes concernées sont donc vérifiées comme acceptant la chaîne vide.
--
--  Aucune donnée existante n'est modifiée.
-- =============================================================================


-- -----------------------------------------------------------------------------
--  1. Les horaires jour par jour
-- -----------------------------------------------------------------------------
alter table public.schedule_sessions
  add column if not exists day_times jsonb;

comment on column public.schedule_sessions.day_times is
  'Horaires jour par jour : {"saturday":{"startTime":"08:00","endTime":"10:00"}}. '
  'Un jour absent tourne sur start_time / end_time (l''horaire par défaut).';

--  Garde-fou : soit NULL, soit un objet JSON (jamais un tableau ni un scalaire).
alter table public.schedule_sessions
  drop constraint if exists schedule_sessions_day_times_check;

alter table public.schedule_sessions
  add constraint schedule_sessions_day_times_check
  check (day_times is null or jsonb_typeof(day_times) = 'object');


-- -----------------------------------------------------------------------------
--  2. Un emploi du temps se crée avec les seuls jours
--
--  L'application envoie une chaîne vide pour ce qui n'est pas encore choisi ;
--  ces colonnes doivent donc avoir une valeur par défaut vide et ne jamais
--  refuser une fiche incomplète.
-- -----------------------------------------------------------------------------
do $$
declare
  c text;
begin
  foreach c in array array['class_id', 'module_id', 'group_id', 'salle_id', 'teacher_id'] loop
    execute format(
      'update public.schedule_sessions set %I = %L where %I is null', c, '', c);
    execute format(
      'alter table public.schedule_sessions alter column %I set default %L', c, '');
    execute format(
      'alter table public.schedule_sessions alter column %I set not null', c);
  end loop;
end $$;

--  Le titre, la période et le prix d'une séance libre restent facultatifs.
alter table public.schedule_sessions alter column title        drop not null;
alter table public.schedule_sessions alter column period_start drop not null;
alter table public.schedule_sessions alter column period_end   drop not null;
alter table public.schedule_sessions alter column open_price   drop not null;


-- -----------------------------------------------------------------------------
--  3. Vérification — la colonne et sa contrainte sont bien en place
-- -----------------------------------------------------------------------------
select
  column_name    as "colonne",
  data_type      as "type",
  is_nullable    as "nullable",
  column_default as "défaut"
from information_schema.columns
where table_schema = 'public'
  and table_name   = 'schedule_sessions'
order by ordinal_position;


-- >>>>>>>>>>>>>>>>>>>> update-2026-08-19-teacher-per-group.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — Rémunération « par groupe » + fiches sans champs obligatoires
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter TEL QUEL dans le SQL Editor de Supabase, UNE SEULE FOIS.
--  Le script est idempotent : le relancer ne casse rien.
--
--  Ce qu'il change
--  ---------------
--   1. `teachers.payment_type` accepte une 3e formule : 'per_group'.
--      L'enseignant n'a alors AUCUN taux sur sa fiche — chaque emploi du temps
--      le rémunère au tarif défini dans son abonnement (prix du mois → part de
--      l'école → le reste pour l'enseignant, divisé par le nombre de séances).
--
--   2. `teacher_payments.method` accepte 'group' : un règlement qui a
--      simplement additionné les tarifs des emplois du temps réglés.
--
--   3. Les fiches (enseignants, élèves, travailleurs) se créent désormais avec
--      le seul nom. Le script vérifie donc que les colonnes facultatives
--      acceptent bien NULL, et que les colonnes obligatoires ont une valeur par
--      défaut ('') — une fiche incomplète s'enregistre sans erreur.
--
--  Aucune donnée existante n'est modifiée : les enseignants déjà créés gardent
--  leur formule ('monthly' ou 'percentage').
-- =============================================================================


-- -----------------------------------------------------------------------------
--  1. Enseignants — la formule « par groupe »
-- -----------------------------------------------------------------------------
alter table public.teachers
  drop constraint if exists teachers_payment_type_check;

alter table public.teachers
  add constraint teachers_payment_type_check
  check (payment_type in ('monthly', 'percentage', 'per_group'));

comment on column public.teachers.payment_type is
  'monthly = salaire fixe · percentage = % par élève présent · '
  'per_group = tarif porté par chaque emploi du temps (subscriptions.teacher_per_seance)';


-- -----------------------------------------------------------------------------
--  2. Règlements — le mode de calcul « par groupe »
-- -----------------------------------------------------------------------------
alter table public.teacher_payments
  drop constraint if exists teacher_payments_method_check;

alter table public.teacher_payments
  add constraint teacher_payments_method_check
  check (method in ('fixed', 'percent', 'group'));

comment on column public.teacher_payments.method is
  'fixed = montant saisi · percent = % du montant généré · '
  'group = somme des tarifs enseignant des emplois du temps réglés';


-- -----------------------------------------------------------------------------
--  3. Fiches incomplètes
--
--  Un enseignant « par groupe » n'a ni pourcentage ni salaire ni date de début,
--  et un enseignant créé sans compte n'a pas d'email : ces colonnes DOIVENT
--  rester facultatives. L'application y écrit NULL quand la formule ne les
--  utilise pas — un `not null` posé ici casserait toute création.
-- -----------------------------------------------------------------------------
alter table public.teachers        alter column monthly_amount drop not null;
alter table public.teachers        alter column start_date     drop not null;
alter table public.teachers        alter column percentage     drop not null;
alter table public.teachers        alter column is_passager    drop not null;
alter table public.reception_staff alter column role           drop not null;
alter table public.reception_staff alter column rfid           drop not null;
alter table public.reception_staff alter column hourly_rate    drop not null;

--  Les colonnes d'identité restent obligatoires côté base, mais avec une valeur
--  par défaut vide : une fiche sans téléphone ni email passe sans erreur.
do $$
declare
  t text;
  c text;
begin
  foreach t in array array['teachers', 'students', 'reception_staff', 'parents'] loop
    foreach c in array array['first_name', 'last_name', 'phone', 'email', 'birth_date'] loop
      -- toutes ces colonnes n'existent pas sur toutes ces tables
      if exists (
        select 1 from information_schema.columns
        where table_schema = 'public'
          and table_name   = t
          and column_name  = c
          and data_type    = 'text'
      ) then
        execute format('update public.%I set %I = %L where %I is null', t, c, '', c);
        execute format('alter table public.%I alter column %I set default %L', t, c, '');
        execute format('alter table public.%I alter column %I set not null', t, c);
      end if;
    end loop;
  end loop;
end $$;


-- -----------------------------------------------------------------------------
--  4. Vérification — ce que le script a posé
-- -----------------------------------------------------------------------------
select
  conrelid::regclass        as "table",
  conname                   as "contrainte",
  pg_get_constraintdef(oid) as "définition"
from pg_constraint
where conname in ('teachers_payment_type_check', 'teacher_payments_method_check')
order by 1;


-- >>>>>>>>>>>>>>>>>>>> update-2026-08-20-entree-eleve-mois-seance.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — L'élève entre LÀ OÙ EN EST LE GROUPE (mois + séance)
--                + désinscription d'un groupe depuis la feuille de présence
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter TEL QUEL dans le SQL Editor de Supabase, UNE SEULE FOIS.
--  Le script est idempotent : le relancer ne casse rien, et AUCUNE donnée
--  existante n'est modifiée ou supprimée.
--
--  Ce qu'il change
--  ---------------
--   1. Le bloc `students.subscription_dates` (jsonb, déjà présent) porte
--      désormais DEUX clés de plus par abonnement :
--
--        "sub-1": { "subscribedAt": "2026-08-20",
--                   "startDate":    "2026-08-20",
--                   "joinMonthCode": "M2",     <-- le mois de l'emploi
--                   "joinSlotIndex": 2 }       <-- la séance, 0-based (= la 3e)
--
--      C'est le POINT D'ENTRÉE de l'élève sur cet emploi du temps. Inscrit
--      pendant le 2e mois du groupe, sur sa 3e séance, il est écrit sur
--      M2 · séance 3 : sa première présence y tombe, son solde d'inscription y
--      est versé, les deux séances tenues avant lui restent vides sur sa ligne,
--      et M1 ne le liste pas du tout.
--
--      Aucune colonne à créer : le jsonb accueille les clés telles quelles, et
--      une inscription qui ne les porte pas se lit comme avant — M1 · séance 1.
--
--   2. Rien d'autre. Le mois de chaque élève se recalcule à partir de son point
--      d'entrée et de ses présences — l'index `attendance_day_key`
--      (student_id, session_id, occurred_at) du schéma les sert déjà.
--
--      Et rien à faire non plus pour la désinscription : retirer un élève d'un
--      groupe réécrit simplement `students.subscription_ids` (son inscription,
--      ses présences, ses paiements et son solde sont conservés).
-- =============================================================================


-- -----------------------------------------------------------------------------
--  1. Ce que porte le bloc des dates d'abonnement
-- -----------------------------------------------------------------------------
comment on column public.students.subscription_dates is
  'Par abonnement : {subscribedAt,startDate,expiryDate,plan,joinMonthCode,joinSlotIndex} — joinMonthCode/joinSlotIndex = le mois et la séance où l''élève entre dans le groupe';


-- -----------------------------------------------------------------------------
--  Vérification — à lire dans la sortie du SQL Editor
-- -----------------------------------------------------------------------------
select
  (select count(*) from information_schema.columns
     where table_schema = 'public'
       and table_name = 'students'
       and column_name = 'subscription_dates')              as colonne_dates_ok,
  (select count(*) from pg_indexes
     where schemaname = 'public'
       and indexname = 'attendance_day_key')                as index_presences_ok,
  (select count(*) from public.students
     where subscription_dates::text like '%joinMonthCode%') as eleves_avec_point_entree;


-- >>>>>>>>>>>>>>>>>>>> update-2026-08-20-paie-enseignant-par-mois.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — Paie de l'enseignant MOIS PAR MOIS + tableau de bord navigable
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter TEL QUEL dans le SQL Editor de Supabase, UNE SEULE FOIS.
--  Le script est idempotent : le relancer ne casse rien, et AUCUNE donnée
--  existante n'est modifiée ou supprimée.
--
--  Ce qu'il change
--  ---------------
--   1. `teacher_payments.months` (jsonb) : un règlement d'enseignant note
--      désormais LES MOIS qu'il solde, emploi du temps par emploi du temps
--      (« M2 » = le 2e mois DE CET emploi, ouvert par la première présence et
--      fermé par la séance qui complète le pack — jamais un mois du calendrier).
--      La fiche de paie et le tableau des mois relisent ce bloc figé.
--
--   2. Deux index sur `unpaid_teacher_sessions` : l'écran de paie lit désormais
--      les parts dues présence par présence pour les regrouper par mois, et le
--      règlement ne solde plus « tout le créneau » mais exactement les lignes
--      cochées (deux élèves d'une même séance peuvent être sur deux mois
--      différents).
--
--   3. Un index sur `attendance_records (session_id, occurred_at)` : le mois de
--      chaque présence est recalculé emploi par emploi, et le tableau de bord
--      lit maintenant n'importe quelle journée (hier, demain, une date choisie).
--
--  Rien d'autre n'est requis : le reste de la mise à jour est côté application.
-- =============================================================================


-- -----------------------------------------------------------------------------
--  1. Les mois soldés par un règlement d'enseignant
-- -----------------------------------------------------------------------------
alter table public.teacher_payments
  add column if not exists months jsonb;

comment on column public.teacher_payments.months is
  'Mois d''emploi du temps soldés par ce règlement : [{sessionId,title,groupName,monthCode,seances,presents,students,gross}]';


-- -----------------------------------------------------------------------------
--  2. Les parts dues à l'enseignant, lues par mois et soldées ligne par ligne
-- -----------------------------------------------------------------------------
create index if not exists unpaid_teacher_open
  on public.unpaid_teacher_sessions (teacher_id, paid);

create index if not exists unpaid_teacher_session_day
  on public.unpaid_teacher_sessions (session_id, student_id, date);


-- -----------------------------------------------------------------------------
--  3. Les présences d'un emploi du temps, jour par jour
-- -----------------------------------------------------------------------------
create index if not exists attendance_session_day
  on public.attendance_records (session_id, occurred_at);


-- -----------------------------------------------------------------------------
--  Vérification — à lire dans la sortie du SQL Editor
-- -----------------------------------------------------------------------------
select
  (select count(*) from information_schema.columns
     where table_schema = 'public'
       and table_name = 'teacher_payments'
       and column_name = 'months')                       as colonne_months_ok,
  (select count(*) from pg_indexes
     where schemaname = 'public'
       and indexname in ('unpaid_teacher_open',
                         'unpaid_teacher_session_day',
                         'attendance_session_day'))      as index_crees;


-- >>>>>>>>>>>>>>>>>>>> update-2026-08-20-seances-groupe-et-fiche-eleve.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — Séances libres de GROUPE, désinscription datée,
--                tarif « école seule » et correction des encaissements
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter TEL QUEL dans le SQL Editor de Supabase, UNE SEULE FOIS.
--  Le script est idempotent : le relancer ne casse rien, et AUCUNE donnée
--  existante n'est modifiée ou supprimée.
--
--  Ce qu'il change
--  ---------------
--   1. NOUVELLE TABLE `public.group_seances` — la séance libre vendue à un
--      GROUPE entier, sans nommer un seul élève. La réception saisit trois
--      nombres et tout le reste se déduit :
--
--        part enseignant / élève = prix élève − part école
--        total encaissé          = élèves × prix élève
--        total école             = élèves × part école
--        total enseignant        = élèves × part enseignant
--
--      Les deux mouvements de caisse (la recette qui entre, la paie de
--      l'enseignant qui sort) sont référencés par `cash_in_id` / `cash_out_id`,
--      donc modifier ou supprimer la séance les emporte avec elle — la caisse,
--      la fiche de l'enseignant et les rapports ne peuvent pas diverger.
--
--   2. `students.subscription_dates` (jsonb, déjà présent) accueille UNE clé de
--      plus par abonnement :
--
--        "sub-1": { "subscribedAt": "2026-05-14",
--                   "startDate":    "2026-05-14",
--                   "joinMonthCode": "M2",
--                   "joinSlotIndex": 2,
--                   "unsubscribedAt": "2026-08-20" }   <-- le jour de la sortie
--
--      Désinscrire un élève d'un groupe ne retire plus que son abonnement de
--      `subscription_ids` : le bloc de dates est CONSERVÉ et daté, donc ses
--      présences, ses paiements et son solde restent lisibles sur sa fiche.
--      Le réinscrire réécrit son point d'entrée et efface cette date.
--      AUCUNE colonne à créer : le jsonb accueille la clé telle quelle, et une
--      inscription qui ne la porte pas se lit comme avant.
--
--   3. Rien d'autre. Le tarif d'un élève « école seule » (part de l'école ÷
--      séances du mois) se calcule à partir de `subscriptions.school_month_share`
--      et `subscriptions.monthly_seances`, déjà en place ; corriger ou supprimer
--      un encaissement réécrit `payments`, `enrollments` et `cash_transactions`,
--      toutes trois déjà en place elles aussi.
-- =============================================================================


-- -----------------------------------------------------------------------------
--  1. La séance libre de groupe
-- -----------------------------------------------------------------------------
create table if not exists public.group_seances (
  id                 text primary key,
  teacher_id         text not null references public.teachers (id) on delete cascade,
  title              text not null default '',
  description        text,
  date               text not null default '',
  start_time         text not null default '',
  end_time           text not null default '',
  students_count     integer not null default 0,
  price_per_student  numeric not null default 0,
  school_per_student numeric not null default 0,
  cash_in_id         text,
  cash_out_id        text,
  created_at         text
);

comment on table public.group_seances is
  'Séance libre vendue à un GROUPE d''élèves : on saisit le nombre d''élèves, le prix par élève et la part de l''école ; la part de l''enseignant et les totaux s''en déduisent';
comment on column public.group_seances.cash_in_id is
  'Mouvement de caisse de la recette — réécrit à chaque modification, supprimé avec la séance';
comment on column public.group_seances.cash_out_id is
  'Mouvement de caisse de la paie de l''enseignant — idem';

create index if not exists idx_group_seances_teacher on public.group_seances (teacher_id);
create index if not exists idx_group_seances_date    on public.group_seances (date);


-- -----------------------------------------------------------------------------
--  2. RLS — lecture pour tout compte connecté, écriture pour le personnel,
--     exactement comme les autres tables d'argent.
-- -----------------------------------------------------------------------------
alter table public.group_seances enable row level security;

drop policy if exists group_seances_read  on public.group_seances;
drop policy if exists group_seances_write on public.group_seances;

create policy group_seances_read on public.group_seances
  for select to authenticated using (true);

create policy group_seances_write on public.group_seances
  for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

grant all on public.group_seances to authenticated;


-- -----------------------------------------------------------------------------
--  3. Ce que porte désormais le bloc des dates d'abonnement
-- -----------------------------------------------------------------------------
comment on column public.students.subscription_dates is
  'Par abonnement : {subscribedAt,startDate,expiryDate,plan,joinMonthCode,joinSlotIndex,unsubscribedAt} — joinMonthCode/joinSlotIndex = le mois et la séance où l''élève entre dans le groupe ; unsubscribedAt = le jour où il en est sorti (son historique reste)';


-- -----------------------------------------------------------------------------
--  Vérification — à lire dans la sortie du SQL Editor
-- -----------------------------------------------------------------------------
select
  (select count(*) from information_schema.tables
     where table_schema = 'public'
       and table_name = 'group_seances')                      as table_seances_groupe_ok,
  (select count(*) from information_schema.columns
     where table_schema = 'public'
       and table_name = 'group_seances')                      as colonnes_seances_groupe,   -- 13 attendues
  (select count(*) from pg_policies
     where schemaname = 'public'
       and tablename = 'group_seances')                       as policies_seances_groupe,   -- 2 attendues
  (select count(*) from information_schema.columns
     where table_schema = 'public'
       and table_name = 'students'
       and column_name = 'subscription_dates')                as colonne_dates_ok,
  (select count(*) from public.students
     where subscription_dates::text like '%unsubscribedAt%')  as eleves_desinscrits_dates;


-- >>>>>>>>>>>>>>>>>>>> update-2026-08-22-salle-par-jour-et-paie-par-groupe.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — Salle jour par jour, noms de salles uniques,
--                paie de l'enseignant groupe par groupe
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter TEL QUEL dans le SQL Editor de Supabase, UNE SEULE FOIS.
--  Le script est idempotent : le relancer ne casse rien. La SEULE donnée qu'il
--  puisse modifier est le NOM d'une salle en doublon (voir le point 2), et il
--  affiche alors exactement ce qu'il a renommé.
--
--  Ce qu'il change
--  ---------------
--   1. `schedule_sessions.day_salles` (jsonb) — la salle de CHAQUE jour.
--   2. Une salle par nom : index unique sur `salles`, doublons renommés avant.
--   3. Rien d'autre. La paie « groupe par groupe », les cas d'élèves
--      (fils d'enseignant, réduction, école seule) et la « situation d'un
--      élève » se calculent entièrement à partir de tables déjà en place —
--      `unpaid_teacher_sessions`, `payments`, `enrollments`, `students`,
--      `teacher_payments` (qui porte déjà `months` et `child_charges`).
-- =============================================================================


-- -----------------------------------------------------------------------------
--  1. La salle de chaque jour
--
--  Un emploi du temps qui tourne Samedi 08:00–10:00 en Salle A et Mardi
--  14:00–16:00 en Salle B est UN SEUL emploi du temps, pas deux. `salle_id`
--  reste la salle PAR DÉFAUT — celle du premier jour, que lisent tous les écrans
--  qui n'ont besoin que d'un « où, à peu près » — et `day_salles` porte les
--  exceptions :
--
--      {"saturday": "salle-1", "tuesday": "salle-2"}
--
--  Un emploi qui garde la même salle toute la semaine n'écrit RIEN ici : la
--  colonne reste nulle et se lit comme avant. Les emplois existants ne sont donc
--  pas touchés.
--
--  La disponibilité d'une salle se vérifie désormais jour par jour : une salle
--  prise le samedi reste proposée le mardi.
-- -----------------------------------------------------------------------------
alter table public.schedule_sessions
  add column if not exists day_salles jsonb;

comment on column public.schedule_sessions.day_salles is
  'Salle jour par jour : {"saturday":"salle-1","tuesday":"salle-2"} — un jour absent retombe sur salle_id (la salle du premier jour)';


-- -----------------------------------------------------------------------------
--  2. Deux salles ne peuvent plus porter le même nom
--
--  L'écran Emploi du temps choisit une salle PAR SON NOM et affiche, à côté,
--  si elle est libre ou occupée. Deux « Salle 3 » y afficheraient deux lignes
--  identiques dont une seule est libre : le choix devient indécidable.
--
--  Les doublons éventuellement déjà en base sont RENOMMÉS (jamais supprimés,
--  jamais fusionnés) : la plus ancienne garde son nom, les suivantes reçoivent
--  « (2) », « (3) »… Aucun emploi du temps ne perd sa salle, seul le libellé
--  change, et la requête de vérification en fin de script les liste.
-- -----------------------------------------------------------------------------
do $$
declare
  dup   record;
  tries integer;
  cand  text;
begin
  -- Chaque doublon, la plus ancienne mise à part, reçoit le premier suffixe
  -- « (n) » encore libre : renommer « Salle 3 » en « Salle 3 (2) » alors qu'une
  -- « Salle 3 (2) » existe déjà ne ferait que déplacer le conflit.
  for dup in
    select id, name
      from (
        select id,
               name,
               row_number() over (partition by lower(btrim(name)) order by id) as rank
          from public.salles
      ) r
     where r.rank > 1
     order by id
  loop
    tries := 2;
    loop
      cand := dup.name || ' (' || tries || ')';
      exit when not exists (
        select 1 from public.salles
         where lower(btrim(name)) = lower(btrim(cand))
      );
      tries := tries + 1;
    end loop;
    update public.salles set name = cand where id = dup.id;
    raise notice 'Salle renommée : % -> %', dup.name, cand;
  end loop;
end $$;

create unique index if not exists idx_salles_name_unique
  on public.salles (lower(btrim(name)));

comment on index public.idx_salles_name_unique is
  'Une salle par nom (casse et espaces de bord ignorés) : l''écran Emploi du temps choisit une salle par son nom';


-- -----------------------------------------------------------------------------
--  3. Ce que la paie de l'enseignant lit déjà — aucune colonne à créer
--
--  Le nouvel écran de règlement (un grand tableau PAR GROUPE, une ligne par
--  élève, ses séances S1…Sn, ce qu'il a versé, ses arriérés et la part qui
--  revient à l'enseignant) ne fait que RELIRE ce qui est déjà écrit :
--
--   * `unpaid_teacher_sessions` — une ligne par présence, avec la part qu'elle
--     rapporte. Une part reste « retenue » tant que l'élève doit de l'argent,
--     et redevient payable dès qu'il s'acquitte : c'est ainsi qu'une part de M2
--     réapparaît au règlement du M3, ce que la colonne « arriérés débloqués »
--     affiche maintenant en clair.
--   * `payments` + `enrollments` — ce que chaque élève a versé, mois par mois,
--     et le solde qui lui reste sur l'emploi du temps.
--   * `teacher_expenses` / `teacher_acomptes` — les retenues, tabulées et
--     totalisées sur l'écran comme sur la fiche de paie.
--   * `teacher_payments.months` / `.child_charges` — le figé du règlement.
--
--  Les CAS D'ÉLÈVES se lisent tous sur `students`, déjà en place :
--   * `student_case = 'teacher_child'` + `teacher_father_id` — sa scolarité sort
--     du salaire du père (l'argent ne passe pas par la caisse) ;
--   * `student_case = 'school_only'` + `unpaid_teacher_ids` — l'école encaisse,
--     l'enseignant listé n'est pas payé : cet élève n'apparaît plus du tout sur
--     la paie de cet enseignant-là ;
--   * `student_case = 'reduction'` + `case_reduction` — la remise se partage :
--     l'école en accorde sa moitié sur SA part, l'enseignant la sienne sur LA
--     SIENNE, et l'élève ne paie donc que ce que les deux lui laissent.
--
--     ATTENTION — c'est le seul changement de MONTANT de cette mise à jour :
--     un élève « réduction » était jusqu'ici facturé au prix plein alors que
--     seul l'enseignant supportait la remise. Il paie désormais le prix
--     diminué des deux parts. Les présences DÉJÀ enregistrées gardent le
--     montant qu'elles portaient (`attendance_records.amount_deducted`) : rien
--     n'est refacturé rétroactivement, ni dans un sens ni dans l'autre.
-- -----------------------------------------------------------------------------
comment on column public.students.case_reduction is
  'Cas « réduction » : {type, schoolValue, teacherValue} — l''école retire schoolValue de SA part de la séance, l''enseignant teacherValue de la sienne ; l''élève paie la somme des deux parts restantes';


-- -----------------------------------------------------------------------------
--  Vérification — à lire dans la sortie du SQL Editor
-- -----------------------------------------------------------------------------
select
  (select count(*) from information_schema.columns
     where table_schema = 'public'
       and table_name = 'schedule_sessions'
       and column_name = 'day_salles')                      as colonne_day_salles_ok,     -- 1 attendue
  (select count(*) from public.schedule_sessions
     where day_salles is not null)                          as emplois_multi_salles,
  (select count(*) from pg_indexes
     where schemaname = 'public'
       and indexname = 'idx_salles_name_unique')            as index_salles_unique_ok,    -- 1 attendu
  (select count(*) from public.salles)                      as salles_total,
  (select count(*) from public.students
     where student_case = 'reduction')                      as eleves_a_reduction,
  (select count(*) from public.students
     where student_case = 'school_only')                    as eleves_ecole_seule,
  (select count(*) from public.students
     where student_case = 'teacher_child')                  as enfants_d_enseignants,
  (select count(*) from public.unpaid_teacher_sessions
     where paid = false)                                    as parts_enseignant_ouvertes;

-- Les salles renommées par le point 2, s'il y en a eu :
select id, name
  from public.salles
 where name ~ ' \([0-9]+\)$'
 order by name;


-- >>>>>>>>>>>>>>>>>>>> update-2026-08-23-gratuite-par-emploi-et-dettes-avancees.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — Gratuité emploi par emploi, paiement d'un fils d'enseignant
--                AVANT la paie du père, et dettes d'élèves avancées par l'école
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter TEL QUEL dans le SQL Editor de Supabase, UNE SEULE FOIS.
--  Le script est IDEMPOTENT : le relancer ne casse rien et ne modifie aucune
--  donnée existante. Il n'ajoute que des colonnes facultatives et élargit une
--  contrainte — rien n'est supprimé, rien n'est réécrit.
--
--  Ce qu'il change
--  ---------------
--   1. `students.free_subscription_ids` (jsonb) — un « cas spécial (gratuit) »
--      choisit désormais QUELS emplois du temps lui sont offerts.
--   2. `payments.paid_from` (text) — d'où vient l'argent d'un versement :
--      la famille, le salaire d'un enseignant père, ou la caisse de l'école.
--   3. `cash_transactions.type` accepte `student_debt` — la sortie de caisse
--      qui finance une dette d'élève avancée par l'école.
-- =============================================================================


-- -----------------------------------------------------------------------------
--  1. La gratuité se coche EMPLOI DU TEMPS PAR EMPLOI DU TEMPS
--
--  Un « cas spécial » n'est plus tout-ou-rien. La réception coche l'élève en cas
--  spécial, puis, pour CHAQUE emploi du temps qu'il suit, laisse la case
--  « Offert » cochée (l'élève ne paie rien, et l'enseignant n'est pas payé pour
--  ses séances) ou la décoche (l'emploi redevient payant, exactement comme pour
--  n'importe quel élève : l'école encaisse et l'enseignant touche sa part).
--
--      ["sub-anglais-a", "sub-maths-b"]
--
--  COLONNE NULLE = TOUTE LA SCOLARITÉ EST OFFERTE. C'est ainsi que le cas se
--  lisait avant d'être détaillé : les fiches déjà en base gardent donc très
--  exactement le comportement qu'elles avaient, sans aucune reprise de données.
--  La liste n'est écrite que le jour où la réception rouvre la fiche.
-- -----------------------------------------------------------------------------
alter table public.students
  add column if not exists free_subscription_ids jsonb;

comment on column public.students.free_subscription_ids is
  'Cas spécial : les abonnements OFFERTS, ex. ["sub-1","sub-2"]. NULL = toute la scolarité est offerte (comportement historique). Un emploi absent de la liste est facturé normalement — école ET part enseignant.';


-- -----------------------------------------------------------------------------
--  2. D'OÙ vient l'argent d'un versement
--
--  Trois provenances, et elles ne se lisent pas de la même façon dans la caisse :
--
--   * `cash` (ou NULL, la valeur historique) — la famille a payé au guichet :
--     une entrée dans la caisse, comme toujours.
--
--   * `teacher_salary` — la scolarité d'un « fils d'enseignant » a été retenue
--     sur le salaire de son père : AUCUN mouvement de caisse, l'école est payée
--     en versant simplement moins à l'enseignant.
--
--   * `school_cash` — l'école a AVANCÉ la dette de l'élève sur sa propre caisse,
--     pour ne pas faire attendre l'enseignant. La caisse porte alors DEUX
--     mouvements : le paiement porté au crédit de l'élève (`student_payment`) et
--     la sortie qui l'a financé (`student_debt`, point 3). Les deux s'annulent,
--     si bien que le solde de la caisse ne bouge que du jour où l'enseignant est
--     réglé — et l'historique montre noir sur blanc que l'école a avancé.
--
--  C'est cette colonne qui permet à l'écran de paie de distinguer un mois qu'un
--  fils d'enseignant a réglé LUI-MÊME, avant la paie de son père, d'un mois
--  retenu sur le salaire. Un mois déjà payé par la famille reste affiché, avec
--  son propre statut, mais n'est plus retenu : le retenir une seconde fois
--  ferait payer la scolarité deux fois.
-- -----------------------------------------------------------------------------
alter table public.payments
  add column if not exists paid_from text;

do $$
begin
  -- La contrainte est (re)posée à l'identique : relancer le script ne double
  -- jamais une règle et n'échoue pas si elle est déjà là.
  alter table public.payments drop constraint if exists payments_paid_from_check;
  alter table public.payments
    add constraint payments_paid_from_check
    check (paid_from is null or paid_from in ('cash','teacher_salary','school_cash'));
end $$;

comment on column public.payments.paid_from is
  'Provenance de l''argent : cash = la famille au guichet (NULL se lit ainsi), teacher_salary = retenu sur la paie du père (aucun mouvement de caisse), school_cash = dette avancée par la caisse de l''école';


-- -----------------------------------------------------------------------------
--  3. La caisse enregistre les dettes avancées par l'école
--
--  Un nouveau type de mouvement, `student_debt` : la SORTIE de caisse qui
--  finance la dette d'un élève que l'école a décidé de couvrir. Elle est
--  toujours négative et va toujours par paire avec le `student_payment` du même
--  montant porté au crédit de l'élève.
--
--  Pourquoi les deux ? Parce que l'école n'a jamais reçu cet argent de la
--  famille : si l'on ne notait que l'entrée, la caisse paraîtrait s'enrichir
--  d'un versement qui n'a pas eu lieu ; si l'on ne notait que la sortie, elle
--  paraîtrait perdre une somme qu'elle n'a pas réellement décaissée. Les deux
--  écrites ensemble, le solde reste juste — seul le règlement de l'enseignant
--  le fait bouger — et l'écran Caisse affiche les deux lignes, ce qui est
--  précisément ce qu'on veut pouvoir relire six mois plus tard.
-- -----------------------------------------------------------------------------
do $$
begin
  alter table public.cash_transactions drop constraint if exists cash_transactions_type_check;
  alter table public.cash_transactions
    add constraint cash_transactions_type_check
    check (type in (
      'deposit','withdraw','expense','student_payment','teacher_payment',
      'acompte','student_debt'
    ));
end $$;

comment on column public.cash_transactions.type is
  'deposit / withdraw (manuels), expense (dépense école), student_payment (versement d''un élève), teacher_payment, acompte, student_debt (sortie qui finance une dette d''élève avancée par l''école — toujours appariée au student_payment du même montant)';


-- -----------------------------------------------------------------------------
--  4. Ce qui NE change PAS — et n'a donc besoin d'aucune colonne
--
--  * Le blocage de la part de l'enseignant tant qu'un élève doit de l'argent se
--    calcule toujours à partir de `unpaid_teacher_sessions`, `payments`,
--    `enrollments` et `students.registration_due`. Le nouveau bouton
--    « Payer de la caisse » ne fait que solder cette dette-là : dès qu'elle est
--    à zéro, la part redevient payable, exactement comme si la famille avait
--    payé elle-même.
--  * Les mois (M1, M2 …) restent PROPRES à chaque emploi du temps et se
--    déduisent des présences ; rien n'est stocké de plus.
--  * Les autres cas d'élèves (`reduction`, `school_only`, `teacher_child`) sont
--    inchangés : mêmes colonnes, mêmes montants.
--
--  ATTENTION, un seul changement de MONTANT dans cette mise à jour, et il ne
--  touche que les élèves créés APRÈS : un « cas spécial » dont au moins un
--  emploi du temps reste payant doit désormais les frais d'inscription, alors
--  qu'un cas spécial en devait zéro. Les fiches existantes ne sont pas touchées
--  (leur `registration_due` n'est pas recalculé), et les présences déjà
--  enregistrées gardent le montant qu'elles portent.
-- -----------------------------------------------------------------------------


-- -----------------------------------------------------------------------------
--  Vérification — à lire dans la sortie du SQL Editor
-- -----------------------------------------------------------------------------
select
  (select count(*) from information_schema.columns
     where table_schema = 'public'
       and table_name = 'students'
       and column_name = 'free_subscription_ids')            as colonne_gratuite_par_emploi_ok,  -- 1 attendue
  (select count(*) from information_schema.columns
     where table_schema = 'public'
       and table_name = 'payments'
       and column_name = 'paid_from')                        as colonne_paid_from_ok,            -- 1 attendue
  (select count(*) from pg_constraint
     where conname = 'cash_transactions_type_check')         as contrainte_caisse_ok,            -- 1 attendue
  (select count(*) from public.students
     where student_case = 'special')                         as eleves_cas_special,
  (select count(*) from public.students
     where student_case = 'special'
       and free_subscription_ids is null)                    as cas_speciaux_entierement_offerts,
  (select count(*) from public.students
     where student_case = 'teacher_child')                   as enfants_d_enseignants,
  (select count(*) from public.unpaid_teacher_sessions
     where paid = false)                                     as parts_enseignant_ouvertes;

-- Le nouveau type de mouvement est-il bien accepté ?
select conname, pg_get_constraintdef(oid) as definition
  from pg_constraint
 where conname in ('cash_transactions_type_check', 'payments_paid_from_check')
 order by conname;


-- >>>>>>>>>>>>>>>>>>>> update-2026-08-24-decimales-ecole-seule-arrieres-et-frais.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — Tarifs à la DÉCIMALE, « école seulement » emploi par emploi,
--                arriérés d'enseignant, périmètre des frais d'inscription,
--                emplois du temps à plusieurs groupes et règlements annulables
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter TEL QUEL dans le SQL Editor de Supabase, UNE SEULE FOIS.
--  Le script est IDEMPOTENT : le relancer ne casse rien et ne modifie aucune
--  donnée existante. Il n'ajoute que des colonnes FACULTATIVES — rien n'est
--  supprimé, rien n'est réécrit, et toutes les fiches déjà en base gardent
--  exactement le sens qu'elles ont aujourd'hui.
--
--  Ce qu'il change
--  ---------------
--   1. LES MONTANTS GARDENT LEURS DÉCIMALES. Rien à migrer : toutes les
--      colonnes d'argent sont déjà en `numeric`. C'est l'application qui
--      arrondissait chaque division à l'entier ; elle arrondit désormais au
--      centime. Le script se contente de le documenter (section 1).
--   2. `students.school_only_subscription_ids` — le cas « école seulement » se
--      coche EMPLOI DU TEMPS PAR EMPLOI DU TEMPS, exactement comme la gratuité.
--   3. `students.enrollment_level` / `.enrollment_year` — la classe et l'année
--      choisies à l'inscription, retenues MÊME SANS emploi du temps, pour que
--      l'écran de modification rouvre là où l'élève a été inscrit.
--   4. `schools.registration_fee_scope` (+ trois listes) — QUI doit les frais
--      d'inscription : tout le monde, un niveau, des classes, ou seulement
--      certains emplois du temps.
--   5. `teacher_payments.arrears` / `.child_debts` / `.cash_id` — un règlement
--      note les arriérés qu'il rattrape, les scolarités qu'il retient, et le
--      mouvement de caisse qu'il a écrit (pour pouvoir être ANNULÉ proprement).
--   6. `unpaid_teacher_sessions.payment_id` — quelle paie a soldé cette part.
--      Sans ce lien, annuler un règlement ne saurait pas quoi rouvrir.
--   7. `schedule_sessions.group_ids` — un emploi du temps peut réunir PLUSIEURS
--      groupes. La colonne existe déjà (elle servait aux séances libres) ; le
--      script ne fait que s'en assurer et documenter son nouvel usage.
-- =============================================================================


-- -----------------------------------------------------------------------------
--  1. LES MONTANTS GARDENT LEURS DÉCIMALES — RIEN À MIGRER, MAIS TOUT À SAVOIR
--
--  Le prix d'une séance se déduit du mois : prix du mois ÷ séances du mois. Et
--  cette division ne tombe presque jamais juste. Un mois à 4 000 DA sur 3
--  séances vaut 1 333,33 DA la séance, pas 1 333 ; si l'école en garde 2 500,
--  il reste 1 500 DA à l'enseignant, soit 500 DA par séance — mais 214,29 DA
--  dès que le mois compte 7 séances.
--
--  L'application arrondissait CHAQUE division à l'entier. Trois dinars perdus
--  par séance, quatre séances par mois, vingt élèves : l'écart devenait visible
--  sur la paie, et surtout la somme des lignes cessait d'égaler le total
--  affiché — le pire défaut qu'un écran d'argent puisse avoir.
--
--  Côté base, il n'y a heureusement rien à faire : `price_per_session`,
--  `monthly_price`, `school_month_share`, `teacher_per_seance`, `balance`,
--  `amount_deducted`, `amount`… sont toutes des colonnes `numeric`, donc sans
--  perte. La requête ci-dessous ne fait que le VÉRIFIER : elle doit ne rien
--  retourner. Si une ligne apparaît, une colonne d'argent a été passée en
--  `integer` à la main et tronquerait les centimes.
-- -----------------------------------------------------------------------------
select table_name, column_name, data_type
  from information_schema.columns
 where table_schema = 'public'
   and data_type in ('integer', 'bigint', 'smallint')
   and column_name in (
     'price_per_session', 'monthly_price', 'school_month_share', 'teacher_per_seance',
     'level_price', 'balance', 'amount', 'amount_deducted', 'amount_paid', 'net_total',
     'gross_total', 'rest', 'unit_price', 'waived_amount', 'registration_due',
     'registration_fee', 'monthly_amount', 'hourly_rate', 'salary', 'cost',
     'price', 'price_per_student', 'school_per_student', 'total'
   );
--  ^ Aucune ligne attendue. Les montants sont en `numeric` : les centimes
--    passent, et c'est l'application qui décide d'arrondir à deux décimales.


-- -----------------------------------------------------------------------------
--  2. « ÉCOLE SEULEMENT » SE COCHE EMPLOI DU TEMPS PAR EMPLOI DU TEMPS
--
--  Le cas existait déjà, mais il était TOUT OU RIEN : on listait les
--  enseignants qui ne seraient pas payés pour cet élève, et cela valait pour
--  tous leurs cours. Or un même enfant peut suivre trois modules dont un seul
--  relève de cet arrangement — l'école est payée pour celui-là et l'enseignant
--  ne l'est pas, tandis que les deux autres se facturent tout à fait
--  normalement, enseignant compris.
--
--  La liste ci-dessous dit sur QUELS emplois du temps l'option est ACTIVE, très
--  exactement comme `free_subscription_ids` le fait pour la gratuité :
--
--    * emploi ACTIVÉ   : la famille ne verse que la part de l'école, la part de
--      l'enseignant n'est pas due, et l'élève n'apparaît même pas sur l'écran
--      de paie de cet enseignant pour cet emploi (une ligne à 0 DA n'invite
--      qu'à des erreurs de lecture) ;
--    * emploi NON activé : prix plein pour la famille, part enseignant due,
--      élève listé sur la feuille de paie comme n'importe qui d'autre.
--
--  NULL = la fiche d'avant, pilotée par `unpaid_teacher_ids` seul. Les élèves
--  déjà en base ne changent donc pas de comportement d'un iota.
-- -----------------------------------------------------------------------------
alter table public.students
  add column if not exists school_only_subscription_ids jsonb;

comment on column public.students.school_only_subscription_ids is
  'Cas « école seulement », emploi du temps par emploi du temps : les abonnements sur lesquels l''option est ACTIVE (la famille ne verse que la part de l''école, l''enseignant n''est pas payé et l''élève ne figure pas sur sa fiche de paie). NULL = fiche antérieure, pilotée par unpaid_teacher_ids seul.';


-- -----------------------------------------------------------------------------
--  3. LA CLASSE ET L'ANNÉE, RETENUES MÊME SANS EMPLOI DU TEMPS
--
--  On inscrit très souvent un élève avant de lui trouver un créneau : « il est
--  en 4AP, on verra le groupe la semaine prochaine ». La fiche était alors
--  enregistrée sans le moindre abonnement — et l'écran de modification, qui
--  déduisait la classe de la PREMIÈRE inscription, rouvrait sur un
--  primaire/1AP arbitraire. La réception devait retrouver la classe à la main
--  avant de pouvoir choisir l'emploi du temps.
--
--  Ces deux colonnes gardent simplement où la réception en était dans le
--  catalogue : le niveau (« primaire », « lycee », « formation »…) et l'année
--  ou la section (« 4AP », « Grande section »…). L'écran rouvre là, et la liste
--  des créneaux est déjà la bonne.
-- -----------------------------------------------------------------------------
alter table public.students
  add column if not exists enrollment_level text,
  add column if not exists enrollment_year  text;

comment on column public.students.enrollment_level is
  'Niveau choisi dans le catalogue à l''inscription (maternelle, primaire, moyen, lycee, formation). Retenu MÊME sans emploi du temps, pour que l''écran de modification rouvre au bon endroit.';
comment on column public.students.enrollment_year is
  'Année ou section choisie à l''inscription (4AP, 1AS, Grande section…). Voir enrollment_level.';


-- -----------------------------------------------------------------------------
--  4. QUI DOIT LES FRAIS D'INSCRIPTION
--
--  Ils étaient réclamés à TOUS les élèves payants, sans exception possible. En
--  pratique une école les réserve souvent à une partie de ses effectifs : tout
--  le secondaire, trois classes précises, ou seulement les élèves inscrits sur
--  certains créneaux.
--
--  `registration_fee_scope` dit lequel de ces quatre périmètres s'applique, et
--  la liste correspondante dit à qui :
--
--    'all'      : tout le monde (le comportement d'origine, et le défaut) ;
--    'levels'   : registration_fee_levels      — « tout le secondaire » ;
--    'classes'  : registration_fee_class_ids   — des classes nommées ;
--    'sessions' : registration_fee_session_ids — des emplois du temps nommés.
--
--  L'écran « Nouvel élève » interroge exactement ce périmètre : un enfant qui
--  ne coche que des emplois hors périmètre ne se voit rien réclamer, et pour
--  les autres l'écran propose d'encaisser tout de suite OU de créer la fiche
--  avec la dette, qui reste visible jusqu'à son règlement.
--
--  NULL = 'all' : les écoles déjà en base ne changent pas de règle.
-- -----------------------------------------------------------------------------
alter table public.schools
  add column if not exists registration_fee_scope       text,
  add column if not exists registration_fee_levels      jsonb,
  add column if not exists registration_fee_class_ids   jsonb,
  add column if not exists registration_fee_session_ids jsonb;

alter table public.schools
  drop constraint if exists schools_registration_fee_scope_check;

alter table public.schools
  add constraint schools_registration_fee_scope_check
  check (registration_fee_scope is null
         or registration_fee_scope in ('all', 'levels', 'classes', 'sessions'));

comment on column public.schools.registration_fee_scope is
  'Qui doit les frais d''inscription : all (tout le monde, NULL se lit ainsi), levels (les niveaux listés), classes (les classes listées), sessions (les emplois du temps listés).';
comment on column public.schools.registration_fee_levels is
  'Périmètre « levels » : les niveaux concernés (maternelle, primaire, moyen, lycee, formation).';
comment on column public.schools.registration_fee_class_ids is
  'Périmètre « classes » : les classes dont les élèves doivent les frais d''inscription.';
comment on column public.schools.registration_fee_session_ids is
  'Périmètre « sessions » : les emplois du temps dont les élèves doivent les frais d''inscription.';


-- -----------------------------------------------------------------------------
--  5. UN RÈGLEMENT D'ENSEIGNANT SE RELIT, SE CORRIGE ET S'ANNULE
--
--  Trois colonnes, trois manques différents :
--
--  * `arrears` — LES ARRIÉRÉS DÉBLOQUÉS. Le cas se produit tous les mois : au
--    moment de régler le M1, deux élèves n'avaient rien versé ; leur part a
--    donc été retenue et l'enseignant a touché le M1 sans elle. Ils
--    s'acquittent ensuite, et quand vient le tour du M2, ces parts de M1 sont
--    de nouveau dues. Elles n'appartiennent PAS au M2 : elles sont figées ici,
--    avec leur mois d'origine, leurs séances et leur montant, pour que l'écran
--    de paie et la fiche imprimée les montrent dans leur propre tableau. Chaque
--    mois reste ainsi indépendant.
--
--  * `child_debts` — les scolarités d'enfants déjà créditées au guichet et
--    portées sur ce salaire (voir `teacher_child_debts`), retenues par ce
--    règlement. L'application les écrivait déjà ; la colonne manquait, si bien
--    qu'elles disparaissaient de la fiche réimprimée.
--
--  * `cash_id` — le mouvement de caisse que le règlement a écrit. Sans lui,
--    corriger un montant laissait la caisse sur l'ancien, et annuler un
--    règlement laissait la sortie d'argent orpheline.
-- -----------------------------------------------------------------------------
alter table public.teacher_payments
  add column if not exists arrears     jsonb,
  add column if not exists child_debts jsonb,
  add column if not exists cash_id     text;

comment on column public.teacher_payments.arrears is
  'Arriérés débloqués réglés par ce versement : parts d''un mois DÉJÀ payé, retenues à l''époque parce que l''élève n''avait pas payé, libérées depuis. Figées avec leur mois d''origine pour ne jamais se confondre avec le mois courant.';
comment on column public.teacher_payments.child_debts is
  'Scolarités d''enfants déjà créditées au guichet et portées sur ce salaire (teacher_child_debts), retenues par ce règlement : elles ne reviennent jamais sur le suivant.';
comment on column public.teacher_payments.cash_id is
  'Le mouvement de caisse écrit par ce règlement. Corriger le net le suit, annuler le règlement le supprime.';


-- -----------------------------------------------------------------------------
--  6. QUELLE PAIE A SOLDÉ CETTE PART D'ENSEIGNANT
--
--  `unpaid_teacher_sessions.paid` disait qu'une part avait été réglée, mais pas
--  PAR QUOI. Annuler un règlement ne pouvait donc rien rouvrir : on ne savait
--  pas quelles présences il avait soldées.
--
--  La colonne est renseignée à partir de maintenant. Les lignes déjà payées
--  restent à NULL : elles appartiennent à des règlements antérieurs, qu'on
--  n'annule pas rétroactivement — et c'est très bien ainsi.
-- -----------------------------------------------------------------------------
alter table public.unpaid_teacher_sessions
  add column if not exists payment_id text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'unpaid_teacher_sessions_payment_id_fkey'
  ) then
    alter table public.unpaid_teacher_sessions
      add constraint unpaid_teacher_sessions_payment_id_fkey
      foreign key (payment_id) references public.teacher_payments (id) on delete set null;
  end if;
end $$;

comment on column public.unpaid_teacher_sessions.payment_id is
  'Le règlement qui a soldé cette part. Annuler ce règlement la rend à nouveau due. NULL sur les lignes soldées avant cette mise à jour.';


-- -----------------------------------------------------------------------------
--  7. UN EMPLOI DU TEMPS PEUT RÉUNIR PLUSIEURS GROUPES
--
--  Deux demi-groupes suivent souvent le même cours, à la même heure, dans la
--  même salle, avec le même enseignant. C'est UN emploi du temps, pas deux : le
--  dédoubler oblige à tout saisir en double et fait diverger les tarifs.
--
--  `group_ids` porte la liste complète et `group_id` — la colonne historique —
--  garde le PREMIER groupe, si bien que le scan, la feuille de présence et tout
--  ce qui ne lit qu'un groupe continuent de fonctionner sans rien savoir de la
--  nouveauté. La colonne existe déjà (elle servait aux séances libres) ; ce
--  bloc s'assure simplement qu'elle est là et documente son nouvel usage.
-- -----------------------------------------------------------------------------
alter table public.schedule_sessions
  add column if not exists group_ids jsonb;

comment on column public.schedule_sessions.group_ids is
  'Tous les groupes réunis par cet emploi du temps. group_id garde le PREMIER (colonne historique lue par le scan et la feuille de présence). Vide/NULL = un seul groupe, celui de group_id.';


-- -----------------------------------------------------------------------------
--  Ce que ce script NE change PAS
-- -----------------------------------------------------------------------------
--  * Aucune donnée existante n'est réécrite. Toutes les colonnes ajoutées sont
--    facultatives, et leur absence garde exactement le sens d'aujourd'hui :
--    « école seulement » reste piloté par la liste d'enseignants, les frais
--    d'inscription restent dus par tout le monde, un emploi du temps reste à un
--    seul groupe.
--  * Les mois (M1, M2 …) restent PROPRES à chaque emploi du temps et continuent
--    de se déduire des présences : rien n'est stocké de plus.
--  * La règle qui retient la part de l'enseignant tant qu'un élève doit de
--    l'argent est inchangée. Ce qui change, c'est qu'une fois l'élève à jour, la
--    part revient dans SA PROPRE TABLE — l'arriéré — au lieu de gonfler le mois
--    en cours.
-- -----------------------------------------------------------------------------


-- -----------------------------------------------------------------------------
--  Vérification — à lire dans la sortie du SQL Editor
-- -----------------------------------------------------------------------------
select
  (select count(*) from information_schema.columns
     where table_schema = 'public' and table_name = 'students'
       and column_name = 'school_only_subscription_ids')      as col_ecole_seule_par_emploi_ok,   -- 1 attendue
  (select count(*) from information_schema.columns
     where table_schema = 'public' and table_name = 'students'
       and column_name in ('enrollment_level', 'enrollment_year')) as col_classe_annee_retenues_ok, -- 2 attendues
  (select count(*) from information_schema.columns
     where table_schema = 'public' and table_name = 'schools'
       and column_name like 'registration_fee%')              as col_frais_inscription_ok,       -- 5 attendues
  (select count(*) from information_schema.columns
     where table_schema = 'public' and table_name = 'teacher_payments'
       and column_name in ('arrears', 'child_debts', 'cash_id')) as col_paie_enseignant_ok,      -- 3 attendues
  (select count(*) from information_schema.columns
     where table_schema = 'public' and table_name = 'unpaid_teacher_sessions'
       and column_name = 'payment_id')                        as col_part_soldee_par_ok,         -- 1 attendue
  (select count(*) from information_schema.columns
     where table_schema = 'public' and table_name = 'schedule_sessions'
       and column_name = 'group_ids')                         as col_groupes_multiples_ok,       -- 1 attendue
  (select count(*) from public.students
     where student_case = 'school_only')                      as eleves_ecole_seule,
  (select count(*) from public.schedule_sessions
     where group_ids is not null
       and jsonb_array_length(group_ids) > 1)                  as emplois_a_plusieurs_groupes,
  (select count(*) from public.teacher_payments)              as reglements_enseignants;

-- La contrainte du périmètre des frais est-elle bien en place ?
select conname, pg_get_constraintdef(oid) as definition
  from pg_constraint
 where conname = 'schools_registration_fee_scope_check';

-- Les tarifs qui ne tombent pas juste : ce que les décimales changent.
-- (Chaque ligne montre le prix d'une séance AVANT arrondi entier et APRÈS.)
select
  s.id,
  s.monthly_seances                                              as seances_du_mois,
  s.monthly_price                                                as prix_du_mois,
  round(s.monthly_price / nullif(s.monthly_seances, 0), 2)       as seance_au_centime,
  round(s.monthly_price / nullif(s.monthly_seances, 0))          as seance_arrondie_avant,
  round(coalesce(s.school_month_share, s.monthly_price)
        / nullif(s.monthly_seances, 0), 2)                       as part_ecole_au_centime,
  round((s.monthly_price - coalesce(s.school_month_share, s.monthly_price))
        / nullif(s.monthly_seances, 0), 2)                       as part_enseignant_au_centime
  from public.subscriptions s
 where coalesce(s.monthly_seances, 0) > 0
   and s.monthly_price is not null
   and (s.monthly_price % s.monthly_seances) <> 0
 order by s.id;


-- >>>>>>>>>>>>>>>>>>>> update-2026-08-24-emploi-archive-scolarite-portee-et-avances.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — Emploi du temps supprimé mais CONSERVÉ dans l'historique,
--                scolarité d'un fils d'enseignant PORTÉE sur le salaire du père,
--                et avances d'inscription lisibles dans la caisse
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter TEL QUEL dans le SQL Editor de Supabase, UNE SEULE FOIS.
--  Le script est IDEMPOTENT : le relancer ne casse rien et ne modifie aucune
--  donnée existante. Il n'ajoute que des colonnes facultatives et une table,
--  et élargit une contrainte — rien n'est supprimé, rien n'est réécrit.
--
--  Ce qu'il change
--  ---------------
--   1. `schedule_sessions.archived_at` — supprimer un emploi du temps
--      l'ARCHIVE désormais : sa ligne reste, donc les présences, les paiements
--      et les parts d'enseignant qu'il porte restent nommés dans l'historique.
--   2. `subscriptions.archived_at` — le tarif est archivé avec son emploi (ou
--      seul, quand on retire le tarif d'un cours), pour la même raison : un
--      tarif effacé emporte les inscriptions, et avec elles les SOLDES.
--   3. `payments.paid_from` accepte `teacher_debt` — la scolarité d'un fils
--      d'enseignant réglée d'avance au guichet et portée sur le salaire du père.
--   4. Nouvelle table `teacher_child_debts` — ces scolarités portées, en
--      attente d'être retenues sur le prochain règlement du père, une fois.
--
--  Rien à faire côté données : sans `archived_at`, tout emploi du temps déjà en
--  base est vivant, ce qui est exactement son état actuel.
-- =============================================================================


-- -----------------------------------------------------------------------------
--  1. UN EMPLOI DU TEMPS SUPPRIMÉ N'EST PLUS EFFACÉ, IL EST ARCHIVÉ
--
--  Le problème que cela règle est simple à énoncer et coûteux à découvrir trop
--  tard : `subscriptions.session_id` casse en cascade sur `schedule_sessions`,
--  et `enrollments.subscription_id` casse en cascade sur `subscriptions`.
--  Effacer une ligne d'emploi du temps emportait donc, sans un mot :
--
--      schedule_sessions -> subscriptions -> enrollments (LES SOLDES)
--
--  Les présences (`attendance_records.session_id`) et les paiements
--  (`payments.subscription_id`) survivaient, eux, faute de clé étrangère — mais
--  ORPHELINS : plus de module, plus de groupe, plus de salle à afficher. Un
--  historique de paiements se lisait alors « — · — · 4 000 DA », ce qui ne vaut
--  guère mieux que rien.
--
--  Désormais, la réception « supprime » et l'application écrit simplement la
--  date ici. L'emploi disparaît de la grille, de la feuille de présence et du
--  catalogue d'inscription — les écrans qui servent à organiser demain — et
--  reste entier partout où l'on relit hier. Ses élèves en sont désinscrits à la
--  date du jour, exactement comme une désinscription ordinaire : leur fiche
--  garde le module, ses présences, ses paiements et son solde.
-- -----------------------------------------------------------------------------
alter table public.schedule_sessions
  add column if not exists archived_at text;

comment on column public.schedule_sessions.archived_at is
  'Jour de suppression (YYYY-MM-DD). NULL = emploi du temps vivant. Archivé, il quitte la grille, la feuille de présence et le catalogue d''inscription, mais sa ligne reste pour que présences, paiements et parts d''enseignant gardent un nom dans l''historique.';


-- -----------------------------------------------------------------------------
--  2. LE TARIF SUIT SON EMPLOI DU TEMPS — ou s'archive seul
--
--  Deux chemins mènent ici :
--   * l'emploi du temps est supprimé : son tarif est archivé avec lui ;
--   * la réception retire le tarif d'un cours (écran Abonnements) : le tarif
--     s'archive seul, l'emploi du temps continue d'exister sans prix.
--
--  Dans les deux cas la ligne SURVIT, et c'est tout l'intérêt : `enrollments`
--  cascade sur elle, donc l'effacer effacerait les soldes de tous les élèves du
--  cours, y compris ceux qui sont en dette. Redéfinir le tarif du cours plus
--  tard remet simplement `archived_at` à NULL.
-- -----------------------------------------------------------------------------
alter table public.subscriptions
  add column if not exists archived_at text;

comment on column public.subscriptions.archived_at is
  'Jour de retrait du tarif (YYYY-MM-DD). NULL = tarif en service. Archivé plutôt qu''effacé : enrollments cascade sur cette ligne, donc l''effacer effacerait les SOLDES des élèves du cours.';


-- -----------------------------------------------------------------------------
--  3. UNE QUATRIÈME PROVENANCE POUR L'ARGENT D'UN VERSEMENT : `teacher_debt`
--
--  Un fils d'enseignant n'a pas à attendre la paie de son père pour être en
--  règle, et la réception n'a pas à ouvrir un écran de règlement pour l'y
--  mettre. Depuis la feuille de présence du groupe, elle solde son mois et
--  choisit d'où vient l'argent :
--
--   * `cash` — LA FAMILLE PAIE MAINTENANT. Versement d'élève ordinaire : une
--     entrée en caisse, et le salaire du père n'est PAS amputé. L'écran de paie
--     affiche le mois « payé par la famille », pour que personne ne le retienne
--     une seconde fois.
--
--   * `teacher_debt` — À PORTER SUR LE SALAIRE DU PÈRE. Le solde de l'enfant est
--     crédité tout de suite (donc ses mois sortent du rouge, et la part que ses
--     séances rapportent à l'enseignant se débloque), AUCUN mouvement de caisse
--     n'est écrit — l'école n'a rien reçu — et le montant part en attente dans
--     `teacher_child_debts`. Le prochain règlement du père le retient sur son
--     net : l'école est payée en versant moins, comme pour `teacher_salary`.
--
--  La différence avec `teacher_salary` tient en un mot : le MOMENT. Avec
--  `teacher_salary`, l'enfant est soldé PENDANT la paie du père, les deux
--  écritures étant simultanées. Avec `teacher_debt`, l'enfant est soldé
--  AUJOURD'HUI et le père paiera le jour de sa paie — d'où la table du point 4,
--  qui porte la promesse entre les deux dates.
-- -----------------------------------------------------------------------------
alter table public.payments
  add column if not exists paid_from text;

do $$
begin
  -- La contrainte est (re)posée à l'identique : relancer le script ne double
  -- jamais une règle et n'échoue pas si elle est déjà là.
  alter table public.payments drop constraint if exists payments_paid_from_check;
  alter table public.payments
    add constraint payments_paid_from_check
    check (paid_from is null or paid_from in
           ('cash','teacher_salary','teacher_debt','school_cash'));
end $$;

comment on column public.payments.paid_from is
  'Provenance de l''argent : cash = la famille au guichet (NULL se lit ainsi), teacher_salary = retenu PENDANT la paie du père, teacher_debt = crédité d''avance et porté sur sa PROCHAINE paie (voir teacher_child_debts), school_cash = dette avancée par la caisse de l''école';


-- -----------------------------------------------------------------------------
--  4. LES SCOLARITÉS PORTÉES SUR LE SALAIRE D'UN PÈRE
--
--  Une ligne par mois d'enfant réglé d'avance au guichet et mis à la charge de
--  son père. Elle vit exactement le temps qui sépare les deux gestes :
--
--      jour J  : la réception solde le mois de l'enfant  -> la ligne naît
--      paie du père : le règlement la retient sur son net -> paid = true
--
--  Le drapeau `paid` est ce qui garantit qu'elle n'est retenue QU'UNE FOIS : un
--  règlement ne lit que les lignes ouvertes, et les marque au passage avec son
--  propre `payment_id`. La fiche de paie l'imprime comme une retenue ordinaire,
--  au même titre qu'une dépense avancée par l'école.
--
--  À ne pas confondre avec ce que l'écran de paie appelle « ses enfants » : là,
--  on décide de retenir ce qui est ENCORE DÛ. Ici, on honore ce qui a DÉJÀ été
--  crédité à l'enfant en le promettant à ce salaire. Les deux ne peuvent pas se
--  chevaucher, puisqu'un mois crédité n'est plus dû.
-- -----------------------------------------------------------------------------
create table if not exists public.teacher_child_debts (
  id              text primary key,
  teacher_id      text not null references public.teachers (id) on delete cascade,
  student_id      text not null references public.students (id) on delete cascade,
  subscription_id text,                          -- l'emploi du temps crédité
  month_code      text,                          -- le mois de cet emploi (M1, M2 …)
  label           text not null default '',      -- ce que la fiche de paie affiche
  amount          numeric not null default 0,
  date            text not null default '',
  paid            boolean not null default false,
  payment_id      text references public.teacher_payments (id) on delete set null,
  created_at      text
);

create index if not exists teacher_child_debts_open_key
  on public.teacher_child_debts (teacher_id) where paid = false;

comment on table public.teacher_child_debts is
  'Scolarités d''enfants réglées d''avance au guichet et portées sur le salaire de leur père enseignant. paid = false tant que la retenue n''a pas été prise sur un règlement ; paid = true + payment_id une fois prise, ce qui interdit de la retenir deux fois.';

-- Row Level Security : exactement la règle des autres tables du personnel —
-- lecture pour tout compte connecté (les portails recalculent leurs vues à
-- partir de la base complète), écriture réservée à l'administration et à la
-- réception. Les policies sont reposées à l'identique, donc relancer le script
-- ne les double pas.
alter table public.teacher_child_debts enable row level security;

drop policy if exists teacher_child_debts_read  on public.teacher_child_debts;
drop policy if exists teacher_child_debts_write on public.teacher_child_debts;

create policy teacher_child_debts_read on public.teacher_child_debts
  for select to authenticated using (true);

create policy teacher_child_debts_write on public.teacher_child_debts
  for all to authenticated
  using (public.is_staff())
  with check (public.is_staff());


-- -----------------------------------------------------------------------------
--  5. Ce qui NE change PAS — et n'a donc besoin d'aucune colonne
--
--  * L'AVANCE versée à l'inscription n'est pas un objet nouveau : c'est un
--    `payments` ordinaire (`paid_from = 'cash'`), écrit sur l'emploi du temps et
--    sur le mois où l'élève ENTRE. Le reçu d'avance proposé après la création,
--    et l'historique des paiements de l'écran Caisse, ne font que LIRE ces
--    lignes-là — jointes aux élèves et aux emplois du temps. Aucune écriture
--    supplémentaire, donc aucune colonne.
--  * Le RETRAIT d'une présence depuis la feuille de présence supprime la ligne
--    `attendance_records` et recrédite `enrollments.balance` : deux tables déjà
--    en place, aucune trace nouvelle à stocker.
--  * Les mois (M1, M2 …) restent PROPRES à chaque emploi du temps et se
--    déduisent des présences.
--  * Le blocage de la part de l'enseignant tant qu'un élève doit de l'argent est
--    inchangé. « Payer de la caisse » permet simplement, désormais, de choisir
--    les mois et de corriger les montants : un règlement PARTIEL laisse la part
--    retenue, puisque la dette n'est pas à zéro — l'écran le dit avant de valider.
-- -----------------------------------------------------------------------------


-- -----------------------------------------------------------------------------
--  Vérification — à lire dans la sortie du SQL Editor
-- -----------------------------------------------------------------------------
select
  (select count(*) from information_schema.columns
     where table_schema = 'public'
       and table_name = 'schedule_sessions'
       and column_name = 'archived_at')                     as colonne_emploi_archive_ok,   -- 1 attendue
  (select count(*) from information_schema.columns
     where table_schema = 'public'
       and table_name = 'subscriptions'
       and column_name = 'archived_at')                     as colonne_tarif_archive_ok,    -- 1 attendue
  (select count(*) from information_schema.tables
     where table_schema = 'public'
       and table_name = 'teacher_child_debts')              as table_scolarites_portees_ok, -- 1 attendue
  (select count(*) from public.schedule_sessions
     where archived_at is null)                             as emplois_du_temps_vivants,
  (select count(*) from public.schedule_sessions
     where archived_at is not null)                         as emplois_du_temps_archives,
  (select count(*) from public.students
     where student_case = 'teacher_child')                  as enfants_d_enseignants,
  (select coalesce(sum(amount), 0) from public.teacher_child_debts
     where paid = false)                                    as scolarites_en_attente_de_retenue;

-- Les deux contraintes élargies sont-elles bien en place ?
select conname, pg_get_constraintdef(oid) as definition
  from pg_constraint
 where conname in ('payments_paid_from_check', 'cash_transactions_type_check')
 order by conname;


-- >>>>>>>>>>>>>>>>>>>> update-2026-08-26-eleves-de-passage-et-paie-sans-double.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — ÉLÈVES DE PASSAGE (séances libres partagées école / enseignant)
--                et RÈGLEMENT D'UN MOIS SANS DOUBLON
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter TEL QUEL dans le SQL Editor de Supabase, UNE SEULE FOIS.
--  Le script est IDEMPOTENT : le relancer ne casse rien et ne modifie aucune
--  donnée existante. Il n'ajoute que DEUX COLONNES FACULTATIVES — rien n'est
--  supprimé, rien n'est réécrit, aucune contrainte n'est resserrée.
--
--  Ce qu'il change
--  ---------------
--   1. `independent_sessions.school_share`  — ce que l'école garde sur le prix
--                                             d'une séance libre ; le reste est
--                                             la part de l'enseignant.
--   2. `independent_sessions.teacher_id`    — l'enseignant qui a donné la
--                                             séance, figé à la création.
--
--  Rien à faire côté données : sans ces colonnes, chaque séance libre déjà en
--  base se lit exactement comme avant (l'école gardait tout, l'enseignant ne
--  touchait rien dessus). C'est le comportement voulu — inventer rétroactivement
--  une part d'enseignant sur des séances déjà encaissées serait faux.
--
--  Le reste de cette mise à jour est du CODE, pas du schéma : la correction du
--  règlement en double, les élèves de passage sur la feuille de présence et la
--  table « Retards de paiement & séances libres » de la paie n'ont besoin
--  d'aucune colonne — voir la section 3, « Ce qui NE change PAS en base ».
-- =============================================================================


-- -----------------------------------------------------------------------------
--  1. CE QUE L'ÉCOLE GARDE SUR UNE SÉANCE LIBRE
--
--  Une séance libre se vend désormais comme un mois d'emploi du temps : la
--  réception tape le PRIX TOTAL que la personne verse, puis la PART DE L'ÉCOLE.
--  Le reste appartient à l'enseignant :
--
--      part enseignant = price − school_share
--
--  Cette part n'est pas versée à la volée : elle rejoint le MOIS de l'emploi du
--  temps dans lequel la date de la séance tombe, et se règle avec lui, dans la
--  table « Retards de paiement & séances libres » de l'écran de paie. C'est ce
--  qui la rend traçable — on sait toujours quel règlement l'a soldée, parce que
--  `teacher_paid` passe à true avec ce règlement-là, et une seule fois.
--
--  POURQUOI LA COLONNE ACCEPTE NULL, ET POURQUOI ELLE N'EST PAS REMPLIE ICI.
--  Une séance enregistrée avant ce découpage n'a jamais eu de part d'école
--  écrite : l'école gardait tout. L'application lit donc NULL comme
--  « school_share = price », c'est-à-dire « part enseignant = 0 ». Poser un
--  DEFAULT, ou remplir les anciennes lignes, reviendrait à décider après coup
--  qu'un enseignant est créancier d'un argent que personne ne lui a promis, et
--  à faire bouger des totaux déjà encaissés, déjà imprimés, déjà clôturés.
--  Une ancienne séance peut toujours être rouverte depuis « Séances Libres » et
--  se voir attribuer une part : la colonne cesse alors d'être NULL, pour elle
--  seule.
-- -----------------------------------------------------------------------------
alter table public.independent_sessions
  add column if not exists school_share numeric;

comment on column public.independent_sessions.school_share is
  'Ce que l''école garde sur `price`. La part de l''enseignant vaut price − school_share et se règle avec le MOIS de l''emploi du temps où la date tombe (table « Retards de paiement & séances libres » de sa paie). NULL = séance antérieure au partage : l''école gardait tout, la part enseignant vaut 0.';


-- -----------------------------------------------------------------------------
--  2. L'ENSEIGNANT QUI A DONNÉ LA SÉANCE, FIGÉ À LA CRÉATION
--
--  La part se lit aujourd'hui à travers l'emploi du temps (`session_id` -> son
--  titulaire). Cela suffit tant que personne ne change, mais un créneau change
--  de titulaire — un remplaçant, une réaffectation en cours d'année — et toutes
--  les séances libres passées basculeraient alors sur le nouveau, y compris
--  celles que l'ancien a réellement assurées.
--
--  `teacher_id` fixe donc qui était là, au moment où la séance est saisie. C'est
--  une TRACE, pas une clé de calcul : la paie continue de passer par l'emploi du
--  temps, et cette colonne répond à la question « qui a donné cette séance ? »
--  même des mois plus tard.
--
--  `on delete set null` : supprimer un enseignant ne doit pas emporter la
--  recette d'une séance qui a bien eu lieu.
--
--  NULL = séance enregistrée avant cette colonne — le titulaire de l'emploi du
--  temps reste alors la seule réponse disponible, exactement comme avant.
-- -----------------------------------------------------------------------------
alter table public.independent_sessions
  add column if not exists teacher_id text;

do $$
begin
  if not exists (
    select 1
      from information_schema.table_constraints
     where table_schema = 'public'
       and table_name   = 'independent_sessions'
       and constraint_name = 'independent_sessions_teacher_id_fkey'
  ) then
    alter table public.independent_sessions
      add constraint independent_sessions_teacher_id_fkey
      foreign key (teacher_id) references public.teachers (id) on delete set null;
  end if;
end $$;

comment on column public.independent_sessions.teacher_id is
  'L''enseignant qui a donné cette séance libre, figé à la création — pour qu''un changement de titulaire sur l''emploi du temps ne réattribue pas après coup les séances déjà assurées. Trace, pas clé de calcul : la paie passe toujours par l''emploi du temps. NULL = séance antérieure à cette colonne.';

create index if not exists idx_independent_teacher on public.independent_sessions (teacher_id);
create index if not exists idx_independent_date    on public.independent_sessions (date);


-- -----------------------------------------------------------------------------
--  3. CE QUI NE CHANGE PAS EN BASE — et qui change pourtant beaucoup à l'écran
--
--  * LE RÈGLEMENT EN DOUBLE EST CORRIGÉ, SANS UNE COLONNE.
--    L'écran de paie décide, séance par séance, ce qui est payable : une part
--    n'est retenue que si LA SÉANCE QUI L'A PRODUITE n'est pas payée sur CE mois
--    de CET emploi du temps. L'enregistrement, lui, superposait un second filtre
--    global (« cet élève doit-il quelque chose, quelque part ? »). Les deux ne
--    disaient pas la même chose : la part était cochée, le net sortait de la
--    caisse, la fiche s'imprimait — mais la ligne `unpaid_teacher_sessions`
--    n'était jamais passée à `paid = true`. Elle revenait donc au mois suivant,
--    et le mois lui-même continuait de s'afficher « à régler » alors qu'un
--    règlement existait : c'est le « double » que la réception voyait.
--    Désormais, quand le règlement NOMME les parts qu'il solde, ces parts font
--    foi. Deux cas cessent de boucler : un élève à jour sur son groupe mais
--    devant encore des frais d'inscription, et un retardataire qui a soldé son
--    M1 alors qu'il vit déjà son M2.
--
--  * UN MOIS DÉJÀ RÉGLÉ NE SE REPAIE PLUS.
--    Le bouton d'enregistrement disparaît, les cases se figent, et il ne reste
--    que « Modifier » (le net, la date, le libellé) et « Supprimer » (tout
--    redevient dû). C'est de l'affichage : le fait qu'un mois soit réglé se lit
--    déjà dans `teacher_payments.months` et `teacher_payments.board`.
--
--  * LES ÉLÈVES DE PASSAGE SUR LA FEUILLE DE PRÉSENCE sont, en base, de simples
--    `independent_sessions` portant `session_id` + `date` et aucun `student_id`.
--    C'est pourquoi ils n'apparaissent QUE sur la séance où ils sont venus : la
--    feuille du jour lit la date affichée, et la séance suivante ne les connaît
--    pas. S'ils reviennent, on les ressaisit — ce qui est exactement ce qui se
--    passe au comptoir.
--
--  * LA PART D'UNE SÉANCE LIBRE REJOINT SON MOIS par la date, comme avant : le
--    mois dont la fenêtre de séances contient ce jour-là. Aucun `month_code`
--    n'est stocké sur la séance ; le déduire garde les mois cohérents quand une
--    présence est corrigée.
--
--  * LA RECETTE ENTRE EN CAISSE À LA CRÉATION (`cash_transactions`, type
--    `student_payment`), en UN mouvement pour toute la fournée de passagers. La
--    sortie qui paie l'enseignant, elle, est écrite par le règlement du mois —
--    ce sont deux moments distincts, et la caisse les lit comme tels.
-- -----------------------------------------------------------------------------


-- -----------------------------------------------------------------------------
--  Vérification — à lire dans la sortie du SQL Editor
-- -----------------------------------------------------------------------------
select
  (select count(*) from information_schema.columns
     where table_schema = 'public'
       and table_name = 'independent_sessions'
       and column_name = 'school_share')                  as colonne_part_ecole_ok,        -- 1 attendue
  (select count(*) from information_schema.columns
     where table_schema = 'public'
       and table_name = 'independent_sessions'
       and column_name = 'teacher_id')                    as colonne_enseignant_ok,        -- 1 attendue
  (select count(*) from public.independent_sessions)      as seances_libres_total,
  (select count(*) from public.independent_sessions
     where school_share is not null)                      as seances_avec_part_ecole,
  (select count(*) from public.independent_sessions
     where student_id is null)                            as seances_de_passagers,
  (select count(*) from public.independent_sessions
     where coalesce(teacher_paid, false) = false)         as seances_restant_a_payer;

-- Les deux colonnes, telles que Postgres les voit désormais.
select table_name, column_name, data_type, is_nullable
  from information_schema.columns
 where table_schema = 'public'
   and table_name = 'independent_sessions'
   and column_name in ('school_share', 'teacher_id')
 order by column_name;

-- Ce que les séances libres non encore réglées doivent à chaque enseignant,
-- emploi du temps par emploi du temps — le même calcul que l'écran de paie.
select
  t.id                                                            as enseignant_id,
  t.first_name || ' ' || t.last_name                              as enseignant,
  count(*)                                                        as seances_libres,
  sum(i.price)                                                    as encaisse,
  sum(coalesce(i.school_share, i.price))                          as part_ecole,
  sum(i.price - coalesce(i.school_share, i.price))                as part_enseignant
  from public.independent_sessions i
  join public.schedule_sessions s on s.id = i.session_id
  join public.teachers          t on t.id = coalesce(i.teacher_id, s.teacher_id)
 where coalesce(i.teacher_paid, false) = false
 group by t.id, t.first_name, t.last_name
 order by part_enseignant desc;


-- >>>>>>>>>>>>>>>>>>>> update-2026-08-26-second-telephone-emploi-multi-niveaux-et-paie-par-mois.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — Deuxième téléphone de l'élève, emploi du temps MULTI-NIVEAUX,
--                et règlement de l'enseignant MOIS PAR MOIS (trois tables)
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter TEL QUEL dans le SQL Editor de Supabase, UNE SEULE FOIS.
--  Le script est IDEMPOTENT : le relancer ne casse rien et ne modifie aucune
--  donnée existante. Il n'ajoute que TROIS COLONNES FACULTATIVES — rien n'est
--  supprimé, rien n'est réécrit, aucune contrainte n'est resserrée.
--
--  Ce qu'il change
--  ---------------
--   1. `students.phone2`                  — le second numéro de la famille.
--   2. `schedule_sessions.class_groups`   — un créneau qui réunit PLUSIEURS
--                                           niveaux, chacun avec SES groupes.
--   3. `teacher_payments.board`           — la photographie des trois tables du
--                                           règlement d'un mois, figée.
--
--  Rien à faire côté données : sans ces colonnes, chaque fiche déjà en base se
--  lit exactement comme avant (un seul numéro, un seul niveau, l'ancien détail
--  de règlement). C'est le comportement voulu.
-- =============================================================================


-- -----------------------------------------------------------------------------
--  1. LE DEUXIÈME NUMÉRO DE TÉLÉPHONE D'UN ÉLÈVE
--
--  Le premier numéro est celui qu'on compose ; le second est celui qu'on
--  compose quand le premier ne répond pas — la mère, l'oncle, le voisin. La
--  réception le connaît presque toujours, et jusqu'ici elle n'avait nulle part
--  où l'écrire : il finissait dans la description, où aucune recherche ne le
--  trouvait.
--
--  Il est FACULTATIF, et le restera : une fiche sans second numéro est une
--  fiche complète. La colonne accepte donc NULL, et la valeur par défaut est la
--  chaîne vide plutôt qu'un refus — exactement comme `phone`.
--
--  Côté application, il s'affiche partout où le premier s'affiche (création,
--  modification, fiche détaillée, feuille de présence, listes imprimées) et la
--  recherche d'élève le balaie comme le premier : une famille qui appelle
--  depuis l'autre ligne doit se retrouver du premier coup.
-- -----------------------------------------------------------------------------
alter table public.students
  add column if not exists phone2 text;

comment on column public.students.phone2 is
  'Second numéro de téléphone de la famille (facultatif) : celui qu''on compose quand le premier ne répond pas. Recherché comme le premier depuis toutes les listes d''élèves.';


-- -----------------------------------------------------------------------------
--  2. UN EMPLOI DU TEMPS QUI RÉUNIT PLUSIEURS NIVEAUX
--
--  Le cas est courant et n'avait pas de place en base : un même créneau réunit
--  la 4e année moyenne et la 3e année secondaire — même heure, même salle, même
--  enseignant — mais chaque niveau amène SES PROPRES GROUPES. Une seule colonne
--  `class_id` obligeait alors à créer deux emplois du temps qui se marchent sur
--  les pieds : deux fois la même salle au même moment, deux tarifs à tenir en
--  phase, deux feuilles de présence pour une seule séance.
--
--  `class_groups` porte l'association, classe par classe :
--
--      {
--        "cls-4am": ["grp-a", "grp-b"],
--        "cls-3as": ["grp-c"]
--      }
--
--  Les colonnes existantes gardent leur sens et continuent d'être remplies :
--
--      class_id   = la PREMIÈRE classe   (ce que le scan et la base lisent)
--      class_ids  = toutes les classes   (déjà là pour les séances libres)
--      group_id   = le PREMIER groupe
--      group_ids  = l'UNION de tous les groupes de tous les niveaux
--
--  C'est ce qui rend la nouveauté invisible pour tout le reste : la feuille de
--  présence, le scan de badge, les tarifs, la paie de l'enseignant et les
--  rapports lisent les mêmes colonnes qu'avant, sans une ligne de changement.
--
--  NULL = emploi du temps à un seul niveau, c'est-à-dire tous ceux déjà en base.
-- -----------------------------------------------------------------------------
alter table public.schedule_sessions
  add column if not exists class_groups jsonb;

comment on column public.schedule_sessions.class_groups is
  'Emploi du temps MULTI-NIVEAUX : les groupes de CHAQUE classe, {"classId": ["groupId", …]}. class_id garde la première classe et group_ids l''union de tous les groupes, pour que le scan, les présences et la paie lisent les mêmes colonnes qu''avant. NULL = un seul niveau.';


-- -----------------------------------------------------------------------------
--  3. LA PHOTOGRAPHIE D'UN RÈGLEMENT D'ENSEIGNANT — LES TROIS TABLES, FIGÉES
--
--  La paie ne se fait plus « en vrac » : on ouvre UN emploi du temps, on choisit
--  UN mois (M1 … M12), et cet écran montre exactement trois tables :
--
--    1. LES ÉLÈVES DU MOIS — présences, versements, et ce que chacun rapporte à
--       l'enseignant : part du mois ÷ séances du mois × ses séances payables,
--       au centime. Un élève qui doit encore de l'argent RETIENT sa part, sauf
--       si l'école avance sa dette de sa caisse — il passe alors en rouge, et un
--       filtre dédié ne montre plus qu'eux.
--    2. LES ARRIÉRÉS — les élèves qui ont payé EN RETARD un mois DÉJÀ réglé.
--       Leur part se rattrape sur le règlement suivant, avec son mois d'origine,
--       sans jamais se confondre avec le mois courant.
--    3. LES RETENUES — dépenses avancées par l'école, acomptes, scolarité encore
--       due de ses enfants, et scolarités que le guichet a déjà créditées en les
--       portant sur ce salaire.
--
--  Et le net : table 1 + table 2 − table 3.
--
--  POURQUOI FIGER PLUTÔT QUE RECALCULER. Un règlement est un fait daté. Six mois
--  plus tard, l'élève a changé de groupe, le tarif de l'emploi du temps a été
--  corrigé, une présence a été retirée : recalculer afficherait alors un montant
--  que personne n'a jamais versé, et la fiche de paie imprimée contredirait la
--  caisse. `board` conserve donc les lignes telles qu'elles ont été payées —
--  c'est ce que « voir le détail », la réimpression et les rapports relisent.
--
--  Forme (aucune contrainte n'est posée dessus : c'est un instantané, pas un
--  modèle relationnel) :
--
--      {
--        "sessionId": "...", "emploi": "Mathématiques", "groupName": "Groupe A",
--        "className": "4AM", "salleName": "Salle 2",
--        "daysLabel": "Samedi · Mardi", "timeLabel": "08:00–10:00",
--        "monthCode": "M2", "size": 4, "held": 4,
--        "monthPrice": 1800, "teacherMonthShare": 1150, "perSeance": 287.5,
--        "students":   [ { "studentId", "name", "seances", "perSeance",
--                          "credited", "debt", "amount", "withheld",
--                          "schoolCovered", … } ],
--        "arrears":    [ { …, "monthCode": "M1", "dates": ["2026-03-07", …] } ],
--        "deductions": [ { "kind": "expense|acompte|child|child_debt",
--                          "label", "amount", "date" } ],
--        "studentsTotal", "arrearsTotal", "deductionsTotal", "gross", "net"
--      }
--
--  NULL = règlement enregistré avant cet écran. Ceux-là restent parfaitement
--  lisibles : `months`, `arrears`, `expenses`, `acomptes`, `child_charges` et
--  `child_debts` continuent de les décrire, et l'ancienne fiche de paie les
--  réimprime. Aucune migration de données n'est nécessaire ni souhaitable.
-- -----------------------------------------------------------------------------
alter table public.teacher_payments
  add column if not exists board jsonb;

comment on column public.teacher_payments.board is
  'Photographie FIGÉE de l''écran de règlement d''un mois : les trois tables (élèves du mois, arriérés rattrapés, retenues) et leurs totaux. Relue telle quelle par « voir le détail », la réimpression de la fiche de paie et les rapports — jamais recalculée, pour qu''un tarif corrigé depuis ne puisse pas contredire ce qui a été versé. NULL = règlement antérieur à cet écran.';


-- -----------------------------------------------------------------------------
--  4. Ce qui NE change PAS — et n'a donc besoin d'aucune colonne
--
--  * LE RACCOURCI « + 1 SÉANCE » de l'encaissement d'un solde n'écrit rien de
--    nouveau : il calcule le montant proposé (prix d'une séance × séances qui
--    restent à l'élève sur son mois) et le pose dans la case. Le versement
--    enregistré reste un `payments` ordinaire.
--  * LES CARTES DE LA FEUILLE DE PRÉSENCE (inscrits / présents / absents /
--    annulées / à pointer) comptent les lignes `attendance_records` du jour
--    affiché. Rien n'est stocké : elles bougent parce que la feuille bouge.
--  * LE TOTAL ENCAISSÉ PAR EMPLOI DU TEMPS, sur le tableau de bord, est la somme
--    de `payments.amount_paid` des abonnements de cet emploi. Une lecture, pas
--    une écriture.
--  * L'AVANCE DE DETTE PAR L'ÉCOLE écrit, comme avant, deux mouvements de caisse
--    et un `payments` marqué `paid_from = 'school_cash'` : c'est précisément ce
--    marquage qui fait passer l'élève en rouge sur l'écran de paie et qui
--    alimente le filtre « dettes avancées par l'école ».
--  * LES MOIS (M1 … M12) restent PROPRES à chaque emploi du temps et se
--    déduisent des présences. La liste va toujours jusqu'à M12, même vide :
--    c'est un calendrier, pas un journal.
-- -----------------------------------------------------------------------------


-- -----------------------------------------------------------------------------
--  Vérification — à lire dans la sortie du SQL Editor
-- -----------------------------------------------------------------------------
select
  (select count(*) from information_schema.columns
     where table_schema = 'public'
       and table_name = 'students'
       and column_name = 'phone2')                          as colonne_second_telephone_ok,   -- 1 attendue
  (select count(*) from information_schema.columns
     where table_schema = 'public'
       and table_name = 'schedule_sessions'
       and column_name = 'class_groups')                    as colonne_multi_niveaux_ok,      -- 1 attendue
  (select count(*) from information_schema.columns
     where table_schema = 'public'
       and table_name = 'teacher_payments'
       and column_name = 'board')                           as colonne_paie_par_mois_ok,      -- 1 attendue
  (select count(*) from public.students
     where coalesce(phone2, '') <> '')                      as eleves_avec_second_numero,
  (select count(*) from public.schedule_sessions
     where class_groups is not null)                        as emplois_multi_niveaux,
  (select count(*) from public.teacher_payments
     where board is not null)                               as reglements_avec_detail_fige,
  (select count(*) from public.teacher_payments)            as reglements_total;

-- Les trois colonnes, telles que Postgres les voit désormais.
select table_name, column_name, data_type, is_nullable
  from information_schema.columns
 where table_schema = 'public'
   and (table_name, column_name) in (
     ('students', 'phone2'),
     ('schedule_sessions', 'class_groups'),
     ('teacher_payments', 'board')
   )
 order by table_name, column_name;


-- >>>>>>>>>>>>>>>>>>>> update-2026-08-27-dettes-et-frais-eleve-et-avances-remboursables.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — DETTES & FRAIS DIVERS D'UN ÉLÈVE,
--                et les AVANCES DE L'ÉCOLE enfin remboursables
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter TEL QUEL dans le SQL Editor de Supabase, UNE SEULE FOIS.
--  Le script est IDEMPOTENT : le relancer ne casse rien et ne compte jamais
--  deux fois la même avance. Il n'AJOUTE que des choses — une table, une
--  colonne facultative, deux index, une policy. Rien n'est supprimé, aucune
--  contrainte n'est resserrée, aucune ligne existante n'est réécrite.
--
--  Ce qu'il change
--  ---------------
--   1. `student_charges`      — LA TABLE DES FRAIS : tout ce qu'un élève doit à
--                               l'école SANS que ce soit de la scolarité.
--   2. `payments.charge_id`   — le frais qu'un versement règle, quand c'en est
--                               un. C'est ce qui fait apparaître le règlement
--                               dans l'historique de l'élève, comme n'importe
--                               quel autre mouvement.
--   3. Reprise des avances    — chaque dette déjà couverte par la caisse de
--                               l'école reçoit son frais à rembourser. Sans
--                               cette reprise, les avances d'avant aujourd'hui
--                               resteraient affichées sans jamais pouvoir être
--                               encaissées.
--
--  LE PROBLÈME QUE ÇA RÈGLE
--  ------------------------
--  Une famille ne doit pas que des séances. Elle doit un livre, une tenue de
--  sport, une sortie, un transport, une vitre cassée — et la réception n'avait
--  nulle part où l'écrire. Ces sommes-là finissaient sur un carnet, ou dans la
--  description d'un paiement, où aucune alerte ne les retrouvait le jour où
--  l'élève repassait au comptoir.
--
--  Pire : quand l'école réglait une dette de scolarité DE SA PROPRE CAISSE pour
--  ne pas faire attendre un enseignant, la dette disparaissait de toutes les
--  fiches à la seconde même. L'élève était « à jour », l'enseignant était payé…
--  et l'argent sorti du tiroir n'était plus réclamé à personne.
--
--  Désormais : le frais vit dans sa propre table, il alerte partout où l'élève
--  apparaît (sa fiche, l'écran « Payer & recharger », la feuille de présence de
--  ses groupes), et il s'encaisse EN UNE OU PLUSIEURS FOIS depuis chacun de ces
--  écrans, à la date que la réception choisit.
--
--  CE QU'UN FRAIS NE FAIT PAS — et c'est volontaire
--  -----------------------------------------------
--  Il ne retient PAS la paie d'un enseignant. Seule la scolarité le fait : les
--  soldes dans le rouge, les restes d'anciens paiements et les frais
--  d'inscription. Un livre impayé ne regarde pas le professeur de
--  mathématiques, et une avance faite POUR débloquer sa part ne peut évidemment
--  pas la rebloquer en devenant un frais.
--
--  C'est pourquoi un règlement de frais porte toujours `rest = 0` : ce qui
--  reste dû vit sur le frais lui-même (`amount − paid_amount`), jamais sur le
--  versement, où il se lirait comme une scolarité impayée.
-- =============================================================================


-- -----------------------------------------------------------------------------
--  1. LA TABLE DES FRAIS
--
--  Trois champs suffisent à en créer un — un nom, un montant, une date — parce
--  que c'est exactement ce que la réception sait au moment où elle le saisit.
--  La description est facultative : « Livre de mathématiques » se suffit à
--  lui-même.
--
--  `paid_amount` cumule ce qui a été versé dessus, et `amount − paid_amount`
--  est ce qui reste dû. Un versement partiel est le cas NORMAL, pas
--  l'exception : la famille donne ce qu'elle a, le frais reste ouvert pour la
--  différence, et l'alerte continue de le dire.
--
--  DEUX ORIGINES, et la différence se lit à l'écran :
--    * `manual`         — la réception l'a saisi (livre, tenue, sortie…) ;
--    * `school_advance` — l'école a réglé une dette de SCOLARITÉ de sa propre
--                         caisse. La scolarité est soldée, la part de
--                         l'enseignant se débloque, mais l'argent est sorti sans
--                         jamais entrer : la FAMILLE le doit maintenant à
--                         l'école. `source_payment_id` pointe le versement qui
--                         l'a fait naître, `subscription_id` et `month_code`
--                         disent ce qui a été couvert.
--
--  La clé étrangère est `on delete cascade` : un élève effacé emporte ses frais.
-- -----------------------------------------------------------------------------
create table if not exists public.student_charges (
  id                text primary key,
  student_id        text not null references public.students (id) on delete cascade,
  name              text not null default '',
  amount            numeric not null default 0,
  description       text,
  date              text not null default '',      -- YYYY-MM-DD : le jour du frais
  origin            text not null default 'manual'
                      check (origin in ('manual','school_advance')),
  source_payment_id text,                          -- avance : le versement d'origine
  subscription_id   text,                          -- avance : l'emploi du temps couvert
  month_code        text,                          -- avance : le mois couvert
  paid_amount       numeric not null default 0,    -- ce qui a DÉJÀ été versé dessus
  paid              boolean not null default false,
  payment_id        text,                          -- le dernier versement qui l'a soldé
  created_at        text
);

comment on table public.student_charges is
  'Dettes d''un élève HORS scolarité : livres, tenues, sorties, dégâts, et les avances de l''école. Réglables en plusieurs fois ; ne retiennent jamais la paie d''un enseignant.';

comment on column public.student_charges.origin is
  '`manual` = saisi par la réception ; `school_advance` = dette de scolarité réglée par la caisse de l''école et que la famille lui doit désormais.';

comment on column public.student_charges.paid_amount is
  'Ce qui a déjà été versé sur ce frais, tous versements confondus. Ce qui reste dû = amount − paid_amount.';

-- Le script peut être relancé sur une base où la table existe déjà mais dans
-- une version plus ancienne : les colonnes sont donc (re)demandées une à une.
alter table public.student_charges
  add column if not exists description       text,
  add column if not exists origin            text not null default 'manual',
  add column if not exists source_payment_id text,
  add column if not exists subscription_id   text,
  add column if not exists month_code        text,
  add column if not exists paid_amount       numeric not null default 0,
  add column if not exists paid              boolean not null default false,
  add column if not exists payment_id        text,
  add column if not exists created_at        text;


-- -----------------------------------------------------------------------------
--  2. LE VERSEMENT SAIT QUEL FRAIS IL RÈGLE
--
--  `charge_id` est FACULTATIF : un achat de séances n'en a pas, et les millions
--  de lignes déjà en base se lisent exactement comme avant.
--
--  Il n'y a VOLONTAIREMENT pas de clé étrangère ici. `student_charges` pointe
--  déjà `payments` (source_payment_id, payment_id) : ajouter la contrainte en
--  sens inverse rendrait les deux tables mutuellement dépendantes, et la
--  suppression d'un élève — qui doit effacer les deux — tomberait sur un cycle.
--  L'application efface les règlements en même temps que le frais.
-- -----------------------------------------------------------------------------
alter table public.payments
  add column if not exists charge_id text;

comment on column public.payments.charge_id is
  'Le frais (student_charges) que ce versement règle. Un tel versement ne porte ni emploi du temps ni mois, et son `rest` reste à 0 : ce qui demeure dû se lit sur le frais.';


-- -----------------------------------------------------------------------------
--  3. INDEX
--
--  Les trois questions que l'application pose vingt fois par écran : « que doit
--  cet élève ? », « quelles avances restent à récupérer ? » et « quels
--  versements ont réglé ce frais ? ».
-- -----------------------------------------------------------------------------
create index if not exists idx_student_charges_student on public.student_charges (student_id, paid);
create index if not exists idx_student_charges_origin  on public.student_charges (origin, paid);
create index if not exists idx_payments_charge         on public.payments (charge_id);


-- -----------------------------------------------------------------------------
--  4. RLS — la même règle que les autres tables d'argent
--
--  Lecture pour tout compte connecté (les portails élève et parent recalculent
--  leurs vues à partir de la base complète, et une famille a le droit de savoir
--  ce qu'elle doit) ; écriture réservée au personnel.
-- -----------------------------------------------------------------------------
alter table public.student_charges enable row level security;

drop policy if exists student_charges_read  on public.student_charges;
drop policy if exists student_charges_write on public.student_charges;

create policy student_charges_read on public.student_charges
  for select to authenticated
  using (true);

create policy student_charges_write on public.student_charges
  for all to authenticated
  using (public.is_staff()) with check (public.is_staff());


-- -----------------------------------------------------------------------------
--  5. REPRISE DES AVANCES DÉJÀ FAITES
--
--  Chaque dette que l'école a couverte de sa caisse a laissé un versement
--  `paid_from = 'school_cash'` — et rien d'autre. L'écran des élèves les
--  affichait, mais sans moyen de les encaisser : il n'existait aucune ligne à
--  créditer.
--
--  On leur crée donc leur frais, un par versement, avec :
--    * le NOM déjà écrit dans la description du versement, qui dit exactement
--      ce qui a été couvert (« Dette avancée par l'école — Maths (M2) ») ;
--    * la DATE du versement, pas celle d'aujourd'hui : l'avance a été faite ce
--      jour-là, et l'ancienneté d'une dette est une information ;
--    * `paid_amount = 0`, parce que personne n'a encore remboursé quoi que ce
--      soit — s'il en avait été autrement, il y aurait eu une trace.
--
--  `where not exists` rend la reprise REJOUABLE : relancer le script ne crée
--  jamais un second frais pour la même avance.
-- -----------------------------------------------------------------------------
insert into public.student_charges (
  id, student_id, name, amount, description, date, origin,
  source_payment_id, subscription_id, month_code, paid_amount, paid, created_at
)
select
  'chg-hist-' || p.id                                            as id,
  p.student_id,
  coalesce(nullif(trim(p.description), ''), 'Dette avancée par l''école') as name,
  p.amount_paid                                                  as amount,
  'Réglé par la caisse de l''école pour débloquer la part de l''enseignant : la famille doit cette somme à l''école.' as description,
  substr(coalesce(p.date, ''), 1, 10)                            as date,
  'school_advance'                                               as origin,
  p.id                                                           as source_payment_id,
  p.subscription_id,
  p.month_code,
  0                                                              as paid_amount,
  false                                                          as paid,
  p.date                                                         as created_at
  from public.payments p
 where p.paid_from = 'school_cash'
   and p.amount_paid > 0
   and not exists (
     select 1
       from public.student_charges c
      where c.origin = 'school_advance'
        and c.source_payment_id = p.id
   );


-- -----------------------------------------------------------------------------
--  CE QUI NE CHANGE PAS — à lire avant de s'inquiéter
--
--  * AUCUN calcul de scolarité ne bouge. Les soldes, les mois M1/M2…, les parts
--    d'enseignant et les retenues lisent exactement les mêmes colonnes qu'hier.
--    Un frais ne se mélange jamais à un solde d'emploi du temps.
--
--  * LA PAIE DES ENSEIGNANTS N'EST PAS TOUCHÉE. `student_charges` n'entre dans
--    aucune des règles qui retiennent une part. Une école qui reprend
--    aujourd'hui vingt avances ne verra donc AUCUNE paie se rebloquer.
--
--  * LA CAISSE RESTE JUSTE. Créer un frais ne bouge pas un dinar : c'est une
--    créance, pas un encaissement. Seul son RÈGLEMENT écrit une entrée en
--    caisse, du montant exact versé. Supprimer un frais retire ses règlements
--    ET leurs entrées, donc la recette du jour ne compte jamais de l'argent qui
--    n'est pas dans le tiroir.
--
--  * LES AVANCES REPRISES N'ONT RIEN ENCAISSÉ NON PLUS. Leur mouvement de
--    caisse (l'entrée portée au crédit de l'élève et la sortie qui l'a
--    financée) existe depuis le jour de l'avance et n'est pas rejoué ici : la
--    reprise ne crée qu'une créance à réclamer.
-- -----------------------------------------------------------------------------


-- -----------------------------------------------------------------------------
--  Vérification — à lire dans la sortie du SQL Editor
-- -----------------------------------------------------------------------------
select
  (select count(*) from information_schema.tables
     where table_schema = 'public'
       and table_name = 'student_charges')                    as table_frais_ok,          -- 1 attendue
  (select count(*) from information_schema.columns
     where table_schema = 'public'
       and table_name = 'payments'
       and column_name = 'charge_id')                         as colonne_charge_id_ok,    -- 1 attendue
  (select count(*) from pg_policies
     where schemaname = 'public'
       and tablename = 'student_charges')                     as policies_frais,          -- 2 attendues
  (select count(*) from public.student_charges)               as frais_total,
  (select count(*) from public.student_charges
     where origin = 'school_advance')                         as frais_avances_ecole,
  (select count(*) from public.payments
     where paid_from = 'school_cash' and amount_paid > 0)     as avances_en_base;
-- `frais_avances_ecole` doit être ÉGAL à `avances_en_base` : chaque avance a
-- désormais sa créance à réclamer.

-- Les colonnes de la nouvelle table, telles que Postgres les voit.
select column_name, data_type, is_nullable, column_default
  from information_schema.columns
 where table_schema = 'public'
   and table_name = 'student_charges'
 order by ordinal_position;

-- CE QUE LES FAMILLES DOIVENT HORS SCOLARITÉ, élève par élève — exactement le
-- nombre que l'alerte affiche sur sa fiche et sur la feuille de son groupe.
select
  s.registration_number                                        as n_inscription,
  s.first_name || ' ' || s.last_name                           as eleve,
  s.phone                                                      as telephone,
  count(*)                                                     as frais_ouverts,
  sum(c.amount)                                                as total_des_frais,
  sum(c.paid_amount)                                           as deja_verse,
  sum(c.amount - c.paid_amount)                                as reste_du,
  sum(case when c.origin = 'school_advance'
           then c.amount - c.paid_amount else 0 end)           as dont_avance_par_ecole
  from public.student_charges c
  join public.students        s on s.id = c.student_id
 where c.amount - c.paid_amount > 0
 group by s.registration_number, s.first_name, s.last_name, s.phone
 order by reste_du desc;

-- CE QUE L'ÉCOLE A SORTI DE SA CAISSE ET N'A PAS ENCORE RÉCUPÉRÉ, avance par
-- avance, de la plus ancienne à la plus récente : la liste à réclamer.
select
  substr(c.date, 1, 10)                                        as jour_de_l_avance,
  s.first_name || ' ' || s.last_name                           as eleve,
  s.phone                                                      as telephone,
  c.name                                                       as avance,
  c.amount                                                     as montant_avance,
  c.paid_amount                                                as deja_rembourse,
  c.amount - c.paid_amount                                     as reste_a_recuperer
  from public.student_charges c
  join public.students        s on s.id = c.student_id
 where c.origin = 'school_advance'
   and c.amount - c.paid_amount > 0
 order by c.date;


-- >>>>>>>>>>>>>>>>>>>> update-2026-08-27-enseignants-du-dernier-au-plus-ancien.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — LES ENSEIGNANTS, DU DERNIER ARRIVÉ AU PLUS ANCIEN
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter TEL QUEL dans le SQL Editor de Supabase, UNE SEULE FOIS.
--  Le script est IDEMPOTENT : le relancer ne réécrit aucune date déjà posée.
--  Il n'AJOUTE qu'une colonne facultative et remplit celles qui sont vides.
--  Rien n'est supprimé, aucune contrainte n'est resserrée.
--
--  LE PROBLÈME QUE ÇA RÈGLE
--  ------------------------
--  L'écran « Enseignants » affichait les fiches dans l'ordre où la base les
--  rendait. Cet ordre-là n'est garanti par personne : il suit l'ordre physique
--  des lignes, celui d'une fiche MODIFIÉE change, et l'enseignant inscrit ce
--  matin pouvait donc se retrouver au milieu — ou à la fin — d'une liste de
--  cinquante cartes. La réception devait chercher celui qu'elle venait tout
--  juste de créer.
--
--  Désormais chaque fiche porte sa date de création, et la liste se lit du
--  dernier arrivé au plus ancien.
--
--  LA REPRISE DES FICHES EXISTANTES
--  --------------------------------
--  Les enseignants déjà en base n'ont jamais eu de date. On leur en pose une,
--  dans l'ordre où la table les rend AUJOURD'HUI : une seconde d'écart entre
--  deux fiches, la dernière lue recevant la plus récente. Ce n'est pas leur
--  vraie date d'inscription — elle n'a jamais été écrite nulle part — mais
--  c'est la seule ancienneté qu'on leur connaisse, et elle est désormais figée
--  au lieu de bouger à chaque modification.
-- =============================================================================


-- -----------------------------------------------------------------------------
--  1. LA COLONNE
-- -----------------------------------------------------------------------------
alter table public.teachers
  add column if not exists created_at text;

comment on column public.teachers.created_at is
  'Création de la fiche (ISO). Met les derniers arrivés en tête de la liste.';


-- -----------------------------------------------------------------------------
--  2. LA REPRISE — une date pour les fiches qui n'en ont pas
-- -----------------------------------------------------------------------------
with ordonnees as (
  select ctid,
         row_number() over (order by ctid) as rang,
         count(*)     over ()              as total
    from public.teachers
)
update public.teachers t
   set created_at = to_char(
         (now() at time zone 'utc') - ((o.total - o.rang) * interval '1 second'),
         'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  from ordonnees o
 where o.ctid = t.ctid
   and coalesce(t.created_at, '') = '';


-- >>>>>>>>>>>>>>>>>>>> update-2026-08-27-travailleurs-metiers-droits-et-tracabilite.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — LES MÉTIERS, LES DROITS D'ACCÈS ET LA SIGNATURE DES OPÉRATIONS
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter TEL QUEL dans le SQL Editor de Supabase, UNE SEULE FOIS.
--  Le script est IDEMPOTENT : le relancer ne réécrit rien de ce qui existe.
--  Il n'AJOUTE que des tables et des colonnes facultatives, et n'ASSOUPLIT
--  qu'une seule contrainte. Rien n'est supprimé.
--
--  CE QUE ÇA RÈGLE
--  ---------------
--  1. LES MÉTIERS ÉTAIENT ÉCRITS DANS LE CODE. Un travailleur ne pouvait être
--     que « réception », « agent de sécurité » ou « ménage » — une contrainte
--     de la base l'imposait. L'école emploie pourtant un chauffeur, un
--     cuisinier, un surveillant. Les métiers deviennent des LIGNES, créées et
--     supprimées depuis l'écran de création d'un travailleur.
--
--  2. LES DROITS ÉTAIENT CONSTANTS. Tout compte « réception » voyait le même
--     menu et les mêmes boutons. Chaque fiche porte désormais SES écrans
--     (`nav_keys`) et SES boutons (`action_keys`) ; un travailleur créé
--     aujourd'hui n'a AUCUN droit tant que l'administration n'a rien coché.
--
--  3. LE COMPTE DE CONNEXION ÉTAIT DEVINÉ. Il existait dès qu'un email avait
--     été tapé. Il est maintenant activé explicitement, avec son nom
--     d'utilisateur.
--
--  4. LA PAIE DES TRAVAILLEURS SE DEVINAIT DANS LES LIBELLÉS DE LA CAISSE.
--     « Ce mois est-il payé ? » se répondait en cherchant le nom de famille et
--     « 08/2026 » dans la description d'un mouvement. Deux homonymes, un
--     libellé corrigé à la main, et un mois payé repassait pour impayé. Les
--     règlements sont désormais une table à part entière, et les acomptes
--     comme les absences ne sont plus EFFACÉS au paiement : ils sont marqués
--     payés, avec le numéro du règlement qui les a retenus.
--
--  5. PERSONNE NE SAVAIT QUI AVAIT FAIT QUOI. Chaque ligne créée par
--     l'application porte maintenant le compte qui l'a écrite, son nom et son
--     rôle. C'est ce qui permet à la direction de voir, sur son tableau de
--     bord, les encaissements saisis par les travailleurs.
-- =============================================================================


-- -----------------------------------------------------------------------------
--  1. LES MÉTIERS
-- -----------------------------------------------------------------------------
create table if not exists public.worker_roles (
  id         text primary key,
  name       text not null default '',
  created_at text
);

comment on table public.worker_roles is
  'Les métiers du personnel, nommés par l''école elle-même.';

-- Les trois métiers d'origine gardent leur identifiant : les fiches déjà en
-- base pointent donc le bon métier, sans reprise.
insert into public.worker_roles (id, name, created_at) values
  ('reception', 'Réception',          '2020-01-01T00:00:00.000Z'),
  ('security',  'Agent de sécurité',  '2020-01-01T00:00:01.000Z'),
  ('menage',    'Ménage',             '2020-01-01T00:00:02.000Z')
on conflict (id) do nothing;

-- Le métier n'est plus une énumération figée : la contrainte qui n'admettait
-- que les trois valeurs d'origine tombe.
alter table public.reception_staff
  drop constraint if exists reception_staff_role_check;


-- -----------------------------------------------------------------------------
--  2. LA FICHE DU TRAVAILLEUR — compte de connexion et droits d'accès
-- -----------------------------------------------------------------------------
alter table public.reception_staff
  add column if not exists has_account boolean not null default false,
  add column if not exists username    text,
  add column if not exists nav_keys    text[],
  add column if not exists action_keys text[],
  add column if not exists created_at  text;

comment on column public.reception_staff.has_account is
  'Ce travailleur peut-il se connecter ? Activé explicitement, jamais deviné.';
comment on column public.reception_staff.nav_keys is
  'Les écrans visibles dans SA barre latérale. NULL = fiche antérieure aux '
  'droits (elle garde l''ancien menu de la réception) ; tableau vide = aucun écran.';
comment on column public.reception_staff.action_keys is
  'Les boutons qu''il voit, sous la forme « écran:action » (« students:create »).';

-- Reprise des fiches existantes : celles qui portaient déjà un email avaient,
-- de fait, un compte. On le dit explicitement plutôt que de le redeviner.
update public.reception_staff
   set has_account = true
 where has_account = false
   and coalesce(email, '') <> '';

update public.reception_staff
   set username = email
 where coalesce(username, '') = ''
   and coalesce(email, '') <> '';

-- Une date de création pour les fiches qui n'en ont pas, dans l'ordre où la
-- table les rend aujourd'hui : la liste se lit du dernier arrivé au plus ancien.
with ordonnees as (
  select ctid,
         row_number() over (order by ctid) as rang,
         count(*)     over ()              as total
    from public.reception_staff
)
update public.reception_staff r
   set created_at = to_char(
         (now() at time zone 'utc') - ((o.total - o.rang) * interval '1 second'),
         'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  from ordonnees o
 where o.ctid = r.ctid
   and coalesce(r.created_at, '') = '';


-- -----------------------------------------------------------------------------
--  3. LES RÈGLEMENTS VERSÉS AUX TRAVAILLEURS
-- -----------------------------------------------------------------------------
create table if not exists public.worker_payments (
  id          text primary key,
  worker_id   text not null references public.reception_staff (id) on delete cascade,
  kind        text not null default 'monthly',
  period_keys text[] not null default '{}',   -- « 08/2026 », « 2026-08-14 », …
  shift_ids   text[],                         -- contrat horaire : journées réglées
  gross       numeric not null default 0,
  acomptes    numeric not null default 0,
  absences    numeric not null default 0,
  net         numeric not null default 0,
  amount      numeric not null default 0,     -- ce qui est réellement sorti
  date        text not null default '',       -- YYYY-MM-DD, corrigeable
  description text,
  cash_id     text,
  created_at  text
);

comment on table public.worker_payments is
  'Un règlement versé à un travailleur : ce qu''il solde, ce qui en a été '
  'retenu, et ce qui est sorti de la caisse.';

create index if not exists idx_worker_payments_worker
  on public.worker_payments (worker_id, date desc);


-- -----------------------------------------------------------------------------
--  4. LES ACOMPTES ET LES ABSENCES DES TRAVAILLEURS
--
--  Ils étaient écrits dans `teacher_acomptes` et `teacher_absences`, dont la
--  clé étrangère exige pourtant un ENSEIGNANT. La base refusait donc la ligne :
--  une avance versée à un agent de sécurité n'était JAMAIS enregistrée, et la
--  retenue n'apparaissait nulle part sur sa paie. Il n'y a rien à reprendre —
--  aucune de ces lignes n'a jamais pu être écrite.
--
--  Ils ont désormais leur table, avec la bonne clé étrangère, et ils ne sont
--  plus EFFACÉS au règlement : ils sont marqués payés, avec le numéro du
--  règlement qui les a retenus. L'historique du travailleur garde donc trace de
--  chaque avance consentie et de chaque absence retenue.
-- -----------------------------------------------------------------------------
create table if not exists public.worker_acomptes (
  id          text primary key,
  worker_id   text not null references public.reception_staff (id) on delete cascade,
  amount      numeric not null default 0,
  description text not null default '',
  date        text not null default '',
  paid        boolean not null default false,
  payment_id  text
);

create table if not exists public.worker_absences (
  id          text primary key,
  worker_id   text not null references public.reception_staff (id) on delete cascade,
  cost        numeric not null default 0,
  description text not null default '',
  date        text not null default '',
  paid        boolean not null default false,
  payment_id  text
);

comment on table public.worker_acomptes is
  'Avances sur salaire versées aux travailleurs, retenues une fois et une seule.';
comment on table public.worker_absences is
  'Absences retenues sur la paie des travailleurs, une fois et une seule.';

create index if not exists idx_worker_acomptes_open on public.worker_acomptes (worker_id, paid);
create index if not exists idx_worker_absences_open on public.worker_absences (worker_id, paid);


-- -----------------------------------------------------------------------------
--  5. L'ALERTE DES ENCAISSEMENTS SAISIS PAR LES TRAVAILLEURS
-- -----------------------------------------------------------------------------
alter table public.payments
  add column if not exists alert_read boolean not null default false;

comment on column public.payments.alert_read is
  'L''alerte du tableau de bord a-t-elle été lue par la direction ?';

-- Tout ce qui existe déjà a été saisi avant la traçabilité : rien ne doit
-- remonter d'un coup dans la cloche de l'administration.
update public.payments set alert_read = true where alert_read = false;


-- -----------------------------------------------------------------------------
--  6. QUI A FAIT L'OPÉRATION — trois colonnes sur toutes les tables
--
--  Le nom et le rôle sont RECOPIÉS au moment de l'écriture plutôt que relus
--  plus tard : un travailleur qui quitte l'école, et dont la fiche disparaît,
--  laisse quand même un historique lisible.
-- -----------------------------------------------------------------------------
do $$
declare
  t text;
  cibles text[] := array[
    'class_categories','modules','class_groups','salles','classes','teachers',
    'worker_roles','reception_staff','parents','schedule_sessions','subscriptions',
    'students','enrollments','payments','student_charges','attendance_records',
    'absence_penalties','teacher_payments','teacher_acomptes','teacher_expenses',
    'teacher_child_debts','teacher_absences','unpaid_teacher_sessions',
    'worker_shifts','worker_acomptes','worker_absences','worker_payments',
    'free_periods','subjects','announcements',
    'expense_categories','expenses','cash_transactions','notifications',
    'coursework','independent_sessions','group_seances'
  ];
begin
  foreach t in array cibles
  loop
    execute format(
      'alter table public.%I
         add column if not exists created_by        text,
         add column if not exists created_by_name   text,
         add column if not exists created_by_role   text', t);
  end loop;
end;
$$;

-- Retrouver « tout ce qu'a fait ce compte » ne doit pas balayer la table.
create index if not exists idx_payments_author    on public.payments (created_by);
create index if not exists idx_attendance_author  on public.attendance_records (created_by);
create index if not exists idx_cash_author        on public.cash_transactions (created_by);
create index if not exists idx_charges_author     on public.student_charges (created_by);
-- La cloche du tableau de bord : les encaissements non lus, d'abord.
create index if not exists idx_payments_alert     on public.payments (alert_read, date desc);


-- -----------------------------------------------------------------------------
--  7. RLS — les deux nouvelles tables suivent la règle des autres
--     Lecture : tout compte connecté. Écriture : administration + réception.
-- -----------------------------------------------------------------------------
do $$
declare
  t text;
  nouvelles text[] := array[
    'worker_roles','worker_acomptes','worker_absences','worker_payments'
  ];
begin
  foreach t in array nouvelles
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('drop policy if exists %I on public.%I', t || '_write', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (true)',
      t || '_read', t);
    execute format(
      'create policy %I on public.%I for all to authenticated using (public.is_staff()) with check (public.is_staff())',
      t || '_write', t);
  end loop;
end;
$$;


-- -----------------------------------------------------------------------------
--  8. LES COMPTES DES TRAVAILLEURS — activés APRÈS coup, sur une fiche existante
--
--  Un travailleur créé sans compte porte un identifiant à lui (« wrk-… »). Le
--  jour où l'administration lui ouvre un accès, l'ancienne fonction
--  `admin_create_user` rendait un identifiant TOUT NEUF : il aurait fallu
--  déplacer la fiche, ses pointages, ses acomptes et ses règlements sous ce
--  nouvel identifiant. On garde donc la fiche là où elle est, et c'est le PROFIL
--  qui pointe vers elle (`entity_id`) — exactement ce que l'application lit
--  pour retrouver les droits d'un compte.
-- -----------------------------------------------------------------------------

-- Crée le compte d'une fiche DÉJÀ EN BASE, sans déplacer la fiche.
create or replace function public.admin_create_user_for(
  p_entity_id text,
  p_email     text,
  p_password  text,
  p_role      text,
  p_full_name text default '',
  p_username  text default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_staff() then
    raise exception 'NOT_ALLOWED';
  end if;
  if p_role = 'admin' and not public.is_admin() then
    raise exception 'NOT_ALLOWED';
  end if;

  return public._create_auth_user(
    p_email, p_password, p_role, p_full_name, p_username, p_entity_id);
end;
$$;

grant execute on function public.admin_create_user_for(text, text, text, text, text, text)
  to authenticated;

-- Le compte qui pilote une fiche, quand il en existe un. C'est lui qu'il faut
-- viser pour changer un mot de passe ou un email : l'identifiant de la fiche
-- n'est PAS forcément celui du compte.
create or replace function public.account_for_entity(p_entity_id text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select p.id from public.profiles p where p.entity_id = p_entity_id limit 1
$$;

grant execute on function public.account_for_entity(text) to authenticated;

-- Le nom d'utilisateur affiché sur un compte. `profiles` n'est modifiable que
-- par un administrateur ; la réception, qui gère pourtant les fiches, passe donc
-- par ici.
create or replace function public.admin_set_username(
  p_user_id  text,
  p_username text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_staff() then
    raise exception 'NOT_ALLOWED';
  end if;

  update public.profiles
     set username = nullif(trim(p_username), '')
   where id = p_user_id;
end;
$$;

grant execute on function public.admin_set_username(text, text) to authenticated;


-- >>>>>>>>>>>>>>>>>>>> update-2026-08-29-seances-libres-nominatives-et-alerte.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — LA SÉANCE LIBRE REMONTE À LA DIRECTION, ET PEUT ÊTRE NOMINATIVE
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter TEL QUEL dans le SQL Editor de Supabase, UNE SEULE FOIS.
--  Le script est IDEMPOTENT : le relancer ne change rien de plus.
--  Il n'AJOUTE qu'une colonne facultative. Rien n'est supprimé, aucune
--  contrainte n'est resserrée, aucune ligne existante n'est réécrite.
--
--  CE QUE ÇA RÈGLE
--  ---------------
--  Une séance libre saisie depuis la feuille de présence d'un groupe faisait
--  entrer de l'argent en caisse sans que personne ne le voie passer : aucun
--  reçu ne partait, et la cloche du tableau de bord ne connaissait que les
--  versements. Elle porte donc désormais, comme un versement, la marque « lue
--  par la direction » — et tant qu'elle ne l'est pas, elle remonte dans la
--  cloche, où elle s'imprime et se classe.
-- =============================================================================


-- -----------------------------------------------------------------------------
--  1. LA COLONNE
-- -----------------------------------------------------------------------------
alter table public.independent_sessions
  add column if not exists alert_read boolean not null default false;

comment on column public.independent_sessions.alert_read is
  'La direction a vu passer cette séance libre (cloche du tableau de bord). Les séances déjà en base sont considérées comme lues : elles datent d''avant l''alerte.';


-- -----------------------------------------------------------------------------
--  2. LA REPRISE — ce qui existait déjà ne réveille pas la cloche
--
--     Sans cette ligne, toutes les séances libres jamais saisies remonteraient
--     d'un coup comme « non lues » le jour du déploiement. Elles sont classées.
-- -----------------------------------------------------------------------------
update public.independent_sessions
   set alert_read = true
 where alert_read = false
   and created_at is not null
   and created_at < to_char((now() at time zone 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');


-- >>>>>>>>>>>>>>>>>>>> update-2026-09-01-emploi-de-la-scolarite-portee.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — L'ENSEIGNANT SAIT POUR QUEL COURS DE SON FILS ON LE RETIENT
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter TEL QUEL dans le SQL Editor de Supabase, UNE SEULE FOIS.
--  Le script est IDEMPOTENT : le relancer ne change rien de plus.
--  Il n'AJOUTE qu'une colonne facultative. Rien n'est supprimé, aucune
--  contrainte n'est resserrée, aucune ligne existante n'est réécrite, aucun
--  montant n'est touché.
--
--  CE QUE ÇA RÈGLE
--  ---------------
--  Quand la réception solde la scolarité d'un fils d'enseignant en la portant
--  sur le salaire de son père, la ligne écrite ne retenait que l'IDENTIFIANT de
--  l'emploi du temps crédité. Sur sa paie, le père lisait donc « Scolarité —
--  Yacine · M2 · −1 500 DA » : le montant, mais jamais LEQUEL des cours de son
--  fils il venait de payer. Un enfant inscrit à trois modules rendait la
--  retenue impossible à vérifier.
--
--  Le NOM de l'emploi du temps est désormais recopié sur la ligne, au moment où
--  elle est écrite — exactement comme un arriéré garde le nom de l'emploi qui
--  l'a produit. Un emploi du temps archivé, renommé ou repris par un autre
--  enseignant ne peut donc plus transformer la ligne de sa fiche de paie en
--  tiret.
-- =============================================================================


-- -----------------------------------------------------------------------------
--  1. LA COLONNE
-- -----------------------------------------------------------------------------
alter table public.teacher_child_debts
  add column if not exists emploi text;

comment on column public.teacher_child_debts.emploi is
  'Le NOM de l''emploi du temps crédité, recopié le jour où la somme est portée sur le père : c''est ce qu''il lit sur sa paie. NULL = ligne écrite avant cette colonne ; l''application le relit alors depuis subscription_id (teacherChildDebtEmploi).';


-- -----------------------------------------------------------------------------
--  2. LES LIGNES DÉJÀ EN BASE — VOLONTAIREMENT LAISSÉES À NULL
--
--     Elles ne perdent rien : elles portent leur `subscription_id`, et un
--     emploi du temps supprimé est ARCHIVÉ, jamais effacé. L'application relit
--     donc leur nom à l'affichage, avec exactement la même règle que partout
--     ailleurs — la classe, le module, la salle et l'enseignant assemblés
--     (`subscriptionLabel`).
--
--     Rejouer cet assemblage en SQL, avec les emplois multi-niveaux et leurs
--     groupes en jsonb, donnerait un intitulé légèrement différent de celui de
--     l'écran : deux noms pour la même chose, ce qui est pire que pas de nom du
--     tout. Le calcul reste donc du côté de l'application, à un seul endroit.
-- -----------------------------------------------------------------------------


-- >>>>>>>>>>>>>>>>>>>> update-2026-09-02-rattrapage-colonnes-et-encaissement-groupe.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — RATTRAPAGE DES COLONNES MANQUANTES + ENCAISSEMENT GROUPÉ
--  Projet : https://github.com/abdouni493/annaba-school
--
--  À exécuter TEL QUEL dans le SQL Editor de Supabase, UNE SEULE FOIS.
--  Le script est ENTIÈREMENT IDEMPOTENT : chaque instruction est un
--  « add column IF NOT EXISTS » / « create … IF NOT EXISTS ». Le relancer ne
--  réécrit rien, ne supprime rien, ne resserre aucune contrainte.
--
--  CE QUE ÇA RÈGLE
--  ---------------
--  Plusieurs écrans écrivaient dans des colonnes que la base de production
--  n'avait pas encore — les migrations correspondantes n'ayant pas toutes été
--  jouées. PostgREST répondait alors « Could not find the '…' column … in the
--  schema cache », et la ligne n'atteignait jamais la base :
--
--   * la CRÉATION D'UN ENSEIGNANT échouait sur `teachers.created_at` ;
--   * une SÉANCE LIBRE (élève de passage OU élève déjà inscrit) semblait créée
--     mais disparaissait au rechargement, faute des colonnes `school_share`,
--     `teacher_id` et `alert_read` sur `independent_sessions` — l'argent entrait
--     en caisse, la séance, elle, ne se sauvegardait pas.
--
--  Ce script remet la base au niveau attendu par le code, table par table, puis
--  demande à PostgREST de relire son schéma (dernière ligne) pour que le cache
--  cesse de chercher des colonnes qu'il vient de recevoir.
--
--  L'ENCAISSEMENT GROUPÉ DE LA MATERNELLE n'a besoin d'AUCUNE colonne nouvelle :
--  il crée simplement un versement par emploi du temps (tables déjà en place) et
--  les réunit sur un seul reçu. Rien à faire côté base pour cette fonction.
-- =============================================================================


-- -----------------------------------------------------------------------------
--  1. ENSEIGNANTS — la date de création (met les derniers arrivés en tête).
-- -----------------------------------------------------------------------------
alter table public.teachers
  add column if not exists created_at text;


-- -----------------------------------------------------------------------------
--  2. SÉANCES LIBRES — la table et toutes ses colonnes.
--
--     `create table if not exists` ne crée la table que si elle manque ; les
--     `add column if not exists` en dessous complètent une table qui existe
--     déjà mais à qui il manque une colonne. Les deux sont donc nécessaires.
-- -----------------------------------------------------------------------------
create table if not exists public.independent_sessions (
  id            text primary key,
  student_id    text references public.students (id) on delete set null,
  passager_name text,
  item_label    text not null default '',
  price         numeric not null default 0,
  school_share  numeric,
  teacher_id    text,
  date          text not null default '',
  session_id    text,
  start_time    text,
  end_time      text,
  created_at    text,
  teacher_paid  boolean not null default false,
  alert_read    boolean not null default false,
  created_by         text,
  created_by_name    text,
  created_by_role    text
);

alter table public.independent_sessions
  add column if not exists student_id    text,
  add column if not exists passager_name text,
  add column if not exists item_label    text not null default '',
  add column if not exists price         numeric not null default 0,
  add column if not exists school_share  numeric,
  add column if not exists teacher_id    text,
  add column if not exists date          text not null default '',
  add column if not exists session_id    text,
  add column if not exists start_time    text,
  add column if not exists end_time      text,
  add column if not exists created_at    text,
  add column if not exists teacher_paid  boolean not null default false,
  add column if not exists alert_read    boolean not null default false;

-- La clé étrangère de l'enseignant, posée seulement si elle manque.
do $$
begin
  if not exists (
    select 1 from information_schema.table_constraints
     where table_schema = 'public'
       and table_name   = 'independent_sessions'
       and constraint_name = 'independent_sessions_teacher_id_fkey'
  ) then
    alter table public.independent_sessions
      add constraint independent_sessions_teacher_id_fkey
      foreign key (teacher_id) references public.teachers (id) on delete set null;
  end if;
end $$;

create index if not exists idx_independent_session on public.independent_sessions (session_id);
create index if not exists idx_independent_teacher on public.independent_sessions (teacher_id);
create index if not exists idx_independent_date    on public.independent_sessions (date);


-- -----------------------------------------------------------------------------
--  3. SÉANCES LIBRES DE GROUPE — au cas où la table manque encore.
-- -----------------------------------------------------------------------------
create table if not exists public.group_seances (
  id                text primary key,
  teacher_id        text references public.teachers (id) on delete set null,
  title             text not null default '',
  description       text,
  date              text not null default '',
  start_time        text,
  end_time          text,
  students_count    integer not null default 0,
  price_per_student numeric not null default 0,
  school_per_student numeric not null default 0,
  cash_in_id        text,
  cash_out_id       text,
  created_at        text,
  created_by         text,
  created_by_name    text,
  created_by_role    text
);


-- -----------------------------------------------------------------------------
--  4. RATTRAPAGE DES AUTRES COLONNES RÉCENTES — chacune facultative.
-- -----------------------------------------------------------------------------
alter table public.students
  add column if not exists phone2                       text,
  add column if not exists school_only_subscription_ids jsonb,
  add column if not exists enrollment_level             text,
  add column if not exists enrollment_year              text,
  add column if not exists registration_due             numeric;

alter table public.schools
  add column if not exists registration_fee_scope       text,
  add column if not exists registration_fee_levels      jsonb,
  add column if not exists registration_fee_class_ids   jsonb,
  add column if not exists registration_fee_session_ids jsonb,
  add column if not exists absence_penalty_enabled      boolean,
  add column if not exists absence_penalty_since        text,
  add column if not exists absence_week_start_day       text;

alter table public.schedule_sessions
  add column if not exists class_groups jsonb,
  add column if not exists group_ids    jsonb,
  add column if not exists class_ids    jsonb,
  add column if not exists salle_ids    jsonb,
  add column if not exists day_times    jsonb,
  add column if not exists day_salles   jsonb,
  add column if not exists open_price   numeric,
  add column if not exists period_start text,
  add column if not exists period_end   text,
  add column if not exists archived_at  text;

alter table public.subscriptions
  add column if not exists archived_at text;

alter table public.payments
  add column if not exists alert_read boolean not null default false,
  add column if not exists charge_id  text,
  add column if not exists paid_from  text;

alter table public.student_charges
  add column if not exists description       text,
  add column if not exists origin            text not null default 'manual',
  add column if not exists source_payment_id text,
  add column if not exists subscription_id   text,
  add column if not exists month_code        text,
  add column if not exists paid_amount       numeric not null default 0,
  add column if not exists paid              boolean not null default false,
  add column if not exists payment_id        text,
  add column if not exists created_at        text;

alter table public.teacher_payments
  add column if not exists arrears     jsonb,
  add column if not exists child_debts jsonb,
  add column if not exists board       jsonb,
  add column if not exists cash_id     text;

alter table public.teacher_child_debts
  add column if not exists emploi text;

alter table public.unpaid_teacher_sessions
  add column if not exists payment_id text;

alter table public.reception_staff
  add column if not exists has_account boolean not null default false,
  add column if not exists username    text,
  add column if not exists nav_keys    text[],
  add column if not exists action_keys text[],
  add column if not exists hourly_rate numeric,
  add column if not exists created_at  text;


-- -----------------------------------------------------------------------------
--  5. TRAÇABILITÉ — « qui a fait l'opération » sur toutes les tables.
--     Trois colonnes texte, recopiées à l'écriture.
-- -----------------------------------------------------------------------------
do $$
declare
  t text;
  cibles text[] := array[
    'class_categories','modules','class_groups','salles','classes','teachers',
    'worker_roles','reception_staff','parents','schedule_sessions','subscriptions',
    'students','enrollments','payments','student_charges','attendance_records',
    'absence_penalties','teacher_payments','teacher_acomptes','teacher_expenses',
    'teacher_child_debts','teacher_absences','unpaid_teacher_sessions',
    'worker_shifts','worker_acomptes','worker_absences','worker_payments',
    'free_periods','subjects','announcements',
    'expense_categories','expenses','cash_transactions','notifications',
    'coursework','independent_sessions','group_seances'
  ];
begin
  foreach t in array cibles
  loop
    if exists (select 1 from information_schema.tables
                where table_schema = 'public' and table_name = t) then
      execute format(
        'alter table public.%I
           add column if not exists created_by        text,
           add column if not exists created_by_name   text,
           add column if not exists created_by_role   text', t);
    end if;
  end loop;
end;
$$;


-- -----------------------------------------------------------------------------
--  6. RELIRE LE SCHÉMA — pour que le cache de PostgREST cesse aussitôt de
--     chercher les colonnes qu'on vient de lui ajouter (sinon l'erreur « … in
--     the schema cache » persiste quelques minutes).
-- -----------------------------------------------------------------------------
notify pgrst, 'reload schema';


-- >>>>>>>>>>>>>>>>>>>> update-2026-09-03-jours-travailles-et-reimpression-paiement.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — JOURS DE TRAVAIL DES TRAVAILLEURS + FIABILITÉ DES ÉLÈVES
--  Projet : https://github.com/abdouni493/annaba-school
--
--  À exécuter TEL QUEL dans le SQL Editor de Supabase, UNE SEULE FOIS.
--  Le script est ENTIÈREMENT IDEMPOTENT : chaque instruction est un
--  « add column IF NOT EXISTS ». Le relancer ne réécrit rien, ne supprime rien.
--
--  CE QUE ÇA RÈGLE
--  ---------------
--   1. LES JOURS DE TRAVAIL D'UN TRAVAILLEUR. Un mensuel, un journalier ou un
--      demi-journalier peut désormais dire QUELS JOURS de la semaine il vient.
--      L'écran de règlement ne compte alors QUE ces journées-là : un jour de
--      repos (un vendredi, par exemple) n'est plus une journée « non payée ».
--      -> nouvelle colonne `reception_staff.work_days`.
--
--      ⚠️ IMPORTANT : sans cette colonne, l'ENREGISTREMENT D'UN TRAVAILLEUR
--      échouerait désormais (le code écrit `work_days`). Exécutez donc ce script
--      avant d'utiliser la nouvelle version.
--
--   2. LES ÉLÈVES QUI « DISPARAISSAIENT ». Un élève créé (depuis l'écran Élèves
--      ou depuis l'ouverture d'un groupe au tableau de bord) s'écrit dans des
--      colonnes que la base de production n'avait pas toujours — la ligne était
--      alors rejetée par PostgREST (« Could not find the '…' column ») et
--      l'élève disparaissait au rechargement. On remet donc, par sécurité,
--      toutes les colonnes récentes de `students` (le code réessaie désormais
--      d'écrire ce qui a échoué, mais la colonne doit exister pour aboutir).
--
--  La RÉIMPRESSION D'UN ANCIEN PAIEMENT (nouveau bouton du tableau de bord) et
--  la CORRECTION de la modification d'un enseignant n'ont besoin d'AUCUNE
--  colonne nouvelle : rien à faire en base pour elles.
-- =============================================================================


-- -----------------------------------------------------------------------------
--  1. TRAVAILLEURS — les jours de la semaine réellement travaillés.
-- -----------------------------------------------------------------------------
alter table public.reception_staff
  add column if not exists work_days text[];


-- -----------------------------------------------------------------------------
--  2. ÉLÈVES — filet de sécurité : toutes les colonnes que le code écrit.
--     (Sans effet si elles sont déjà là ; c'est ce qui garantit qu'un élève
--     créé atteint bien la base et se réaffiche correctement depuis elle.)
-- -----------------------------------------------------------------------------
alter table public.students
  add column if not exists registration_number          text,
  add column if not exists phone2                        text,
  add column if not exists is_free                       boolean not null default false,
  add column if not exists student_case                  text,
  add column if not exists free_subscription_ids         jsonb,
  add column if not exists teacher_father_id             text,
  add column if not exists case_reduction                jsonb,
  add column if not exists unpaid_teacher_ids            jsonb,
  add column if not exists school_only_subscription_ids  jsonb,
  add column if not exists enrollment_level              text,
  add column if not exists enrollment_year               text,
  add column if not exists parent_id                     text,
  add column if not exists subscription_ids              jsonb not null default '[]'::jsonb,
  add column if not exists subscription_dates            jsonb,
  add column if not exists subscription_discounts        jsonb,
  add column if not exists registration_due              numeric,
  add column if not exists created_by                    text,
  add column if not exists created_by_name               text,
  add column if not exists created_by_role               text;


-- -----------------------------------------------------------------------------
--  3. RELIRE LE SCHÉMA — pour que le cache de PostgREST cesse aussitôt de
--     chercher les colonnes qu'on vient de lui ajouter (sinon l'erreur « … in
--     the schema cache » persiste quelques minutes).
-- -----------------------------------------------------------------------------
notify pgrst, 'reload schema';


-- >>>>>>>>>>>>>>>>>>>> update-2026-09-04-seances-libres-solo-et-seances-non-facturees.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — SÉANCES LIBRES SOLO + SÉANCES SUIVIES SANS ÊTRE FACTURÉES
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter dans le SQL Editor de Supabase. Le script est IDEMPOTENT :
--  chaque instruction est un « create … if not exists » ou un « add column if
--  not exists », et la partie réparation ne corrige que ce qui est faux. Le
--  relancer ne casse rien et ne double aucun chiffre.
--
--  ---------------------------------------------------------------------------
--  CE QU'IL Y A DEDANS
--  ---------------------------------------------------------------------------
--   1. NOUVELLE TABLE `public.solo_seances` — les « séances libres solo ».
--      C'est la seule chose du lot qui EXIGE d'être exécutée : sans cette
--      table, le nouvel écran « Séances libres solo » restera vide et rien ne
--      pourra s'y enregistrer.
--
--   2. RÉPARATION (facultative mais recommandée) des présences enregistrées
--      à 0 DA alors que rien ne les offrait, et des soldes qu'elles ont
--      faussés. C'est le « 3 séances · consommé 3 000 DA » d'un emploi du
--      temps à 1 500 DA la séance.
--
--  RIEN D'AUTRE NE DEMANDE DE COLONNE. Le nom de l'emploi du temps sur la
--  fiche de paie, la liste complète des élèves (payés ET non payés) sur le bon,
--  l'alerte « avancé par l'école » qui s'éteint, les bons de séance libre
--  imprimés un par un et le retrait de « Sujets & Exercices » de la barre
--  latérale sont entièrement côté application.
-- =============================================================================


-- =============================================================================
--  PARTIE 1 — LES SÉANCES LIBRES SOLO
--
--  Troisième forme de séance ponctuelle, et la seule qui ne dépende d'AUCUN
--  emploi du temps : la réception choisit l'enseignant, la salle et les
--  horaires, désigne les élèves un par un (une fiche de l'école, ou un simple
--  nom), puis fixe le prix payé par UN élève et la part que l'école garde.
--
--      part enseignant d'un élève = prix élève − part école
--
--  `teacher_paid` porte tout le sel de la table. Tant qu'il est FAUX, la part
--  de l'enseignant est DUE et se signale en alerte — sur le tableau de bord,
--  sur la carte de l'enseignant et en haut de sa fiche. Elle ne passe JAMAIS
--  par son écran de paie mensuelle : cette séance-là n'appartient à aucun mois.
-- =============================================================================

create table if not exists public.solo_seances (
  id                 text primary key,
  teacher_id         text not null references public.teachers (id) on delete cascade,
  salle_id           text references public.salles (id) on delete set null,
  title              text not null default '',
  description        text,
  date               text not null default '',
  start_time         text not null default '',
  end_time           text not null default '',
  attendees          jsonb not null default '[]'::jsonb,   -- [{studentId?, name}]
  price_per_student  numeric not null default 0,
  school_per_student numeric not null default 0,
  teacher_paid       boolean not null default false,       -- sa part est-elle versée ?
  teacher_paid_at    text,
  cash_in_id         text,
  cash_out_id        text,
  created_at         text,
  created_by         text,
  created_by_name    text,
  created_by_role    text
);

-- Filet de sécurité si la table existait déjà dans une version antérieure.
alter table public.solo_seances
  add column if not exists salle_id           text,
  add column if not exists description        text,
  add column if not exists attendees          jsonb not null default '[]'::jsonb,
  add column if not exists teacher_paid       boolean not null default false,
  add column if not exists teacher_paid_at    text,
  add column if not exists cash_in_id         text,
  add column if not exists cash_out_id        text,
  add column if not exists created_at         text,
  add column if not exists created_by         text,
  add column if not exists created_by_name    text,
  add column if not exists created_by_role    text;

comment on table public.solo_seances is
  'Séance libre SOLO : des élèves nommés, hors de tout groupe et de tout emploi du temps. La part de l''enseignant se règle ici (teacher_paid), jamais sur sa paie mensuelle.';
comment on column public.solo_seances.attendees is
  'Les élèves de la séance : [{studentId?, name}] — studentId quand l''école a une fiche, le nom seul sinon.';
comment on column public.solo_seances.teacher_paid is
  'Faux = la part de l''enseignant est DUE : elle s''affiche en alerte sur le tableau de bord, sur sa carte et sur sa fiche jusqu''à ce qu''elle soit versée.';

create index if not exists idx_solo_seances_teacher on public.solo_seances (teacher_id);
create index if not exists idx_solo_seances_date    on public.solo_seances (date);
create index if not exists idx_solo_seances_unpaid  on public.solo_seances (teacher_paid);


-- -----------------------------------------------------------------------------
--  RLS — lecture pour tout compte connecté, écriture pour le personnel,
--  exactement comme les autres tables d'argent.
-- -----------------------------------------------------------------------------
alter table public.solo_seances enable row level security;

drop policy if exists solo_seances_read  on public.solo_seances;
drop policy if exists solo_seances_write on public.solo_seances;

create policy solo_seances_read on public.solo_seances
  for select to authenticated using (true);

create policy solo_seances_write on public.solo_seances
  for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

grant all on public.solo_seances to authenticated;


-- =============================================================================
--  PARTIE 2 — LES SÉANCES SUIVIES MAIS JAMAIS FACTURÉES
--
--  LE SYMPTÔME
--  -----------
--  Sur la feuille de présence d'un groupe, la ligne d'un élève affichait :
--
--      3/4 séance(s) · consommé 3 000 DA
--      Solde de l'emploi : 3 000 DA dus
--
--  …sur un emploi du temps à 1 500 DA la séance. Trois séances à 1 500 en
--  valent 4 500 : la ligne se contredisait elle-même.
--
--  D'OÙ ÇA VIENT
--  -------------
--  Une des trois présences avait été écrite avec un montant NUL alors que rien
--  ne l'offrait. Cela arrive pour de vrai : le créneau a été pointé avant que
--  son tarif ne soit saisi (l'abonnement valait encore 0 DA), ou la ligne a été
--  corrigée à la main depuis l'historique sans que son montant suive. Le solde
--  de l'inscription, lui, a été débité du même zéro : les deux compteurs
--  étaient d'accord entre eux, et faux tous les deux.
--
--  Une séance ne vaut zéro QUE si quelque chose l'a offerte, et la ligne le dit
--  toujours elle-même :
--     · `status = 'cancelled'`  — la séance n'a pas eu lieu ;
--     · `no_charge`             — première absence de courtoisie ;
--     · `free_period_id`        — une période portes ouvertes la couvrait ;
--     · `pre_start` / `waived_amount` — tenue avant son inscription ;
--     · élève « cas spécial » offert sur cet emploi du temps.
--
--  L'APPLICATION AFFICHE DÉJÀ LE BON CHIFFRE : elle reprend une telle séance au
--  tarif du jour. Cette réparation remet la BASE d'accord avec elle, pour que
--  les deux racontent la même histoire à tout jamais.
--
--  CE QU'ELLE NE FAIT PAS : recréer la part que ces séances devaient à
--  l'enseignant (`unpaid_teacher_sessions`). Cette part existe déjà dans
--  l'immense majorité des cas — elle est calculée depuis l'abonnement, pas
--  depuis le montant débité à l'élève — et en fabriquer de nouvelles à
--  l'aveugle risquerait de le payer deux fois. Une part réellement manquante
--  se rattrape depuis l'écran de paie, mois par mois.
--
--  ⚠️ ELLE EST FACULTATIVE. Si vous préférez ne rien réécrire, sautez-la : les
--  écrans resteront justes. Lancez alors au moins la PARTIE 2.A, qui ne modifie
--  RIEN et vous montre ce qui est concerné.
-- =============================================================================


-- -----------------------------------------------------------------------------
--  2.A — LE DIAGNOSTIC (lecture seule : rien n'est modifié)
--
--  Les présences facturables enregistrées à 0 DA sans qu'aucune gratuité ne
--  l'explique, avec le tarif qu'elles auraient dû porter.
-- -----------------------------------------------------------------------------
with tarif as (
  select a.id                         as attendance_id,
         a.student_id,
         a.session_id,
         a.occurred_at,
         a.status,
         s.registration_number,
         s.first_name || ' ' || s.last_name             as eleve,
         sub.id                                          as subscription_id,
         sub.price_per_session,
         -- « École seule » sur CET emploi : la famille ne verse que la part de
         -- l'école, donc sa séance ne coûte pas le tarif affiché.
         case
           when s.student_case = 'school_only'
            and (s.school_only_subscription_ids is null
                 or s.school_only_subscription_ids ? sub.id)
            and coalesce(sub.monthly_seances, 0) > 0
           then round(coalesce(sub.school_month_share, sub.monthly_price, 0)::numeric
                      / sub.monthly_seances, 2)
           else sub.price_per_session
         end                                             as tarif_du
    from public.attendance_records a
    join public.students      s   on s.id  = a.student_id
    join public.subscriptions sub on sub.session_id = a.session_id
   where a.status in ('present','late')          -- une VRAIE présence
     and coalesce(a.amount_deducted, 0) = 0      -- …facturée zéro
     and coalesce(a.no_charge, false) = false
     and coalesce(a.pre_start, false) = false
     and coalesce(a.waived_amount, 0) = 0
     and a.free_period_id is null
     -- Une scolarité offerte reste offerte.
     and not (coalesce(s.is_free, false) or s.student_case = 'special')
     -- Un « cas réduction » se recalcule à deux mains (école + enseignant) :
     -- on ne le touche pas ici, l'écran l'affiche déjà correctement.
     and coalesce(s.student_case, 'normal') <> 'reduction'
)
select attendance_id,
       registration_number,
       eleve,
       session_id,
       occurred_at,
       status,
       0            as montant_actuel,
       tarif_du     as montant_attendu
  from tarif
 where tarif_du > 0
 order by eleve, occurred_at;


-- -----------------------------------------------------------------------------
--  2.B — LA CORRECTION DES PRÉSENCES
--
--  Le même filtre, exactement, mais en écriture. Une remise saisie sur
--  l'inscription (ou sur la fiche de l'élève) est appliquée, comme le fait le
--  pointage lui-même.
-- -----------------------------------------------------------------------------
with tarif as (
  select a.id  as attendance_id,
         greatest(
           0,
           (case
              when s.student_case = 'school_only'
               and (s.school_only_subscription_ids is null
                    or s.school_only_subscription_ids ? sub.id)
               and coalesce(sub.monthly_seances, 0) > 0
              then round(coalesce(sub.school_month_share, sub.monthly_price, 0)::numeric
                         / sub.monthly_seances, 2)
              else sub.price_per_session
            end)
           -- la remise de l'élève sur CET emploi du temps, s'il en a une
           - coalesce(
               case
                 when coalesce(e.discount ->> 'type',
                               s.subscription_discounts -> sub.id ->> 'type') = 'percent'
                 then (case
                         when s.student_case = 'school_only'
                          and (s.school_only_subscription_ids is null
                               or s.school_only_subscription_ids ? sub.id)
                          and coalesce(sub.monthly_seances, 0) > 0
                         then round(coalesce(sub.school_month_share, sub.monthly_price, 0)::numeric
                                    / sub.monthly_seances, 2)
                         else sub.price_per_session
                       end)
                      * least(greatest(coalesce(
                          (e.discount ->> 'value')::numeric,
                          (s.subscription_discounts -> sub.id ->> 'value')::numeric, 0), 0), 100) / 100
                 else greatest(coalesce(
                        (e.discount ->> 'value')::numeric,
                        (s.subscription_discounts -> sub.id ->> 'value')::numeric, 0), 0)
               end, 0)
         ) as tarif_du
    from public.attendance_records a
    join public.students      s   on s.id  = a.student_id
    join public.subscriptions sub on sub.session_id = a.session_id
    left join public.enrollments e
           on e.student_id = a.student_id and e.subscription_id = sub.id
   where a.status in ('present','late')
     and coalesce(a.amount_deducted, 0) = 0
     and coalesce(a.no_charge, false) = false
     and coalesce(a.pre_start, false) = false
     and coalesce(a.waived_amount, 0) = 0
     and a.free_period_id is null
     and not (coalesce(s.is_free, false) or s.student_case = 'special')
     and coalesce(s.student_case, 'normal') <> 'reduction'
)
update public.attendance_records a
   set amount_deducted = t.tarif_du
  from tarif t
 where a.id = t.attendance_id
   and t.tarif_du > 0;


-- -----------------------------------------------------------------------------
--  2.C — LE RECALCUL DES SOLDES
--
--  Le solde d'une inscription n'est pas une opinion : c'est
--
--      tout ce qui a été VERSÉ dessus  −  tout ce que les présences ont DÉBITÉ
--
--  On le repose donc à partir de ce qui est réellement écrit en base, et rien
--  d'autre. Les inscriptions déjà justes ne bougent pas (le `where` les écarte).
--  LES PRÉSENCES NE SONT PAS TOUCHÉES ICI : les élèves sont bien venus au cours.
-- -----------------------------------------------------------------------------
with verse as (
  select p.student_id, p.subscription_id, sum(coalesce(p.amount_paid, 0)) as total
    from public.payments p
   where p.subscription_id is not null
   group by p.student_id, p.subscription_id
),
consomme as (
  select a.student_id, sub.id as subscription_id,
         sum(coalesce(a.amount_deducted, 0)) as total
    from public.attendance_records a
    join public.subscriptions sub on sub.session_id = a.session_id
   where a.status <> 'cancelled'
     and coalesce(a.no_charge, false) = false
   group by a.student_id, sub.id
),
cible as (
  select e.id,
         coalesce(v.total, 0) - coalesce(c.total, 0) as solde_juste
    from public.enrollments e
    left join verse    v on v.student_id = e.student_id and v.subscription_id = e.subscription_id
    left join consomme c on c.student_id = e.student_id and c.subscription_id = e.subscription_id
)
update public.enrollments e
   set balance = cible.solde_juste
  from cible
 where e.id = cible.id
   and e.balance is distinct from cible.solde_juste;


-- =============================================================================
--  PARTIE 3 — RELIRE LE SCHÉMA
--
--  Sans cela, le cache de PostgREST continue quelques minutes de dire que
--  `solo_seances` n'existe pas, et l'écran reste vide.
-- =============================================================================
notify pgrst, 'reload schema';


-- =============================================================================
--  PARTIE 4 — VÉRIFICATION (lecture seule)
-- =============================================================================
select
  (select count(*) from information_schema.tables
    where table_schema = 'public' and table_name = 'solo_seances')      as table_solo_seances_ok,   -- 1 attendue
  (select count(*) from public.solo_seances)                           as seances_solo,
  (select count(*) from public.solo_seances where teacher_paid = false) as seances_solo_a_regler,
  (select count(*)
     from public.attendance_records a
     join public.students s on s.id = a.student_id
    where a.status in ('present','late')
      and coalesce(a.amount_deducted, 0) = 0
      and coalesce(a.no_charge, false) = false
      and coalesce(a.pre_start, false) = false
      and coalesce(a.waived_amount, 0) = 0
      and a.free_period_id is null
      and not (coalesce(s.is_free, false) or s.student_case = 'special')
      and coalesce(s.student_case, 'normal') <> 'reduction')            as presences_encore_a_0_da; -- 0 attendue


-- >>>>>>>>>>>>>>>>>>>> update-2026-09-15-tarif-par-emploi-frais-inscription-et-conversion-de-cas.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — LE TARIF D'UN EMPLOI DU TEMPS, LES FRAIS D'INSCRIPTION
--  RÉCLAMÉS APRÈS COUP, ET LA BASCULE DE CAS D'UN ÉLÈVE
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter dans le SQL Editor de Supabase. Le script est IDEMPOTENT : chaque
--  instruction est un « add column if not exists » ou une réparation qui ne
--  corrige que ce qui est faux. Le relancer ne casse rien et ne double aucun
--  chiffre.
--
--  ---------------------------------------------------------------------------
--  CE QU'IL Y A DEDANS
--  ---------------------------------------------------------------------------
--   1. NOUVELLE COLONNE `students.registration_fee_assessed`.
--      C'est la seule chose du lot qui EXIGE d'être exécutée. Sans elle, un
--      élève créé sans emploi du temps ne se verra JAMAIS réclamer ses frais
--      d'inscription le jour où on lui en coche un.
--
--   2. RÉPARATION DES TARIFS INCOHÉRENTS : les emplois du temps dont le prix
--      d'une séance ne correspond plus au prix de leur mois. C'est ce qui
--      faisait facturer un prix à la feuille de présence pendant que l'écran du
--      mois en affichait un autre.
--
--   3. RÉPARATION DES PARTS ENSEIGNANT qui ne correspondent plus au partage du
--      mois (part enseignant d'une séance = (mois − part école) ÷ séances).
--
--  RIEN D'AUTRE NE DEMANDE DE COLONNE. Le tarif écrit sur UN SEUL emploi du
--  temps depuis la grille, la re-tarification des séances non encore réglées,
--  l'historique des frais supplémentaires sur la situation d'un élève, l'alerte
--  encaissable des frais d'inscription et la bascule de cas avec ses trois
--  réponses (garder / recalculer / effacer) sont entièrement côté application.
-- =============================================================================


-- =============================================================================
--  PARTIE 1 — « LES FRAIS D'INSCRIPTION LUI ONT-ILS DÉJÀ ÉTÉ RÉCLAMÉS ? »
--
--  Un élève se crée très bien SANS emploi du temps : le créneau n'est pas
--  encore ouvert, la famille hésite. Les frais d'inscription ne portent alors
--  sur rien, et l'écran de création ne réclame rien — ce qui est juste.
--
--  Mais le jour où la réception rouvre sa fiche pour lui cocher un emploi du
--  temps, ils deviennent dus. L'écran de modification restait pourtant muet :
--  la dette n'apparaissait nulle part, ni sur sa fiche, ni sur sa carte, et
--  personne ne la réclamait jamais.
--
--  Cette colonne dit si la question a DÉJÀ été posée. Tant qu'elle est fausse
--  et qu'un emploi coché entre dans le périmètre choisi par l'école, la fiche
--  réclame les frais — une fois, et une seule, puisque l'enregistrement la
--  passe à vrai.
-- =============================================================================

alter table public.students
  add column if not exists registration_fee_assessed boolean not null default false;

comment on column public.students.registration_fee_assessed is
  'Les frais d''inscription ont-ils déjà été réclamés à cet élève ? Faux = fiche créée sans emploi du temps : le premier emploi coché les déclenchera.';

-- LES FICHES DÉJÀ EN BASE. Un élève qui suit (ou a suivi) au moins un emploi du
-- temps est passé par l'écran de création AVEC ses emplois : la question lui a
-- donc été posée, et relever le tarif des frais plus tard ne doit pas le
-- rattraper. Idem pour celui qui porte déjà une dette d'inscription.
--
-- Ceux qui restent — créés sans aucun emploi du temps — gardent `false` : ce
-- sont exactement ceux pour qui la correction est faite.
update public.students
   set registration_fee_assessed = true
 where registration_fee_assessed = false
   and (
         jsonb_array_length(coalesce(subscription_ids, '[]'::jsonb)) > 0
      or coalesce(registration_due, 0) > 0
   );


-- =============================================================================
--  PARTIE 2 — LE PRIX D'UNE SÉANCE EST CELUI DU MOIS, DIVISÉ
--
--  Deux colonnes décrivaient le même tarif sans que rien ne les tienne
--  ensemble : `monthly_price` (le prix du mois) et `price_per_session` (le prix
--  d'une séance). Un mois porté de 4 800 à 6 000 DA laissait la seconde sur
--  l'ancien chiffre — la feuille de présence continuait donc de débiter
--  l'ancien prix pendant que l'écran du mois affichait le nouveau, et l'élève
--  finissait le mois en dette sans avoir manqué une seule séance.
--
--  Dès qu'un pack mensuel existe, c'est LUI qui fait foi. L'application écrit
--  désormais les deux ensemble ; cette réparation aligne ce qui est déjà en
--  base.
--
--  Les emplois du temps VENDUS À LA SÉANCE (sans pack mensuel) ne sont pas
--  concernés : leur `price_per_session` est le seul tarif qu'ils aient.
-- =============================================================================

update public.subscriptions
   set price_per_session = round((monthly_price / monthly_seances)::numeric, 2)
 where coalesce(monthly_seances, 0) > 0
   and monthly_price is not null
   and abs(
         coalesce(price_per_session, 0)
         - round((monthly_price / monthly_seances)::numeric, 2)
       ) >= 0.01;


-- =============================================================================
--  PARTIE 3 — LA PART DE L'ENSEIGNANT SUIT LE MÊME PARTAGE
--
--      part enseignant du mois   = prix du mois − part de l'école
--      part enseignant d'UNE séance = part enseignant du mois ÷ séances du mois
--
--  La colonne `teacher_per_seance` est figée à la création du tarif pour que
--  chaque règlement la lise sans rien recalculer. Un tarif corrigé sans elle la
--  laissait sur l'ancien partage : l'enseignant était payé au prix d'avant sur
--  des séances vendues au prix d'aujourd'hui.
--
--  On ne touche qu'aux lignes qui portent un partage explicite : sans
--  `school_month_share`, l'école garde tout le mois et la part enseignant vaut
--  légitimement zéro.
-- =============================================================================

update public.subscriptions
   set teacher_per_seance = round(
         (greatest(monthly_price - school_month_share, 0) / monthly_seances)::numeric, 2
       )
 where coalesce(monthly_seances, 0) > 0
   and monthly_price is not null
   and school_month_share is not null
   and abs(
         coalesce(teacher_per_seance, 0)
         - round(
             (greatest(monthly_price - school_month_share, 0) / monthly_seances)::numeric, 2
           )
       ) >= 0.01;


-- =============================================================================
--  VÉRIFICATION — à lancer après le script, pour lire ce qu'il a fait.
--
--  Les trois requêtes doivent rendre, dans l'ordre :
--   1. le nombre d'élèves à qui les frais d'inscription restent à réclamer
--      (ceux créés sans emploi du temps) ;
--   2. AUCUNE ligne : plus un seul tarif dont la séance contredit son mois ;
--   3. AUCUNE ligne : plus une seule part enseignant qui contredise le partage.
-- =============================================================================

-- 1.
-- select count(*) as eleves_sans_frais_reclames
--   from public.students
--  where registration_fee_assessed = false;

-- 2.
-- select id, session_id, price_per_session, monthly_price, monthly_seances
--   from public.subscriptions
--  where coalesce(monthly_seances, 0) > 0
--    and monthly_price is not null
--    and abs(coalesce(price_per_session, 0)
--            - round((monthly_price / monthly_seances)::numeric, 2)) >= 0.01;

-- 3.
-- select id, session_id, teacher_per_seance, monthly_price, school_month_share, monthly_seances
--   from public.subscriptions
--  where coalesce(monthly_seances, 0) > 0
--    and monthly_price is not null
--    and school_month_share is not null
--    and abs(coalesce(teacher_per_seance, 0)
--            - round((greatest(monthly_price - school_month_share, 0)
--                     / monthly_seances)::numeric, 2)) >= 0.01;


-- >>>>>>>>>>>>>>>>>>>> update-2026-09-18-reduction-par-emploi-du-temps.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — LA RÉDUCTION SE COCHE EMPLOI DU TEMPS PAR EMPLOI DU TEMPS
--  Projet : https://jehpfbupmhbnbbkzhiwr.supabase.co
--
--  À exécuter dans le SQL Editor de Supabase. Le script est IDEMPOTENT : il ne
--  contient qu'un « add column if not exists », son commentaire, et une
--  reprise FACULTATIVE des fiches déjà en base. Le relancer ne casse rien et ne
--  double aucun chiffre.
--
--  ---------------------------------------------------------------------------
--  CE QUI CHANGE
--  ---------------------------------------------------------------------------
--  Un « cas réduction » ne portait qu'UNE remise, valable sur TOUS ses emplois
--  du temps (`students.case_reduction`). Un élève qui suivait trois modules et
--  ne devait être réduit que sur un seul était donc réduit sur les trois : la
--  caisse réclamait trop peu, et les enseignants des deux autres modules
--  étaient payés moins que ce qu'ils avaient réellement gagné.
--
--  La remise se règle désormais EMPLOI DU TEMPS PAR EMPLOI DU TEMPS, comme la
--  gratuité (`free_subscription_ids`) et « école seulement »
--  (`school_only_subscription_ids`) le font déjà. À chaque emploi coché, la
--  fiche demande « réduction sur celui-ci ? » :
--
--    · NON  -> l'emploi N'EST PAS dans la table : tout s'y calcule NORMALEMENT,
--              la famille paie le tarif entier et l'enseignant touche sa part
--              entière, exactement comme pour un élève ordinaire ;
--    · OUI  -> l'emploi porte SA remise, avec SA part école et SA part
--              enseignant. L'école retire la sienne de SA part, l'enseignant
--              la sienne de LA SIENNE, et la famille ne verse que ce qui reste.
--
--  ---------------------------------------------------------------------------
--  CE QU'IL Y A DEDANS
--  ---------------------------------------------------------------------------
--   1. NOUVELLE COLONNE `students.subscription_reductions` (jsonb).
--      C'est la seule chose du lot qui EXIGE d'être exécutée. Sans elle, la
--      réduction saisie emploi par emploi ne serait jamais enregistrée : elle
--      vivrait le temps de l'écran et disparaîtrait au rechargement.
--
--   2. PARTIE 2, FACULTATIVE — la reprise des fiches déjà en base. Elle rend
--      la réduction EXPLICITE, emploi par emploi, sans changer un seul chiffre
--      facturé. L'application s'en passe très bien (voir ci-dessous) : à ne
--      lancer que si vous voulez voir tout de suite, sur chaque écran, quel
--      emploi du temps porte quelle remise.
--
--  RIEN D'AUTRE NE DEMANDE DE COLONNE. Le calcul des paiements de l'élève, la
--  part due à l'enseignant, la re-tarification des séances non encore réglées,
--  les libellés des écrans et les documents imprimés sont entièrement côté
--  application.
--
--  ---------------------------------------------------------------------------
--  LES FICHES DÉJÀ EN BASE NE CHANGENT PAS DE SENS
--  ---------------------------------------------------------------------------
--  Une colonne `subscription_reductions` À NULL veut dire « fiche d'avant » :
--  l'application retombe alors sur `case_reduction`, la remise générale, qui
--  vaut sur tous ses emplois du temps — très exactement le sens qu'elle avait.
--  Rien n'est donc à réparer, et un élève réduit hier est réduit de la même
--  façon aujourd'hui.
--
--  Une table PRÉSENTE fait foi, MÊME VIDE : `{}` veut dire « aucun emploi
--  réduit », et c'est une réponse, pas une absence de réponse. C'est ce que la
--  fiche écrit dès qu'on la rouvre — elle y recopie d'abord la remise générale
--  sur CHACUN des emplois du temps de l'élève, ceux qu'il a quittés compris
--  (leurs dettes sont nées au tarif réduit), pour que ce qui était facturé
--  hier le soit encore ; la réception retire ensuite la réduction des emplois
--  qui ne doivent plus en porter.
-- =============================================================================


-- =============================================================================
--  PARTIE 1 — LA COLONNE.  ⚠️ C'EST CELLE-CI QU'IL FAUT EXÉCUTER.
-- =============================================================================

alter table public.students
  add column if not exists subscription_reductions jsonb;

comment on column public.students.subscription_reductions is
  'Réduction PAR EMPLOI DU TEMPS : {"<subscription_id>":{type,schoolValue,teacherValue}} — un emploi absent de la table se calcule normalement (tarif entier pour la famille, part entière pour l''enseignant). NULL = fiche d''avant, pilotée par case_reduction seule ; une table présente fait foi, même vide (= aucun emploi réduit).';


-- =============================================================================
--  PARTIE 2 — REPRISE DES FICHES DÉJÀ EN BASE.  ⚠️ FACULTATIVE.
--
--  RIEN N'OBLIGE À LA LANCER. Tant que `subscription_reductions` reste à NULL,
--  l'application lit la remise générale et facture exactement comme hier.
--
--  CE QU'ELLE FAIT : pour chaque élève « réduction » qui porte encore une
--  remise générale, elle recopie cette remise sur CHACUN de ses emplois du
--  temps — ceux qu'il suit ET ceux qu'il a QUITTÉS, parce qu'une dette laissée
--  derrière lui est née au tarif réduit et que la re-tarifer au tarif plein
--  réclamerait à la famille plus qu'elle ne devait. C'est très exactement ce
--  que l'écran « Modifier l'élève » écrit quand on rouvre une fiche : le
--  script ne fait que le faire pour tout le monde d'un coup.
--
--  CE QU'ELLE CHANGE POUR L'ŒIL : la liste des élèves affiche « Réduction ·
--  N emploi(s) » au lieu d'un « Réduction » muet, et chaque emploi du temps
--  porte sa remise en toutes lettres. Aucun chiffre facturé ne bouge.
--
--  Décommentez le bloc pour l'exécuter. Il est idempotent : il ne touche que
--  les fiches dont la table est encore à NULL.
-- =============================================================================

-- update public.students s
--    set subscription_reductions = (
--          select coalesce(jsonb_object_agg(sub_id, s.case_reduction), '{}'::jsonb)
--            from (
--                   -- les emplois du temps qu'il SUIT…
--                   select value as sub_id
--                     from jsonb_array_elements_text(coalesce(s.subscription_ids, '[]'::jsonb))
--                   union
--                   -- …et ceux qu'il a QUITTÉS, qui portent peut-être une dette
--                   select e.subscription_id
--                     from public.enrollments e
--                    where e.student_id = s.id
--                 ) as suivis
--           where exists (select 1 from public.subscriptions x where x.id = suivis.sub_id)
--        )
--  where s.student_case = 'reduction'
--    and s.case_reduction is not null
--    and s.subscription_reductions is null;


-- =============================================================================
--  VÉRIFICATION — à lancer après le script, pour lire ce qu'il a fait.
--
--  Les trois requêtes rendent, dans l'ordre :
--   1. « 1 » — la colonne existe bien ;
--   2. les élèves « réduction », et d'où leur remise est lue aujourd'hui :
--      « par emploi » (la nouvelle table) ou « générale (fiche d'avant) » ;
--   3. le détail, emploi du temps par emploi du temps, des réductions
--      réellement enregistrées — une ligne par emploi réduit.
-- =============================================================================

-- 1.
-- select count(*) as colonne_reduction_par_emploi_ok
--   from information_schema.columns
--  where table_schema = 'public'
--    and table_name   = 'students'
--    and column_name  = 'subscription_reductions';

-- 2.
-- select s.registration_number,
--        s.first_name || ' ' || s.last_name as eleve,
--        case when s.subscription_reductions is null
--             then 'générale (fiche d''avant)'
--             else 'par emploi' end         as remise_lue_depuis,
--        jsonb_array_length(coalesce(s.subscription_ids, '[]'::jsonb)) as emplois_suivis,
--        coalesce((select count(*)
--                    from jsonb_object_keys(coalesce(s.subscription_reductions, '{}'::jsonb))), 0)
--                                            as emplois_reduits,
--        s.case_reduction                    as remise_generale
--   from public.students s
--  where s.student_case = 'reduction'
--  order by s.registration_number;

-- 3.
-- select s.registration_number,
--        s.first_name || ' ' || s.last_name as eleve,
--        ses.title                          as emploi_du_temps,
--        r.value ->> 'type'                 as type_remise,
--        (r.value ->> 'schoolValue')::numeric  as part_ecole,
--        (r.value ->> 'teacherValue')::numeric as part_enseignant
--   from public.students s
--   cross join lateral jsonb_each(coalesce(s.subscription_reductions, '{}'::jsonb)) as r
--   left join public.subscriptions    sub on sub.id = r.key
--   left join public.schedule_sessions ses on ses.id = sub.session_id
--  where s.student_case = 'reduction'
--  order by s.registration_number, ses.title;


-- >>>>>>>>>>>>>>>>>>>> update-2026-09-23-seance-du-jour-et-date-d-inscription.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR / RÉPARATION — 23/09/2026
--  « La séance du jour est à l'élève inscrit ce jour-là », et
--  « Le solde d'un emploi du temps, c'est ce qui y a été versé moins ce que
--    ses séances ont coûté ».
--
--  ------------------------------------------------------------------------
--  CE QUI CHANGE DANS L'APPLICATION (pour mémoire — rien à exécuter pour ça)
--  ------------------------------------------------------------------------
--  1. POINT D'ENTRÉE SUR UN EMPLOI DU TEMPS.
--     Un élève inscrit un mardi sur un emploi du temps du mardi prenait la
--     séance du jour… sauf si la réception avait DÉJÀ pointé le groupe ce
--     matin-là. Le point d'entrée se lisait alors sur « le mois que vit la
--     majorité du groupe » : ce mois venait de basculer avec le pointage, le
--     nouvel élève était poussé au mois suivant, et la séance du jour
--     n'existait plus pour lui.
--     Il se lit désormais sur le CALENDRIER de l'emploi du temps : la séance
--     tenue ce jour-là est la n-ième depuis son ouverture, et c'est celle-là
--     qu'il prend — que le groupe ait été pointé ou non.
--
--  2. DATE ET HEURE D'INSCRIPTION, saisissables et modifiables.
--     ⚠️ RETIRÉ LE 27/09/2026 — voir
--     `update-2026-09-27-retrait-heure-d-inscription.sql`, qui remplace cette
--     saisie par la règle « le JOUR, jamais l'heure » et efface la clé
--     `subscribedTime` des fiches. L'ÉTAPE 1 ci-dessous est donc caduque : son
--     commentaire de colonne est réécrit par le script du 27/09. Passez-la, et
--     enchaînez sur l'étape 2 — la réparation des soldes, elle, tient toujours.
--
--  3. SOLDE D'UN EMPLOI DU TEMPS.
--     Il se lit maintenant dans le même grand livre que les mois : les
--     versements de cet emploi, moins ce que ses séances ont coûté. Le
--     compteur `enrollments.balance` reste tenu à jour, mais ne décide plus
--     de l'affichage — une écriture qui l'avait manqué faisait dire à la même
--     ligne « Versé 2 000 DA · consommé 2 000 DA · mois clos ✅ » ET « Solde de
--     l'emploi : 2 000 DA dus ».
--
--  ------------------------------------------------------------------------
--  CE QUE CE SCRIPT FAIT
--  ------------------------------------------------------------------------
--  · ÉTAPE 1 : documente la clé `subscribedTime` (commentaire de colonne).
--  · ÉTAPE 2 : LECTURE SEULE — la liste des inscriptions dont le compteur
--              `enrollments.balance` a dérivé du grand livre, et de combien.
--  · ÉTAPE 3 : remet ce compteur d'accord avec le grand livre.
--  · ÉTAPE 4 : LECTURE SEULE — vérifie qu'il ne reste plus un seul écart.
--
--  Rien n'est effacé : ni présence, ni paiement, ni inscription. Le script est
--  IDEMPOTENT — le relancer ne change plus rien une fois l'étape 3 passée.
--  Exécutez-le dans le SQL Editor de Supabase, étape par étape, en LISANT le
--  résultat de l'étape 2 avant d'écrire.
--
--  ⚠️ L'étape 3 n'est utile QUE si l'étape 2 renvoie des lignes. Une liste
--     vide = tout est déjà d'accord, il n'y a rien à réparer.
-- =============================================================================


-- -----------------------------------------------------------------------------
--  ÉTAPE 1 — DOCUMENTER L'HEURE D'INSCRIPTION  ⚠️ CADUQUE (27/09/2026)
--
--  L'heure d'inscription a été retirée : ne lancez plus cette étape. Le script
--  `update-2026-09-27-retrait-heure-d-inscription.sql` réécrit ce commentaire
--  et efface la clé `subscribedTime` des fiches qui la portent encore.
-- -----------------------------------------------------------------------------
comment on column public.students.subscription_dates is
  'Par abonnement : {subscribedAt,subscribedTime,startDate,expiryDate,plan,joinMonthCode,joinSlotIndex} — subscribedAt/subscribedTime = le JOUR et l''HEURE de l''inscription (le jour décide de la séance rejointe) ; joinMonthCode/joinSlotIndex = le mois et la séance où l''élève entre dans le groupe';


-- -----------------------------------------------------------------------------
--  ÉTAPE 2 — QUELS COMPTEURS ONT DÉRIVÉ ? (lecture seule)
--
--  Pour chaque inscription : ce que le grand livre dit (versé − consommé) et
--  ce que la colonne `balance` porte. Seuls les ÉCARTS sont listés.
--
--  Une séance vaut zéro UNIQUEMENT si quelque chose l'a offerte, et la ligne
--  le dit elle-même (annulée, sans frais, période gratuite, avant inscription,
--  emploi offert). Le « consommé » ci-dessous suit exactement cette règle —
--  la même que celle des écrans.
-- -----------------------------------------------------------------------------
with tarif as (
  select e.id                               as enrollment_id,
         e.student_id,
         e.subscription_id,
         sub.session_id,
         s.registration_number,
         s.first_name || ' ' || s.last_name as eleve,
         ses.title                          as emploi,
         coalesce(s.student_case, 'normal')  as student_case,
         coalesce(s.is_free, false)
           or (s.student_case = 'special'
               and (s.free_subscription_ids is null
                    or s.free_subscription_ids ? sub.id))  as emploi_offert,
         -- le tarif catalogue d'UNE séance pour CET élève, « école seule »
         -- comprise, puis la remise de cette inscription
         greatest(0, round(
           (case
              when s.student_case = 'school_only'
               and (s.school_only_subscription_ids is null
                    or s.school_only_subscription_ids ? sub.id)
               and coalesce(sub.monthly_seances, 0) > 0
              then round(coalesce(sub.school_month_share, sub.monthly_price, 0)::numeric
                         / sub.monthly_seances, 2)
              else round(coalesce(
                     nullif(sub.price_per_session, 0),
                     case when coalesce(sub.monthly_seances, 0) > 0
                          then sub.monthly_price::numeric / sub.monthly_seances end,
                     0)::numeric, 2)
            end)
           - (case
                when coalesce(e.discount ->> 'type',
                              s.subscription_discounts -> sub.id ->> 'type') = 'percent'
                then (case
                        when s.student_case = 'school_only'
                         and (s.school_only_subscription_ids is null
                              or s.school_only_subscription_ids ? sub.id)
                         and coalesce(sub.monthly_seances, 0) > 0
                        then round(coalesce(sub.school_month_share, sub.monthly_price, 0)::numeric
                                   / sub.monthly_seances, 2)
                        else round(coalesce(
                               nullif(sub.price_per_session, 0),
                               case when coalesce(sub.monthly_seances, 0) > 0
                                    then sub.monthly_price::numeric / sub.monthly_seances end,
                               0)::numeric, 2)
                      end)
                     * least(greatest(coalesce((e.discount ->> 'value')::numeric,
                              (s.subscription_discounts -> sub.id ->> 'value')::numeric, 0), 0), 100) / 100
                else greatest(coalesce((e.discount ->> 'value')::numeric,
                              (s.subscription_discounts -> sub.id ->> 'value')::numeric, 0), 0)
              end), 2))                     as tarif_net
    from public.enrollments       e
    join public.students          s   on s.id   = e.student_id
    join public.subscriptions     sub on sub.id = e.subscription_id
    join public.schedule_sessions ses on ses.id = sub.session_id
),
consomme as (
  select t.enrollment_id,
         coalesce(sum(
           case
             -- la séance n'a pas eu lieu, ou elle a été délibérément offerte
             when a.status = 'cancelled'                    then 0
             when coalesce(a.no_charge, false)              then 0
             when coalesce(a.amount_deducted, 0) > 0        then a.amount_deducted
             when a.free_period_id is not null              then 0
             when coalesce(a.pre_start, false)              then 0
             when coalesce(a.waived_amount, 0) > 0          then 0
             when a.status not in ('present', 'late')       then 0
             when t.emploi_offert                           then 0
             -- un « cas réduction » se tarife à deux mains (part école + part
             -- enseignant) : on ne devine jamais son prix, on le laisse à 0
             when t.student_case = 'reduction'              then 0
             -- une présence billable restée à 0 DA vaut le tarif de l'élève
             else t.tarif_net
           end), 0) as consomme
    from tarif t
    left join public.attendance_records a
           on a.student_id = t.student_id
          and a.session_id = t.session_id
   group by t.enrollment_id
),
verse as (
  select t.enrollment_id,
         coalesce(sum(greatest(coalesce(p.amount_paid, 0), 0)), 0) as verse
    from tarif t
    left join public.payments p
           on p.student_id      = t.student_id
          and p.subscription_id = t.subscription_id
   group by t.enrollment_id
)
select t.registration_number          as n_inscription,
       t.eleve,
       t.emploi,
       v.verse                        as verse,
       c.consomme                     as consomme,
       round(v.verse - c.consomme, 2) as solde_grand_livre,
       e.balance                      as compteur_actuel,
       round(e.balance - (v.verse - c.consomme), 2) as ecart
  from tarif t
  join public.enrollments e on e.id = t.enrollment_id
  join consomme c on c.enrollment_id = t.enrollment_id
  join verse    v on v.enrollment_id = t.enrollment_id
 where round(e.balance - (v.verse - c.consomme), 2) <> 0
 order by abs(e.balance - (v.verse - c.consomme)) desc, t.emploi, t.eleve;


-- -----------------------------------------------------------------------------
--  ÉTAPE 3 — REMETTRE LE COMPTEUR D'ACCORD AVEC LE GRAND LIVRE
--
--  Exactement le même calcul qu'à l'étape 2, écrit cette fois dans
--  `enrollments.balance`. Les présences et les paiements ne sont PAS touchés :
--  seul le compteur bouge, et il ne fait que rattraper ce que les écrans
--  affichent déjà.
-- -----------------------------------------------------------------------------
with tarif as (
  select e.id as enrollment_id,
         e.student_id,
         e.subscription_id,
         sub.session_id,
         coalesce(s.student_case, 'normal')  as student_case,
         coalesce(s.is_free, false)
           or (s.student_case = 'special'
               and (s.free_subscription_ids is null
                    or s.free_subscription_ids ? sub.id))  as emploi_offert,
         greatest(0, round(
           (case
              when s.student_case = 'school_only'
               and (s.school_only_subscription_ids is null
                    or s.school_only_subscription_ids ? sub.id)
               and coalesce(sub.monthly_seances, 0) > 0
              then round(coalesce(sub.school_month_share, sub.monthly_price, 0)::numeric
                         / sub.monthly_seances, 2)
              else round(coalesce(
                     nullif(sub.price_per_session, 0),
                     case when coalesce(sub.monthly_seances, 0) > 0
                          then sub.monthly_price::numeric / sub.monthly_seances end,
                     0)::numeric, 2)
            end)
           - (case
                when coalesce(e.discount ->> 'type',
                              s.subscription_discounts -> sub.id ->> 'type') = 'percent'
                then (case
                        when s.student_case = 'school_only'
                         and (s.school_only_subscription_ids is null
                              or s.school_only_subscription_ids ? sub.id)
                         and coalesce(sub.monthly_seances, 0) > 0
                        then round(coalesce(sub.school_month_share, sub.monthly_price, 0)::numeric
                                   / sub.monthly_seances, 2)
                        else round(coalesce(
                               nullif(sub.price_per_session, 0),
                               case when coalesce(sub.monthly_seances, 0) > 0
                                    then sub.monthly_price::numeric / sub.monthly_seances end,
                               0)::numeric, 2)
                      end)
                     * least(greatest(coalesce((e.discount ->> 'value')::numeric,
                              (s.subscription_discounts -> sub.id ->> 'value')::numeric, 0), 0), 100) / 100
                else greatest(coalesce((e.discount ->> 'value')::numeric,
                              (s.subscription_discounts -> sub.id ->> 'value')::numeric, 0), 0)
              end), 2))                     as tarif_net
    from public.enrollments   e
    join public.students      s   on s.id   = e.student_id
    join public.subscriptions sub on sub.id = e.subscription_id
),
consomme as (
  select t.enrollment_id,
         coalesce(sum(
           case
             when a.status = 'cancelled'                    then 0
             when coalesce(a.no_charge, false)              then 0
             when coalesce(a.amount_deducted, 0) > 0        then a.amount_deducted
             when a.free_period_id is not null              then 0
             when coalesce(a.pre_start, false)              then 0
             when coalesce(a.waived_amount, 0) > 0          then 0
             when a.status not in ('present', 'late')       then 0
             when t.emploi_offert                           then 0
             when t.student_case = 'reduction'              then 0
             else t.tarif_net
           end), 0) as consomme
    from tarif t
    left join public.attendance_records a
           on a.student_id = t.student_id
          and a.session_id = t.session_id
   group by t.enrollment_id
),
verse as (
  select t.enrollment_id,
         coalesce(sum(greatest(coalesce(p.amount_paid, 0), 0)), 0) as verse
    from tarif t
    left join public.payments p
           on p.student_id      = t.student_id
          and p.subscription_id = t.subscription_id
   group by t.enrollment_id
),
cible as (
  select c.enrollment_id, round(v.verse - c.consomme, 2) as solde
    from consomme c
    join verse v on v.enrollment_id = c.enrollment_id
)
update public.enrollments e
   set balance = cible.solde
  from cible
 where cible.enrollment_id = e.id
   and round(e.balance - cible.solde, 2) <> 0;


-- -----------------------------------------------------------------------------
--  ÉTAPE 4 — VÉRIFICATION (lecture seule)
--
--  Relancez l'ÉTAPE 2 : elle doit désormais ne renvoyer AUCUNE ligne.
--  Le compte rapide ci-dessous dit la même chose en un chiffre.
-- -----------------------------------------------------------------------------
select count(*) as inscriptions,
       count(*) filter (where e.balance < 0) as en_dette,
       round(coalesce(sum(greatest(-e.balance, 0)), 0), 2) as total_du
  from public.enrollments e;


-- >>>>>>>>>>>>>>>>>>>> update-2026-09-27-retrait-heure-d-inscription.sql <<<<<<<<<<<<<<<<<<<<

-- =============================================================================
--  MISE À JOUR — 27/09/2026
--  Retrait de l'HEURE d'inscription. Seul le JOUR compte, et il n'est plus
--  saisi à la main.
--
--  ------------------------------------------------------------------------
--  CE QUI CHANGE DANS L'APPLICATION (pour mémoire)
--  ------------------------------------------------------------------------
--  · Les deux champs « Date d'inscription » / « Heure » de la fiche de création
--    sont RETIRÉS, ainsi que le bouton « Modifier la date » de la fiche de
--    l'élève (Voir détails ▸ Emplois du temps). La réception n'a plus rien à
--    saisir : elle coche l'emploi du temps, et c'est tout.
--  · La règle qui les remplace : le JOUR de l'inscription, et JAMAIS l'heure.
--    Un emploi du temps qui tourne de 8 h à 10 h, un élève créé à 10 h 30 et
--    coché dessus : il a suivi la séance, donc elle est à lui. Elle entre dans
--    son historique, s'affiche sur le tableau de bord et compte dans la paie de
--    l'enseignant exactement comme s'il avait été inscrit avant la sonnerie.
--    Ni l'heure de début, ni l'heure de fin du créneau n'entrent dans le calcul.
--  · Le point d'entrée continue de se lire sur le CALENDRIER de l'emploi du
--    temps (mise à jour du 23/09) : la séance tenue ce jour-là est la n-ième
--    depuis son ouverture, pointée ou non.
--  · La recherche du tableau de bord garde son curseur pendant la frappe (le
--    1er résultat portait un `autoFocus` qui le volait à chaque lettre).
--    « Entrée » ouvre le premier résultat.
--
--  ------------------------------------------------------------------------
--  CE QUE CE SCRIPT FAIT
--  ------------------------------------------------------------------------
--  L'heure vivait dans le JSONB `students.subscription_dates`, sous la clé
--  `subscribedTime` — il n'y a donc aucune colonne à supprimer, seulement cette
--  clé à retirer des fiches qui la portent.
--
--  · ÉTAPE 1 : LECTURE SEULE — combien de fiches portent encore une heure.
--  · ÉTAPE 2 : retire la clé `subscribedTime` de chaque inscription.
--  · ÉTAPE 3 : remet le commentaire de la colonne à jour.
--  · ÉTAPE 4 : LECTURE SEULE — vérifie qu'il n'en reste aucune.
--
--  Rien d'autre n'est touché : ni `subscribedAt`, ni `startDate`, ni le point
--  d'entrée (`joinMonthCode` / `joinSlotIndex`), ni les présences, ni les
--  paiements. Le script est IDEMPOTENT.
--
--  ⚠️ Si vous n'avez jamais exécuté la mise à jour du 23/09, ce script ne
--     trouvera rien à faire (aucune fiche ne porte d'heure) — et c'est normal.
-- =============================================================================


-- -----------------------------------------------------------------------------
--  ÉTAPE 1 — QUI PORTE ENCORE UNE HEURE ? (lecture seule)
-- -----------------------------------------------------------------------------
select s.registration_number                as n_inscription,
       s.first_name || ' ' || s.last_name   as eleve,
       d.key                                as subscription_id,
       d.value ->> 'subscribedAt'           as jour_d_inscription,
       d.value ->> 'subscribedTime'         as heure_a_retirer
  from public.students s
  cross join lateral jsonb_each(coalesce(s.subscription_dates, '{}'::jsonb)) as d(key, value)
 where d.value ? 'subscribedTime'
 order by s.registration_number, d.key;


-- -----------------------------------------------------------------------------
--  ÉTAPE 2 — RETIRER LA CLÉ `subscribedTime`
--
--  Chaque bloc d'inscription est reconstruit sans elle, les autres clés
--  (subscribedAt, startDate, expiryDate, plan, joinMonthCode, joinSlotIndex,
--  unsubscribedAt) restant intactes. Une fiche sans heure n'est pas réécrite.
-- -----------------------------------------------------------------------------
update public.students s
   set subscription_dates = (
         select jsonb_object_agg(d.key, d.value - 'subscribedTime')
           from jsonb_each(s.subscription_dates) as d(key, value)
       )
 where s.subscription_dates is not null
   and exists (
         select 1
           from jsonb_each(s.subscription_dates) as d(key, value)
          where d.value ? 'subscribedTime'
       );


-- -----------------------------------------------------------------------------
--  ÉTAPE 3 — REMETTRE LE COMMENTAIRE DE LA COLONNE À JOUR
-- -----------------------------------------------------------------------------
comment on column public.students.subscription_dates is
  'Par abonnement : {subscribedAt,startDate,expiryDate,plan,joinMonthCode,joinSlotIndex} — subscribedAt = le JOUR de l''inscription, jamais l''heure (il décide de la séance rejointe) ; joinMonthCode/joinSlotIndex = le mois et la séance où l''élève entre dans le groupe';


-- -----------------------------------------------------------------------------
--  ÉTAPE 4 — VÉRIFICATION (lecture seule) : doit renvoyer 0.
-- -----------------------------------------------------------------------------
select count(*) as inscriptions_portant_encore_une_heure
  from public.students s
  cross join lateral jsonb_each(coalesce(s.subscription_dates, '{}'::jsonb)) as d(key, value)
 where d.value ? 'subscribedTime';
