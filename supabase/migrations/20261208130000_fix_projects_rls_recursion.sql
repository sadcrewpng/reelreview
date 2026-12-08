-- Break the projects <-> project_members RLS policy cycle.
-- SECURITY DEFINER lets this narrowly scoped membership check read project_members
-- without recursively invoking that table's RLS policies.
create or replace function public.is_project_member(p_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.project_members pm
    where pm.project_id = p_project_id
      and pm.user_id = (select auth.uid())
  );
$$;

revoke all on function public.is_project_member(uuid) from public;
revoke all on function public.is_project_member(uuid) from anon;
grant execute on function public.is_project_member(uuid) to authenticated;

drop policy if exists "owners and members can view projects" on public.projects;
create policy "owners and members can view projects"
on public.projects for select to authenticated
using (
  owner_id = (select auth.uid())
  or public.is_project_member(id)
);
