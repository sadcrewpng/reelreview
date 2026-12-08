-- ReelReview access model and private video storage.
-- Guest share tokens are stored as SHA-256 hashes only. Public access is
-- intentionally not granted to the underlying tables or Storage bucket.

create table if not exists public.project_members (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('client', 'contractor')),
  can_comment boolean not null default true,
  can_upload boolean not null default false,
  can_approve boolean not null default false,
  invited_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint project_members_project_user_key unique (project_id, user_id),
  constraint project_members_upload_role_check check (not can_upload or role = 'contractor')
);

create table if not exists public.share_links (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  role text not null check (role in ('client', 'contractor')),
  can_comment boolean not null default true,
  can_upload boolean not null default false,
  can_approve boolean not null default false,
  label text,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  constraint share_links_upload_role_check check (not can_upload or role = 'contractor')
);

alter table public.project_members enable row level security;
alter table public.share_links enable row level security;

grant select, insert, update, delete on public.project_members to authenticated;
grant select, insert, update, delete on public.share_links to authenticated;
revoke all on public.project_members, public.share_links from anon;

create policy "owners can manage project members"
on public.project_members
for all
to authenticated
using (
  exists (
    select 1
    from public.projects p
    where p.id = project_members.project_id
      and p.owner_id = (select auth.uid())
  )
)
with check (
  exists (
    select 1
    from public.projects p
    where p.id = project_members.project_id
      and p.owner_id = (select auth.uid())
  )
);

create policy "members can view their own membership"
on public.project_members
for select
to authenticated
using (user_id = (select auth.uid()));

create policy "owners can manage project share links"
on public.share_links
for all
to authenticated
using (
  exists (
    select 1
    from public.projects p
    where p.id = share_links.project_id
      and p.owner_id = (select auth.uid())
  )
)
with check (
  exists (
    select 1
    from public.projects p
    where p.id = share_links.project_id
      and p.owner_id = (select auth.uid())
  )
);

create policy "project members can view projects"
on public.projects
for select
to authenticated
using (
  exists (
    select 1
    from public.project_members pm
    where pm.project_id = projects.id
      and pm.user_id = (select auth.uid())
  )
);

create policy "project members can view video versions"
on public.video_versions
for select
to authenticated
using (
  exists (
    select 1
    from public.project_members pm
    where pm.project_id = video_versions.project_id
      and pm.user_id = (select auth.uid())
  )
);

create policy "contractors with upload permission can add versions"
on public.video_versions
for insert
to authenticated
with check (
  exists (
    select 1
    from public.project_members pm
    where pm.project_id = video_versions.project_id
      and pm.user_id = (select auth.uid())
      and pm.role = 'contractor'
      and pm.can_upload
  )
);

create policy "project members can view comments"
on public.comments
for select
to authenticated
using (
  exists (
    select 1
    from public.project_members pm
    where pm.project_id = comments.project_id
      and pm.user_id = (select auth.uid())
  )
);

create policy "members with comment permission can add comments"
on public.comments
for insert
to authenticated
with check (
  (author_id is null or author_id = (select auth.uid()))
  and exists (
    select 1
    from public.project_members pm
    where pm.project_id = comments.project_id
      and pm.user_id = (select auth.uid())
      and pm.can_comment
  )
);

alter table public.comments
  add column if not exists author_name text
  check (author_name is null or char_length(author_name) <= 80);

create index if not exists projects_owner_id_idx
  on public.projects(owner_id);
create index if not exists video_versions_project_id_idx
  on public.video_versions(project_id);
create index if not exists comments_project_id_idx
  on public.comments(project_id);
create index if not exists comments_video_version_id_idx
  on public.comments(video_version_id);
create index if not exists comments_author_id_idx
  on public.comments(author_id);
create index if not exists project_members_user_id_idx
  on public.project_members(user_id);
create index if not exists share_links_project_id_idx
  on public.share_links(project_id);
create index if not exists share_links_active_expiry_idx
  on public.share_links(expires_at)
  where revoked_at is null;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'reelreview-videos',
  'reelreview-videos',
  false,
  52428800,
  array['video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska']
)
on conflict (id) do nothing;

create policy "project owners and members can read private videos"
on storage.objects
for select
to authenticated
using (
  bucket_id = 'reelreview-videos'
  and exists (
    select 1
    from public.projects p
    where p.id::text = (storage.foldername(name))[1]
      and (
        p.owner_id = (select auth.uid())
        or exists (
          select 1
          from public.project_members pm
          where pm.project_id = p.id
            and pm.user_id = (select auth.uid())
        )
      )
  )
);

create policy "owners and upload-enabled contractors can upload private videos"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'reelreview-videos'
  and exists (
    select 1
    from public.projects p
    where p.id::text = (storage.foldername(name))[1]
      and (
        p.owner_id = (select auth.uid())
        or exists (
          select 1
          from public.project_members pm
          where pm.project_id = p.id
            and pm.user_id = (select auth.uid())
            and pm.role = 'contractor'
            and pm.can_upload
        )
      )
  )
);
