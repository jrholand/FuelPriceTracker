// Fuel price tracker (Google Apps Script), bound to the "Aviation Fuel Tracker" sheet.
// Every tab with an airport ID in A1 (and optionally an AirNav URL in B1) is tracked:
// row 2 is the header and a row is added only when a fuel price changes or
// can't be found. Emails an alert only in the latter case. The URL can be an
// FBO page (airnav.com/airport/KMIC/A1) or an airport page (airnav.com/airport/KANE),
// in which case every FBO listed under "FBO, Fuel Providers" is tracked, from its own
// page when that lists prices, otherwise from the airport page's price grid.

const ALERT_TO = ''; // blank = the Google account that owns the trigger
const RUN_HOUR = 8;  // local hour (project time zone, America/Chicago)
const HEADER_ROW = 2;
const HEADER = ['date_checked', 'fbo', 'fuel', 'service', 'price_usd', 'airnav_updated', 'note'];
const SERVICES = { self: 'SS', full: 'FS', assisted: 'AS', 'assisted/self': 'AS' };
const DATE_RE = '(\\d{1,2}-[A-Za-z]{3}-\\d{4})';

function text_(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Parses an AirNav FBO page into { fbo, prices: { 'fuel|service': { fuel, service, price, updated } } }.
function parse_(html) {
  const page = text_(html).match(new RegExp(/(?:last reported on|Updated)\s+/.source + DATE_RE, 'i'));
  const prices = {};
  for (const tr of html.split(/<tr\b/i).slice(1)) {
    const m = text_('<' + tr).match(/^(.{1,40}?)\s+(Assisted\/Self|Self|Full|Assisted) service\s+\$(\d+\.\d{2,3})\b(.*)$/i);
    if (!m) continue;
    const fuel = m[1], service = SERVICES[m[2].toLowerCase()];
    const reported = m[4].match(new RegExp(/Reported\s+/.source + DATE_RE, 'i'));
    prices[`${fuel}|${service}`] = { fuel, service, price: m[3], updated: reported ? reported[1] : page ? page[1] : '' };
  }
  const title = html.match(/<title>\s*AirNav:\s*([\s\S]+?)\s+at\s/i);
  return { fbo: title ? title[1].trim() : '', prices };
}

// Parses one FBO's price grid on an airport page: a row of fuel names, then one row
// per service code (SS/FS/AS) with a blank cell and a price cell for each fuel.
// The grid rounds to cents, so FBO pages are preferred when they list prices.
function parseGrid_(html) {
  const prices = {};
  const grid = html.match(/<table[^>]*>(?:(?!<table)[\s\S])*?\$\d[\s\S]*?<\/table>/i);
  if (!grid) return prices;
  const updated = text_(grid[0]).match(new RegExp(/Updated\s+/.source + DATE_RE, 'i'));
  let fuels = [];
  for (const tr of grid[0].split(/<tr\b/i).slice(1)) {
    const cells = [...tr.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(c => text_(c[1]));
    if (cells.length < 2) continue;
    if (cells[0] === '' && cells.slice(1).some(c => /[A-Za-z]/.test(c))) {
      fuels = cells.slice(1).filter(Boolean);
    } else if (/^(SS|FS|AS)$/.test(cells[0])) {
      fuels.forEach((fuel, i) => {
        const m = (cells[2 + 2 * i] || '').match(/\$(\d+\.\d{2,3})/);
        if (m) prices[`${fuel}|${cells[0]}`] = { fuel, service: cells[0], price: m[1], updated: updated ? updated[1] : '' };
      });
    }
  }
  return prices;
}

// FBOs in an airport page's "FBO, Fuel Providers" section, as { name, link, gridPrices }.
// Sponsored FBOs "Located at" other airports are left out.
function fboBlocks_(html, url) {
  const start = html.search(/FBO, Fuel Providers/i);
  if (start < 0) return [];
  const end = html.slice(start).search(/<h3>/i); // next section heading
  const section = html.slice(start, end < 0 ? undefined : start + end);
  const origin = url.match(/^https?:\/\/[^/]+/i)[0];
  const code = ((html.match(/<title>\s*AirNav:\s*([A-Z0-9]+)\s+-/i) || [])[1] || '').toUpperCase();
  return section.split(/<td width=240>/i).slice(1)
    .filter(block => !/Located at/i.test(block))
    .map(block => {
      const cell = block.split(/<td>\s*<\/td>/i)[0]; // name cell ends at an empty spacer cell
      const alt = cell.match(/<img[^>]*\balt="([^"]+)"/i);
      const name = text_(cell) || (alt ? alt[1].trim() : '');
      const link = [...block.matchAll(/href="(\/airport\/([^/"]+)\/[A-Za-z0-9_-]+)"/g)]
        .find(m => m[2].toUpperCase() === code && !/\/(update-fuel|reportlinks)$/i.test(m[1]));
      return { name, link: link ? origin + link[1] : '', gridPrices: parseGrid_(block) };
    })
    .filter(b => b.name);
}

function fetchHtml_(url) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) Utilities.sleep(10000);
    try {
      const res = UrlFetchApp.fetch(url, {
        muteHttpExceptions: true,
        headers: { 'User-Agent': 'fuel-price-tracker (personal, once a day)' },
      });
      const code = res.getResponseCode();
      if (code !== 200) throw new Error(`AirNav returned HTTP ${code} for ${url}`);
      return res.getContentText();
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

// An error meaning AirNav lists no prices here, as opposed to a failed fetch. It isn't
// alerted for airports that have never had a price, since many sell no fuel.
function noPrices_(message) {
  const e = new Error(message);
  e.noPrices = true;
  return e;
}

// Returns { prices: { 'fbo|fuel|service': {...} }, errors: [] } for an FBO or airport page URL.
function fetchPrices_(url) {
  const isAirportPage = /\/airport\/[^/?#]+\/?(?:[?#].*)?$/i.test(url);
  const html = fetchHtml_(url);
  // AirNav answers an unknown ID with a generic page rather than an error.
  if (/<title>\s*AirNav:\s*Airport Information\s*</i.test(html)) throw new Error('Unknown airport ID; AirNav has no page for it');
  const fbos = isAirportPage ? fboBlocks_(html, url) : [{ name: '', link: url, gridPrices: {} }];
  if (!fbos.length) throw noPrices_('No FBOs listed on this airport page');

  const prices = {}, errors = [];
  let fetched = 0;
  for (const f of fbos) {
    // Prefer the FBO's own page (full fuel names, exact prices); fall back to the grid
    // when it has no page or its page lists no prices.
    let fbo = f.name, found = f.gridPrices;
    if (f.link) {
      try {
        if (fetched++) Utilities.sleep(2000);
        const parsed = parse_(f.link === url ? html : fetchHtml_(f.link));
        if (Object.keys(parsed.prices).length) {
          fbo = parsed.fbo || f.name;
          found = parsed.prices;
        }
      } catch (e) {
        errors.push(e.message);
        continue;
      }
    }
    for (const p of Object.values(found)) prices[`${fbo}|${p.fuel}|${p.service}`] = { fbo, ...p };
  }
  if (!Object.keys(prices).length) {
    throw errors.length ? new Error(errors[0]) : noPrices_('No prices found; check the URL in B1, or the page layout may have changed');
  }
  return { prices, errors };
}

// Reads the airport ID from A1 and the optional AirNav URL from B1. Without a URL,
// the airport's AirNav page is used. Tabs whose A1 isn't an airport ID are skipped.
function tabConfig_(sheet) {
  const [id, url] = sheet.getRange(1, 1, 1, 2).getDisplayValues()[0].map(v => v.trim());
  if (!/^[A-Z0-9]{3,4}$/i.test(id)) return null;
  return {
    id: id.toUpperCase(),
    url: /^https?:\/\//i.test(url) ? url : `https://www.airnav.com/airport/${id.toUpperCase()}`,
  };
}

// Converts a tab from the old layout (URL in row 1, ID in row 2, header in row 3)
// to ID in A1, URL in B1, header in row 2. Safe to run on every tab, every run.
function migrateLayout_(sheet) {
  if (sheet.getLastRow() < 3 || sheet.getRange(3, 1).getDisplayValue() !== HEADER[0]) return;
  const [row1, row2] = sheet.getRange(1, 1, 2, 3).getDisplayValues();
  const url = row1.map(v => v.trim()).find(v => /^https?:\/\//i.test(v)) || '';
  const id = (row2.map(v => v.trim()).filter(Boolean).pop() || '').toUpperCase();
  sheet.deleteRow(2);
  sheet.getRange(1, 1, 1, 3).clearContent();
  sheet.getRange(1, 1, 1, 2).setValues([[id, url]]);
  console.log(`${sheet.getName()}: moved to the new layout (ID in A1, URL in B1)`);
}

// Most recent price logged for each fbo|fuel|service on a tab. A "no longer listed" row
// (or the older plain "price not found") marks it gone, so it's alerted once rather than
// daily; rows for a failed fetch ("price not found: <reason>") are skipped.
function lastPrices_(sheet) {
  const last = {};
  const n = sheet.getLastRow() - HEADER_ROW;
  if (n < 1) return last;
  for (const [, fbo, fuel, service, price, , note] of sheet.getRange(HEADER_ROW + 1, 1, n, HEADER.length).getValues()) {
    const key = `${fbo}|${fuel}|${service}`;
    if (fuel === '') continue;
    if (price !== '') last[key] = { fbo, fuel, service, price: Number(price), gone: false };
    else if (last[key] && (note === 'price not found' || /no longer listed/i.test(note))) last[key].gone = true;
  }
  return last;
}

// $6.60, or $10.921 when AirNav lists a third decimal.
function money_(n) {
  const s = n.toFixed(3);
  return '$' + (s.endsWith('0') ? n.toFixed(2) : s);
}

function trackTab_(sheet, { url }, today) {
  sheet.getRange(HEADER_ROW, 1, 1, HEADER.length).setValues([HEADER]);
  sheet.getRange(HEADER_ROW + 1, HEADER.indexOf('price_usd') + 1, sheet.getMaxRows() - HEADER_ROW, 1)
    .setNumberFormat('$#,##0.00#');
  const prev = lastPrices_(sheet);
  let prices = {}, errors = [], error = '', reason = '';
  try {
    ({ prices, errors } = fetchPrices_(url));
  } catch (e) {
    // AirNav lists no prices: treated like each logged price disappearing, not a failed fetch.
    if (e.noPrices) reason = e.message;
    else error = e.message;
  }
  // Nothing listed now or still expected (never had a price, or all already alerted): stay quiet.
  if (reason && !Object.values(prev).some(p => !p.gone)) return { note: 'no prices listed on AirNav' };

  const rows = [];
  const missing = [], goneFbos = new Set();
  // A failed FBO page fetch isn't a price disappearing: log it as a failure, not as gone.
  const failure = error || errors[0];
  const listed = new Set(Object.values(prices).map(p => p.fbo));
  for (const [key, p] of Object.entries(prices)) {
    const row = [today, p.fbo, p.fuel, p.service, Number(p.price), p.updated];
    const was = prev[key];
    if (!was) rows.push([...row, 'first price']);
    else if (was.price !== Number(p.price)) rows.push([...row, `changed from ${money_(was.price)}`]);
    else if (was.gone) rows.push([...row, 'price found again']);
  }
  for (const [key, p] of Object.entries(prev)) {
    if (prices[key] || p.gone) continue;
    if (failure) {
      rows.push([today, p.fbo, p.fuel, p.service, '', '', `price not found: ${failure}`]);
      continue;
    }
    // Every price for an FBO gone while others are listed: renamed or closed on AirNav.
    const fboGone = listed.size > 0 && !listed.has(p.fbo);
    if (fboGone) goneFbos.add(p.fbo);
    else missing.push(`${p.fbo} ${p.fuel} (${p.service})`);
    rows.push([today, p.fbo, p.fuel, p.service, '', '', fboGone ? 'FBO no longer listed on AirNav' : 'no longer listed on AirNav']);
  }
  if (error && !Object.keys(prev).length) rows.push([today, '', '', '', '', '', `price not found: ${error}`]);
  if (rows.length) sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, HEADER.length).setValues(rows);
  console.log(`${sheet.getName()}: ${rows.length ? JSON.stringify(rows) : 'no change'}`);

  if (error) return { problem: error };
  const problems = [...errors];
  if (goneFbos.size) problems.push(`No longer listed on AirNav (renamed or closed?): ${[...goneFbos].join(', ')}`);
  if (missing.length) problems.push(`No longer listed on AirNav: ${missing.join(', ')}${reason ? ` (${reason})` : ''}`);
  return { problem: problems.join('; ') };
}

function sendAlert_(problems, ss) {
  const to = ALERT_TO || Session.getEffectiveUser().getEmail();
  const ids = problems.map(p => p.id).join(', ');
  const body = problems.map(p => `${p.id}: ${p.message}\n${p.url}`).join('\n\n');
  MailApp.sendEmail(to, `Fuel tracker: could not retrieve prices (${ids})`, `${body}\n\nSheet: ${ss.getUrl()}`);
}

// Helpers end in _ so the editor's Run menu only lists the functions meant to be run.

// Apps Script stops a run after 6 minutes, so a run with many tabs stops starting new
// ones after this long, saves its place and schedules trackContinue to finish.
const CHUNK_MS = 4 * 60 * 1000;
const STATE_KEY = 'trackState';

// Daily entry point (run by the trigger that setup() creates).
function track() {
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  run_({ today, next: 0, problems: [] });
}

// Picks up a run that track() didn't finish (scheduled by run_, not run by hand).
function trackContinue() {
  const saved = PropertiesService.getScriptProperties().getProperty(STATE_KEY);
  if (saved) run_(JSON.parse(saved));
}

function run_(state) {
  const started = Date.now();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const props = PropertiesService.getScriptProperties();
  deleteTriggers_('trackContinue');
  const sheets = ss.getSheets();
  let fetched = 0;
  for (; state.next < sheets.length; state.next++) {
    if (Date.now() - started > CHUNK_MS) {
      props.setProperty(STATE_KEY, JSON.stringify(state));
      ScriptApp.newTrigger('trackContinue').timeBased().after(60 * 1000).create();
      console.log(`Paused at tab ${state.next + 1} of ${sheets.length}; continuing in a minute`);
      return;
    }
    const sheet = sheets[state.next];
    migrateLayout_(sheet);
    const config = tabConfig_(sheet);
    if (!config) {
      console.log(`${sheet.getName()}: skipped (needs an airport ID in A1)`);
      continue;
    }
    if (fetched++) Utilities.sleep(2000);
    let result;
    try {
      result = trackTab_(sheet, config, state.today);
    } catch (e) {
      result = { problem: e.message };
    }
    if (result.problem) state.problems.push({ ...config, message: result.problem });
    // Stamped every run, so a day with no price changes doesn't look like a missed run.
    const checked = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd h:mm a');
    const suffix = result.problem ? ' (problem; see alert email)' : result.note ? ` (${result.note})` : '';
    sheet.getRange(1, 3).setValue(`Last checked: ${checked}${suffix}`);
  }
  props.deleteProperty(STATE_KEY);
  if (state.problems.length) sendAlert_(state.problems, ss);
}

function deleteTriggers_(handler) {
  for (const t of ScriptApp.getProjectTriggers()) {
    if (t.getHandlerFunction() === handler) ScriptApp.deleteTrigger(t);
  }
}

// Adds a tab for every public airport AirNav lists in a state (two-letter code), named
// "ID City" with the ID in A1. Airports that already have a tab are left alone, whether
// their A1 says KMIC or MIC.
function addStateAirports_(state) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const bare = id => id.toUpperCase().replace(/^K(?=[A-Z0-9]{3}$)/, '');
  const have = new Set(ss.getSheets().map(tabConfig_).filter(Boolean).map(c => bare(c.id)));
  const names = new Set(ss.getSheets().map(s => s.getName()));
  const html = fetchHtml_(`https://www.airnav.com/airports/us/${state}`);
  let added = 0;
  for (const m of html.matchAll(/<tr><td><a href="\/airport\/([A-Z0-9]{3,4})">[\s\S]*?<\/td><td><\/td><td>([\s\S]*?)<\/td>/gi)) {
    const id = m[1].toUpperCase();
    const name = `${id} ${text_(m[2])}`.slice(0, 100);
    if (have.has(bare(id)) || names.has(name)) continue;
    const sheet = ss.insertSheet(name, ss.getNumSheets());
    sheet.getRange(1, 1).setValue(id);
    have.add(bare(id));
    names.add(name);
    added++;
  }
  console.log(`${state}: added ${added} tabs`);
}

// Run once by hand to add every public Minnesota airport.
function addMinnesotaAirports() {
  addStateAirports_('MN');
}

// Run once by hand: authorizes the script and installs the daily trigger.
function setup() {
  deleteTriggers_('track');
  deleteTriggers_('trackContinue');
  ScriptApp.newTrigger('track').timeBased().everyDays(1).atHour(RUN_HOUR).create();
}
