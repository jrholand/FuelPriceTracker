# Fuel Price Tracker

A Google Apps Script attached to the [Aviation Fuel Tracker](https://docs.google.com/spreadsheets/d/1kecwol5lrTYjbp9eHOVtZ9We_rtfkxwx8r7UKCwz4wk/edit) Google Sheet, in the Drive folder "fuel prices". Once a day it checks every tab that names an airport and logs that airport's AirNav fuel prices. To add an airport, add a tab; no code changes are needed.

A row is added only when a price changes or can't be found. Days with no change add nothing. The only email it sends is an alert when prices can't be retrieved (see [Alerts](#alerts)).

## Tab layout
| Row | Column A | Column B | Column C |
|---|---|---|---|
| 1 | Airport ID, e.g. `KMIC`, `MIC` or `21D` | *Optional.* AirNav URL: an airport page like `https://www.airnav.com/airport/KANE`, or one FBO's page like `https://www.airnav.com/airport/KMIC/A1` | `Last checked: …` (written by the script) |
| 2 | Header (written by the script) | | |
| 3+ | Price log (written by the script) | | |

**To track a new airport:** add a tab and type the airport ID in A1. The tab name doesn't matter. It's picked up on the next daily run, or right away if you run `track` from the script editor.

**To add every public airport in Minnesota:** run `addMinnesotaAirports` from the script editor. It adds a tab named "ID City" (e.g. `KAIT Aitkin`) for each of the 135 airports AirNav lists, skipping any airport that already has a tab (`MIC` and `KMIC` count as the same). Running it again only adds airports that are new to AirNav's list. For another state, copy that function and change `'MN'`.

- **C1 is updated on every run**, even when no price changed, so you can see that the daily run happened. It also says "problem; see alert email" when that airport's prices couldn't be retrieved, or "no prices listed on AirNav" for an airport that has never had a price (many small airports sell no fuel). Those airports get no log rows and no alerts until a price shows up.
- **With no URL, or an airport page URL, every FBO is tracked.** That means every FBO listed under "FBO, Fuel Providers" on the airport's page; sponsored FBOs at other airports are left out. **To track only one seller, put its FBO page URL in B1.**
- **Where the prices come from:** each FBO's own AirNav page when it shows prices, which gives full fuel names and exact prices like $10.921. Otherwise the price grid on the airport page is used, which has short names like `100LL` and rounds to cents. FBOs with a basic listing, like both of those at KBJI, have only the grid.
- **Fuel types are found automatically.** Every fuel and service listed is logged: 100LL, Jet A, MOGAS and so on, as self (SS), full (FS) or assisted (AS) service. AirNav's "Assisted/Self Service" is logged as AS.
- **Tabs are skipped unless A1 holds an airport ID** (3–4 letters or digits), so you can keep notes or charts on other tabs.
- **Tabs in the old layout are converted automatically**, keeping their price history. In the old layout, row 1 held the URL, row 2 the ID and row 3 the header.

## Log columns (row 2)
`date_checked, fbo, fuel, service, price_usd, airnav_updated, note`

- **`fbo`:** the fuel seller's name.
- **`price_usd`:** the script formats this column as currency, with a third decimal shown only when AirNav lists one.
- **`airnav_updated`:** the date AirNav shows for that price ("Reported …", "last reported on …" or "Updated …"). It's blank when AirNav doesn't show one.
- **`note`:** why the row was added: `first price`, `changed from $X.XX`, `price found again`, `no longer listed on AirNav` (that FBO stopped listing that fuel), `FBO no longer listed on AirNav` (the FBO's name is gone from AirNav, usually renamed or closed) or `price not found: <reason>` (AirNav couldn't be read that day).
- **Not-found rows** have a blank price and are skipped when comparing, so the next price is compared with the last real one.

## Alerts
One email per run lists every airport that had a problem. It goes to the Google account that ran `setup` (currently jrholand@gmail.com). To send it elsewhere, set `ALERT_TO` at the top of `Code.gs`, using commas to separate several addresses.

An airport is included when:
- **the airport ID is unknown:** AirNav has no page for it.
- **no FBOs are listed** or **no prices are found** at an airport that had prices before: the URL is wrong, the FBOs stopped listing prices, or AirNav changed its page layout and `parse_()` or `parseGrid_()` needs adjusting. An airport that has never had a price isn't alerted; see C1 above.
- **AirNav returns an error**, even after 3 tries.
- **a price that was logged before has disappeared**, for example because an FBO stopped selling a fuel or was renamed on AirNav (prices are tracked by FBO name, so a rename shows up as the old name's prices disappearing and the new name's appearing as `first price`). This alerts **once**: a `no longer listed` row is logged and that price isn't checked again unless it reappears, when it's logged as `price found again` or `changed from …`. Keep those rows: deleting them makes the script expect the price again and re-alert. To tidy up a renamed FBO, delete all of the old name's rows instead.

Google may also email you if the script itself crashes. You can change that in the script editor under **Triggers**.

## Setup and schedule
Everything is already set up. To start fresh in another sheet:
1. Open the sheet and choose **Extensions → Apps Script**. Add `Code.gs` and `appsscript.json`; to see the manifest, turn on "Show appsscript.json" in Project Settings.
2. Run `setup` once and approve the permissions prompt. This installs the daily trigger.
3. Run `track` to check that rows appear.

**Long runs:** Apps Script stops a run after 6 minutes, and each airport takes a few seconds. After 4 minutes the run saves its place and schedules `trackContinue` to finish a minute later, repeating until every tab is checked. With 135 airports a run takes about 3 rounds, around 15 minutes in all. The alert email is sent once, at the end.

**Changing the run time:** the run happens at about 8 AM Central. To change it, set `RUN_HOUR` in `Code.gs` (0–23, Central time) and run `setup` again.

## Development
| File | Purpose |
|---|---|
| `Code.gs` | The script. `track()` is the daily entry point, `trackContinue()` finishes a long run, `setup()` installs the trigger and `addMinnesotaAirports()` adds the tabs. Helper functions end in `_` so they're hidden from the editor's Run menu. |
| `appsscript.json` | Manifest: time zone (America/Chicago) and permissions |
| `.clasp.json` | Links this folder to the sheet's script for [clasp](https://github.com/google/clasp) |
| `.claspignore` | Limits `clasp push` to `Code.gs` and `appsscript.json` |

**To deploy a change:** edit `Code.gs`, then run `clasp push`. This needs a one-time `npm install -g @google/clasp` and `clasp login`. If you change the manifest's permissions, run `setup` again from the editor.
