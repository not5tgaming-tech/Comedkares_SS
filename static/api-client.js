(function () {
  'use strict';

  const CHART_COLORS = ['#818cf8', '#a78bfa', '#c084fc', '#22d3ee', '#f472b6'];
  const CHART_TEXT = '#94a3b8';
  const LIVE_INTERVAL_MS = 5000;
  const STORAGE_KEY = 'socialsync_last_state_v1';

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
    liveStreamEnabled: true,
    serverOffline: false,
    frozenAt: null,
    requestSeq: 0,
    liveTimer: null,
    heartbeatTimer: null,
    dashboardEntered: false,
    lastFeed: null,
    lastDbTotals: null,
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

  function pluralize(count, singular, plural) {
    const n = Number(count || 0);
    return n === 1 ? singular : (plural || singular + 's');
  }

  function truncateWords(text, maxLen) {
    const s = String(text || '').trim();
    if (s.length <= maxLen) return s;
    const cut = s.slice(0, maxLen);
    const lastSpace = cut.lastIndexOf(' ');
    return (lastSpace > maxLen * 0.55 ? cut.slice(0, lastSpace) : cut).replace(/[.,;:!?-]+$/, '') + '…';
  }

  function formatCompact(num) {
    const n = Number(num || 0);
    if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return n.toLocaleString();
  }

  function formatLiveClock(date) {
    return new Intl.DateTimeFormat([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    }).format(date || new Date());
  }

  function formatRelativeTime(isoStr) {
    if (!isoStr) return 'recent';
    const ts = Date.parse(isoStr);
    if (Number.isNaN(ts)) return 'recent';
    const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (diffSec < 10) return 'just now';
    if (diffSec < 60) return diffSec + 's ago';
    if (diffSec < 3600) return Math.floor(diffSec / 60) + 'm ago';
    if (diffSec < 86400) return Math.floor(diffSec / 3600) + 'h ago';
    return Math.floor(diffSec / 86400) + 'd ago';
  }

  async function fetchJson(url, options) {
    const sep = url.indexOf('?') >= 0 ? '&' : '?';
    const bustUrl = url + sep + '_ts=' + Date.now();
    const res = await fetch(bustUrl, Object.assign({
      cache: 'no-store',
      headers: { 'Accept': 'application/json' }
    }, options || {}));
    if (!res.ok) {
      throw new Error('API request failed (' + res.status + '): ' + url);
    }
    return res.json();
  }

  function setText(id, val) {
    const el = $(id);
    if (el) el.textContent = val;
  }

  function flashBadge(el) {
    if (!el) return;
    el.classList.remove('live-flash');
    void el.offsetWidth;
    el.classList.add('live-flash');
  }

  function upsertChart(key, canvasId, config) {
    const el = $(canvasId);
    if (!el || !window.Chart) return;
    const existing = Chart.getChart(el);
    if (existing && existing.config && existing.config.type === config.type) {
      existing.data.labels = config.data.labels;
      existing.data.datasets = config.data.datasets;
      existing.update('active');
      state.charts[key] = existing;
      return;
    }
    if (existing) existing.destroy();
    state.charts[key] = new Chart(el, config);
  }

  function chartOptions(extra) {
    return Object.assign({
      responsive: true,
      maintainAspectRatio: true,
      animation: { duration: 480 },
      plugins: { legend: { labels: { boxWidth: 10, padding: 14 } } }
    }, extra || {});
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

  function saveLocalState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        activeView: state.activeView,
        activeApplication: state.activeApplication,
        targetAudienceSegment: state.targetAudienceSegment,
        threatApp: state.threatApp,
        threatCategory: state.threatCategory,
        lastHeadline: state.lastFeed && state.lastFeed.headline ? state.lastFeed.headline : ''
      }));
    } catch (_) { }
  }

  function loadLocalState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function syncServerState() {
    if (state.serverOffline) return;
    const params = new URLSearchParams({
      view: state.activeView,
      platform: state.activeApplication,
      segment: state.targetAudienceSegment,
      threat_app: state.threatApp,
      threat_category: state.threatCategory
    });
    fetchJson('/api/state?' + params.toString(), { method: 'POST' }).catch(() => { });
  }

  function renderDbStatus(totals) {
    if (totals) state.lastDbTotals = totals;
    const t = state.lastDbTotals;
    if (!t) return;
    const posts = Number(t.posts || 0).toLocaleString();
    const trends = Number(t.trends || 0).toLocaleString();
    const threats = Number(t.threats || 0).toLocaleString();
    setText('dataFreshnessText', `${posts} posts · ${trends} trends · ${threats} threats`);
  }

  function enterOfflineFreeze() {
    if (!state.serverOffline) {
      state.serverOffline = true;
      state.frozenAt = new Date();
    }
    updateLiveChrome();
  }

  function exitOfflineFreeze() {
    if (!state.serverOffline) return;
    state.serverOffline = false;
    state.frozenAt = null;
    updateLiveChrome();
  }

  function updateLiveChrome(feedInfo) {
    if (feedInfo) {
      state.lastFeed = feedInfo;
      setText('liveFeedText', feedInfo.headline || `+${feedInfo.total_events || 0} live events`);
      flashBadge($('liveFeedBadge'));
      saveLocalState();
    }

    const dot = $('liveDot');
    const bar = $('dbStatusBar');
    const feedBtn = $('liveFeedNow');

    if (state.serverOffline) {
      if (dot) dot.className = 'h-2 w-2 rounded-full bg-amber-400';
      if (bar) bar.className = 'h-full w-full rounded-full bg-amber-400 transition-all duration-300';
      if (feedBtn) feedBtn.classList.add('opacity-50', 'cursor-not-allowed');
      const frozenClock = formatLiveClock(state.frozenAt || new Date());
      setText('liveStatus', `Server Offline · Frozen (${frozenClock})`);
      setText('liveFeedText', `Counts frozen at ${frozenClock}`);
      return;
    }

    if (bar) bar.className = 'h-full w-full rounded-full bg-gradient-to-r from-indigo-400 to-violet-400 transition-all duration-300';
    if (feedBtn) feedBtn.classList.remove('opacity-50', 'cursor-not-allowed');

    if (dot) {
      dot.className = state.liveStreamEnabled
        ? 'h-2 w-2 animate-pulse rounded-full bg-emerald-400'
        : 'h-2 w-2 rounded-full bg-amber-400';
    }
    const modeLabel = state.liveStreamEnabled ? 'Live Feed' : 'Stream Paused';
    setText('liveStatus', `${modeLabel} · ${formatLiveClock(new Date())}`);
  }

  async function ingestLiveFeed(context) {
    const view = (context && context.view) || state.activeView;
    const isThreatView = view === 'threats';
    const params = new URLSearchParams({
      platform: isThreatView ? state.threatApp : state.activeApplication,
      segment: isThreatView ? 'all' : state.targetAudienceSegment,
      view: view,
      threat_type: isThreatView ? state.threatCategory : 'all'
    });
    const feed = await fetchJson('/api/live-feed?' + params.toString(), { method: 'POST' });
    updateLiveChrome(feed);
    return feed;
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

  async function refreshOverviewAndSummary(shouldFeed) {
    if (state.serverOffline) {
      return probeServerHealth();
    }
    const seq = ++state.requestSeq;
    try {
      if (shouldFeed) {
        await ingestLiveFeed({ view: state.activeView });
      }
      if (seq !== state.requestSeq) return;

      const params = new URLSearchParams({
        platform: state.activeApplication,
        segment: state.targetAudienceSegment
      });

      const [overview, summary] = await Promise.all([
        fetchJson('/api/analytics/overview?' + params.toString()),
        fetchJson('/api/summary?' + params.toString())
      ]);

      if (seq !== state.requestSeq) return;
      exitOfflineFreeze();
      renderOverview(overview, summary);
    } catch (err) {
      enterOfflineFreeze();
      throw err;
    }
  }

  function renderOverview(overview, summary) {
    const k = overview.kpis || {};
    const sk = summary.kpis || {};
    const dbTotals = overview.db_totals || summary.db_totals || {};
    const cyber = summary.cyber_layer || {};

    const postCnt = Number(k.post_count || 0);
    const trendCnt = Number(k.trend_count || 0);
    const postWord = pluralize(postCnt, 'post');
    const trendWord = pluralize(trendCnt, 'trend');

    if (state.activeView === 'overview') {
      const isDefaultScope = overview.scope === 'global' && overview.segment === 'all';
      setText('pageTitle', isDefaultScope ? 'Worldwide Intelligence' : `${overview.scope_label} · ${overview.segment_label}`);
    }

    if (state.activeView === 'apps') {
      setText('pageSubtitle', `Live feed · ${overview.scope_label} · ${overview.segment_label} (${postCnt.toLocaleString()} ${postWord} · ${trendCnt} ${trendWord}).`);
    } else if (state.activeView !== 'threats') {
      setText('pageSubtitle', `Showing ${overview.scope_label} · ${overview.segment_label} (${postCnt.toLocaleString()} ${postWord} · ${trendCnt} ${trendWord}).`);
    }

    setText('appsScopeBadge', `LIVE · ${overview.scope_label} · ${overview.segment_label}`);

    const kpiPoints = $('kpiPoints');
    if (kpiPoints) kpiPoints.innerHTML = `${postCnt.toLocaleString()}<span class="text-sm text-violet-300"> ${postWord}</span>`;

    const kpiTrends = $('kpiTrends');
    if (kpiTrends) kpiTrends.innerHTML = `${trendCnt.toLocaleString()}<span class="text-sm text-indigo-300"> ${trendWord}</span>`;

    const kpiConf = $('kpiConfidence');
    if (kpiConf) kpiConf.innerHTML = `${Number(k.confidence_pct || 0).toFixed(1)}%<span class="text-sm text-emerald-300"> calibrated</span>`;

    setText('popularityTitle', `${overview.scope_label} · ${overview.segment_label} engagement mix`);
    setText('popularitySubtitle', overview.scope === 'global' ? 'App Market Share (Pie)' : 'Regional Share (Pie)');
    setText('categoryTitle', `${overview.segment_label} category demand on ${overview.scope_label}`);
    setText('compareTitle', `${overview.scope_label} · Likes & Shares vs Comments`);
    setText('audienceLabel', `${overview.scope_label} · ${overview.segment_label}`);

    // Doughnut chart (weighted by real interaction volume so market share matches Leading Platform & Compare Chart)
    const popRows = overview.popularity_chart || [];
    const popTotalVol = popRows.reduce((acc, r) => acc + Number(r.volume || 0), 0);
    upsertChart('popularity', 'popularityChart', {
      type: 'doughnut',
      data: {
        labels: popRows.map(r => r.label),
        datasets: [{
          data: popRows.map(r => Number(r.volume || 0)),
          postCounts: popRows.map(r => Number(r.post_count || 0)),
          totalVol: popTotalVol,
          backgroundColor: popRows.map((_, i) => CHART_COLORS[i % CHART_COLORS.length]),
          borderWidth: 0,
          hoverOffset: 8
        }]
      },
      options: chartOptions({
        cutout: '68%',
        plugins: {
          legend: { position: 'bottom', labels: { boxWidth: 10, padding: 14 } },
          tooltip: {
            callbacks: {
              label: item => {
                const vol = Number(item.raw || 0);
                const tot = Number(item.dataset.totalVol || 1);
                const share = tot > 0 ? ((vol / tot) * 100).toFixed(1) : '0.0';
                const cnt = Number((item.dataset.postCounts || [])[item.dataIndex] || 0);
                return ` ${item.label}: ${vol.toLocaleString()} interactions (${share}% · ${cnt.toLocaleString()} ${pluralize(cnt, 'post')})`;
              }
            }
          }
        }
      })
    });

    // Category demand bar chart
    const catRows = overview.category_chart || [];
    upsertChart('category', 'categoryChart', {
      type: 'bar',
      data: {
        labels: catRows.map(r => r.label),
        datasets: [{
          label: 'Posts',
          data: catRows.map(r => Number(r.post_count || 0)),
          growths: catRows.map(r => Number(r.avg_growth || 0)),
          backgroundColor: catRows.map((_, i) => CHART_COLORS[i % CHART_COLORS.length]),
          borderRadius: 8,
          borderSkipped: false
        }]
      },
      options: chartOptions({
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: item => {
                const g = Number((item.dataset.growths || [])[item.dataIndex] || 0);
                const gTxt = g !== 0 ? ` · ${g >= 0 ? '+' : ''}${g.toFixed(1)}% avg momentum` : '';
                return ` ${Number(item.raw).toLocaleString()} posts${gTxt}`;
              }
            }
          }
        },
        scales: {
          x: { grid: { display: false }, border: { display: false } },
          y: { grid: { color: 'rgba(255,255,255,.06)' }, border: { display: false }, beginAtZero: true, ticks: { precision: 0 } }
        }
      })
    });

    // Compare chart (Likes & Shares vs Comments)
    const compRows = overview.compare_chart || [];
    upsertChart('compare', 'compareChart', {
      type: 'bar',
      data: {
        labels: compRows.map(r => r.label),
        datasets: [
          { label: 'Likes & Shares', data: compRows.map(r => Number(r.amplification || 0)), backgroundColor: '#818cf8', borderRadius: 7, borderSkipped: false },
          { label: 'Comments', data: compRows.map(r => Number(r.conversations || 0)), backgroundColor: '#c084fc', borderRadius: 7, borderSkipped: false }
        ]
      },
      options: chartOptions({
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { labels: { boxWidth: 10, padding: 14 } },
          tooltip: {
            callbacks: {
              label: item => ` ${item.dataset.label}: ${Number(item.raw || 0).toLocaleString()}`,
              afterBody: items => {
                if (!items || items.length < 2) return '';
                const amp = Number(items[0].raw || 0);
                const conv = Number(items[1].raw || 0);
                const ratio = amp > 0 ? ((conv / amp) * 100).toFixed(1) : '0.0';
                return `Conversation depth: ${ratio}% replies/amp`;
              }
            }
          }
        },
        scales: {
          x: { grid: { display: false }, border: { display: false } },
          y: { grid: { color: 'rgba(255,255,255,.06)' }, border: { display: false }, beginAtZero: true, ticks: { callback: v => formatCompact(v) } }
        }
      })
    });

    // Category bars
    const maxPosts = Math.max(1, ...catRows.map(r => Number(r.post_count || 0)));
    const catBarsEl = $('categoryBars');
    if (catBarsEl) {
      catBarsEl.innerHTML = catRows.map(r => {
        const cnt = Number(r.post_count || 0);
        const pct = cnt > 0 ? Math.max(6, Math.round((cnt / maxPosts) * 100)) : 0;
        const growthVal = Number(r.avg_growth || 0);
        const growthTag = growthVal !== 0 ? ` · ${growthVal >= 0 ? '+' : ''}${growthVal.toFixed(1)}%` : '';
        return `<div>
          <div class="mb-2 flex justify-between text-xs font-semibold">
            <span class="text-slate-300">${escapeHtml(r.label)}</span>
            <span class="text-violet-300">${cnt.toLocaleString()} ${pluralize(cnt, 'post')} (${pct}%${growthTag})</span>
          </div>
          <div class="h-2 overflow-hidden rounded-full bg-slate-800">
            <div class="progress-fill h-full rounded-full transition-all duration-500" style="width:${pct}%"></div>
          </div>
        </div>`;
      }).join('');
    }

    // Database highlights
    const sent = k.sentiment || summary.sentiment_breakdown || {};
    const topPop = popRows[0];
    const topTopic = catRows[0];
    const sp = overview.sampled_post;
    const isLiveSample = sp && String(sp.id || '').startsWith('random_');
    const postTimeLabel = sp ? (isLiveSample ? `LIVE · ${formatRelativeTime(sp.created_at || sp.published_at)}` : formatRelativeTime(sp.published_at)) : '';
    const topPopCnt = topPop ? Number(topPop.post_count || 0) : 0;
    const insights = [
      [`Leading ${overview.scope === 'global' ? 'platform' : 'region'}`, topPop ? `${topPop.label} (${Number(topPop.volume || 0).toLocaleString()} interactions · ${topPopCnt} ${pluralize(topPopCnt, 'post')})` : 'N/A', 'text-pink-300'],
      ['Sentiment & top topic', `${topTopic ? topTopic.label : 'General'} · ${Number(sent.positive || 0)} positive / ${Number(sent.neutral || 0)} neutral / ${Number(sent.negative || 0)} negative`, 'text-emerald-300'],
      sp
        ? [`Sampled DB post (${sp.platform_name} · ${sp.city} · ${postTimeLabel})`, `${sp.author_name}: "${truncateWords(sp.text, 96)}" (${sp.likes} likes · ${sp.comments} comments)`, 'text-violet-300']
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

    // Live-fed predictions & suggestions
    const preds = overview.predictions || [];
    const tilesEl = $('predictionTiles');
    if (tilesEl) {
      tilesEl.innerHTML = preds.map(p => {
        const g = Number(p.growth_percent || 0);
        const sign = g >= 0 ? '+' : '';
        const dirCls = p.direction === 'down'
          ? 'border-amber-400/20 bg-amber-400/[.055]'
          : p.direction === 'stable'
            ? 'border-cyan-400/20 bg-cyan-400/[.055]'
            : 'border-emerald-400/20 bg-emerald-400/[.055]';
        const badgeCls = p.direction === 'down'
          ? 'bg-amber-400/15 text-amber-300'
          : p.direction === 'stable'
            ? 'bg-cyan-400/15 text-cyan-300'
            : 'bg-emerald-400/15 text-emerald-300';
        return `<div class="rounded-xl border ${dirCls} p-3 transition duration-300">
          <span class="rounded-full px-2 py-1 text-[10px] font-bold ${badgeCls}">${sign}${g.toFixed(1)}% · ${escapeHtml(p.direction)} (${p.horizon_days}d)</span>
          <p class="mt-3 text-sm font-bold text-white">${escapeHtml(p.trend_name)}</p>
          <p class="mt-1 text-xs leading-5 text-slate-300">${escapeHtml(p.platform_name)} · ${Math.round(Number(p.confidence || 0) * 100)}% conf</p>
        </div>`;
      }).join('');
    }

    const topPred = preds[0];
    const totalInteractions = Number(k.total_interactions || 0);
    setText('suggestionText', topPred
      ? `${topPred.trend_name} on ${topPred.platform_name} (${topPred.city}) shows ${Number(topPred.growth_percent || 0).toFixed(1)}% momentum across ${totalInteractions.toLocaleString()} interactions — ${topPred.explanation}`
      : 'No matching forecasts for the active filter.');

    const planItems = topPred ? [
      `Focus channel: ${topPred.platform_name} · ${topPred.city} (${topPred.region})`,
      `Signal: ${topPred.topic} · ${String(topPred.prediction_type || '').replace('_', ' ')} (${Math.round(Number(topPred.confidence || 0) * 100)}% conf)`,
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
        const isFresh = String(s.id || '').startsWith('randomthreat_');
        return `<div class="flex items-center justify-between gap-2 rounded-lg bg-white/[.035] px-3 py-2">
          <span class="truncate text-xs text-slate-300">${isFresh ? '<span class="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-emerald-400"></span>' : ''}${escapeHtml(s.title)} (${escapeHtml(s.platform_name)})</span>
          <span class="shrink-0 text-[10px] font-bold ${sevCls}">${escapeHtml(sev)}</span>
        </div>`;
      }).join('');
    }

    // Individual Apps cards & forecast chart
    const appCardsEl = $('appCards');
    if (appCardsEl) {
      const cards = overview.app_cards || [];
      appCardsEl.className = cards.length === 1 ? 'grid gap-5 grid-cols-1' : 'grid gap-5 md:grid-cols-2';
      const corePostsSum = cards.reduce((acc, c) => acc + Number(c.post_count || 0), 0);
      const totalDbPosts = Number(dbTotals.posts || sk.total_posts || 0);
      if (cards.length > 1 && totalDbPosts > corePostsSum) {
        setText('appsScopeSummary', `Core ${cards.length} platforms (${corePostsSum.toLocaleString()} of ${totalDbPosts.toLocaleString()} total DB posts across 30 tracked platforms).`);
      } else {
        setText('appsScopeSummary', `Database metrics and predictive trajectories for ${overview.scope_label} (${overview.segment_label}).`);
      }
      appCardsEl.innerHTML = cards.map(c => {
        const cPosts = Number(c.post_count || 0);
        const advice = (c.advice || []).map(item =>
          `<li class="flex gap-2"><span class="text-violet-300">•</span>${escapeHtml(item)}</li>`
        ).join('');
        const isFocused = state.activeApplication === c.slug;
        const focusLabel = isFocused ? 'Show All' : 'Focus App';
        const focusTarget = isFocused ? 'global' : c.slug;
        return `<article class="glass glow-border flex flex-col rounded-2xl p-5 transition duration-300 hover:-translate-y-1">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-3">
              <div class="rounded-xl border border-white/10 bg-white/5 p-2.5 text-indigo-300">
                <i data-lucide="${escapeHtml(c.icon || 'globe')}" class="h-5 w-5"></i>
              </div>
              <div>
                <h3 class="font-display text-lg font-extrabold text-white">${escapeHtml(c.name)}</h3>
                <p class="text-xs text-violet-300">${escapeHtml(c.category)} · ${cPosts.toLocaleString()} ${pluralize(cPosts, 'post')}</p>
              </div>
            </div>
            <div class="flex items-center gap-2">
              <button type="button" data-focus-app="${escapeHtml(focusTarget)}" class="rounded-lg border border-violet-400/30 bg-violet-400/10 px-2.5 py-1 text-[10px] font-bold text-violet-200 transition hover:bg-violet-400/20">${focusLabel}</button>
              <span class="inline-flex items-center gap-1 rounded-full bg-indigo-400/10 px-2 py-1 text-[10px] font-bold text-indigo-200"><span class="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400"></span>LIVE</span>
            </div>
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
              <p class="mt-1 text-sm font-semibold text-emerald-100">${escapeHtml(c.booming_trend || 'N/A')} (${Number(c.top_growth || 0) >= 0 ? '+' : ''}${Number(c.top_growth || 0).toFixed(1)}%)</p>
            </div>
          </div>
          <p class="mt-4 text-xs text-indigo-200">${Number(c.interactions || 0).toLocaleString()} post interactions · ${formatCompact(c.trend_volume || 0)} trend volume</p>
          <div class="mt-4 border-t border-white/10 pt-4">
            <p class="text-xs font-bold uppercase tracking-wider text-violet-300">Database intelligence signals</p>
            <ul class="mt-2 space-y-1.5 text-xs leading-5 text-slate-400">${advice}</ul>
          </div>
        </article>`;
      }).join('');
    }

    const fc = overview.forecast_chart || { labels: [], datasets: [] };
    upsertChart('forecast', 'forecastChart', {
      type: 'line',
      data: {
        labels: fc.labels || [],
        datasets: (fc.datasets || []).map((ds, idx) => {
          const color = ds.color || CHART_COLORS[idx % CHART_COLORS.length];
          return {
            label: ds.label,
            data: ds.data,
            baseline: Number(ds.baseline || (ds.data && ds.data[0]) || 0),
            confidence: Number(ds.confidence || 0),
            direction: ds.direction || 'stable',
            borderColor: color,
            backgroundColor: idx === 0 ? 'rgba(129,140,248,.13)' : idx === 1 ? 'rgba(34,211,238,.06)' : 'transparent',
            fill: idx < 2,
            borderWidth: 2.5,
            cubicInterpolationMode: 'monotone',
            tension: 0.42,
            segment: {
              borderDash: ctx => (ctx.p0DataIndex >= 1 ? [6, 4] : undefined)
            },
            pointRadius: ctx => (ctx.dataIndex === 0 ? 5 : ctx.dataIndex === (fc.labels || []).length - 1 ? 4 : 2.5),
            pointHoverRadius: 6,
            pointBackgroundColor: color,
            pointBorderColor: '#0f172a',
            pointBorderWidth: 1.5
          };
        })
      },
      options: chartOptions({
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { labels: { boxWidth: 10, padding: 14 } },
          tooltip: {
            callbacks: {
              label: item => {
                const val = Number(item.raw || 0);
                const base = Number(item.dataset.baseline || val || 1);
                const conf = Number(item.dataset.confidence || 0);
                if (item.dataIndex === 0) {
                  return ` ${item.dataset.label}: ${val.toLocaleString()} current interactions`;
                }
                const pct = base > 0 ? (((val - base) / base) * 100).toFixed(1) : '0.0';
                const sign = Number(pct) >= 0 ? '+' : '';
                return ` ${item.dataset.label}: ${val.toLocaleString()} (${sign}${pct}% vs Now · ${conf.toFixed(0)}% conf)`;
              }
            }
          }
        },
        scales: {
          x: { grid: { color: 'rgba(255,255,255,.03)' }, border: { display: false } },
          y: { grid: { color: 'rgba(255,255,255,.06)' }, border: { display: false }, ticks: { callback: v => formatCompact(v) } }
        }
      })
    });

    renderDbStatus(overview.db_totals || summary.db_totals);
    updateLiveChrome();
    if (window.lucide) lucide.createIcons();
  }

  async function refreshThreats(shouldFeed) {
    if (state.serverOffline) {
      return probeServerHealth();
    }
    const seq = ++state.requestSeq;
    try {
      if (shouldFeed) {
        await ingestLiveFeed({ view: 'threats' });
      }
      if (seq !== state.requestSeq) return;

      const params = new URLSearchParams({
        platform: state.threatApp,
        type: state.threatCategory
      });
      const data = await fetchJson('/api/analytics/threats?' + params.toString());
      if (seq !== state.requestSeq) return;
      exitOfflineFreeze();
      renderThreats(data);
    } catch (err) {
      enterOfflineFreeze();
      throw err;
    }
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

    const threatAppEl = $('threatApp');
    const threatCatEl = $('threatCategory');
    const appText = threatAppEl && threatAppEl.selectedOptions[0] ? threatAppEl.selectedOptions[0].textContent : 'All Apps';
    const catText = threatCatEl && threatCatEl.selectedOptions[0] ? threatCatEl.selectedOptions[0].textContent : 'All Threat Categories';
    setText('threatHeaderSummary', `${appText} · ${catText}`);

    const cats = data.category_bars || [];
    upsertChart('threatMatrix', 'threatMatrixChart', {
      type: 'bar',
      data: {
        labels: cats.map(c => c.label),
        datasets: [{
          label: 'Signal Count',
          data: cats.map(c => Number(c.count || 0)),
          percents: cats.map(c => Number(c.percent || 0)),
          highCounts: cats.map(c => Number(c.high_count || 0)),
          backgroundColor: ['#f43f5e', '#fb923c', '#a78bfa'],
          borderRadius: 8
        }]
      },
      options: chartOptions({
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: item => {
                const cnt = Number(item.raw || 0);
                const pct = Number((item.dataset.percents || [])[item.dataIndex] || 0).toFixed(1);
                const hi = Number((item.dataset.highCounts || [])[item.dataIndex] || 0);
                return ` ${cnt.toLocaleString()} signals (${pct}% · ${hi} high/crit)`;
              }
            }
          }
        },
        scales: {
          x: { grid: { display: false }, border: { display: false } },
          y: { beginAtZero: true, grid: { color: 'rgba(255,255,255,.06)' }, border: { display: false } }
        }
      })
    });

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
            const isFresh = String(f.id || '').startsWith('randomthreat_');
            const timeLabel = isFresh ? `LIVE · ${formatRelativeTime(f.detected_at)}` : formatRelativeTime(f.detected_at);
            return `<div class="flex gap-3 py-3">
              <span class="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${dotCls}"></span>
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-2">
                  <p class="text-sm font-bold text-white">${escapeHtml(f.title)}</p>
                  <span class="text-[10px] text-slate-500">${escapeHtml(f.platform_name)} · ${escapeHtml(f.city)} · ${escapeHtml(f.status)} · ${escapeHtml(timeLabel)}</span>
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

    renderDbStatus(data.db_totals);
    updateLiveChrome();
    if (window.lucide) lucide.createIcons();
  }

  function refreshActiveView(shouldFeed) {
    if (state.serverOffline) return Promise.resolve();
    if (state.activeView === 'threats') {
      return refreshThreats(shouldFeed);
    }
    return refreshOverviewAndSummary(shouldFeed);
  }

  async function probeServerHealth() {
    try {
      const health = await fetchJson('/api/health');
      if (health && health.counts) {
        renderDbStatus(health.counts);
      }
      if (state.serverOffline) {
        exitOfflineFreeze();
        await refreshActiveView(false);
        if (state.lastFeed && state.lastFeed.headline) {
          setText('liveFeedText', state.lastFeed.headline);
        } else {
          setText('liveFeedText', 'Reconnected · Resumed from DB');
        }
      }
    } catch (_) {
      enterOfflineFreeze();
    }
  }

  function startLiveStreamLoop() {
    if (state.liveTimer) clearInterval(state.liveTimer);
    if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);

    state.heartbeatTimer = setInterval(() => {
      if (!state.dashboardEntered) return;
      if (document.visibilityState === 'hidden') return;
      probeServerHealth().catch(() => { });
    }, 3500);

    state.liveTimer = setInterval(() => {
      if (!state.liveStreamEnabled || !state.dashboardEntered || state.serverOffline) return;
      if (document.visibilityState === 'hidden') return;
      refreshActiveView(true).catch(() => { });
    }, LIVE_INTERVAL_MS);
  }

  function bindNavigationAndEntry() {
    document.body.style.overflow = 'hidden';
    const startBtn = $('startBtn');
    if (startBtn) {
      startBtn.addEventListener('click', () => {
        state.dashboardEntered = true;
        $('entry').classList.add('entry-hide');
        setTimeout(() => {
          $('entry').style.display = 'none';
          document.body.style.overflow = '';
          $('app').classList.add('app-show');
        }, 260);
        // Display the exact frozen/last-seen DB state on entry; live loop continues from here
        refreshActiveView(false).catch(() => { });
        startLiveStreamLoop();
      });
    }

    window.addEventListener('pageshow', () => {
      if (!state.dashboardEntered) {
        document.body.style.overflow = 'hidden';
        $('entry').style.display = 'grid';
        $('entry').classList.remove('entry-hide');
        $('app').classList.remove('app-show');
      }
    });

    const viewCopy = {
      overview: ['Worldwide Intelligence', 'Database-backed view of platform activity, topics, and forecasts.'],
      apps: ['Individual App Deep-Dives', 'Platform-specific metrics and forecasts for YouTube, X, Reddit, and Instagram.'],
      threats: ['Threat Analysis', 'Live threat signal overview from the SQLite database.']
    };

    function setThreatMenuOpen(open) {
      const panel = $('threatMenuPanel');
      const chev = $('threatNavChevron');
      if (panel) panel.classList.toggle('hidden', !open);
      if (chev) chev.classList.toggle('rotate-180', open);
    }

    function applyViewChrome(view) {
      state.activeView = view;
      const isThreats = view === 'threats';
      document.querySelectorAll('[data-view]').forEach(b => {
        b.classList.toggle('active', b.dataset.view === view);
      });
      document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
      const viewEl = $(view);
      if (viewEl) viewEl.classList.add('active');

      const socialKpis = $('socialAnalyticsKpis');
      if (socialKpis) socialKpis.classList.toggle('hidden', isThreats);
      const socialFilters = $('socialFilterCard');
      if (socialFilters) socialFilters.classList.toggle('hidden', isThreats);

      const copy = viewCopy[view] || viewCopy.overview;
      setText('pageTitle', copy[0]);
      setText('pageSubtitle', copy[1]);
      setThreatMenuOpen(isThreats);
    }

    function activateView(view, shouldFeed) {
      applyViewChrome(view);
      saveLocalState();
      if (!shouldFeed) syncServerState();
      refreshActiveView(shouldFeed).catch(console.error);
    }

    state.applyViewChrome = applyViewChrome;

    document.querySelectorAll('[data-view]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const view = btn.dataset.view;
        const isChevronClick = e.target && e.target.closest && e.target.closest('#threatNavChevron');
        if (view === 'threats' && isChevronClick) {
          const panel = $('threatMenuPanel');
          const willOpen = panel ? panel.classList.contains('hidden') : true;
          setThreatMenuOpen(willOpen);
          return;
        }
        if (view === 'threats' && state.activeView === 'threats') {
          const panel = $('threatMenuPanel');
          const willOpen = panel ? panel.classList.contains('hidden') : true;
          setThreatMenuOpen(willOpen);
          if (willOpen) refreshThreats(true).catch(console.error);
          return;
        }
        activateView(view, true);
      });
    });

    if ($('application')) {
      $('application').addEventListener('change', (e) => {
        state.activeApplication = e.target.value;
        saveLocalState();
        if (state.activeView === 'threats') {
          activateView('overview', true);
        } else {
          refreshOverviewAndSummary(true).catch(console.error);
        }
      });
    }

    if ($('audience')) {
      $('audience').addEventListener('change', (e) => {
        state.targetAudienceSegment = e.target.value;
        saveLocalState();
        if (state.activeView === 'threats') {
          activateView('overview', true);
        } else {
          refreshOverviewAndSummary(true).catch(console.error);
        }
      });
    }

    if ($('threatApp')) {
      $('threatApp').addEventListener('change', (e) => {
        state.threatApp = e.target.value;
        saveLocalState();
        if (state.activeView !== 'threats') {
          activateView('threats', true);
        } else {
          refreshThreats(true).catch(console.error);
        }
      });
    }

    if ($('threatCategory')) {
      $('threatCategory').addEventListener('change', (e) => {
        state.threatCategory = e.target.value;
        saveLocalState();
        if (state.activeView !== 'threats') {
          activateView('threats', true);
        } else {
          refreshThreats(true).catch(console.error);
        }
      });
    }

    if ($('resetThreatFilters')) {
      $('resetThreatFilters').addEventListener('click', () => {
        state.threatApp = 'all';
        state.threatCategory = 'all';
        if ($('threatApp')) $('threatApp').value = 'all';
        if ($('threatCategory')) $('threatCategory').value = 'all';
        saveLocalState();
        refreshThreats(true).catch(console.error);
      });
    }

    if ($('appCards')) {
      $('appCards').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-focus-app]');
        if (!btn) return;
        const target = btn.getAttribute('data-focus-app') || 'global';
        state.activeApplication = target;
        if ($('application')) $('application').value = target;
        saveLocalState();
        refreshOverviewAndSummary(true).catch(console.error);
      });
    }

    if ($('liveFeedNow')) {
      $('liveFeedNow').addEventListener('click', () => {
        if (state.serverOffline) {
          probeServerHealth().catch(() => { });
          return;
        }
        refreshActiveView(true).catch(() => { });
      });
    }

    if ($('liveStreamToggle')) {
      $('liveStreamToggle').addEventListener('click', () => {
        state.liveStreamEnabled = !state.liveStreamEnabled;
        updateLiveChrome();
        if (state.liveStreamEnabled && !state.serverOffline) {
          refreshActiveView(true).catch(() => { });
        }
      });
    }

    window.addEventListener('resize', () => {
      Object.values(state.charts).forEach(ch => { if (ch && typeof ch.resize === 'function') ch.resize(); });
    });
  }

  async function init() {
    bindNavigationAndEntry();
    try {
      const serverState = await fetchJson('/api/state').catch(() => null);
      const localState = loadLocalState();
      const restored = serverState || localState || {};

      if (restored.view) state.activeView = restored.view;
      else if (localState && localState.activeView) state.activeView = localState.activeView;

      if (restored.platform) state.activeApplication = restored.platform;
      else if (localState && localState.activeApplication) state.activeApplication = localState.activeApplication;

      if (restored.segment) state.targetAudienceSegment = restored.segment;
      else if (localState && localState.targetAudienceSegment) state.targetAudienceSegment = localState.targetAudienceSegment;

      if (restored.threat_app) state.threatApp = restored.threat_app;
      else if (localState && localState.threatApp) state.threatApp = localState.threatApp;

      if (restored.threat_category) state.threatCategory = restored.threat_category;
      else if (localState && localState.threatCategory) state.threatCategory = localState.threatCategory;

      const headline = (restored && restored.last_headline) || (localState && localState.lastHeadline);
      if (headline) {
        state.lastFeed = { headline: headline, total_events: 0 };
        setText('liveFeedText', headline);
      }

      if (typeof state.applyViewChrome === 'function') {
        state.applyViewChrome(state.activeView);
      }

      await loadFilters();
      await Promise.all([
        refreshOverviewAndSummary(false),
        refreshThreats(false)
      ]);
      if (typeof state.applyViewChrome === 'function') {
        state.applyViewChrome(state.activeView);
      }
      saveLocalState();
      updateLiveChrome();
    } catch (err) {
      console.error('Failed to initialize Social Sync dashboard from API:', err);
      enterOfflineFreeze();
    }
    if (window.lucide) lucide.createIcons();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
