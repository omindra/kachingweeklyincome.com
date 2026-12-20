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
    best:    'https://kachingweeklyincome-site.s3.us-east-1.amazonaws.com/data/best-by-category.json'
};

document.addEventListener('DOMContentLoaded', () => {
    // Shared by kaching.html (Options / Scanner / Tickers tabs) and best.html (🏆 Best by category) —
    // each page loads only the data it shows.
    const isKaching = !!document.getElementById('pane-plans');
    const isBest = !!document.getElementById('best-results');

    // Reveal the disclaimer only once the initial load has settled (success
    // or failure either way) — showing it immediately looks bad, since it'd
    // sit right under a bare "Loading…" line and then jump down once the
    // real content renders in.
    const loads = [];
    if (isKaching) loads.push(loadScanner(), loadPlans());
    if (isBest) loads.push(loadBest());
    Promise.allSettled(loads).then(() => {
        const disclaimer = document.getElementById('disclaimer-box');
        if (disclaimer) disclaimer.hidden = false;
    });
    if (!isKaching) return;

    initTabs();

    // Scanner "Options →" links jump to the Options tab filtered to that ticker.
    document.getElementById('scanner-results').addEventListener('click', (e) => {
        const link = e.target.closest('.ke-plans-link');
        if (!link) return;
        e.preventDefault();
        showPlansForTicker(link.dataset.ticker);
    });

    // Tickers tab "📊 Options" buttons do the same thing.
    document.getElementById('universe-badges').addEventListener('click', (e) => {
        const btn = e.target.closest('.uni-options-btn');
        if (!btn) return;
        showPlansForTicker(btn.dataset.ticker);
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
    document.getElementById('tickers-ticker-filter').addEventListener('input', (e) => {
        tickersQuery = e.target.value;
        applyTickersFilter();
    });

});

// ── Tabs ─────────────────────────────────────────────────────────────

function initTabs() {
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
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

async function loadScanner() {
    const meta = document.getElementById('scanner-meta');
    try {
        const res = await fetch(DATA.scanner);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const body = await res.json();
        const scanAt = body.data && body.data.scanAt;
        const candidates = (body.data && body.data.candidates) || [];
        scannerCandidates = candidates;
        renderEarningsBanner(candidates);
        applyScannerFilter();
        if (allPlans.length) renderPlansTable(allPlans);   // trade ideas sort by the scanner's verdict
        if (allBadges.length) applyTickersFilter();          // …and so do the Tickers
        meta.textContent = scanAt
            ? 'Scan from ' + new Date(scanAt).toLocaleString() + '  ·  ' + candidates.length + ' tickers'
            : candidates.length + ' tickers';
    } catch (e) {
        meta.textContent = '⚠ Could not load scanner data: ' + e.message;
        document.getElementById('scanner-results').innerHTML =
            '<div class="ke-empty">Data isn\'t available yet — check back soon.</div>';
    }
}

/** Re-filters the already-fetched scanner candidates by scannerTickerQuery
 *  and re-renders — no refetch, this is a pure client-side view filter. */
function applyScannerFilter() {
    const q = scannerTickerQuery.trim().toUpperCase();
    const filtered = q ? scannerCandidates.filter(c => c.ticker.toUpperCase().includes(q)) : scannerCandidates;
    renderScannerTable(filtered, q);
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
            (query ? 'No tickers match "' + escapeHtml(query) + '".' : 'No scan data yet — check back soon.') +
            '</div>';
        return;
    }
    const sorted = candidates.slice().sort((a, b) => b.totalScore - a.totalScore);
    wrap.innerHTML =
        '<div class="ke-table-wrap"><table class="ke-table"><thead><tr>' +
        '<th>Ticker</th><th title="Overall score, 0–100 — higher is better">Score</th><th title="What to do now — see Help for each label">Signal</th>' +
        '<th title="Is now a good time to sell puts on this stock? Hover a cell for why.">Put timing</th>' +
        '<th>Price</th>' +
        '<th title="Did worse than the market lately? (one that stopped falling can be a good start)">Laggard</th>' +
        '<th title="0–100 gauge: under 30 fell a lot, over 70 rose a lot. ✓ = turning up">RSI</th>' +
        '<th title="Is the push turning up? ✓ = yes">MACD</th>' +
        '<th title="Above the 50-day and 200-day averages? ✓ = yes">Trend</th>' +
        '<th title="Doing better or worse than the S&amp;P 500">RS vs SPY</th>' +
        '<th title="Are options on it expensive right now vs its own last year? Higher pays sellers more">IV Rank</th>' +
        '<th title="How easy the options are to trade">Liquidity</th>' +
        '<th title="Days until the next earnings report — funds (ETFs) have none">Earnings</th>' +
        '<th>Plans</th>' +
        '</tr></thead><tbody>' +
        sorted.map(scannerRowHtml).join('') +
        '</tbody></table></div>';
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
    return '<tr' + (rowCls ? ' class="' + rowCls + '"' : '') + '>' +
        '<td class="ticker">' + escapeHtml(c.ticker) + '</td>' +
        '<td><span class="ke-score ' + scoreCls + '"' + scoreTitle(c) + '>' + c.totalScore.toFixed(0) + '</span></td>' +
        '<td><span class="ke-signal ' + badge.cls + '" title="' + badge.title + '">' +
            escapeHtml(c.signal || '—') + '</span></td>' +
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
        '<td><a href="#" class="ke-plans-link" data-ticker="' + escapeHtml(c.ticker) +
            '" title="See the trade ideas for ' + escapeHtml(c.ticker) + '">Options →</a></td>' +
        '</tr>';
}

/** Score tooltip — the Put timing points already counted in the total. */
function scoreTitle(c) {
    if (c.putTimingAdjust == null) return '';
    const a = c.putTimingAdjust;
    return ' title="Includes Put timing ' + (a > 0 ? '+' : '') + a.toFixed(0) +
        ' points (🟢 Ready +15 · ⚪ Neutral 0 · 🔵 Extended −10 · 🟠 Pulling back / Falling −15 · 🔴 Broken −25)"';
}

// ── Put timing ─────────────────────────────────────────────────────────
// Is now a good time to SELL puts on this stock? From how far it sits off its
// 1-year high, its 20/50/200-day averages, RSI and the past week:
//   🟢 Ready — pulled back, sell puts      ⚪ Neutral — no clear signal
//   🔵 Extended — near the high: buy the long (insurance) put, wait to sell
//   🟠 Pulling back (uptrend intact) / Falling — still dropping, wait
//   🔴 Broken — below its averages, wait for a base
// Ready stays Ready until RSI passes 50. Each moves the scanner score by the points in brackets on Help.

const PUT_TIMING_TONE = { '🟢': 'ready', '🔵': 'extended', '⚪': 'mid', '🟠': 'falling', '🔴': 'broken' };

/** "🟢 Ready — sell puts" → a coloured "🟢 Ready" pill; full label + why on hover. */
function putTimingPill(label, why, extraCls) {
    if (!label) return '<span class="dim">—</span>';
    const tone = PUT_TIMING_TONE[Array.from(label)[0]] || 'mid';
    label = label.replace('Mid-range', 'Neutral');   // exports before 2026-12-15 say Mid-range
    const tip = label + (why ? ' — ' + why : '');
    return '<span class="pt-pill ' + tone + (extraCls ? ' ' + extraCls : '') + '" title="' + escapeHtml(tip) + '">' +
        escapeHtml(label.split(' — ')[0]) + '</span>';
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
    return c.trendScore.toFixed(0) + '/15 ' + p50 + ' ' + p200;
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
    lottery: '⚡ Big-move options (today)'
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
    if (!categories.length) { wrap.innerHTML = '<div class="ke-empty">No picks yet — check back soon.</div>'; return; }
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

// ── Plans tab (universe badges + Active Diagonal Weekly Plans) ────────

let allPlans = [];
let plansTickerQuery = '';
let plansExactMatch = false;

async function loadPlans() {
    // Options and Tickers tabs are both driven by this one fetch (plans.json
    // carries diagonalPlans + universeBadges together) — just rendered into
    // two separate tab panes now.
    const meta = document.getElementById('plans-meta');
    const tickersMeta = document.getElementById('tickers-meta');
    try {
        const res = await fetch(DATA.plans);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const body = await res.json();
        const data = body.data || {};
        allBadges = data.universeBadges || [];
        universeCountTotal = data.universeCount;
        allPlans = data.diagonalPlans || [];
        putTimingByTicker = data.putTiming || {};
        applyTickersFilter();
        renderPlansTable(allPlans);
        const asOf = body.exportedAt
            ? 'Data as of ' + new Date(body.exportedAt).toLocaleString()
            : '';
        meta.textContent = asOf;
        tickersMeta.textContent = asOf;
    } catch (e) {
        meta.textContent = '⚠ Could not load plans data: ' + e.message;
        tickersMeta.textContent = '⚠ Could not load ticker data: ' + e.message;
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

let allBadges = [];
let putTimingByTicker = {};
let universeCountTotal = null;
let tickersQuery = '';

/** Re-filters the already-fetched universe badges by tickersQuery and
 *  re-renders — no refetch, this is a pure client-side view filter. */
function applyTickersFilter() {
    const q = tickersQuery.trim().toUpperCase();
    const filtered = q ? allBadges.filter(b => b.ticker.toUpperCase().includes(q)) : allBadges;
    // Same order as the Options tab: the Scanner's verdict first, then the best trade score (2026-12-19)
    const sorted = filtered.slice().sort((a, b) =>
        signalRank(scannerFor(a.ticker)) - signalRank(scannerFor(b.ticker))
        || (b.strategyScore == null ? -1 : b.strategyScore) - (a.strategyScore == null ? -1 : a.strategyScore));
    renderUniverseBadges(sorted, q);
}

function renderUniverseBadges(badges, query) {
    const wrap = document.getElementById('universe-badges');
    const title = document.getElementById('universe-title');
    if (!allBadges.length) { wrap.innerHTML = ''; title.textContent = ''; return; }
    const total = universeCountTotal != null ? universeCountTotal : allBadges.length;
    title.textContent = query
        ? '📡 Stocks and funds — ' + badges.length + ' of ' + total + ' match "' + escapeHtml(query) + '"'
        : '📡 All the stocks and funds we follow — ' + total + ' · sorted by the Scanner\'s verdict, then trade score';
    wrap.innerHTML = badges.length
        ? badges.map(badgeHtml).join('')
        : '<div class="ke-empty">No tickers match "' + escapeHtml(query) + '".</div>';
}

function badgeHtml(b) {
    const biasCls = b.smcBias == null ? 'no-data'
        : (b.smcBias === 'BULLISH' ? 'bull' : (b.smcBias === 'BEARISH' ? 'bear' : 'neutral'));

    let moveHtml = '';
    if (b.monthChangePct != null) {
        const m = b.monthChangePct;
        const cls = m >= 2 ? 'up' : (m <= -2 ? 'down' : 'flat');
        const arrow = m >= 2 ? '↑ ' : (m <= -2 ? '↓ ' : '↔ ');
        moveHtml = '<span class="uni-move ' + cls + '" title="1-month price change">' +
            arrow + m.toFixed(1) + '%</span>';
    }

    let scoreHtml = '';
    if (b.strategyScore != null) {
        const cls = b.strategyScore >= 70 ? 's-high' : (b.strategyScore >= 50 ? 's-mid' : 's-low');
        scoreHtml = '<span class="uni-strat-score ' + cls + '" title="Score of its latest weekly income trade idea">' +
            Math.round(b.strategyScore) + '</span>';
    }

    const suggestionHtml = '<span class="uni-suggestion ' + escapeHtml(b.suggestionClass || 'noscan') +
        '" title="' + escapeHtml(b.suggestionTooltip || '') + '">' + escapeHtml(b.suggestion || '—') + '</span>';

    let row2 = '';
    if (b.smcBias != null) {
        let scoreBadge = '';
        if (b.score != null) {
            const cls = b.score >= 8 ? 'high' : (b.score >= 6 ? 'mid' : '');
            scoreBadge = '<span class="uni-score ' + cls + '" title="Screener score">' + b.score + '</span>';
        }
        row2 += '<div class="uni-row2">' +
            '<span class="uni-bias ' + escapeHtml(b.smcBias) + '">' + escapeHtml(b.smcBias) + '</span>' +
            (b.price != null ? '<span>$' + b.price.toFixed(2) + '</span>' : '') +
            (b.rrRatio != null && b.rrRatio > 0 ? '<span>' + b.rrRatio.toFixed(1) + 'R</span>' : '') +
            scoreBadge +
            '</div>';

        const tags = [];
        if (b.inFvgZone) tags.push('<span class="uni-tag fvg" title="FVG: price is in a gap left by a fast move — it often comes back to fill it">FVG</span>');
        if (b.bosDetected) tags.push('<span class="uni-tag bos" title="BOS: price broke past its last swing high or low — the trend may be continuing">BOS</span>');
        if (b.chochDetected) tags.push('<span class="uni-tag choch" title="CHoCH: the trend may be changing direction">CHoCH</span>');
        if (b.highConviction) tags.push('<span class="uni-tag fire" title="A strong setup">🔥</span>');
        if (tags.length) row2 += '<div class="uni-row2" style="margin-top:3px">' + tags.join('') + '</div>';
    } else {
        row2 = '<div class="uni-row2" style="margin-top:3px"><span class="uni-no-screener">no screener data yet</span></div>';
    }

    const pt = putTimingFor(b.ticker);
    if (pt) row2 += '<div class="uni-row2" style="margin-top:4px">' + putTimingPill(pt.label, pt.why) +
        (pt.weeklyOptions === false ? '<span class="uni-tag" title="No weekly options — monthly expiries only">📅 monthly</span>' : '') +
        '</div>';
    const sc = scannerPill(b.ticker);
    if (sc) row2 += '<div class="uni-row2" style="margin-top:4px">' + sc.replace('sc-pill ', 'sc-pill sc-left ') + '</div>';

    const optionsBtnHtml = '<button type="button" class="uni-options-btn" data-ticker="' +
        escapeHtml(b.ticker) + '" title="See the trade ideas for ' + escapeHtml(b.ticker) +
        '">📊</button>';

    return '<div class="uni-badge ' + biasCls + '" title="' + escapeHtml(b.notes || b.ticker) + '">' +
        '<div class="uni-row1">' +
            '<span class="uni-ticker">' + escapeHtml(b.ticker) + '</span>' +
            moveHtml + scoreHtml +
            '<span class="uni-spacer"></span>' +
            suggestionHtml +
            optionsBtnHtml +
        '</div>' +
        row2 +
        '</div>';
}

function renderPlansTable(allPlansForTab) {
    const wrap = document.getElementById('plans-results');
    const title = document.getElementById('plans-title');

    const q = plansTickerQuery.trim().toUpperCase();
    const plans = !q ? allPlansForTab
        : plansExactMatch ? allPlansForTab.filter(p => p.ticker.toUpperCase() === q)
        : allPlansForTab.filter(p => p.ticker.toUpperCase().includes(q));

    title.textContent = q
        ? '📊 Trade ideas — ' + plans.length + ' matching "' + plansTickerQuery.trim() + '"'
        : '📊 Trade ideas — ' + plans.length + ' right now · sorted by the Scanner\'s verdict, then trade score';

    if (!plans.length) {
        wrap.innerHTML = '<div class="ke-empty">' +
            (q ? 'No trade ideas match "' + escapeHtml(plansTickerQuery.trim()) + '".'
               : 'No trade ideas right now — check back soon.') +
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

const SIGNAL_RANK = { 'KACHING PUT': 0, 'WATCH': 1, 'WAIT': 2, 'TOO EXTENDED': 3, 'FALLING KNIFE': 4 };

/** The Scanner row for a ticker (null when the Scanner hasn't loaded or doesn't cover it). */
function scannerFor(ticker) {
    return scannerCandidates.find(c => c.ticker === ticker) || null;
}

function signalRank(c) {
    return c && SIGNAL_RANK[c.signal] != null ? SIGNAL_RANK[c.signal] : 5;
}

/** "🔎 Scanner: KACHING PUT · 73" on a trade-idea card, coloured like the Scanner's signal. */
function scannerPill(ticker) {
    const c = scannerFor(ticker);
    if (!c) return scannerCandidates.length
        ? '<span class="sc-pill none" title="Not in the latest Scanner run">🔎 Scanner: —</span>' : '';
    const tone = c.signal === 'KACHING PUT' ? 'go' : c.signal === 'WATCH' ? 'watch' : 'stop';
    return '<span class="sc-pill ' + tone + '" title="The Scanner\'s verdict on timing — trade ideas are sorted by this first, then by trade score">🔎 Scanner: '
        + escapeHtml(c.signal || '?') + ' · ' + Math.round(c.totalScore || 0) + '</span>';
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
    return direction === 'BUY' ? 'Screener: bullish' : direction === 'SHORT' ? 'Screener: bearish' : 'Screener: neutral';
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
            <div>
                <span style="font-size:20px;font-weight:900;color:var(--text);
                             font-family:var(--font-mono);letter-spacing:1px">${escapeHtml(ticker)}</span>
                ${first.direction ? `<span title="The stock screener's overall read of the chart — not a trade direction. Every Kaching idea sells puts."
                             style="font-size:11px;color:${dirColor};font-weight:700;
                             margin-left:12px;font-family:var(--font-mono);
                             padding:2px 8px;background:${dirColor}22;
                             border-radius:var(--r)">${escapeHtml(screenerLabel(first.direction))}</span>` : ''}
                ${pt ? putTimingPill(pt.label, pt.why, 'pt-card') : ''}
                ${scannerPill(ticker)}
            </div>
            <div style="font-size:18px;font-weight:700;color:var(--text);
                        font-family:var(--font-mono)">${price}</div>
        </div>
        ${body}
    </div>`;
}

/** Plain-language label + explanation for the long (insurance) leg's
 *  expiration bucket — the raw enum (EXTENDED/STANDARD/NEAR/...) means
 *  nothing to a site visitor on its own. */
function expirationWindowInfo(w) {
    if (!w) return null;
    const label = w.charAt(0) + w.slice(1).toLowerCase();
    const tooltips = {
        EXTENDED: 'The insurance put lasts longer than usual, so you replace it less often.',
        STANDARD: 'The insurance put lasts the usual time (about 3 to 5 months).',
        NEAR: 'The insurance put ends sooner than usual, so you will replace it sooner.'
    };
    return { label, tooltip: tooltips[w] || 'How long this plan\'s insurance put lasts.' };
}

function renderPlanCard(p, rank) {
    const score = p.strategyScore || 0;
    const scoreColor = score >= 80 ? '#34d399'
        : score >= 70 ? '#fbbf24'
            : '#94a3b8';
    const medal = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : '';
    const windowInfo = expirationWindowInfo(p.expirationWindow);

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
        legs += `<div>
            <span style="color:${aColor};font-weight:700">${arrow} ${action}</span>
            ${rightFull}
            <span style="color:var(--text);font-weight:700">$${strike != null ? strike.toFixed(0) : '?'}</span>
            <span style="color:var(--muted)">${fmtExp(exp)}
            ${premium != null ? ' @ $' + premium.toFixed(2) : ''}</span>
        </div>`;
    }

    const metrics = [];
    if (p.netDebitCredit != null) {
        const dcLabel = p.netDebitCredit >= 0 ? 'Net debit' : 'Net credit';
        const dcColor = p.netDebitCredit >= 0 ? '#f87171' : '#34d399';
        metrics.push(detailMetric(dcLabel, '$' + Math.abs(p.netDebitCredit).toFixed(2), dcColor));
    }
    if (p.maxProfit != null) metrics.push(detailMetric('Max profit', '$' + p.maxProfit.toFixed(0), '#34d399'));
    if (p.maxLoss != null)   metrics.push(detailMetric('Max loss', '$' + p.maxLoss.toFixed(0), '#f87171'));
    if (p.breakEven != null) metrics.push(detailMetric('Break-even', '$' + p.breakEven.toFixed(2), '#94a3b8'));
    if (p.breakEvenLow != null && p.breakEvenHigh != null) {
        metrics.push(detailMetric('BE range',
            '$' + p.breakEvenLow.toFixed(0) + '-$' + p.breakEvenHigh.toFixed(0), '#94a3b8'));
    }
    if (p.returnOnRisk != null) metrics.push(detailMetric('ROR', p.returnOnRisk.toFixed(0) + '%', '#60a5fa'));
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
                <span style="color:var(--muted);font-weight:400;font-size:10px;
                             margin-left:6px">
                    ${windowInfo ? `<span title="${escapeHtml(windowInfo.tooltip)}"
                        style="border-bottom:1px dotted var(--muted);cursor:help">${escapeHtml(windowInfo.label)}</span> · ` : ''}${p.daysToExpire != null ? p.daysToExpire : '?'}d
                </span>
            </div>
            <div style="font-family:var(--font-mono);font-size:14px;
                        font-weight:700;color:${scoreColor}" title="How good this trade idea looks, out of 100.">
                <span style="color:var(--muted);font-weight:400;font-size:9px;
                             text-transform:uppercase;letter-spacing:0.05em;
                             margin-right:5px">Score</span>${score.toFixed(1)}/100
            </div>
        </div>
        <div style="font-family:var(--font-mono);font-size:11px;color:var(--text);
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

function detailMetric(label, value, color) {
    return `<div>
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
