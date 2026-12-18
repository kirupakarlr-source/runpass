# Skill: troubleshooting (symptom → cause → fix)

| Symptom | Likely cause | Fix |
|---|---|---|
| Certificate or QR picture blank/white (hosted) | Design image fetched as raw private URL, or no font available to the renderer | Fixed in code (server-side embed + bundled fonts); if seen again, check Vercel function logs for `[print] design fetch failed` and confirm Blob connection |
| Saved QR has no name / no code line | Latin shaping font missing (hosted containers have no system fonts) | Bundled Inter fallback (code); if seen, check `server/fonts/` is deployed (`includeFiles` in vercel.json) |
| Ad/scratch/product thumbnails broken (403 in devtools) | Raw private Blob URL in an `<img>` | Route through `/api/…/image` endpoints (presigned); grep for stored-image values used directly as `src` |
| "Forbidden for X accounts" banner over a working page | Another portal took the shared session cookie in the same browser (pre per-portal-cookie builds), or a genuine role mismatch | Current builds use per-portal cookies + session recheck; ask the user to refresh — a persistent case means the page's API really is for another portal |
| Logged into Admin but Vendor page says log in (or vice versa) | Same browser, same portal cookie overwritten by a second account of the *same* portal | Per-portal cookies allow all three portals at once; two accounts of the same portal still need separate browser profiles/incognito |
| Registration/API returns 402 or 503 quota errors | Supabase free egress/compute quota exhausted, or project paused | Dashboard → check egress/compute; unpause project; see capacity.md tuning (TTL, poll intervals) |
| Everything 404s on Vercel (`/api/...` NOT_FOUND) | Frontend-only deployment (API not deployed) | Redeploy with the repo root as project root; `api/index.ts` must build (docs/deployment-vercel.md) |
| Admin updates lag after scans | Cross-instance document version-check TTL (≤ `POSTGRES_CHECK_TTL_MS`) + 5–10s polls | Expected bound; lower the TTL env if freshness matters more than egress (capacity.md trade-off) |
| Field drag/resize "doesn't save" | Value outside server `TEMPLATE_LIMITS` (client now clamps — old builds failed the whole save) | Update/deploy; check the red Printer-section error for the exact limit |
| Print jobs stuck PENDING | Agent offline/key mismatch, printer role mismatch, or paused printing | Admin → Printer: agent status, key hint, printer role vs label kind, unpause |
| Print sends but outcome unknown (FAILED "not confirmed") | Agent lost contact after sending | Inspect the physical printer first; use Retry/Reprint manually — never auto-reprint |
| Phone camera won't open (local mode) | Not HTTPS, cert not accepted, or different Wi-Fi | Use the printed `https://…:5443` link on the same Wi-Fi; accept the warning once |
| Supabase project "paused" on event morning | Free project idle >1 week | Dashboard → restore/unpause, then open the app once to wake compute before doors open |
