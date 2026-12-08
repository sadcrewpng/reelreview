# Supabase setup and deployed state

Connected project: `SaaS` (`ugqczravuraumintltvf`), region `eu-north-1`. Project status was verified as `ACTIVE_HEALTHY`.

## Database

The connected database contains `projects`, `video_versions`, `comments`, `project_members`, and `share_links`. RLS is enabled on all five tables. Owner policies protect project management. Authenticated members can read projects, video versions, and comments based on membership. Contractors can add video versions only when `can_upload` is enabled. Guest users do not receive direct Data API access.

`share_links` stores only SHA 256 hashes of random 256 bit tokens, along with role permissions, expiration, revocation time, and creator. The raw token is returned once when the owner creates the link.

## Storage

Private bucket: `reelreview-videos`. Maximum file size: 50 MiB. Allowed types: MP4, QuickTime/MOV, WebM, and Matroska/MKV. RLS policies permit owners and authorized project members to read objects, and owners or upload enabled contractors to upload. Guest playback and uploads are mediated through signed URLs issued by the Edge Function.

## Edge Function

Function: `reelreview-api`. It is deployed with platform JWT verification disabled because it supports two caller types. Owner only actions validate the incoming Supabase Auth JWT with `auth.getUser()`. Guest actions validate a 64 character hex share token, hash it, check expiry and revocation, and enforce the stored permissions. The function uses server side secret keys only.

Supported actions: `create_link`, `revoke_link`, `get_review`, `add_comment`, `approve`, `create_upload_url`, and `register_version`.

## Frontend settings

`config.js` contains the project URL and the publishable key. The publishable key is intended for browser applications. Database and Storage access remains subject to RLS. Do not add `SUPABASE_SECRET_KEYS`, `service_role`, or any other server side key to this repository.

## Deploying the function from the CLI

The deployed function source is in `supabase/functions/reelreview-api/index.ts`. The function configuration is in `supabase/config.toml`. Use a current Supabase CLI and run `supabase functions deploy reelreview-api --project-ref ugqczravuraumintltvf` after linking the project. The database migrations are versioned in `supabase/migrations/`.

## Known limits and production checks

- Video files are limited to 50 MiB by the current bucket configuration.
- Uploads are signed but not resumable.
- The dashboard can create and revoke share links, but it does not yet provide a full email invitation or participant management workflow.
- Run a complete role based test using a sample owner, client link, and contractor link before storing confidential client material.
- Confirm Netlify deploy completion and the final site URL in the Netlify dashboard.