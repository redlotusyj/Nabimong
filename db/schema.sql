-- 나비몽 데이터베이스. Supabase의 SQL Editor에 통째로 붙여 넣고 한 번 실행한다.
-- 여러 번 실행해도 기존 기록은 지워지지 않는다. 맥에서 켤 때는 자동으로 적용된다.

create table if not exists users (
  id integer generated always as identity primary key,
  email text not null unique,
  password_hash text, -- Google로만 가입했으면 없다.
  google_sub text unique,
  created_at timestamptz not null default now()
);

-- 마치지 않은 가입/비밀번호 재설정 요청. 인증번호를 확인하고(verified) 마지막 단계까지 끝내야 users에 반영된다.
-- google은 Google에서 본인 확인을 마치고 약관 동의를 기다리는 가입이다.
create table if not exists pending (
  token_hash text primary key,
  purpose text not null check (purpose in ('signup', 'reset', 'google')),
  email text not null,
  google_sub text,
  code_hash text,
  attempts integer not null default 0,
  verified boolean not null default false,
  expires_at timestamptz not null
);

create table if not exists sessions (
  token_hash text primary key,
  user_id integer not null references users(id) on delete cascade,
  expires_at timestamptz not null
);
create index if not exists sessions_by_user on sessions (user_id);

-- 로그인·메일 발송 횟수 제한. 서버가 여러 대로 늘어나도 함께 세도록 DB에 둔다.
create table if not exists rate_limits (
  key text primary key,
  count integer not null,
  resets_at timestamptz not null
);

create table if not exists dreams (
  id integer generated always as identity primary key,
  user_id integer not null references users(id) on delete cascade,
  date text not null,
  kind text not null check (kind in ('good', 'normal', 'nightmare')),
  content text not null,
  mood integer check (mood between 1 and 5),
  body integer check (body between 1 and 5),
  condition_note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists dreams_by_date on dreams (user_id, date);

create table if not exists dream_tags (
  dream_id integer not null references dreams(id) on delete cascade,
  position integer not null,
  tag text not null,
  primary key (dream_id, position)
);

create table if not exists images (
  id text primary key,
  user_id integer not null references users(id) on delete cascade,
  dream_id integer references dreams(id) on delete cascade,
  position integer not null default 0,
  mime text not null,
  data bytea not null,
  created_at timestamptz not null default now()
);
create index if not exists images_by_dream on images (dream_id);
create index if not exists images_by_user on images (user_id);

-- 2026-12-30 이전에 만든 DB를 지금 모양으로 맞춘다.
alter table users alter column password_hash drop not null;
alter table users add column if not exists google_sub text unique;
alter table pending add column if not exists google_sub text;
alter table pending add column if not exists verified boolean not null default false;
alter table pending alter column code_hash drop not null;
alter table pending drop column if exists password_hash;
alter table pending drop constraint if exists pending_purpose_check;
alter table pending add constraint pending_purpose_check check (purpose in ('signup', 'reset', 'google'));

-- Supabase는 테이블을 공개 API로도 열어 준다. 규칙 없이 RLS만 켜면 그 길은 모두 막히고,
-- DB 비밀번호로 접속하는 나비몽 서버만 읽고 쓸 수 있다.
alter table users enable row level security;
alter table pending enable row level security;
alter table sessions enable row level security;
alter table rate_limits enable row level security;
alter table dreams enable row level security;
alter table dream_tags enable row level security;
alter table images enable row level security;
