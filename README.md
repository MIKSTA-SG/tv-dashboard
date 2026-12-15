# Household TV dashboard: setup (about 30 minutes, all free)

What you end up with: a private web address like `https://household-tv.YOURNAME.workers.dev/?k=SECRET`
that your Chromecast and Samsung TV open. Calendars, weather, news and stocks come from the Worker.

## 1. Accounts
1. Cloudflare account: https://dash.cloudflare.com/sign-up (free, no card needed).
2. A Google account for Google Cloud (your normal one is fine): https://console.cloud.google.com

## 2. Give the dashboard read access to your calendars (Google "service account")
1. Google Cloud console > create a project called `household-tv`.
2. APIs & Services > Library > search **Google Calendar API** > Enable.
3. IAM & Admin > Service Accounts > Create service account (name `tv`). No roles needed.
4. Open it > Keys > Add key > Create new key > JSON. A file downloads. **Keep it private.**
5. Copy the service account's email (looks like `tv@household-tv.iam.gserviceaccount.com`).
6. In Google Calendar (on a computer), for each calendar you want shown:
   Settings > the calendar > "Share with specific people" > Add the service account email >
   permission **See all event details**.
7. Find each calendar's ID: Settings > the calendar > "Integrate calendar" > Calendar ID.
   (A personal Gmail calendar's ID is just that Gmail address.)

## 3. Edit `config.json`
- `calendars`: paste the IDs. For the colour-coded family calendar use `byColor` (see below);
  for a person's own calendar use `"owner": "sam"`.
- Colour numbers Google uses: 1 Lavender, 2 Sage, 3 Grape, 4 Flamingo, 5 Banana, 6 Tangerine,
  7 Peacock, 8 Graphite, 9 Blueberry, 10 Basil, 11 Tomato. Events using the calendar's own default colour
  go to `default` (Family). Note: colour per *event* works through `byColor`; if you instead have separate
  coloured calendars, list each as its own entry with an `owner`.
- Location flags: create all-day events titled e.g. "WFH", "Office", "School", "Vacation" on each
  person's calendar (or a timed event of 6+ hours). Keywords are editable in `placeKeywords`.
- Topics, stocks, and your name/people list are all in this file too.

## 4. Deploy
```
cd tv-dashboard-backend
npm install
npx wrangler login
npx wrangler secret put GOOGLE_SA_JSON     # paste the whole downloaded JSON, then Enter
npx wrangler secret put DISPLAY_KEY        # type a long random password
npx wrangler secret put FINNHUB_KEY        # optional: free key from finnhub.io for stocks
npx wrangler deploy
```
Wrangler prints your address. Open `https://<address>/api/health` (should say ok) then
`https://<address>/?k=YOUR_DISPLAY_KEY`.

## 5. Put it on the TVs
- Use the full address including `?k=...` once. The page remembers the key.
- Chromecast with Google TV: next step is a tiny Android TV app that opens this address full screen
  and starts from a Google Home routine; I'll build it after the web part is working for you.
- Samsung: same address in a Tizen web app set to Autorun.

## Known limits right now
- Tasks panel still shows sample tasks. Google Tasks needs a sign-in, so it's a separate step.
- Stock tickers need a Finnhub key; index symbols are limited on the free plan (use ETFs like SPY, QQQ).
- Data refresh: calendar every 2 min, weather/news every 15 min, stocks every 5 min.
