/* Kaching Weekly Income — public dashboard.
 *
 * Read-only fork of prealerts' kaching-scanner.html + kaching.html
 * rendering logic. No login, no writes, no "Run Scan"/"Track" buttons —
 * this site only ever fetches two JSON files (published on a schedule by
 * KachingExportService in the prealerts app) and renders them.
 *
 * Deliberately excluded vs. the source pages:
 *   - Position checkbox / "I hold a position" highlighting — that's the
 *     admin's personal marker, stripped server-side before export anyway
 *     (see KachingExportService.exportScanner), but there's also simply
 *     no backend here to write it to.
 *   - Any lifecycle/P&L data from the real KaChing dashboard — never
 *     exported in the first place (explicit decision, see the saved
 *     project plan).
 */

// Site is served from GitHub Pages; the data itself is exported on a
// schedule straight to S3 by KachingExportService (prealerts app), so it's
// fetched cross-origin from the bucket rather than bundled with the site.
const DATA = {
    scanner: 'https://kachingweeklyincome-site.s3.us-east-1.amazonaws.com/data/kaching-scanner.json',
    plans:   'https://kachingweeklyincome-site.s3.us-east-1.amazonaws.com/data/kaching-plans.json',
    best:    'https://kachingweeklyincome-site.s3.us-east-1.amazonaws.com/data/best-by-category.json',
    ranks:   'https://kachingweeklyincome-site.s3.us-east-1.amazonaws.com/data/creji-ranks.json'
};

document.addEventListener('DOMContentLoaded', () => {
    // Shared by kaching.html (Options / Scanner / Tickers tabs) and best.html (🏆 Best by category) —
    // each page loads only the data it shows.
    const isKaching = !!document.getElementById('pane-plans');
    const isBest = !!document.getElementById('best-results');
    const isRanks = !!document.getElementById('ranks-results');

    // Reveal the disclaimer only once the initial load has settled (success
    // or failure either way) — showing it immediately looks bad, since it'd
    // sit right under a bare "Loading…" line and then jump down once the
    // real content renders in.
    const loads = [];
    if (isKaching) loads.push(loadScanner(), loadPlans());
    if (isBest) loads.push(loadBest());
    if (isRanks) loads.push(loadRanks());
    Promise.allSettled(loads).then(() => {
        const disclaimer = document.getElementById('disclaimer-box');
        if (disclaimer) disclaimer.hidden = false;
    });
    if (!isKaching) return;

    initTabs();

    // Scanner ticker and "Options →" links jump to the Options tab filtered to that ticker.
    document.getElementById('scanner-results').addEventListener('click', (e) => {
        const th = e.target.closest('th[data-sort]');
        if (th) {
            const col = th.dataset.sort;
            scannerSort = scannerSort && scannerSort.col === col
                ? { col, dir: -scannerSort.dir }
                : { col, dir: SCANNER_SORT[col].dir };
            applyScannerFilter();
            return;
        }
        const link = e.target.closest('.ke-plans-link');
        if (!link) return;
        e.preventDefault();
        showPlansForTicker(link.dataset.ticker);
    });


    // Ticker filter inputs — each tab filters its own already-loaded data,
    // no refetch needed.
    document.getElementById('scanner-ticker-filter').addEventListener('input', (e) => {
        scannerTickerQuery = e.target.value;
        applyScannerFilter();
    });
    document.getElementById('plans-ticker-filter').addEventListener('input', (e) => {
        plansTickerQuery = e.target.value;
        plansExactMatch = false; // manual typing always goes back to substring search
        renderPlansTable(allPlans);
    });

});

// ── Tabs ─────────────────────────────────────────────────────────────

function initTabs() {
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // kaching.html#guide / #log (linked from Help): open 📖 How to use and jump to the section
    const openFromHash = () => {
        const id = location.hash.slice(1);
        if (id !== 'guide' && id !== 'log') return;
        switchTab('guide');
        const el = document.getElementById(id === 'log' ? 'log' : 'pane-guide');
        if (el) setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    };
    openFromHash();
    window.addEventListener('hashchange', openFromHash);
}

function switchTab(name) {
    document.querySelectorAll('.tab-btn').forEach(b =>
        b.classList.toggle('active', b.dataset.tab === name));
    document.querySelectorAll('.tab-pane').forEach(p =>
        p.classList.toggle('active', p.id === 'pane-' + name));
}

// ── Scanner tab ──────────────────────────────────────────────────────

let scannerCandidates = [];
let scannerTickerQuery = '';
let scannerSort = null;   // { col, dir } after a header click; null = default order (setups first, then score)
let scannerScanAt = null;
// 🔝 Only the top 20 rows are published (2026-12-29); the rest come as { ticker: verdict } for the trade-idea pills
let scannerOthers = {};
// Tickers with at least one example setup (2026-12-21): the Scanner greys out the rest (no "Options →" to click)
// and lists them last. null until plans.json loads; if it never does, every row stays normal.
let planTickers = null;

/** False only when plans.json has loaded and this ticker has no example setup. */
function hasSetup(c) {
    return !planTickers || planTickers.has(String(c.ticker).toUpperCase());
}

function updateScannerMeta() {
    const meta = document.getElementById('scanner-meta');
    const all = scannerCandidates.length, withSetup = scannerCandidates.filter(hasSetup).length;
    const others = Object.keys(scannerOthers).length;
    const count = (others ? 'Top ' + all + ' of ' + (all + others) + ' tickers (best signal, then score)' : all + ' tickers')
        + (planTickers && withSetup !== all ? ' · ' + withSetup + ' with example setups' : '');
    meta.textContent = scannerScanAt ? 'Scan from ' + new Date(scannerScanAt).toLocaleString() + '  ·  ' + count : count;
}

async function loadScanner() {
    const meta = document.getElementById('scanner-meta');
    try {
        const res = await fetch(DATA.scanner);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const body = await res.json();
        const scanAt = body.data && body.data.scanAt;
        const candidates = (body.data && body.data.candidates) || [];
        scannerCandidates = candidates;
        scannerOthers = (body.data && body.data.otherSignals) || {};
        scannerScanAt = scanAt || null;
        applyScannerFilter();
        if (allPlans.length) renderPlansTable(allPlans);   // trade ideas sort by the scanner's verdict
    } catch (e) {
        meta.textContent = '⚠ Could not load scanner data: ' + e.message;
        document.getElementById('scanner-results').innerHTML =
            '<div class="ke-empty">Data isn\'t available yet — check back soon.</div>';
    }
}

// ── 📈 TradingView chart when a filter leaves one ticker (2026-12-29) ──────────────────────────
// TradingView's free Advanced Chart widget: daily candles, last 12 months, Bollinger Bands (20, 2). The embed ties the
// bar size to the range (3M = 1-hour bars, 6M = 2-hour), so 12M is the shortest range with daily bars. Loaded only
// when a filter narrows a tab to a single ticker, after typing pauses, so the page stays light otherwise.
const tvShown = {};      // container id → ticker on screen
const tvTimers = {};
function tvChart(id, ticker) {
    clearTimeout(tvTimers[id]);
    const box = document.getElementById(id);
    if (!box) return;
    if (!ticker) { box.hidden = true; box.innerHTML = ''; tvShown[id] = null; return; }
    if (tvShown[id] === ticker && !box.hidden) return;
    tvTimers[id] = setTimeout(() => {
        tvShown[id] = ticker;
        box.hidden = false;
        box.innerHTML = '<div class="tv-chart-head">📈 ' + escapeHtml(ticker) + ' — last 12 months, daily · Bollinger Bands (20, 2)</div>'
            + '<div class="tv-chart-box"><div class="tradingview-widget-container"><div class="tradingview-widget-container__widget"></div></div></div>'
            + '<div class="tv-chart-credit"><a href="https://www.tradingview.com/symbols/' + encodeURIComponent(ticker)
            + '/" rel="noopener nofollow" target="_blank">' + escapeHtml(ticker) + ' chart by TradingView</a></div>';
        const s = document.createElement('script');
        s.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
        s.async = true;
        s.textContent = JSON.stringify({
            autosize: true, symbol: ticker, interval: 'D', range: '12M', timezone: 'America/New_York',
            theme: 'dark', style: '1', locale: 'en', backgroundColor: 'rgba(13, 16, 24, 1)',
            hide_side_toolbar: true, hide_top_toolbar: false, allow_symbol_change: false, save_image: false,
            calendar: false, hide_volume: true, studies: ['STD;Bollinger_Bands'], support_host: 'https://www.tradingview.com'
        });
        box.querySelector('.tradingview-widget-container').appendChild(s);
    }, 350);
}

/** The one ticker a filtered list comes down to, or null. */
function singleTicker(q, tickers) {
    if (!q) return null;
    const u = [...new Set(tickers.map(t => String(t).toUpperCase()))];
    return u.length === 1 ? u[0] : null;
}

/** Re-filters the already-fetched scanner candidates by scannerTickerQuery
 *  and re-renders — no refetch, this is a pure client-side view filter. */
function applyScannerFilter() {
    const q = scannerTickerQuery.trim().toUpperCase();
    const filtered = q ? scannerCandidates.filter(c => c.ticker.toUpperCase().includes(q)) : scannerCandidates;
    renderEarningsBanner(scannerCandidates);
    renderScannerTable(filtered, q);
    updateScannerMeta();
    tvChart('scanner-chart', singleTicker(q, filtered.map(c => c.ticker)));
}

const EARNINGS_BANNER_DAYS = 5;
const EARNINGS_WARNING_DAYS = 7;   // matches the source app's lifecycle "sit out the week" window
const SHARP_SCORE_DROP = 20;

function renderEarningsBanner(candidates) {
    const banner = document.getElementById('earnings-banner');
    const upcoming = candidates
        .filter(c => c.earningsInDays != null && c.earningsInDays >= 0 && c.earningsInDays <= EARNINGS_BANNER_DAYS)
        .sort((a, b) => a.earningsInDays - b.earningsInDays);

    if (!upcoming.length) { banner.style.display = 'none'; banner.innerHTML = ''; return; }

    banner.className = 'ke-earnings-banner';
    banner.style.display = '';
    banner.innerHTML = '📅 <strong>Earnings within ' + EARNINGS_BANNER_DAYS + ' days:</strong> ' +
        upcoming.map(c => '<span class="pill">' + escapeHtml(c.ticker) + ' — ' +
            (c.earningsInDays === 0 ? 'today' : c.earningsInDays + 'd') + '</span>').join(' ');
}

function renderScannerTable(candidates, query) {
    const wrap = document.getElementById('scanner-results');
    if (!candidates.length) {
        wrap.innerHTML = '<div class="ke-empty">' +
            (query ? 'No tickers match "' + escapeHtml(query) + '".'
                : 'No scan data yet — check back soon.') +
            '</div>';
        return;
    }
    // Tickers with an example setup first, then by score; the rest (greyed out) after
    const sorted = sortScanner(candidates);
    wrap.innerHTML =
        '<div class="ke-table-wrap"><table class="ke-table"><thead><tr>' +
        scannerTh('ticker', 'Ticker', '') +
        scannerTh('score', 'Score', 'Overall score, 0–100 — higher is better') +
        scannerTh('signal', 'Signal', 'What to do now — see Help for each label') +
        scannerTh('timing', 'Put timing', 'Does this stock fit the book’s put-selling setup right now? Hover over a cell to see why.') +
        scannerTh('price', 'Price', '') +
        scannerTh('laggard', 'Laggard', 'Did worse than the market lately? (One that stopped falling can be a good start.)') +
        scannerTh('rsi', 'RSI', '0–100 gauge: under 30 fell a lot, over 70 rose a lot. ✓ = turning up') +
        scannerTh('macd', 'MACD', 'Is the push turning up? ✓ = yes') +
        scannerTh('trend', 'Trend', 'Above the 50-day and 200-day averages? ✓ = yes') +
        scannerTh('rs', 'RS vs SPY', 'Doing better or worse than the S&amp;P 500') +
        scannerTh('iv', 'IV Rank', 'Are its options expensive right now compared with its own past year? Higher pays sellers more.') +
        scannerTh('liquidity', 'Liquidity', 'How easy the options are to trade') +
        scannerTh('earnings', 'Earnings', 'Days until the next earnings report — funds (ETFs) have none') +
        scannerTh('plans', 'Plans', '') +
        '</tr></thead><tbody>' +
        sorted.map(scannerRowHtml).join('') +
        '</tbody></table></div>';
}

// ── Scanner sorting: click a header to sort, click again to flip ──────
const TIMING_RANK = { '🟢': 5, '🟤': 4.5, '⚪': 4, '🔵': 3, '🟠': 2, '🔴': 1 };   // 🟤 Basing (2026-12-29) just under 🟢
// dir: the first-click direction (-1 = high to low, 1 = low to high)
const SCANNER_SORT = {
    ticker:    { dir: 1,  val: c => c.ticker },
    score:     { dir: -1, val: c => c.totalScore },
    signal:    { dir: -1, val: c => SIGNAL_RANK[c.signal] == null ? null : -SIGNAL_RANK[c.signal] },   // SIGNAL_RANK: 0 = best
    timing:    { dir: -1, val: c => c.putTiming ? TIMING_RANK[Array.from(c.putTiming)[0]] : null },
    price:     { dir: -1, val: c => c.price },
    laggard:   { dir: -1, val: c => c.laggardScore },
    rsi:       { dir: -1, val: c => c.rsiScore },
    macd:      { dir: -1, val: c => c.macdScore },
    trend:     { dir: -1, val: c => c.trendScore },
    rs:        { dir: -1, val: c => c.relativeStrengthScore },
    iv:        { dir: -1, val: c => c.volatilityScore },
    liquidity: { dir: -1, val: c => c.liquidityScore },
    earnings:  { dir: 1,  val: c => (c.earningsInDays == null || c.earningsInDays < 0) ? null : c.earningsInDays },
    plans:     { dir: -1, val: c => hasSetup(c) ? 1 : 0 },
};

function sortScanner(candidates) {
    const byDefault = (a, b) => (hasSetup(b) - hasSetup(a))
        || (a.rank != null && b.rank != null ? a.rank - b.rank : 0) || (b.totalScore - a.totalScore);
    if (!scannerSort) return candidates.slice().sort(byDefault);
    const { col, dir } = scannerSort, val = SCANNER_SORT[col].val;
    return candidates.slice().sort((a, b) => {
        const x = val(a), y = val(b);
        if (x == null || y == null) return (x == null) - (y == null) || byDefault(a, b);   // blanks always last
        const d = typeof x === 'string' ? x.localeCompare(y) : x - y;
        return d * dir || byDefault(a, b);
    });
}

function scannerTh(col, label, title) {
    const on = scannerSort && scannerSort.col === col;
    const arrow = on ? (scannerSort.dir < 0 ? '\u00a0▼' : '\u00a0▲') : '';   // non-breaking space keeps the arrow on the label's line
    return '<th data-sort="' + col + '" class="sortable' + (on ? ' sorted' : '') + '"' +
        ' title="' + (title ? title + ' — ' : '') + 'click to sort"' +
        (on ? ' aria-sort="' + (scannerSort.dir < 0 ? 'descending' : 'ascending') + '"' : '') + '>' +
        label + arrow + '</th>';
}

function sharpDrop(c) {
    return c.previousTotalScore != null && (c.previousTotalScore - c.totalScore) >= SHARP_SCORE_DROP;
}

function signalBadge(c) {
    const dropped = sharpDrop(c);
    const needsWarn = c.signal === 'TOO EXTENDED' && dropped;
    const cls = needsWarn ? 'too-extended-warn' : signalClass(c.signal);
    const title = escapeHtml(c.reasoning || '') +
        (dropped ? ' — score fell from ' + c.previousTotalScore.toFixed(0) +
            ' to ' + c.totalScore.toFixed(0) + ' since last scan' : '');
    return { cls, title };
}

function scannerRowHtml(c) {
    const scoreCls = c.totalScore >= 70 ? 'hi' : (c.totalScore >= 55 ? 'mid' : 'lo');
    const badge = signalBadge(c);
    // Row edge colour (style.css tr.buy / tr.short): green for an entry, red for danger
    const rowCls = badge.cls === 'kaching-put' ? 'buy'
        : (badge.cls === 'falling-knife' || badge.cls === 'too-extended-warn' ? 'short' : '');
    const setup = hasSetup(c);
    const cls = (rowCls + (setup ? '' : ' no-setup')).trim();
    return '<tr' + (cls ? ' class="' + cls + '"' : '') +
            (setup ? '' : ' title="No example setup for ' + escapeHtml(c.ticker) + ' right now"') + '>' +
        '<td class="ticker">' + (setup
            ? '<a href="#" class="ke-plans-link ke-ticker-link" data-ticker="' + escapeHtml(c.ticker) +
              '" title="See the example setups for ' + escapeHtml(c.ticker) + '">' + escapeHtml(c.ticker) + '</a>'
            : escapeHtml(c.ticker)) + '</td>' +
        '<td><span class="ke-score ' + scoreCls + '"' + scoreTitle(c) + '>' + c.totalScore.toFixed(0) + '</span></td>' +
        '<td><span class="ke-signal ' + badge.cls + '" title="' + badge.title + '">' +
            escapeHtml(signalText(c.signal)) + '</span></td>' +
        '<td>' + putTimingPill(c.putTiming, c.putTimingWhy) + '</td>' +
        '<td>' + fmtPrice(c.price) + '</td>' +
        '<td>' + laggardCell(c) + '</td>' +
        '<td>' + rsiCell(c) + '</td>' +
        '<td>' + macdCell(c) + '</td>' +
        '<td>' + trendCell(c) + '</td>' +
        '<td>' + c.relativeStrengthScore.toFixed(0) + '/10</td>' +
        '<td>' + ivCell(c) + '</td>' +
        '<td>' + c.liquidityScore.toFixed(1) + '/5</td>' +
        '<td>' + earningsCell(c) + '</td>' +
        '<td>' + (setup
            ? '<a href="#" class="ke-plans-link" data-ticker="' + escapeHtml(c.ticker) +
              '" title="See the example setups for ' + escapeHtml(c.ticker) + '">Options →</a>'
            : '<span class="no-setup-note" title="The scanner found no example setup today — e.g. earnings before the weekly expiry, the weekly put pays too little, or no suitable strike">No setup</span>') + '</td>' +
        '</tr>';
}

/** Score tooltip — the Put timing points already counted in the total. */
function scoreTitle(c) {
    if (c.putTimingAdjust == null) return '';
    const a = c.putTimingAdjust;
    return ' title="Includes Put timing ' + (a > 0 ? '+' : '') + a.toFixed(0) +
        ' points (🟢 Ready +15 · ⚪ Neutral 0 · 🔵 Near high −10 · 🟠 Pulling back / Falling −15 · 🔴 Broken −25)"';
}

// ── Put timing ─────────────────────────────────────────────────────────
// Is now a good time to SELL puts on this stock? From how far it sits off its
// 1-year high, its 20/50/200-day averages, RSI and the past week:
//   🟢 Ready — pulled back, sell puts      ⚪ Neutral — no clear signal
//   🔵 Near high (the data says Extended) — near the high: buy the long (insurance) put, wait to sell
//   🟠 Pulling back (uptrend intact) / Falling — still dropping, wait
//   🔴 Broken — below its averages, wait for a base
// Ready stays Ready until RSI passes 50. Each moves the scanner score by the points in brackets on Help.

const PUT_TIMING_TONE = { '🟢': 'ready', '🟤': 'basing', '🔵': 'extended', '⚪': 'mid', '🟠': 'falling', '🔴': 'broken' };

/** "🟢 Ready — sell puts" → a coloured "🟢 Ready" pill; full label + why on hover. */
function putTimingPill(label, why, extraCls, prefix) {
    if (!label) return '<span class="dim">—</span>';
    const tone = PUT_TIMING_TONE[Array.from(label)[0]] || 'mid';
    label = label.replace('Mid-range', 'Neutral');   // exports before 2026-12-15 say Mid-range
    label = label.replace('Extended', 'Near high');  // 2026-12-19: "Extended" was confused with the Too Extended signal
    const tip = label + (why ? ' — ' + why : '');
    let text = label.split(' — ')[0];
    // With a prefix (trade-idea cards): "Put timing: Neutral" — the colour carries the state, no emoji
    // (the ⚪ / 🟢 dots can show as "?" on some phones), same style as "Screener: Bullish"
    if (prefix) text = prefix + text.replace(/^[^A-Za-z]+/, '');
    return '<span class="pt-pill ' + tone + (extraCls ? ' ' + extraCls : '') + '" title="' + escapeHtml(tip) + '">' +
        escapeHtml(text) + '</span>';
}

/** Put timing for a ticker from plans.json (null when the export predates it or there's no data). */
function putTimingFor(ticker) {
    return (putTimingByTicker && putTimingByTicker[ticker]) || null;
}

function laggardCell(c) {
    if (c.relativePerfPct == null) return c.laggardScore.toFixed(0) + '/20';
    const sign = c.relativePerfPct >= 0 ? '+' : '';
    const pp = sign + c.relativePerfPct.toFixed(0) + 'pp';
    const rank = c.relativePercentileRank != null ? c.relativePercentileRank.toFixed(0) : null;
    let tip = c.ticker + ' did ' + pp + ' vs the S&P 500 over the last year (pp = percentage points).';
    if (rank != null) {
        tip += ' Rank: ' + rank + ' out of 100 among everything we scanned (0 = did the worst, 100 = did the best).';
    }
    return '<span class="ke-help" title="' + escapeHtml(tip) + '">' +
        c.laggardScore.toFixed(0) + '/20 (' + pp + (rank != null ? ', p' + rank : '') + ')</span>';
}

function trendCell(c) {
    const p50  = c.above50MA  ? '<span class="ke-check">50MA✓</span>' : '<span class="ke-cross">50MA✗</span>';
    const p200 = c.above200MA ? '<span class="ke-check">200MA✓</span>' : '<span class="ke-cross">200MA✗</span>';
    // ↔️ range-bound bonus (2026-12-29): +5 on top of the score when the stock is going sideways
    const range = c.rangeScore > 0
        ? ' <span class="ke-check" title="Range-bound: a flat 50-day and 3 months within 8% of it — a diagonal earns most when the stock goes nowhere">↔️ +' + c.rangeScore.toFixed(0) + '</span>' : '';
    return c.trendScore.toFixed(0) + '/15 ' + p50 + ' ' + p200 + range;
}

function rsiCell(c) {
    const chk = c.rsiReversal ? '<span class="ke-check">✓</span> ' : '';
    let nums = '';
    if (c.rsiPrevious != null && c.rsiCurrent != null) nums = ' (' + c.rsiPrevious.toFixed(0) + '→' + c.rsiCurrent.toFixed(0) + ')';
    else if (c.rsiCurrent != null) nums = ' (' + c.rsiCurrent.toFixed(0) + ')';
    return chk + c.rsiScore.toFixed(0) + '/20' + nums;
}

function macdCell(c) {
    const chk = c.macdReversal ? '<span class="ke-check">✓</span> ' : '';
    const hist = c.macdHistogram != null ? ' (' + (c.macdHistogram >= 0 ? '+' : '') + c.macdHistogram.toFixed(2) + ')' : '';
    return chk + c.macdScore.toFixed(0) + '/20' + hist;
}

function ivCell(c) {
    const pts = c.volatilityScore.toFixed(0) + '/10';
    const tip = c.ivRank != null
        ? 'IV Rank ' + c.ivRank.toFixed(0) + ' — 40 to 80 gets full points: options pay well, but not so high that prices could suddenly drop'
        : 'Not enough history yet for this ticker — scored as neutral';
    return '<span class="ke-help" title="' + escapeHtml(tip) + '">' + pts + '</span>';
}

function earningsCell(c) {
    const d = c.earningsInDays;
    if (d == null || d < 0) return '<span class="dim">—</span>';
    const label = d === 0 ? 'Today' : d + 'd';
    if (d <= EARNINGS_WARNING_DAYS) {
        return '<span class="ke-earnings-warn" title="Earnings in ' + d +
            ' day(s) — prices can jump on the report">📅 ' + label + '</span>';
    }
    return '<span class="dim">' + label + '</span>';
}

function signalClass(signal) {
    switch (signal) {
        case 'KACHING PUT':   return 'kaching-put';
        case 'WATCH':         return 'watch';
        case 'TOO EXTENDED':  return 'too-extended';
        case 'FALLING KNIFE': return 'falling-knife';
        default:              return 'wait';
    }
}

// ── Best tab (🏆 Best by category) ──────────────────────────────────────
// Each stock list's top buys and sells (exported by KachingExportService.exportBest).

const BEST_GROUPS = [
    ['Trend & long term', ['lt', 'stage', 'value', 'kot', 'ipo']],
    ['Short term', ['short', 'rocket', 'shorts']],
    ['Contrarian — stretched or beaten down', ['oversold', 'overbought', 'bubble', 'laggard']],
    ['Options', ['optBuy', 'optSell', 'lottery']]
];

// Site-only names for a category (the export keeps the app's own label)
const BEST_LABELS = {
    lottery: '⚡ Big-move options (today)',
    bubble: '🎯 Short ideas (bubble + weak finances)'   // the app's 🎯 Short Finder tab is private; same list
};

async function loadBest() {
    const meta = document.getElementById('best-meta');
    try {
        const res = await fetch(DATA.best);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const body = await res.json();
        const t = body.data || {};
        renderBestMarket(t.market || {});
        renderBest(t.categories || []);
        const at = t.at || body.exportedAt;
        meta.textContent = at ? 'Data as of ' + new Date(at).toLocaleString() : '';
    } catch (e) {
        meta.textContent = '⚠ Could not load Best by category: ' + e.message;
        document.getElementById('best-results').innerHTML =
            '<div class="ke-empty">Data isn\'t available yet — check back soon.</div>';
    }
}

function renderBestMarket(m) {
    const weak = m.riskOff || m.regime === 'DOWN';
    const regCls = { UP: 'up', DOWN: 'dn', MIXED: 'mid' }[m.regime] || '';
    const vixCls = m.vixRegime === 'ELEVATED' || m.vixRegime === 'PANIC' ? 'dn' : m.vixRegime === 'LOW' ? 'up' : '';
    document.getElementById('best-market').innerHTML = '<div class="bb-mkt">' +
        (m.regime ? '<span class="bb-chip ' + regCls + '" title="' + escapeHtml(m.regimeReason || '') + '">Small caps ' +
            escapeHtml(m.regime.toLowerCase()) + '</span>' : '') +
        (m.sentiment ? '<span class="bb-chip ' + (m.riskOff ? 'dn' : 'up') + '" title="' + escapeHtml(m.sentimentReason || '') + '">' +
            (m.riskOff ? 'S&amp;P 500 falling' : 'S&amp;P 500 rising') + '</span>' : '') +
        (m.vix != null ? '<span class="bb-chip ' + vixCls + '">VIX ' + Number(m.vix).toFixed(1) + '</span>' : '') +
        '<div class="bb-warn' + (weak ? '' : ' ok') + '">' + (weak
            ? '<b>The market is falling.</b> Buying now goes against it — buy small, or wait for the chart to turn up. Sells and puts go with it.'
            : '<b>The market is going up — good for buying.</b> Still check each chart first.') + '</div></div>';
}

/** "… 20270115 …" (option expiry) → "2027-Jan-15" */
function bestWhy(why) {
    return String(why || '').replace(/\b(20\d{6})\b/g, (d) => fmtExp(d));
}

function bestPick(p, cls) {
    return '<div class="bb-pk ' + cls + '">' +
        '<span class="t"><span class="tk">' + escapeHtml(p.ticker) + '</span>' +
        (p.price != null ? '<span class="px">$' + Number(p.price).toFixed(2) + '</span>' : '') + '</span>' +
        (p.why ? '<span class="wy">' + escapeHtml(bestWhy(p.why)) + '</span>' : '') + '</div>';
}

function bestSide(list, cls, label) {
    const text = label || (cls === 'b' ? 'buy' : 'sell / avoid');
    const dot = /^[a-z0-9]/i.test(text) ? (cls === 'b' ? '🟢 ' : cls === 'w' ? '👀 ' : '🔴 ') : '';   // labels like "📈 call" bring their own icon
    const head = '<div class="bb-side ' + cls + '">' + dot + escapeHtml(text) + '</div>';
    if (!(list || []).length) return '<div class="bb-col">' + head + '<div class="bb-none">—</div></div>';
    return '<div class="bb-col">' + head + '<div class="bb-picks">' + list.map(p => bestPick(p, cls)).join('') + '</div></div>';
}

function renderBest(categories) {
    const wrap = document.getElementById('best-results');
    if (!categories.length) { wrap.innerHTML = '<div class="ke-empty">No results yet — check back soon.</div>'; return; }
    const byKey = {};
    categories.forEach(c => byKey[c.key] = c);
    const used = new Set();
    const card = c => {
        used.add(c.key);
        return '<div class="bb-card">' +
            '<div class="bb-cat">' + escapeHtml(BEST_LABELS[c.key] || c.label) + (c.note ? '<span class="bb-note">' + escapeHtml(c.note) + '</span>' : '') + '</div>' +
            // a 👀 watch list on the right (🚀 Koteshwar's "about to trigger") is amber, not a sell
            '<div class="bb-sides">' + bestSide(c.buys, 'b', c.buyLabel)
                + bestSide(c.sells, String(c.sellLabel || '').startsWith('👀') ? 'w' : 's', c.sellLabel) + '</div>' +
            '</div>';
    };
    let html = '';
    BEST_GROUPS.forEach(([name, keys]) => {
        const cs = keys.map(k => byKey[k]).filter(Boolean);
        if (cs.length) html += '<div class="bb-grp">' + escapeHtml(name) + '</div>' + cs.map(card).join('');
    });
    const rest = categories.filter(c => !used.has(c.key));
    if (rest.length) html += '<div class="bb-grp">Other</div>' + rest.map(card).join('');
    wrap.innerHTML = html;
}

// ── 🏅 Ranks page (data/creji-ranks.json, written after each CREJI run) ──

const RANK_SCORES = [
    ['intrinsic', 'Intrinsic', 'I', 'All four together: 25% Core + 25% Revenue + 30% Earnings + 20% Judgment'],
    ['core',      'Core value', 'C', 'Stocks: cheap for their sector (forward P/E, PEG, price/sales, price/free cash flow). ETFs: low cost (expense ratio)'],
    ['revenue',   'Revenue', 'R', 'Stocks: sales growth (this quarter and 3 years), EPS growth this year. ETFs: trend (over the 200-day average, place in the 52-week range)'],
    ['earnings',  'Earnings', 'E', 'Stocks: earnings estimates going up, last earnings surprise, next-year growth, 3/6/12-month return. ETFs: 1/3/12-month return'],
    ['judgment',  'Judgment', 'J', 'Stocks: analysts\' rating, financial risk, institutions and insiders buying. ETFs: trading volume and fund size']
];
/** The name CREJI with each letter in its own colour (same markup as in the pages). */
const CREJI_WORD = '<span class="creji-word">' +
    [...'CREJI'].map(l => '<span class="creji-' + l.toLowerCase() + '">' + l + '</span>').join('') + '</span>';
/** CREJI rank 1–5, from the Intrinsic score. */
const CREJI_RANKS = [
    ['1', 'Top 6%'],
    ['2', 'Next 14%'],
    ['3', 'Middle 42%'],
    ['4', 'Next 28%'],
    ['5', 'Bottom 10%']
];
const ranksSel = { stocks: '1', etfs: '1' };
let ranksData = null;

async function loadRanks() {
    const meta = document.getElementById('ranks-meta');
    try {
        const res = await fetch(DATA.ranks);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const body = await res.json();
        ranksData = body.data || {};
        if (ranksData.seeAllUrl) {
            document.querySelectorAll('a[href="https://www.creji.com"]').forEach(a => a.href = ranksData.seeAllUrl);
        }
        renderRanks();
        document.getElementById('ranks-seeall').hidden = false;
        const asOf = ranksData.stocksAsOf;
        meta.textContent = (asOf ? 'Scores as of ' + fmtDay(asOf) : '') +
            (ranksData.stocksRanked ? ' · ' + ranksData.stocksRanked.toLocaleString() + ' stocks and ' +
                (ranksData.etfsRanked || 0).toLocaleString() + ' ETFs ranked' : '') +
            (body.exportedAt ? ' · updated ' + new Date(body.exportedAt).toLocaleString() : '');
        document.getElementById('ranks-results').addEventListener('click', (e) => {
            const b = e.target.closest('.rk-pill[data-kind]');
            if (!b) return;
            ranksSel[b.dataset.kind] = b.dataset.rank;
            renderRanks();
        });
    } catch (e) {
        meta.textContent = '⚠ Could not load the ranks: ' + e.message;
        document.getElementById('ranks-results').innerHTML =
            '<div class="ke-empty">Data isn\'t available yet — check back soon.</div>';
    }
}

/** "2026-12-31" → "2026-Dec-31" */
function fmtDay(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
    if (!m) return String(iso || '');
    const mon = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m[2]) - 1];
    return m[1] + '-' + mon + '-' + m[3];
}

function rankBadge(r) {
    if (r == null) return '<span class="dim">—</span>';
    return '<span class="rk-rank r' + r + '" title="CREJI Rank ' + r + ' of 5 (1 = top 6%)">' + r + '</span>';
}

function scoreCell(v, active) {
    if (v == null) return '<td class="dim">—</td>';
    const cls = v >= 80 ? 'hi' : v >= 60 ? 'ok' : v < 40 ? 'lo' : '';
    return '<td class="rk-sc ' + cls + (active ? ' on' : '') + '">' + v + '</td>';
}

function ranksList(kind, title, icon, groupLabel) {
    const lists = (ranksData && ranksData[kind]) || {};
    const counts = (ranksData && ranksData[kind === 'stocks' ? 'stockCounts' : 'etfCounts']) || {};
    const sel = ranksSel[kind];
    const meta = CREJI_RANKS.find(x => x[0] === sel) || CREJI_RANKS[0];
    const rows = lists[sel] || [];
    const pills = CREJI_RANKS.map(([k, label]) =>
        '<button type="button" class="rk-pill rp' + k + (k === sel ? ' on' : '') + '" data-kind="' + kind + '" data-rank="' + k +
        '" title="CREJI Rank ' + k + ': ' + escapeHtml(label.toLowerCase()) + ' by Intrinsic score' +
        (counts[k] != null ? ' (' + counts[k].toLocaleString() + ')' : '') + '" aria-label="CREJI Rank ' + k + '">' + k + '</button>').join('');
    const head = '<tr><th>#</th><th>Ticker</th><th>Name</th><th>' + escapeHtml(groupLabel) + '</th>' +
        RANK_SCORES.slice(1).concat([RANK_SCORES[0]]).map(([k, label, letter, tip]) =>
            '<th class="rk-num' + (k === 'intrinsic' ? ' on' : '') + '" title="' + escapeHtml(label + ': ' + tip) + '"><span class="creji-' + letter.toLowerCase() + '">' + letter + '</span></th>').join('') +
        '<th class="rk-rankcol" title="CREJI Rank 1–5">' + CREJI_WORD + ' Rank</th></tr>';   // last column: style.css pins it to the right edge on phones
    const body = rows.length ? rows.map((r, i) =>
        '<tr><td class="dim">' + (i + 1) + '</td>' +
        '<td class="ticker">' + escapeHtml(r.ticker) + '</td>' +
        '<td class="rk-name">' + escapeHtml(r.name || '') + '</td>' +
        '<td class="rk-grp">' + escapeHtml(r.group || '') + '</td>' +
        scoreCell(r.core, false) + scoreCell(r.revenue, false) + scoreCell(r.earnings, false) +
        scoreCell(r.judgment, false) + scoreCell(r.intrinsic, true) +
        '<td class="rk-rankcol">' + rankBadge(r.rank) + '</td></tr>').join('')
        : '<tr><td colspan="10" class="dim">None with this ' + CREJI_WORD + ' Rank yet.</td></tr>';
    const total = counts[sel];
    const tip = ' Rank ' + sel + ' = the ' + meta[1].toLowerCase() + ' by Intrinsic score' +
        (total != null ? ' — ' + total.toLocaleString() + ' ' + (kind === 'stocks' ? 'stocks' : 'ETFs') + '. These are the 10 highest of them.' : '.');
    return '<section class="rk-card">' +
        '<div class="rk-head"><h2>' + icon + ' ' + (kind === 'stocks' ? 'Stock ' : 'ETF ') + CREJI_WORD + ' Ranks</h2>' +
        '<a class="rk-all" href="' + escapeHtml((ranksData && ranksData.seeAllUrl) || 'https://www.creji.com') +
        '" target="_blank" rel="noopener">See all →</a></div>' +
        '<div class="rk-pills rk-rankpills" role="group" aria-label="CREJI Rank"><span class="rk-pills-lbl">' + CREJI_WORD + ' Rank</span>' + pills + '</div>' +
        '<p class="rk-tip">' + CREJI_WORD + escapeHtml(tip) + '</p>' +
        '<div class="ke-table-wrap"><table class="ke-table rk-table"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>' +
        '</section>';
}

function renderRanks() {
    const d = ranksData || {};
    const inds = (d.industries || []).map(r =>
        '<tr><td>' + r.rank + '</td><td class="rk-name">' + escapeHtml(r.industry) + '</td><td class="rk-num">' +
        Number(r.score).toFixed(1) + '</td><td class="rk-num dim">' + r.stocks + '</td></tr>').join('');
    const secs = (d.sectors || []).map(r =>
        '<tr><td>' + r.rank + '</td><td class="rk-name">' + escapeHtml(r.sector) + '</td><td class="rk-num">' +
        Number(r.score).toFixed(1) + '</td><td class="rk-num dim">' + r.stocks + '</td></tr>').join('');
    const none = '<tr><td colspan="4" class="dim">No ranking yet.</td></tr>';
    document.getElementById('ranks-results').innerHTML =
        ranksList('stocks', 'Stocks', '📈', 'Industry') +
        ranksList('etfs', 'ETFs', '🧺', 'Category') +
        '<div class="rk-pair">' +
        '<section class="rk-card"><div class="rk-head"><h2>🏭 Industries — top 10</h2></div>' +
        '<p class="rk-tip">Strongest groups by their stocks\' 3- and 6-month returns and next-year earnings growth.</p>' +
        '<div class="ke-table-wrap"><table class="ke-table rk-table"><thead><tr><th>#</th><th>Industry</th>' +
        '<th class="rk-num">Score</th><th class="rk-num">Stocks</th></tr></thead><tbody>' + (inds || none) + '</tbody></table></div></section>' +
        '<section class="rk-card"><div class="rk-head"><h2>🧭 Sectors — top 10</h2></div>' +
        '<p class="rk-tip">Half the average Intrinsic score of the sector\'s stocks, half their average Earnings score.</p>' +
        '<div class="ke-table-wrap"><table class="ke-table rk-table"><thead><tr><th>#</th><th>Sector</th>' +
        '<th class="rk-num">Score</th><th class="rk-num">Stocks</th></tr></thead><tbody>' + (secs || none) + '</tbody></table></div></section>' +
        '</div>';
}

// ── Plans tab (universe badges + Active Diagonal Weekly Plans) ────────

let allPlans = [];
let plansTickerQuery = '';
let plansExactMatch = false;

async function loadPlans() {
    // Options and Tickers tabs are both driven by this one fetch (plans.json
    // carries diagonalPlans + universeBadges together) — just rendered into
    // two separate tab panes now.
    const meta = document.getElementById('plans-meta');
    try {
        const res = await fetch(DATA.plans);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const body = await res.json();
        const data = body.data || {};
        allPlans = data.diagonalPlans || [];
        putTimingByTicker = data.putTiming || {};
        planTickers = new Set(allPlans.map(p => String(p.ticker).toUpperCase()));
        renderPlansTable(allPlans);
        if (scannerCandidates.length) applyScannerFilter();   // hide scanner rows with no example setup
        const asOf = body.exportedAt
            ? 'Data as of ' + new Date(body.exportedAt).toLocaleString()
            : '';
        meta.textContent = asOf;
    } catch (e) {
        meta.textContent = '⚠ Could not load plans data: ' + e.message;
        document.getElementById('plans-results').innerHTML =
            '<div class="ke-empty">Data isn\'t available yet — check back soon.</div>';
    }
}

/** Jump to the Options tab, filtered down to a single ticker's active plans.
 *  Exact match — otherwise clicking "Options →" for ticker B would also
 *  pull in CPB, ABBV, etc. via substring matching. */
function showPlansForTicker(ticker) {
    plansTickerQuery = ticker;
    plansExactMatch = true;
    const input = document.getElementById('plans-ticker-filter');
    if (input) input.value = ticker;
    switchTab('plans');
    renderPlansTable(allPlans);
}

let putTimingByTicker = {};

function renderPlansTable(allPlansForTab) {
    const wrap = document.getElementById('plans-results');
    const title = document.getElementById('plans-title');

    const q = plansTickerQuery.trim().toUpperCase();
    const plans = !q ? allPlansForTab
        : plansExactMatch ? allPlansForTab.filter(p => p.ticker.toUpperCase() === q)
        : allPlansForTab.filter(p => p.ticker.toUpperCase().includes(q));
    tvChart('plans-chart', singleTicker(q, plans.map(p => p.ticker)));

    title.textContent = q
        ? '📊 Example setups — ' + plans.length + ' matching "' + plansTickerQuery.trim() + '"'
        : '📊 Example setups — ' + plans.length + ' right now · sorted by the Scanner\'s verdict, then trade score';

    if (!plans.length) {
        wrap.innerHTML = '<div class="ke-empty">' +
            (q ? 'No example setups match "' + escapeHtml(plansTickerQuery.trim()) + '".'
               : 'No example setups right now — check back soon.') +
            '</div>';
        return;
    }

    // Group by ticker, same as the source Options Plays page — a
    // ticker can have more than one active plan at once.
    const byTicker = {};
    for (const p of plans) (byTicker[p.ticker] = byTicker[p.ticker] || []).push(p);
    // Order: the Scanner's verdict first (KACHING PUT → WATCH → WAIT…), then the best trade score — so the top
    // trade idea is always one the Scanner likes (2026-12-19; the two tabs used to disagree, e.g. XLY vs WDAY).
    const best = t => Math.max(...byTicker[t].map(p => p.strategyScore || 0));
    const order = Object.keys(byTicker).sort((a, b) =>
        signalRank(scannerFor(a)) - signalRank(scannerFor(b)) || best(b) - best(a));
    let html = '';
    for (const ticker of order) html += renderTickerCard(ticker, byTicker[ticker]);
    wrap.innerHTML = html;
}

/** How a signal is shown: each word capitalised — "Kaching Put", "Watch", "Wait", "Too Extended", "Falling Knife". */
function signalText(signal) {
    if (!signal) return '—';
    // "KACHING PUT" → "Kaching Put", "FALLING KNIFE" → "Falling Knife" … (the data keeps the capitals)
    return signal.toLowerCase().replace(/\b[a-z]/g, ch => ch.toUpperCase());
}

const SIGNAL_RANK = { 'KACHING PUT': 0, 'WATCH': 1, 'WAIT': 2, 'TOO EXTENDED': 3, 'FALLING KNIFE': 4 };

/** The Scanner row for a ticker (null when the Scanner hasn't loaded or doesn't cover it). */
function scannerFor(ticker) {
    const c = scannerCandidates.find(c => c.ticker === ticker);
    if (c) return c;
    return scannerOthers[ticker] ? { ticker, signal: scannerOthers[ticker] } : null;   // past the top 20: verdict only
}

function signalRank(c) {
    return c && SIGNAL_RANK[c.signal] != null ? SIGNAL_RANK[c.signal] : 5;
}

/** "Scanner: Kaching Put" on a trade-idea card, coloured like the Scanner's signal (the score is on the Scanner tab). */
function scannerPill(ticker) {
    const c = scannerFor(ticker);
    if (!c) return scannerCandidates.length
        ? '<span class="sc-pill none" title="Not in the latest Scanner run">Scanner: —</span>' : '';
    const tone = c.signal === 'KACHING PUT' ? 'go' : c.signal === 'WATCH' ? 'watch' : 'stop';
    return '<span class="sc-pill ' + tone + '" title="The Scanner\'s verdict on timing — example setups are sorted by this first, then by trade score">Scanner: '
        + escapeHtml(signalText(c.signal)) + '</span>';
}

// ── Ticker/plan cards ────────────────────────────────────────────────
// Ported from prealerts' options.html (renderTickerCard/renderPlanCard) so
// the Options tab has the exact same look and feel as the real Options
// Plays page: full legs, net debit/credit, max profit/loss, break-even,
// ROR, IV rank, net Greeks, and the "Why" reasoning line. Read-only here:
// no "Track in KaChing" button (that's an admin-only write action).

const STRATEGY_NAMES = {
    WEEKLY_INCOME_DIAGONAL: 'KaChing Spread',
    DIAGONAL: 'Diagonal (PMCC)',
    CASH_SECURED_PUT: 'Cash-Secured Put',
    COVERED_CALL: 'Covered Call'
};

/** Format YYYYMMDD → "2027-Jan-15" (matches options.html's fmtExp) */
function fmtExp(exp) {
    if (!exp || exp.length < 8) return exp || '';
    const y = exp.substring(0, 4);
    const m = parseInt(exp.substring(4, 6), 10);
    const d = exp.substring(6, 8);
    return `${y}-${EXP_MONTHS[m - 1] || m}-${d}`;
}

/** The screener's direction as a read of the chart, so it isn't mistaken for "short this stock". */
function screenerLabel(direction) {
    return direction === 'BUY' ? 'Screener: Bullish' : direction === 'SHORT' ? 'Screener: Bearish' : 'Screener: Neutral';
}

function renderTickerCard(ticker, plans) {
    const first = plans[0];
    const dirColor = first.direction === 'BUY'   ? '#34d399'
        : first.direction === 'SHORT' ? '#f87171'
            : '#94a3b8';
    const price = first.underlyingPrice ? '$' + first.underlyingPrice.toFixed(2) : '—';
    const pt = putTimingFor(ticker);

    let body = '';
    plans.forEach((p, i) => { body += renderPlanCard(p, i + 1); });

    // Card colourway (style.css .kc-card): matches the trade direction
    const tone = first.direction === 'BUY' ? 'buy' : first.direction === 'SHORT' ? 'short' : '';
    return `<div class="kc-card ${tone}">
        <div class="kc-card-head">
            <div class="kc-head-top">
                <span class="kc-tk">${escapeHtml(ticker)}</span>
                <span class="kc-px">${price}</span>
            </div>
            <div class="kc-pills">
                ${first.direction ? `<span class="kc-pill" title="The stock screener's overall read of the chart — not a trade direction. Every Kaching idea sells puts."
                    style="color:${dirColor};background:${dirColor}22;border-color:${dirColor}55">${escapeHtml(screenerLabel(first.direction))}</span>` : ''}
                ${pt ? putTimingPill(pt.label, pt.why, 'kc-pill', 'Timing: ') : ''}
                ${scannerPill(ticker).replace('sc-pill ', 'sc-pill kc-pill ')}
            </div>
        </div>
        ${body}
    </div>`;
}

/** How long the insurance put lasts, in plain words (2026-12-19 — the old "Extended" label was easy to confuse with
 *  the "Too Extended" signal). Buckets from the app: SHORT < 30 days, MEDIUM < 90, EXTENDED < 180, LEAP 180+. */
function expirationWindowInfo(w, days) {
    const span = { SHORT: 'under a month', MEDIUM: '1–3 months', EXTENDED: '3–6 months', LEAP: 'over 6 months' }[w];
    const label = 'Insurance: ' + (days != null ? days + ' days' : (span || '?'));
    const tooltip = 'How long the insurance put lasts' + (span ? ' (' + span + ')' : '')
        + '. The book aims for about 120 days and closes it about 30 days before it ends.';
    return { label, tooltip };
}

function renderPlanCard(p, rank) {
    const score = p.strategyScore || 0;
    const scoreColor = score >= 80 ? '#34d399'
        : score >= 70 ? '#fbbf24'
            : '#94a3b8';
    const medal = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : '';
    const windowInfo = expirationWindowInfo(p.expirationWindow, p.daysToExpire);

    let legs = '';
    for (let i = 1; i <= 4; i++) {
        const action  = p['leg' + i + 'Action'];
        const right   = p['leg' + i + 'Right'];
        const strike  = p['leg' + i + 'Strike'];
        const exp     = p['leg' + i + 'Expiration'];
        const premium = p['leg' + i + 'Premium'];
        if (!action) continue;
        const arrow  = action === 'BUY' ? '▲' : '▼';
        const aColor = action === 'BUY' ? '#34d399' : '#f87171';
        const rightFull = right === 'P' ? 'PUT' : right === 'C' ? 'CALL' : (right || '');
        // What each leg is for (2026-12-19): the bought put is the insurance, the sold put the weekly income
        const role = right !== 'P' ? ''
            : action === 'BUY'
                ? `<span class="kc-role" title="${escapeHtml(windowInfo.tooltip)}">🛡 ${escapeHtml(windowInfo.label)}</span>`
                : '<span class="kc-role" title="The put you sell each week — it pays you">💵 Weekly income</span>';
        legs += `<div class="kc-leg">
            <span class="kc-act" style="color:${aColor}">${arrow} ${action}</span>
            <span class="kc-right">${right === 'P' ? (action === 'BUY' ? 'LONG PUT' : 'WEEKLY PUT') : rightFull}</span>
            <span class="kc-strike">$${strike != null ? strike.toFixed(2) : '?'}</span>
            <span class="kc-exp">${fmtExp(exp)}</span>
            <span class="kc-prem">${premium != null ? '@ $' + premium.toFixed(2) : ''}</span>
            ${role}
        </div>`;
    }

    const metrics = [];
    if (p.netDebitCredit != null) {
        const dcLabel = p.netDebitCredit >= 0 ? 'Net debit' : 'Net credit';
        const dcColor = p.netDebitCredit >= 0 ? '#f87171' : '#34d399';
        metrics.push(detailMetric(dcLabel, '$' + Math.abs(p.netDebitCredit).toFixed(2), dcColor));
    }
    // Labels say what the numbers are (2026-12-21): not true maximums — an optimistic total, one week's risk, an estimate
    if (p.maxProfit != null) metrics.push(detailMetric('If every week pays', '$' + p.maxProfit.toFixed(0), '#34d399',
        'Weekly premium × the weeks you can sell before closing the insurance a month early, per contract. Assumes every week pays in full, so it is a best case, not a promise.'));
    if (p.maxLoss != null)   metrics.push(detailMetric('Risk this week', '$' + p.maxLoss.toFixed(0), '#f87171',
        'The book\'s risk for one week, per contract: the gap between the two strikes minus this week\'s premium (the insurance cost when both strikes are the same). Not the most the whole trade could lose.'));
    if (p.breakEven != null) metrics.push(detailMetric('Break-even', '$' + p.breakEven.toFixed(2), '#94a3b8'));
    if (p.breakEvenLow != null && p.breakEvenHigh != null) {
        metrics.push(detailMetric('BE range',
            '$' + p.breakEvenLow.toFixed(0) + '-$' + p.breakEvenHigh.toFixed(0), '#94a3b8'));
    }
    if (p.returnOnRisk != null) metrics.push(detailMetric('Est. return', p.returnOnRisk.toFixed(0) + '%', '#60a5fa',
        'An estimate, not a promise: income if 70% of weeks pay, minus the insurance cost, as a % of the insurance cost.'));
    if (p.ivRank != null) {
        const ivColor = p.ivRank >= 60 ? '#f87171' : p.ivRank <= 30 ? '#34d399' : '#fbbf24';
        metrics.push(detailMetric('IV rank', p.ivRank.toFixed(0) + ' (' + (p.ivRegime || '?') + ')', ivColor));
    }
    if (p.netDelta != null) metrics.push(detailMetric('Net Δ', p.netDelta.toFixed(3), '#60a5fa'));
    if (p.netTheta != null) metrics.push(detailMetric('Net Θ', p.netTheta.toFixed(2), '#a78bfa'));

    return `<div class="kc-plan" style="border-left-color:${scoreColor}">
        <div style="display:flex;align-items:center;justify-content:space-between;
                    gap:16px;margin-bottom:10px">
            <div style="font-size:13px;font-weight:700;color:var(--text);
                        font-family:var(--font-mono)">
                ${medal} ${STRATEGY_NAMES[p.strategy] || p.strategy || 'KaChing Spread'}
            </div>
            <div style="font-family:var(--font-mono);font-size:14px;
                        font-weight:700;color:${scoreColor}" title="How good this setup looks, out of 100.">
                <span style="color:var(--muted);font-weight:400;font-size:9px;
                             text-transform:uppercase;letter-spacing:0.05em;
                             margin-right:5px">Score</span>${score.toFixed(1)}/100
            </div>
        </div>
        <div class="kc-legs" style="font-family:var(--font-mono);font-size:11px;color:var(--text);
                    line-height:1.7;margin-bottom:10px">${legs}</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));
                    gap:12px;font-family:var(--font-mono);font-size:11px;
                    padding:10px 0;border-top:1px solid rgba(var(--rd-rgb),.16);
                    border-bottom:1px solid rgba(var(--rd-rgb),.16);margin-bottom:10px">
            ${metrics.join('')}
        </div>
        ${p.reasoning ? renderWhyBox(p.reasoning) : ''}
    </div>`;
}

/** The "why" reasoning is the one place a visitor can see the actual case
 *  for a plan, so it gets its own callout instead of a muted throwaway
 *  line — narrative up top, the trailing technical setup readout (SMA/RSI
 *  etc., appended after " | Setup: ") broken out as scannable chips. */
function renderWhyBox(reasoning) {
    const sepIdx = reasoning.indexOf(' | Setup: ');
    const main = sepIdx === -1 ? reasoning : reasoning.slice(0, sepIdx);
    const setup = sepIdx === -1 ? '' : reasoning.slice(sepIdx + ' | Setup: '.length);
    const setupChips = setup
        ? setup.split(' · ').map(s => `<span style="display:inline-block;
              background:var(--bg2);border:1px solid var(--border);border-radius:6px;
              padding:2px 8px;margin:4px 6px 0 0;font-family:var(--font-mono);
              font-size:10px;color:var(--muted2)">${escapeHtml(s.trim())}</span>`).join('')
        : '';
    return `<div style="background:rgba(96,165,250,.06);border:1px solid rgba(96,165,250,.2);
                border-radius:var(--r);padding:12px 14px;margin-top:2px">
        <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;
                    font-size:11px;font-weight:700;color:#60a5fa">
            <span>💡</span><span>Why this idea</span>
        </div>
        <div style="font-size:12px;color:var(--text);line-height:1.6">${main.trim().split('\n')
            .map(l => `<div style="margin:2px 0">${escapeHtml(l.trim())}</div>`).join('')}</div>
        ${setupChips ? `<div style="margin-top:2px">${setupChips}</div>` : ''}
    </div>`;
}

function detailMetric(label, value, color, tip) {
    return `<div${tip ? ' title="' + escapeHtml(tip) + '" style="cursor:help"' : ''}>
        <div style="color:var(--muted);font-size:9px;text-transform:uppercase;
                    letter-spacing:1px;margin-bottom:2px">${label}</div>
        <div style="color:${color};font-weight:700;font-size:12px">${value}</div>
    </div>`;
}

// ── Shared formatting helpers ──────────────────────────────────────────

const EXP_MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function fmtPrice(d) {
    if (d === null || d === undefined) return '—';
    return '$' + d.toFixed(2);
}

function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g,
        c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
