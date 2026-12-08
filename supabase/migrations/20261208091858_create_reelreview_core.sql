create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  client_name text,
  status text not null default 'review'
    check (status in ('draft', 'review', 'approved')),
  created_at timestamptz not null default now()
);

create table if not exists public.video_versions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  storage_path text not null,
  version_number integer not null check (version_number > 0),
  duration_seconds numeric,
  created_at timestamptz not null default now()
);

create table if not exists public.comments (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  video_version_id uuid references public.video_versions(id) on delete set null,
  author_id uuid references auth.users(id) on delete set null,
  time_seconds numeric not null check (time_seconds >= 0),
  body text not null,
  status text not null default 'open'
    check (status in ('open', 'in_progress', 'done')),
  created_at timestamptz not null default now()
);

alter table public.projects enable row level security;
alter table public.video_versions enable row level security;
alter table public.comments enable row level security;

grant select, insert, update, delete on public.projects to authenticated;
grant select, insert, update, delete on public.video_versions to authenticated;
grant select, insert, update, delete on public.comments to authenticated;
revoke all on public.projects, public.video_versions, public.comments from anon;

create policy "owners can manage projects"
on public.projects for all to authenticated
using (owner_id = (select auth.uid()))
with check (owner_id = (select auth.uid()));

create policy "project owners can manage versions"
on public.video_versions for all to authenticated
using (exists (
  select 1 from public.projects p
  where p.id = video_versions.project_id and p.owner_id = (select auth.uid())
))
with check (exists (
  select 1 from public.projects p
  where p.id = video_versions.project_id and p.owner_id = (select auth.uid())
));

create policy "project owners can manage comments"
on public.comments for all to authenticated
using (exists (
  select 1 from public.projects p
  where p.id = comments.project_id and p.owner_id = (select auth.uid())
))
with check (exists (
  select 1 from public.projects p
  where p.id = comments.project_id and p.owner_id = (select auth.uid())
));