-- Consolidate permissive RLS rules while keeping owner and member scopes distinct.
drop policy if exists "owners can manage project members" on public.project_members;
drop policy if exists "members can view their own membership" on public.project_members;
create policy "members and owners can view membership"
on public.project_members for select to authenticated
using (
  user_id = (select auth.uid())
  or exists (
    select 1 from public.projects p
    where p.id = project_members.project_id and p.owner_id = (select auth.uid())
  )
);
create policy "owners can add project members"
on public.project_members for insert to authenticated
with check (exists (
  select 1 from public.projects p
  where p.id = project_members.project_id and p.owner_id = (select auth.uid())
));
create policy "owners can update project members"
on public.project_members for update to authenticated
using (exists (
  select 1 from public.projects p
  where p.id = project_members.project_id and p.owner_id = (select auth.uid())
))
with check (exists (
  select 1 from public.projects p
  where p.id = project_members.project_id and p.owner_id = (select auth.uid())
));
create policy "owners can delete project members"
on public.project_members for delete to authenticated
using (exists (
  select 1 from public.projects p
  where p.id = project_members.project_id and p.owner_id = (select auth.uid())
));

drop policy if exists "owners can manage projects" on public.projects;
drop policy if exists "project members can view projects" on public.projects;
create policy "owners and members can view projects"
on public.projects for select to authenticated
using (
  owner_id = (select auth.uid())
  or exists (
    select 1 from public.project_members pm
    where pm.project_id = projects.id and pm.user_id = (select auth.uid())
  )
);
create policy "owners can create projects"
on public.projects for insert to authenticated
with check (owner_id = (select auth.uid()));
create policy "owners can update projects"
on public.projects for update to authenticated
using (owner_id = (select auth.uid()))
with check (owner_id = (select auth.uid()));
create policy "owners can delete projects"
on public.projects for delete to authenticated
using (owner_id = (select auth.uid()));

drop policy if exists "project owners can manage comments" on public.comments;
drop policy if exists "project members can view comments" on public.comments;
drop policy if exists "members with comment permission can add comments" on public.comments;
create policy "owners and members can view comments"
on public.comments for select to authenticated
using (
  exists (
    select 1 from public.projects p
    where p.id = comments.project_id and p.owner_id = (select auth.uid())
  )
  or exists (
    select 1 from public.project_members pm
    where pm.project_id = comments.project_id and pm.user_id = (select auth.uid())
  )
);
create policy "owners and permitted members can add comments"
on public.comments for insert to authenticated
with check (
  (author_id is null or author_id = (select auth.uid()))
  and (
    exists (
      select 1 from public.projects p
      where p.id = comments.project_id and p.owner_id = (select auth.uid())
    )
    or exists (
      select 1 from public.project_members pm
      where pm.project_id = comments.project_id
        and pm.user_id = (select auth.uid()) and pm.can_comment
    )
  )
);
create policy "owners can update comments"
on public.comments for update to authenticated
using (exists (
  select 1 from public.projects p
  where p.id = comments.project_id and p.owner_id = (select auth.uid())
))
with check (exists (
  select 1 from public.projects p
  where p.id = comments.project_id and p.owner_id = (select auth.uid())
));
create policy "owners can delete comments"
on public.comments for delete to authenticated
using (exists (
  select 1 from public.projects p
  where p.id = comments.project_id and p.owner_id = (select auth.uid())
));

drop policy if exists "project owners can manage versions" on public.video_versions;
drop policy if exists "project members can view video versions" on public.video_versions;
drop policy if exists "contractors with upload permission can add versions" on public.video_versions;
create policy "owners and members can view video versions"
on public.video_versions for select to authenticated
using (
  exists (
    select 1 from public.projects p
    where p.id = video_versions.project_id and p.owner_id = (select auth.uid())
  )
  or exists (
    select 1 from public.project_members pm
    where pm.project_id = video_versions.project_id and pm.user_id = (select auth.uid())
  )
);
create policy "owners and upload enabled contractors can add versions"
on public.video_versions for insert to authenticated
with check (
  exists (
    select 1 from public.projects p
    where p.id = video_versions.project_id and p.owner_id = (select auth.uid())
  )
  or exists (
    select 1 from public.project_members pm
    where pm.project_id = video_versions.project_id
      and pm.user_id = (select auth.uid())
      and pm.role = 'contractor' and pm.can_upload
  )
);
create policy "owners can update video versions"
on public.video_versions for update to authenticated
using (exists (
  select 1 from public.projects p
  where p.id = video_versions.project_id and p.owner_id = (select auth.uid())
))
with check (exists (
  select 1 from public.projects p
  where p.id = video_versions.project_id and p.owner_id = (select auth.uid())
));
create policy "owners can delete video versions"
on public.video_versions for delete to authenticated
using (exists (
  select 1 from public.projects p
  where p.id = video_versions.project_id and p.owner_id = (select auth.uid())
));

create index if not exists project_members_invited_by_idx on public.project_members(invited_by);
create index if not exists share_links_created_by_idx on public.share_links(created_by);