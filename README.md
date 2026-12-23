# Dine Craft demo
Plain HTML, CSS and JavaScript. No install or build step. Internet is needed for fonts, QR and PDF libraries.

## Run
Unzip and open index.html, or run `npx serve .`

## Deploy to Vercel
Upload the folder to a GitHub repo, import it in Vercel, framework "Other" (vercel.json sets the build command). Then set Admin > Settings > Deployed site URL.

## Current limits
Data lives in this browser's LocalStorage. Orders from a customer's phone do NOT reach your laptop; that needs a backend (e.g. Supabase). Demo the full flow on one device with two tabs.
Staff confirm payments by hand. There is no login, so anyone can open the staff screens. Sessions and assignment work within one browser only.

## Check before showing
Menu transcribed from a Hotel Tulips Grand takeaway menu that looks about 5 years old. Where one price is printed for a group, it is applied to every item in that group. Verify all prices. Tax defaults to 5%. Phone numbers on the menu were cut off and are not included.

## Logins (sample only, checked in the browser, not secure)
Admin: admin / admin123. Waiters: rahul / rahul123, ravi / ravi123, kiran / kiran123.

## QR codes
Deploy first. QR codes use, in order: Settings > Deployed site URL, the PUBLIC_URL environment variable in Vercel, then the site's own https address. Use the production domain (preview deployments may require a Vercel login). Print only after scanning each code with a phone.
Each phone keeps its own data: a phone order does not appear on another device, and waiters logged in elsewhere cannot be assigned to it.
