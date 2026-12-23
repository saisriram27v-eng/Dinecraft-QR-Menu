# Dine Craft

This is a static Dine Craft frontend. It requires a **dedicated Dine Craft Supabase project**; it must not be configured with a School ERP project.

## Supabase setup
1. Create a new Supabase project for Dine Craft.
2. Enable Email/Password auth and enable Anonymous sign-ins in Authentication > Providers.
3. Run `supabase/dine-craft.sql` in the SQL editor.
4. In Supabase, create waiters and admins through Authentication. After creating each user, set `profiles.role` to `waiter` or `admin` (the trigger initially creates customers). Give staff unique email addresses and strong passwords.
5. Add restaurant tables and seed menu items (or use the existing static menu fallback). The SQL creates the `dine-craft` restaurant.
6. Set public Site URL and redirect URLs appropriately.

## Frontend configuration
Set `window.SUPABASE_URL` and `window.SUPABASE_ANON_KEY` in `env.js`, or set `SUPABASE_URL` and `SUPABASE_ANON_KEY` Vercel environment variables. `SUPABASE_ANON_KEY` is public by design; never put the service-role key in frontend code or environment variables exposed to builds.

For Vercel:
1. Import this folder separately (do not use/import the School ERP project).
2. Set framework/preset to Other and both public environment variables.
3. Deploy. `node env.js` generates the browser configuration.
4. Configure clean routes as shown in `vercel.json`.

Routes:
- `/r/dine-craft/table/:tableId`
- `/staff/waiter/login`
- `/staff/admin/login`

## Security model
Frontend route checks are not security boundaries. Supabase Row Level Security (RLS) policies enforce the role model:
- customers can insert/read their own orders and order items only;
- waiters can read/update only assigned orders;
- admins can manage application data and all orders;
- staff routes require Supabase-authenticated accounts and profile roles.

Staff passwords and all secrets are stored in Supabase, not in this repository. Customer mobile/name data is protected and should not be logged or embedded in URLs.

## Local run
Configure `env.js`, serve the folder with any static server (for example `npx serve .`), and use a server that rewrites SPA routes to `index.html`.

## Verification
Test on separate browsers/devices:
1. customer QR opens only customer UI and asks name/mobile;
2. customer cannot open staff routes or see staff/admin data;
3. waiter login sees only assigned orders;
4. admin login sees administrative data;
5. placing an order appears in realtime on other authorized devices;
6. direct URL/role checks and RLS policies with Supabase access logs.
