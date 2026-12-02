# rezcord.shelf

A self-hosted viewer for your Discogs vinyl collection and wishlist, built for phones held upright.

- **3D shelf:** swipe through HD covers; the record slides out of its sleeve.
- **List view:** a quick, plain list with an A–Z index. Switch between the two in the ••• menu.
- **Album sheet:** tracklist with Spotify and YouTube links, plus a listen log.
- **Wishlist:** amber instead of red, with live Discogs marketplace prices and a link to buy.
- **Dashboard** (••• → Dashboard): stats and charts, editing listens, and picking a different cover.

## Guests and admins

Everyone who opens rezcord.shelf is a **guest**: they can browse everything, see the party queue and the dashboard stats, and **request** records. Guests never see a sign-in prompt.

**Admins** sign in from the ••• menu. They can also log listens (with a quick Undo), manage the queue, change covers and sync with Discogs. Admin accounts live in `.env`:

```
ADMIN_USERS=you:a-long-password,brother:another-password
```

Sign-in is remembered on each device for a year. If `ADMIN_USERS` is empty, everyone gets admin rights.

## Party queue

Guests tap **Request** under a record. If that record is already queued, the request count goes up instead of adding a duplicate, and the guest has 3 minutes to undo their own request. Admins open the queue (the button next to search) and can:

- **Played:** removes the record from the queue and logs a listen.
- **✕:** removes it without logging a listen.
- **Clear:** empties the whole queue.

## Configuration

Settings are environment variables:

| Variable | What it does |
|---|---|
| `DISCOGS_USERNAME` | your Discogs username; leave empty for demo mode with made-up records |
| `DISCOGS_TOKEN` | personal access token (Discogs → Settings → Developers → *Generate new token*) |
| `ADMIN_USERS` | admin sign-ins, `name:password,name2:password2`; empty = everyone is an admin |
| `TRUST_PROXY` | `1` when running behind a reverse proxy, so real client IPs and HTTPS are recognised |
| `SYNC_INTERVAL_HOURS` | how often to re-sync with Discogs (default 12) |

The app listens on port 8080 and keeps everything in `/data`.

## Your data

Everything is stored in `/data`. Mount a volume there so it survives updates.

| File | What it is | Safe to delete? |
|---|---|---|
| `listens.json` | your listen log | **no**: back it up (or use Dashboard → Listens → Export) |
| `queue.json` | the party queue | yes |
| `art.json` | cover matches and your manual cover picks | yes, but you lose your picks |
| `masters.json` | original release years | yes, rebuilt automatically |
| `market.json`, `previews.json` | wishlist prices, track preview matches | yes, rebuilt automatically |
| `session.key` | signs admin sign-in cookies | yes (admins sign in again) |
| `library.json`, `releases/`, `img/` | Discogs + image cache | yes, rebuilt automatically |

## Run locally

```sh
npm install
npm start        # reads .env, stores data in ./data
npm run demo     # demo mode
```

## How covers are chosen

Discogs images are user photos, often small and often of a physical copy (shrink-wrap, background, glare). rezcord.shelf looks up the official artwork instead:

1. **Apple Music / iTunes Search API**: up to 1500px. No key needed, about 20 lookups per minute.
2. **Deezer API**: 1400px, used when Apple doesn't have the album.
3. **Discogs**: the full-size listing photo, used as a last resort.

Matching uses the artist name plus a fuzzy album-title comparison that ignores words like "Remastered" or "Deluxe". If a match is wrong, open Dashboard → Covers and pick another source. The lookup runs in the background after each sync, and covers update on screen as they're found.

The shelf uses 600px textures and swaps in the 1500px version for the record in focus. The list view uses 200px thumbnails. Every image is cached on disk by the server.

## Track previews

Each track in the album sheet gets a play button that plays a 30-second preview clip. The clips come from Apple Music first, then Deezer; neither needs an API key. Spotify no longer gives preview clips to new apps. Discogs tracks are matched to store tracks by title, with track position as a fallback. Apple results are cached in `data/previews.json`. Deezer links expire, so their track lists are fetched fresh.

## Controls

- **3D view:** swipe, scroll wheel, arrow keys, or the slider at the bottom. Tap the centered record (or press Enter) to open its tracklist. Close it with the back button, Esc, or by dragging the sheet down.
- **Listen log:** use the headphones button under the cover, or the "+1" in the album sheet. You can undo right after tapping. To edit counts or dates later, use Dashboard → Listens.
- On a phone, "Add to Home Screen" gives you a full-screen app.
