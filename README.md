# ReelReview

ReelReview is a static web application for reviewing short videos with timestamped comments, private review links, and version approvals. The frontend is hosted as static files and uses Supabase Auth, Postgres, private Storage, and one Edge Function for guest links.

## Current implementation

- Owner registration and sign in through Supabase Auth.
- Project creation and owner dashboard.
- Separate private links for clients and contractors. Links use random 256 bit tokens, only SHA 256 token hashes are stored in Postgres, and owners can revoke links.
- Link expiration is configurable by the API from 1 to 720 hours. The interface currently creates links for 168 hours.
- Clients can leave timestamped comments and approve a project when the link has approval permission.
- Contractors can upload a new video version when the link has upload permission.
- Videos are stored in the private `reelreview-videos` bucket. The configured maximum file size is 50 MiB. Playback uses short lived signed URLs.

## Repository structure

- `index.html`, `styles.css`, `app.js`: static frontend.
- `config.js`: public Supabase URL and publishable key. This key is designed for browser use; access is controlled by RLS and the Edge Function.
- `netlify.toml`: Netlify static publish settings and response headers.
- `supabase/config.toml`: Edge Function deployment configuration.
- `supabase/functions/reelreview-api/index.ts`: guest review API and owner link management.
- `supabase/migrations/`: schema and RLS migrations matching the migrations already applied to the connected database.

## Local preview

Because the JavaScript entrypoint is an ES module and loads Supabase JS from a CDN, serve the project through a local HTTP server rather than opening the HTML file directly. For example: `python -m http.server 8080`, then open `http://localhost:8080`.

## Netlify

Connect this GitHub repository to Netlify. The `netlify.toml` file sets the publish directory to the repository root and does not require a build command. Every push to the connected deployment branch should trigger a new static deploy. Check the Netlify Deploys page to confirm the actual deployment status and the public URL.

## Current limits

The current upload limit is 50 MiB per video, matching the configured Supabase Free bucket limit. Uploads use signed upload URLs but are not yet resumable. The interface displays the latest uploaded version; previous versions remain stored in the database and bucket. Email based invitations and full participant management are not yet exposed in the dashboard. The prototype should be tested with non confidential sample videos before production client use.

Never place a Supabase secret key or service role key in `config.js`, browser code, or GitHub. Only the publishable key belongs in the frontend.