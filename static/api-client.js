(function () {
  'use strict';

  const CHART_COLORS = ['#818cf8', '#a78bfa', '#c084fc', '#22d3ee', '#f472b6'];
  const CHART_TEXT = '#94a3b8';
  if (window.Chart) {
    Chart.defaults.color = CHART_TEXT;
    Chart.defaults.font.family = 'Inter';
  }

  const state = {
    activeView: 'overview',
    activeApplication: 'global',
    targetAudienceSegment: 'all',
    threatApp: 'all',
    threatCategory: 'all',
    threatRegion: 'all',
    charts: {}
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(val) {
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatCompact(num) {
    const n = Number(num || 0);
    if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return n.toLocaleString();
  }

  async function fetchJson(url) {
    const res = await fetch(url, { headers: { 'Accept': 'application/json' } });
    if (!res.ok) {
      throw new Error('API request failed (' + res.status + '): ' + url);
    }
    return res.json();
  }

  function destroyChart(id) {
    const el = $(id);
    if (!el || !window.Chart) return;
    const existing = Chart.getChart(el);
    if (existing) existing.destroy();
  }

  function chartOptions(extra) {
    return Object.assign({
      responsive: true,
      maintainAspectRatio: true,
      plugins: { legend: { labels: { boxWidth: 10, padding: 14 } } }
    }, extra || {});
  }

  function setText(id, val) {
    const el = $(id);
    if (el) el.textContent = val;
  }

  function populateSelect(el, options, selectedValue) {
    if (!el) return;
    el.innerHTML = options.map(opt =>
      `<option value="${escapeHtml(opt.value)}">${escapeHtml(opt.label)}</option>`
    ).join('');
    if (selectedValue != null && options.some(o => o.value === selectedValue)) {
      el.value = selectedValue;
    }
  }

  async function loadFilters() {
    const meta = await fetchJson('/api/filters');

    const appOptions = [{ value: 'global', label: 'Worldwide overview' }].concat(
      (meta.platforms || []).map(p => ({ value: p.slug, label: p.name }))
    );
    populateSelect($('application'), appOptions, state.activeApplication);

    const segOptions = (meta.segments || []).map(s => ({ value: s.id, label: s.label }));
    populateSelect($('audience'), segOptions, state.targetAudienceSegment);

    const threatAppOptions = [{ value: 'all', label: 'All Apps' }].concat(
      (meta.platforms || []).map(p => ({ value: p.slug, label: p.name }))
    );
    populateSelect($('threatApp'), threatAppOptions, state.threatApp);

    const threatCatOptions = [{ value: 'all', label: 'All Threat Categories' }].concat(
      (meta.threat_types || []).map(t => ({ value: t.type, label: t.label }))
    );
    populateSelect($('threatCategory'), threatCatOptions, state.threatCategory);
  }

  async function refreshOverviewAndSummary() {
    const params = new URLSearchParams({
      platform: state.activeApplication,
      segment: state.targetAudienceSegment
    });

    const [overview, summary] = await Promise.all([
      fetchJson('/api/analytics/overview?' + params.toString()),
      fetchJson('/api/summary?' + params.toString())
    ]);

    renderOverview(overview, summary);
  }

  function renderOverview(overview, summary) {
    const k = overview.kpis || {};
    const sk = summary.kpis || {};
    const cyber = summary.cyber_layer || {};

    setText('pageSubtitle', `Showing ${overview.scope_label} · ${overview.segment_label} (${Number(k.post_count || 0).toLocaleString()} posts · ${Number(k.trend_count || 0)} trends).`);

    const kpiPoints = $('kpiPoints');
    if (kpiPoints) kpiPoints.innerHTML = `${Number(k.post_count || 0).toLocaleString()}<span class="text-sm text-violet-300"> posts</span>`;

    const kpiTrends = $('kpiTrends');
    if (kpiTrends) kpiTrends.innerHTML = `${Number(k.trend_count || 0).toLocaleString()}<span class="text-sm text-indigo-300"> trends</span>`;

    const kpiConf = $('kpiConfidence');
    if (kpiConf) kpiConf.innerHTML = `${Number(k.confidence_pct || 0).toFixed(1)}%<span class="text-sm text-emerald-300"> calibrated</span>`;

    setText('popularityTitle', `${overview.scope_label} · ${overview.segment_label} engagement mix`);
    setText('popularitySubtitle', overview.scope === 'global' ? 'App Market Share (Pie)' : 'Regional Share (Pie)');
    setText('categoryTitle', `${overview.segment_label} category demand on ${overview.scope_label}`);
    setText('compareTitle', `${overview.scope_label} · Likes & Shares vs Comments`);
    setText('audienceLabel', `${overview.scope_label} · ${overview.segment_label}`);

    // Doughnut chart (uses cohesive violet/cyan/pink palette with exact SQLite post counts)
    const popRows = overview.popularity_chart || [];
    destroyChart('popularityChart');
    if ($('popularityChart')) {
      state.charts.popularity = new Chart($('popularityChart'), {
        type: 'doughnut',
        data: {
          labels: popRows.map(r => r.label),
          datasets: [{
            data: popRows.map(r => Number(r.post_count || 0)),
            backgroundColor: popRows.map((_, i) => CHART_COLORS[i % CHART_COLORS.length]),
            borderWidth: 0,
            hoverOffset: 8
          }]
        },
        options: chartOptions({
          cutout: '68%',
          plugins: {
            legend: { position: 'bottom', labels: { boxWidth: 10, padding: 14 } },
            tooltip: { callbacks: { label: item => ` ${item.label}: ${Number(item.raw).toLocaleString()} posts` } }
          }
        })
      });
    }

    // Category demand bar chart (plots exact SQLite post counts out of 800)
    const catRows = overview.category_chart || [];
    destroyChart('categoryChart');
    if ($('categoryChart')) {
      state.charts.category = new Chart($('categoryChart'), {
        type: 'bar',
        data: {
          labels: catRows.map(r => r.label),
          datasets: [{
            label: 'Posts',
            data: catRows.map(r => Number(r.post_count || 0)),
            backgroundColor: CHART_COLORS,
            borderRadius: 8,
            borderSkipped: false
          }]
        },
        options: chartOptions({
          plugins: {
            legend: { display: false },
            tooltip: { callbacks: { label: item => ` ${Number(item.raw).toLocaleString()} posts` } }
          },
          scales: {
            x: { grid: { display: false }, border: { display: false } },
            y: { grid: { color: 'rgba(255,255,255,.06)' }, border: { display: false }, beginAtZero: true, ticks: { precision: 0 } }
          }
        })
      });
    }

    // Compare chart (Likes & Shares vs Comments)
    const compRows = overview.compare_chart || [];
    destroyChart('compareChart');
    if ($('compareChart')) {
      state.charts.compare = new Chart($('compareChart'), {
        type: 'bar',
        data: {
          labels: compRows.map(r => r.label),
          datasets: [
            { label: 'Likes & Shares', data: compRows.map(r => Number(r.amplification || 0)), backgroundColor: '#818cf8', borderRadius: 7, borderSkipped: false },
            { label: 'Comments', data: compRows.map(r => Number(r.conversations || 0)), backgroundColor: '#c084fc', borderRadius: 7, borderSkipped: false }
          ]
        },
        options: chartOptions({
          scales: {
            x: { grid: { display: false }, border: { display: false } },
            y: { grid: { color: 'rgba(255,255,255,.06)' }, border: { display: false }, beginAtZero: true, ticks: { callback: v => formatCompact(v) } }
          }
        })
      });
    }

    // Category bars
    const maxPosts = Math.max(1, ...catRows.map(r => Number(r.post_count || 0)));
    const catBarsEl = $('categoryBars');
    if (catBarsEl) {
      catBarsEl.innerHTML = catRows.map(r => {
        const cnt = Number(r.post_count || 0);
        const pct = cnt > 0 ? Math.max(6, Math.round((cnt / maxPosts) * 100)) : 0;
        return `<div>
          <div class="mb-2 flex justify-between text-xs font-semibold">
            <span class="text-slate-300">${escapeHtml(r.label)}</span>
            <span class="text-violet-300">${cnt.toLocaleString()} posts (${pct}%)</span>
          </div>
          <div class="h-2 overflow-hidden rounded-full bg-slate-800">
            <div class="progress-fill h-full rounded-full" style="width:${pct}%"></div>
          </div>
        </div>`;
      }).join('');
    }

    // Database highlights
    const sent = k.sentiment || summary.sentiment_breakdown || {};
    const topPop = popRows[0];
    const topTopic = catRows[0];
    const sp = overview.sampled_post;
    const insights = [
      [`Leading ${overview.scope === 'global' ? 'platform' : 'region'}`, topPop ? `${topPop.label} (${Number(topPop.volume || 0).toLocaleString()} interactions · ${Number(topPop.post_count || 0)} posts)` : 'N/A', 'text-pink-300'],
      ['Sentiment & top topic', `${topTopic ? topTopic.label : 'General'} · ${Number(sent.positive || 0)} positive / ${Number(sent.neutral || 0)} neutral / ${Number(sent.negative || 0)} negative`, 'text-emerald-300'],
      sp
        ? [`Sampled DB post (${sp.platform_name} · ${sp.city})`, `${sp.author_name}: "${sp.text.slice(0, 96)}${sp.text.length > 96 ? '…' : ''}" (${sp.likes} likes)`, 'text-violet-300']
        : ['Sampled DB post', 'No matching posts for this filter', 'text-violet-300']
    ];
    const quickEl = $('quickInsights');
    if (quickEl) {
      quickEl.innerHTML = insights.map(([label, value, color]) =>
        `<div class="rounded-xl border border-white/10 bg-white/[.035] p-3">
          <p class="text-xs text-slate-400">${escapeHtml(label)}</p>
          <p class="mt-1 text-sm font-bold ${color}">${escapeHtml(value)}</p>
        </div>`
      ).join('');
    }

    // Natural database-backed predictions & suggestions
    const preds = overview.predictions || [];
    const tilesEl = $('predictionTiles');
    if (tilesEl) {
      tilesEl.innerHTML = preds.map(p => {
        const g = Number(p.growth_percent || 0);
        const sign = g >= 0 ? '+' : '';
        return `<div class="rounded-xl border border-emerald-400/20 bg-emerald-400/[.055] p-3">
          <span class="rounded-full bg-emerald-400/15 px-2 py-1 text-[10px] font-bold text-emerald-300">${sign}${g.toFixed(1)}% · ${escapeHtml(p.direction)} (${p.horizon_days}d)</span>
          <p class="mt-3 text-sm font-bold text-white">${escapeHtml(p.trend_name)}</p>
          <p class="mt-1 text-xs leading-5 text-slate-300">${escapeHtml(p.platform_name)} · ${Math.round(Number(p.confidence || 0) * 100)}% conf</p>
        </div>`;
      }).join('');
    }

    const topPred = preds[0];
    setText('suggestionText', topPred
      ? `${topPred.trend_name} on ${topPred.platform_name} (${topPred.city}) shows ${Number(topPred.growth_percent || 0).toFixed(1)}% trend growth — ${topPred.explanation}`
      : 'No matching forecasts for the active filter.');

    const planItems = topPred ? [
      `Top platform: ${topPred.platform_name} (${topPred.city})`,
      `Topic: ${topPred.topic} (${topPred.prediction_type})`,
      `Peak window: ${overview.peak_window || 'N/A'} · ${topPred.model_version}`
    ] : ['Adjust filter scope to inspect platform predictions.'];
    const planEl = $('audiencePlan');
    if (planEl) {
      planEl.innerHTML = planItems.map(item =>
        `<div class="rounded-lg border border-white/10 bg-white/[.035] px-3 py-2 text-xs leading-5 text-slate-300">${escapeHtml(item)}</div>`
      ).join('');
    }

    // Overview Threat Snapshot
    setText('ovHighRiskClusters', Number(cyber.high_risk_clusters || 0).toLocaleString());
    setText('ovPhishingSignals', Number(cyber.phishing_signals || 0).toLocaleString());
    setText('ovBotCoordination', Number(cyber.bot_coordination || 0).toLocaleString());
    setText('ovThreatRiskLevel', (cyber.risk_level || 'LOW') + ' RISK');
    setText('ovThreatScore', Number(cyber.threat_score || 0));

    const sigEl = $('ovPrioritySignals');
    if (sigEl) {
      const sigs = cyber.priority_signals || [];
      sigEl.innerHTML = sigs.map(s => {
        const sev = String(s.severity || 'low').toUpperCase();
        const sevCls = sev === 'CRITICAL' ? 'text-rose-300' : sev === 'HIGH' ? 'text-orange-300' : sev === 'MEDIUM' ? 'text-amber-300' : 'text-violet-300';
        return `<div class="flex items-center justify-between gap-2 rounded-lg bg-white/[.035] px-3 py-2">
          <span class="truncate text-xs text-slate-300">${escapeHtml(s.title)} (${escapeHtml(s.platform_name)})</span>
          <span class="shrink-0 text-[10px] font-bold ${sevCls}">${escapeHtml(sev)}</span>
        </div>`;
      }).join('');
    }

    // Individual Apps cards & forecast chart
    const appCardsEl = $('appCards');
    if (appCardsEl) {
      const cards = overview.app_cards || [];
      appCardsEl.innerHTML = cards.map(c => {
        const advice = (c.advice || []).map(item =>
          `<li class="flex gap-2"><span class="text-violet-300">•</span>${escapeHtml(item)}</li>`
        ).join('');
        return `<article class="glass glow-border flex flex-col rounded-2xl p-5 transition duration-300 hover:-translate-y-1">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-3">
              <div class="rounded-xl border border-white/10 bg-white/5 p-2.5 text-indigo-300">
                <i data-lucide="${escapeHtml(c.icon || 'globe')}" class="h-5 w-5"></i>
              </div>
              <div>
                <h3 class="font-display text-lg font-extrabold text-white">${escapeHtml(c.name)}</h3>
                <p class="text-xs text-violet-300">${escapeHtml(c.category)} · ${Number(c.post_count || 0)} posts</p>
              </div>
            </div>
            <span class="rounded-full bg-indigo-400/10 px-2 py-1 text-[10px] font-bold text-indigo-200">DB LIVE</span>
          </div>
          <div class="mt-5 space-y-3">
            <div class="rounded-xl bg-white/[.035] p-3">
              <p class="text-[10px] font-bold uppercase tracking-wider text-slate-500">Peak activity window</p>
              <p class="mt-1 text-sm font-semibold text-slate-200">${escapeHtml(c.peak_time || 'N/A')}</p>
            </div>
            <div class="rounded-xl bg-white/[.035] p-3">
              <p class="text-[10px] font-bold uppercase tracking-wider text-slate-500">Top observed topic</p>
              <p class="mt-1 text-sm font-semibold text-slate-200">${escapeHtml(c.top_topic || 'N/A')}</p>
            </div>
            <div class="rounded-xl border border-emerald-400/15 bg-emerald-400/[.05] p-3">
              <p class="text-[10px] font-bold uppercase tracking-wider text-emerald-400">Fastest rising trend</p>
              <p class="mt-1 text-sm font-semibold text-emerald-100">${escapeHtml(c.booming_trend || 'N/A')} (+${Number(c.top_growth || 0).toFixed(1)}%)</p>
            </div>
          </div>
          <p class="mt-4 text-xs text-indigo-200">${Number(c.interactions || 0).toLocaleString()} post interactions</p>
          <div class="mt-4 border-t border-white/10 pt-4">
            <p class="text-xs font-bold uppercase tracking-wider text-violet-300">Database intelligence signals</p>
            <ul class="mt-2 space-y-1.5 text-xs leading-5 text-slate-400">${advice}</ul>
          </div>
        </article>`;
      }).join('');
    }

    const fc = overview.forecast_chart || { labels: [], datasets: [] };
    destroyChart('forecastChart');
    if ($('forecastChart')) {
      state.charts.forecast = new Chart($('forecastChart'), {
        type: 'line',
        data: {
          labels: fc.labels || [],
          datasets: (fc.datasets || []).map((ds, idx) => ({
            label: ds.label,
            data: ds.data,
            borderColor: ds.color || CHART_COLORS[idx % CHART_COLORS.length],
            backgroundColor: idx === 0 ? 'rgba(129,140,248,.12)' : 'transparent',
            fill: idx === 0,
            tension: 0.42,
            pointRadius: 3
          }))
        },
        options: chartOptions({
          scales: {
            x: { grid: { display: false }, border: { display: false } },
            y: { grid: { color: 'rgba(255,255,255,.06)' }, border: { display: false }, ticks: { callback: v => formatCompact(v) } }
          }
        })
      });
    }

    setText('dataFreshnessText', `${Number(sk.total_posts || 0).toLocaleString()} posts · ${Number(sk.total_threats || 0).toLocaleString()} threats`);
    setText('liveStatus', `Updated ${new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' }).format(new Date())}`);
    if (window.lucide) lucide.createIcons();
  }

  async function refreshThreats() {
    const params = new URLSearchParams({
      platform: state.threatApp,
      type: state.threatCategory
    });
    const data = await fetchJson('/api/analytics/threats?' + params.toString());
    renderThreats(data);
  }

  function renderThreats(data) {
    const k = data.kpis || {};
    const mon = data.monitoring || {};

    setText('overallThreats', Number(k.overall_threats || 0).toLocaleString());
    const delta = Number(k.delta_pct || 0);
    setText('threatDeltaText', `${delta >= 0 ? '+' : ''}${delta}% vs prior 30d window`);
    setText('criticalThreats', Number(k.critical_threats || 0).toLocaleString());
    setText('coordinatedThreats', Number(k.coordinated_clusters || 0).toLocaleString());

    setText('peakThreatTime', 'Peak window: ' + (mon.peak_threat_time || 'N/A'));
    setText('highestThreat', mon.highest_threat || 'N/A');
    setText('escalatingVector', mon.escalating_vector || 'N/A');

    const catLabel = state.threatCategory === 'all' ? 'ALL SIGNALS' : state.threatCategory.replace('_', ' ').toUpperCase();
    const appLabel = state.threatApp === 'all' ? 'ALL APPS' : state.threatApp.toUpperCase();
    setText('threatFilterBadge', `${catLabel} · ${appLabel}`);

    const cats = data.category_bars || [];
    destroyChart('threatMatrixChart');
    if ($('threatMatrixChart')) {
      state.charts.threatMatrix = new Chart($('threatMatrixChart'), {
        type: 'bar',
        data: {
          labels: cats.map(c => c.label),
          datasets: [{
            label: 'Signal Count',
            data: cats.map(c => Number(c.count || 0)),
            backgroundColor: ['#f43f5e', '#fb923c', '#a78bfa'],
            borderRadius: 8
          }]
        },
        options: chartOptions({
          plugins: { legend: { display: false } },
          scales: {
            x: { grid: { display: false }, border: { display: false } },
            y: { beginAtZero: true, grid: { color: 'rgba(255,255,255,.06)' }, border: { display: false } }
          }
        })
      });
    }

    const regions = data.region_bars || [];
    const audEl = $('threatAudienceBars');
    if (audEl) {
      audEl.innerHTML = regions.map(r =>
        `<div>
          <div class="mb-1 flex justify-between text-xs">
            <span class="text-slate-300">${escapeHtml(r.region)}</span>
            <span class="font-semibold text-slate-400">${Number(r.count || 0)} (${Number(r.percent || 0).toFixed(1)}%)</span>
          </div>
          <div class="h-2 overflow-hidden rounded-full bg-white/5">
            <div class="h-full rounded-full bg-gradient-to-r from-indigo-400 to-violet-400 transition-all duration-500" style="width:${Number(r.intensity || 0)}%"></div>
          </div>
        </div>`
      ).join('');
    }

    const feedEl = $('threatFeed');
    if (feedEl) {
      const feed = data.priority_feed || [];
      feedEl.innerHTML = feed.length === 0
        ? '<p class="py-4 text-xs text-slate-400">No threat signals match the selected filters.</p>'
        : feed.map(f => {
            const sev = String(f.severity || 'low').toUpperCase();
            const dotCls = sev === 'CRITICAL' ? 'bg-rose-400' : sev === 'HIGH' ? 'bg-orange-400' : 'bg-amber-300';
            return `<div class="flex gap-3 py-3">
              <span class="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${dotCls}"></span>
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-2">
                  <p class="text-sm font-bold text-white">${escapeHtml(f.title)}</p>
                  <span class="text-[10px] text-slate-500">${escapeHtml(f.platform_name)} · ${escapeHtml(f.city)} · ${escapeHtml(f.status)}</span>
                  <span class="ml-auto text-[10px] font-bold text-rose-300">${escapeHtml(sev)}</span>
                </div>
                <p class="mt-1 text-xs leading-5 text-slate-500">${escapeHtml(f.description)}</p>
              </div>
            </div>`;
          }).join('');
    }

    const appBarsEl = $('threatAppBars');
    if (appBarsEl) {
      const apps = data.app_bars || [];
      appBarsEl.innerHTML = apps.map(a =>
        `<div>
          <div class="mb-1 flex justify-between text-xs">
            <span class="text-slate-300">${escapeHtml(a.name)}</span>
            <span class="text-slate-500">${Number(a.count || 0)} signals (${Number(a.high_count || 0)} high/crit)</span>
          </div>
          <div class="h-2 overflow-hidden rounded-full bg-white/5">
            <div class="h-full rounded-full bg-gradient-to-r from-cyan-400 to-blue-500 transition-all duration-500" style="width:${Number(a.intensity || 0)}%"></div>
          </div>
        </div>`
      ).join('');
    }

    if (window.lucide) lucide.createIcons();
  }

  function bindNavigationAndEntry() {
    const startBtn = $('startBtn');
    if (startBtn) {
      startBtn.addEventListener('click', () => {
        $('entry').classList.add('entry-hide');
        $('app').classList.add('app-show');
        setTimeout(() => { $('entry').style.display = 'none'; }, 720);
      });
    }

    window.addEventListener('pageshow', () => {
      $('entry').style.display = 'grid';
      $('entry').classList.remove('entry-hide');
      $('app').classList.remove('app-show');
    });

    const viewCopy = {
      overview: ['Worldwide Intelligence', 'Database-backed view of platform activity, topics, and forecasts.'],
      apps: ['Individual App Deep-Dives', 'Platform-specific metrics and forecasts for YouTube, X, Reddit, and Instagram.'],
      threats: ['Threat Analysis', 'Simplified threat signal overview from the SQLite database.']
    };

    document.querySelectorAll('[data-view]').forEach(btn => {
      btn.addEventListener('click', () => {
        const view = btn.dataset.view;
        state.activeView = view;
        document.querySelectorAll('[data-view]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
        const viewEl = $(view);
        if (viewEl) viewEl.classList.add('active');

        const copy = viewCopy[view] || viewCopy.overview;
        setText('pageTitle', copy[0]);
        setText('pageSubtitle', copy[1]);

        if (view === 'threats') refreshThreats().catch(console.error);
        else refreshOverviewAndSummary().catch(console.error);
      });
    });

    if ($('application')) {
      $('application').addEventListener('change', (e) => {
        state.activeApplication = e.target.value;
        refreshOverviewAndSummary().catch(console.error);
      });
    }

    if ($('audience')) {
      $('audience').addEventListener('change', (e) => {
        state.targetAudienceSegment = e.target.value;
        refreshOverviewAndSummary().catch(console.error);
      });
    }

    if ($('threatApp')) {
      $('threatApp').addEventListener('change', (e) => {
        state.threatApp = e.target.value;
        refreshThreats().catch(console.error);
      });
    }

    if ($('threatCategory')) {
      $('threatCategory').addEventListener('change', (e) => {
        state.threatCategory = e.target.value;
        refreshThreats().catch(console.error);
      });
    }

    window.addEventListener('resize', () => {
      Object.values(state.charts).forEach(ch => { if (ch && typeof ch.resize === 'function') ch.resize(); });
    });
  }

  async function init() {
    bindNavigationAndEntry();
    try {
      await loadFilters();
      await Promise.all([
        refreshOverviewAndSummary(),
        refreshThreats()
      ]);
    } catch (err) {
      console.error('Failed to initialize Social Sync dashboard from API:', err);
      setText('liveStatus', 'API Error');
    }
    if (window.lucide) lucide.createIcons();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
