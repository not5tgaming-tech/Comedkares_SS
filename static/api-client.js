(function () {
  'use strict';

  /**
   * Social Sync demo client.
   *
   * - Every request is a read-only GET. There is no ingestion call, no POST,
   *   and no server-side preference store.
   * - View + filter choices live only in this browser's localStorage.
   * - All times are rendered in UTC and labelled as such.
   * - All data is explicitly presented as synthetic demo data.
   */

  const CHART_COLORS = ['#818cf8', '#a78bfa', '#c084fc', '#22d3ee', '#f472b6'];
  const THREAT_CHART_COLORS = ['#f43f5e', '#fb923c', '#a78bfa', '#22d3ee', '#34d399', '#f472b6'];
  const CHART_TEXT = '#94a3b8';
  const REFRESH_INTERVAL_MS = 60000;
  const HEALTH_INTERVAL_MS = 30000;
  const STORAGE_KEY = 'socialsync_view_state_v2';
  const APP_VIEW_TOP_PLATFORMS = 8;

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
    autoRefresh: true,
    serverOffline: false,
    frozenAt: null,
    requestSeq: 0,
    refreshTimer: null,
    healthTimer: null,
    dashboardEntered: false,
    lastDbTotals: null,
    lastUpdatedAt: null,
    filtersMeta: null,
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

  /** UTC clock, always labelled. */
  function formatUtcClock(dateOrMs) {
    const d = dateOrMs instanceof Date ? dateOrMs : new Date(dateOrMs || Date.now());
    return new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZone: 'UTC'
    }).format(d) + ' UTC';
  }

  function formatRelativeTime(isoStr, nowMs) {
    if (!isoStr) return 'time unknown';
    const ts = Date.parse(isoStr);
    if (Number.isNaN(ts)) return 'time unknown';
    const diffSec = Math.max(0, Math.round(((nowMs || Date.now()) - ts) / 1000));
    if (diffSec < 20) return 'just now';
    if (diffSec < 60) return diffSec + 's ago';
    if (diffSec < 3600) return Math.floor(diffSec / 60) + 'm ago';
    if (diffSec < 86400) return Math.floor(diffSec / 3600) + 'h ago';
    return Math.floor(diffSec / 86400) + 'd ago';
  }

  function truncate(text, max) {
    const s = String(text == null ? '' : text);
    if (s.length <= max) return s;
    return s.slice(0, Math.max(0, max - 1)).trimEnd() + '…';
  }

  async function fetchJson(url) {
    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      headers: { 'Accept': 'application/json' }
    });
    if (!res.ok) {
      let detail = '';
      try {
        const body = await res.json();
        detail = body && body.error ? ' — ' + body.error : '';
      } catch (_) { /* ignore body parse errors */ }
      throw new Error('API request failed (' + res.status + '): ' + url + detail);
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
      existing.options = config.options;
      existing.update('active');
      state.charts[key] = existing;
      return;
    }
    if (existing) existing.destroy();
    state.charts[key] = new Chart(el, config);
  }

  function clearChart(key, canvasId) {
    const el = $(canvasId);
    if (el && window.Chart) {
      const existing = Chart.getChart(el);
      if (existing) existing.destroy();
    }
    delete state.charts[key];
  }

  function setChartEmptyState(canvasId, isEmpty, message) {
    const el = $(canvasId);
    if (!el || !el.parentElement) return;
    const parent = el.parentElement;
    let empty = parent.querySelector('[data-empty-for="' + canvasId + '"]');
    if (!empty) {
      empty = document.createElement('div');
      empty.className = 'chart-empty';
      empty.setAttribute('data-empty-for', canvasId);
      parent.appendChild(empty);
    }
    el.style.display = isEmpty ? 'none' : '';
    if (isEmpty) {
      empty.textContent = message || 'No matching data for this filter.';
      empty.style.display = 'flex';
    } else {
      empty.style.display = 'none';
      empty.textContent = '';
    }
  }

  function showChart(key, canvasId, config, isEmpty, emptyMessage) {
    if (isEmpty) {
      clearChart(key, canvasId);
      setChartEmptyState(canvasId, true, emptyMessage);
      return;
    }
    setChartEmptyState(canvasId, false);
    upsertChart(key, canvasId, config);
  }

  function chartOptions(extra) {
    return Object.assign({
      responsive: true,
      maintainAspectRatio: true,
      animation: { duration: 420 },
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
        threatCategory: state.threatCategory
      }));
    } catch (_) { /* private mode or storage disabled: keep in-memory state */ }
  }

  function loadLocalState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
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

  function updateLiveChrome() {
    const dot = $('liveDot');
    const bar = $('dbStatusBar');
    const feedBtn = $('liveFeedNow');
    const toggleBtn = $('liveStreamToggle');

    if (state.serverOffline) {
      if (dot) dot.className = 'h-2 w-2 rounded-full bg-amber-400';
      if (bar) bar.className = 'h-full w-full rounded-full bg-amber-400 transition-all duration-300';
      if (feedBtn) feedBtn.classList.add('opacity-50', 'cursor-not-allowed');
      setText('liveStatus', `Server unreachable · retrying (${formatUtcClock(state.frozenAt || new Date())})`);
      setText('liveFeedText', `Offline · frozen at ${formatUtcClock(state.frozenAt || new Date())}`);
      return;
    }

    if (bar) bar.className = 'h-full w-full rounded-full bg-gradient-to-r from-indigo-400 to-violet-400 transition-all duration-300';
    if (feedBtn) feedBtn.classList.remove('opacity-50', 'cursor-not-allowed');

    if (dot) {
      dot.className = state.autoRefresh
        ? 'h-2 w-2 animate-pulse rounded-full bg-emerald-400'
        : 'h-2 w-2 rounded-full bg-amber-400';
    }
    if (toggleBtn) toggleBtn.setAttribute('aria-pressed', String(state.autoRefresh));
    const modeLabel = state.autoRefresh ? 'Auto-refresh on' : 'Auto-refresh off';
    setText('liveStatus', `${modeLabel} · ${formatUtcClock(new Date())}`);
    if (state.lastUpdatedAt) {
      setText('liveFeedText', `Synthetic demo · updated ${formatUtcClock(state.lastUpdatedAt)}`);
    } else {
      setText('liveFeedText', 'Synthetic demo data');
    }
  }

  async function loadFilters() {
    const meta = await fetchJson('/api/filters');
    state.filtersMeta = meta;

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

    // Whatever the browser actually selected is now the source of truth. This
    // also repairs stale localStorage values that no longer exist server-side.
    state.activeApplication = $('application') ? $('application').value : 'global';
    state.targetAudienceSegment = $('audience') ? $('audience').value : 'all';
    state.threatApp = $('threatApp') ? $('threatApp').value : 'all';
    state.threatCategory = $('threatCategory') ? $('threatCategory').value : 'all';
  }

  function scopePhrase(overview) {
    return overview.scope === 'global' ? 'across all platforms' : `on ${overview.scope_label}`;
  }

  async function refreshOverviewAndSummary() {
    if (state.serverOffline) {
      return probeServerHealth();
    }
    const seq = ++state.requestSeq;
    try {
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
      state.lastUpdatedAt = new Date();
      renderOverview(overview, summary);
    } catch (err) {
      enterOfflineFreeze();
      throw err;
    }
  }

  function renderOverview(overview, summary) {
    const k = overview.kpis || {};
    const cyber = (summary && summary.cyber_layer) || {};
    const scopeLabel = overview.scope_label || 'Worldwide';
    const segmentLabel = overview.segment_label || 'All audiences';
    const postCount = Number(k.post_count || 0);
    const trendCount = Number(k.trend_count || 0);

    if (state.activeView === 'apps') {
      setText('pageSubtitle', `Per-platform view · ${scopeLabel} · ${segmentLabel} — ${postCount.toLocaleString()} posts · ${trendCount} active trends. Synthetic demo data.`);
    } else {
      setText('pageSubtitle', `Showing ${scopeLabel} · ${segmentLabel} — ${postCount.toLocaleString()} posts · ${trendCount} active trends. Synthetic demo data.`);
    }

    const appsBadge = $('appsScopeBadge');
    if (appsBadge) appsBadge.textContent = `SYNTHETIC DEMO · ${scopeLabel} · ${segmentLabel}`;

    const appsSubtitle = $('appsHeaderSubtitle');
    if (appsSubtitle) {
      const totalPlatforms = state.filtersMeta && state.filtersMeta.platforms ? state.filtersMeta.platforms.length : 30;
      const shown = (overview.app_cards || []).length;
      if (overview.scope === 'global') {
        appsSubtitle.textContent = shown
          ? `Top ${shown} platforms by post interactions in this audience (of ${totalPlatforms} in the dataset). Focus an app to restrict every view to it.`
          : 'No platforms have matching activity for this audience.';
      } else {
        appsSubtitle.textContent = `Focused on ${scopeLabel}. Choose “Worldwide overview” under Platform scope to compare the top ${APP_VIEW_TOP_PLATFORMS} platforms.`;
      }
    }

    const kpiPoints = $('kpiPoints');
    if (kpiPoints) kpiPoints.innerHTML = `${postCount.toLocaleString()}<span class="text-sm text-violet-300"> posts</span>`;

    const kpiTrends = $('kpiTrends');
    if (kpiTrends) kpiTrends.innerHTML = `${trendCount.toLocaleString()}<span class="text-sm text-indigo-300"> active trends</span>`;

    const kpiConf = $('kpiConfidence');
    if (kpiConf) {
      kpiConf.innerHTML = Number(k.forecast_count || 0) > 0
        ? `${Number(k.confidence_pct || 0).toFixed(1)}%<span class="text-sm text-emerald-300"> avg forecast conf.</span>`
        : `—<span class="text-sm text-slate-400"> no active forecasts</span>`;
    }

    setText('popularityTitle', `${scopeLabel} · ${segmentLabel} engagement mix`);
    setText('popularitySubtitle', overview.scope === 'global'
      ? 'Share of posts by platform (top 8 + other)'
      : 'Share of posts by region');
    setText('categoryTitle', `${segmentLabel} category demand ${scopePhrase(overview)}`);
    setText('compareTitle', `${scopeLabel} · likes + shares vs comments`);
    setText('audienceLabel', `${scopeLabel} · ${segmentLabel}`);

    /* ---------------- popularity doughnut ---------------- */
    const popRows = overview.popularity_chart || [];
    const popTotal = popRows.reduce((acc, r) => acc + Number(r.post_count || 0), 0);
    showChart('popularity', 'popularityChart', {
      type: 'doughnut',
      data: {
        labels: popRows.map(r => r.label),
        datasets: [{
          data: popRows.map(r => Number(r.post_count || 0)),
          interactions: popRows.map(r => Number(r.volume || 0)),
          totalCount: popTotal,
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
                const cnt = Number(item.raw || 0);
                const tot = Number(item.dataset.totalCount || 1);
                const share = tot > 0 ? ((cnt / tot) * 100).toFixed(1) : '0.0';
                const inter = Number((item.dataset.interactions || [])[item.dataIndex] || 0);
                return ` ${item.label}: ${cnt.toLocaleString()} posts (${share}% · ${inter.toLocaleString()} interactions)`;
              }
            }
          }
        }
      })
    }, popRows.length === 0, 'No posts match this platform and audience combination, so there is no engagement mix to show.');

    /* ---------------- category demand bar ---------------- */
    const catRows = overview.category_chart || [];
    showChart('category', 'categoryChart', {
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
                const gTxt = g !== 0 ? ` · ${g >= 0 ? '+' : ''}${g.toFixed(1)}% avg trend growth` : '';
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
    }, catRows.length === 0, 'No posts match this filter, so no categories are available.');

    /* ---------------- compare chart ---------------- */
    const compRows = overview.compare_chart || [];
    showChart('compare', 'compareChart', {
      type: 'bar',
      data: {
        labels: compRows.map(r => r.label),
        datasets: [
          { label: 'Likes + shares', data: compRows.map(r => Number(r.amplification || 0)), backgroundColor: '#818cf8', borderRadius: 7, borderSkipped: false },
          { label: 'Comments', data: compRows.map(r => Number(r.conversations || 0)), backgroundColor: '#c084fc', borderRadius: 7, borderSkipped: false }
        ]
      },
      options: chartOptions({
        scales: {
          x: { grid: { display: false }, border: { display: false } },
          y: { grid: { color: 'rgba(255,255,255,.06)' }, border: { display: false }, beginAtZero: true, ticks: { callback: v => formatCompact(v) } }
        }
      })
    }, compRows.length === 0, 'No posts match this filter, so there is no engagement breakdown to show.');

    /* ---------------- category activity bars ---------------- */
    const maxPosts = Math.max(1, ...catRows.map(r => Number(r.post_count || 0)));
    const catBarsEl = $('categoryBars');
    if (catBarsEl) {
      catBarsEl.innerHTML = catRows.length === 0
        ? '<p class="text-xs leading-5 text-slate-400">No category activity matches this filter.</p>'
        : catRows.map(r => {
            const cnt = Number(r.post_count || 0);
            const pct = cnt > 0 ? Math.max(6, Math.round((cnt / maxPosts) * 100)) : 0;
            const growthVal = Number(r.avg_growth || 0);
            const growthTag = growthVal !== 0 ? ` · ${growthVal >= 0 ? '+' : ''}${growthVal.toFixed(1)}% trend growth` : '';
            return `<div>
              <div class="mb-2 flex justify-between gap-3 text-xs font-semibold">
                <span class="text-slate-300">${escapeHtml(r.label)}</span>
                <span class="text-right text-violet-300">${cnt.toLocaleString()} posts${escapeHtml(growthTag)}</span>
              </div>
              <div class="h-2 overflow-hidden rounded-full bg-slate-800">
                <div class="progress-fill h-full rounded-full transition-all duration-500" style="width:${pct}%"></div>
              </div>
            </div>`;
          }).join('');
    }

    /* ---------------- highlights ---------------- */
    const topPop = popRows[0];
    const topTopic = catRows[0];
    const sp = overview.sampled_post;
    const insights = [
      [
        overview.scope === 'global' ? 'Leading platform' : 'Leading region',
        topPop
          ? `${topPop.label} (${Number(topPop.volume || 0).toLocaleString()} interactions · ${Number(topPop.post_count || 0).toLocaleString()} posts)`
          : 'No posts for this filter',
        'text-pink-300'
      ],
      [
        'Sentiment & top category',
        postCount > 0 && topTopic
          ? (() => {
              const catSent = topTopic.sentiment || { positive: 0, neutral: 0, negative: 0 };
              const catPosts = Number(topTopic.post_count || 0);
              return `${topTopic.label} · ${Number(catSent.positive || 0)} positive / ${Number(catSent.neutral || 0)} neutral / ${Number(catSent.negative || 0)} negative (${catPosts.toLocaleString()} ${catPosts === 1 ? 'post' : 'posts'} in this category)`;
            })()
          : 'No posts for this filter',
        'text-emerald-300'
      ],
      sp
        ? [
            `Sampled post · ${sp.platform_name} · ${sp.city} · ${formatRelativeTime(sp.published_at)}`,
            `“${truncate(sp.text, 280)}” — ${sp.author_name} (${Number(sp.likes || 0).toLocaleString()} likes · ${Number(sp.comments || 0).toLocaleString()} comments · ${sp.sentiment} tone)`,
            'text-violet-300'
          ]
        : ['Sampled post', 'No published posts match this filter', 'text-violet-300']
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

    /* ---------------- predictions & suggestions ---------------- */
    const preds = overview.predictions || [];
    const tilesEl = $('predictionTiles');
    if (tilesEl) {
      tilesEl.innerHTML = preds.length === 0
        ? '<p class="text-xs leading-5 text-slate-400 sm:col-span-3">No active forecasts match this filter. Forecasts cover non-expired trends whose target date is today or later (UTC).</p>'
        : preds.map(p => {
            const g = Number(p.growth_percent || 0);
            const sign = g >= 0 ? '+' : '';
            const confPct = Math.round(Number(p.confidence || 0) * 100);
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
            return `<div class="rounded-xl border ${dirCls} p-3 transition duration-300" title="${escapeHtml(p.explanation || '')}">
              <span class="rounded-full px-2 py-1 text-[10px] font-bold ${badgeCls}">${sign}${g.toFixed(1)}% · ${escapeHtml(p.direction)} · ${Number(p.horizon_days || 0)}d</span>
              <p class="mt-3 text-sm font-bold text-white">${escapeHtml(p.trend_name)}</p>
              <p class="mt-1 text-xs leading-5 text-slate-300">${escapeHtml(p.platform_name)} · ${escapeHtml(p.city)}</p>
              <p class="mt-0.5 text-[11px] text-slate-400">${confPct}% confidence · target ${escapeHtml(p.target_date || 'n/a')}</p>
            </div>`;
          }).join('');
    }

    const topPred = preds[0];
    let suggestion = 'No active forecasts match the current filter. Try a wider platform scope or a different audience segment.';
    let planItems = ['Platform scope and audience filters are applied to every chart, forecast and threat count in this view.'];
    if (topPred) {
      const g = Number(topPred.growth_percent || 0);
      const sign = g >= 0 ? '+' : '';
      const confPct = Math.round(Number(topPred.confidence || 0) * 100);
      suggestion = `${topPred.trend_name} on ${topPred.platform_name} (${topPred.city}) is the strongest active opportunity in this view: forecast ${sign}${g.toFixed(1)}% over ${Number(topPred.horizon_days || 0)} days at ${confPct}% confidence. ${topPred.explanation || ''}`.trim();
      planItems = [
        `Focus channel: ${topPred.platform_name} · ${topPred.city} (${topPred.region})`,
        `Peak posting window for this view: ${overview.peak_window || 'not enough matching posts yet'}`,
        `Signal: ${topPred.topic} — “${topPred.trend_name}” · ${confPct}% confidence`,
        `Forecast: ${sign}${g.toFixed(1)}% over ${Number(topPred.horizon_days || 0)} days (target ${topPred.target_date}) · ${topPred.model_version}`
      ];
    }
    setText('suggestionText', suggestion);
    const planEl = $('audiencePlan');
    if (planEl) {
      planEl.innerHTML = planItems.map(item =>
        `<div class="rounded-lg border border-white/10 bg-white/[.035] px-3 py-2 text-xs leading-5 text-slate-300">${escapeHtml(item)}</div>`
      ).join('');
    }

    /* ---------------- threat snapshot ---------------- */
    const riskBadge = $('ovThreatRiskLevel');
    if (riskBadge) {
      riskBadge.textContent = `${cyber.risk_level || 'LOW'} RISK`;
      riskBadge.title = `Threat score ${Number(cyber.threat_score || 0)}/100 from ${Number(cyber.scored_signals || 0)} scored signals (false positives excluded). See “About this data” for the weighting.`;
    }
    setText('ovHighRiskClusters', Number(cyber.high_risk_clusters || 0).toLocaleString());
    setText('ovPhishingSignals', Number(cyber.phishing_signals || 0).toLocaleString());
    setText('ovBotCoordination', Number(cyber.bot_coordination || 0).toLocaleString());
    setText('ovThreatScore', Number(cyber.threat_score || 0));

    const sigEl = $('ovPrioritySignals');
    if (sigEl) {
      const sigs = cyber.priority_signals || [];
      sigEl.innerHTML = sigs.length === 0
        ? '<p class="text-xs text-slate-400 sm:col-span-2">No threat signals match the current platform and audience.</p>'
        : sigs.map(s => {
            const sev = String(s.severity || 'low').toUpperCase();
            const sevCls = sev === 'CRITICAL' ? 'text-rose-300' : sev === 'HIGH' ? 'text-orange-300' : sev === 'MEDIUM' ? 'text-amber-300' : 'text-violet-300';
            return `<div class="flex items-center justify-between gap-2 rounded-lg bg-white/[.035] px-3 py-2" title="${escapeHtml(s.type_label || s.type)} · ${escapeHtml(s.status)} · detected ${escapeHtml(s.detected_at)}">
              <span class="truncate text-xs text-slate-300">${escapeHtml(s.title)} <span class="text-slate-500">(${escapeHtml(s.platform_name)} · ${escapeHtml(s.status)})</span></span>
              <span class="shrink-0 text-[10px] font-bold ${sevCls}">${escapeHtml(sev)}</span>
            </div>`;
          }).join('');
    }

    /* ---------------- individual app cards ---------------- */
    const appCardsEl = $('appCards');
    if (appCardsEl) {
      const cards = overview.app_cards || [];
      if (cards.length === 0) {
        appCardsEl.innerHTML = '<div class="glass rounded-2xl p-6 text-sm text-slate-400 md:col-span-2">No platform activity matches this filter. Try another audience segment or platform scope.</div>';
      } else {
        appCardsEl.innerHTML = cards.map(c => {
          const advice = (c.advice || []).map(item =>
            `<li class="flex gap-2"><span class="text-violet-300">•</span><span>${escapeHtml(item)}</span></li>`
          ).join('');
          const isFocused = state.activeApplication === c.slug;
          const focusLabel = isFocused ? 'Show All' : 'Focus App';
          const focusTarget = isFocused ? 'global' : c.slug;
          const boomGrowth = Number(c.top_growth || 0);
          const boomHasTrend = c.booming_trend && c.booming_trend !== 'No active trend';
          const boomLine = `${escapeHtml(c.booming_trend || 'No active trend')}${boomHasTrend ? ` (${boomGrowth >= 0 ? '+' : ''}${boomGrowth.toFixed(1)}% growth)` : ''}`;
          return `<article class="glass glow-border flex flex-col rounded-2xl p-5 transition duration-300 hover:-translate-y-1">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-3">
                <div class="rounded-xl border border-white/10 bg-white/5 p-2.5 text-indigo-300">
                  <i data-lucide="${escapeHtml(c.icon || 'globe')}" class="h-5 w-5"></i>
                </div>
                <div>
                  <h3 class="font-display text-lg font-extrabold text-white">${escapeHtml(c.name)}</h3>
                  <p class="text-xs text-violet-300">${escapeHtml(c.category)} · ${Number(c.post_count || 0).toLocaleString()} posts</p>
                </div>
              </div>
              <div class="flex items-center gap-2">
                <button type="button" data-focus-app="${escapeHtml(focusTarget)}" class="rounded-lg border border-violet-400/30 bg-violet-400/10 px-2.5 py-1 text-[10px] font-bold text-violet-200 transition hover:bg-violet-400/20">${focusLabel}</button>
                <span class="inline-flex items-center gap-1 rounded-full bg-indigo-400/10 px-2 py-1 text-[10px] font-bold text-indigo-200">DEMO</span>
              </div>
            </div>
            <div class="mt-5 space-y-3">
              <div class="rounded-xl bg-white/[.035] p-3" title="Busiest two-hour UTC window for this platform within the selected audience.">
                <p class="text-[10px] font-bold uppercase tracking-wider text-slate-500">Peak activity window (UTC)</p>
                <p class="mt-1 text-sm font-semibold text-slate-200">${escapeHtml(c.peak_time || 'Not enough data')}</p>
              </div>
              <div class="rounded-xl bg-white/[.035] p-3">
                <p class="text-[10px] font-bold uppercase tracking-wider text-slate-500">Top trend topic</p>
                <p class="mt-1 text-sm font-semibold text-slate-200">${escapeHtml(c.top_topic || 'No matching topics')}</p>
              </div>
              <div class="rounded-xl border border-emerald-400/15 bg-emerald-400/[.05] p-3">
                <p class="text-[10px] font-bold uppercase tracking-wider text-emerald-400">Fastest-rising trend</p>
                <p class="mt-1 text-sm font-semibold text-emerald-100">${boomLine}</p>
              </div>
            </div>
            <p class="mt-4 text-xs text-indigo-200">${Number(c.interactions || 0).toLocaleString()} post interactions · ${formatCompact(c.trend_volume || 0)} active trend volume</p>
            <div class="mt-4 border-t border-white/10 pt-4">
              <p class="text-xs font-bold uppercase tracking-wider text-violet-300">Suggested actions</p>
              <ul class="mt-2 space-y-1.5 text-xs leading-5 text-slate-400">${advice}</ul>
            </div>
          </article>`;
        }).join('');
      }
    }

    /* ---------------- forecast chart ---------------- */
    const fc = overview.forecast_chart || { labels: [], datasets: [] };
    const fcLabels = fc.labels || [];
    const fcDatasets = fc.datasets || [];
    showChart('forecast', 'forecastChart', {
      type: 'line',
      data: {
        labels: fcLabels,
        datasets: fcDatasets.map((ds, idx) => {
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
            pointRadius: ctx => (ctx.dataIndex === 0 ? 5 : ctx.dataIndex === fcLabels.length - 1 ? 4 : 2.5),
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
    }, fcDatasets.length === 0, 'No active forecasts exist for platforms in this filter. Forecast charts need at least one active trend prediction and matching post engagement.');

    renderDbStatus(overview.db_totals || (summary && summary.db_totals));
    updateLiveChrome();
    if (window.lucide) lucide.createIcons();
  }

  async function refreshThreats() {
    if (state.serverOffline) {
      return probeServerHealth();
    }
    const seq = ++state.requestSeq;
    try {
      const params = new URLSearchParams({
        platform: state.threatApp,
        type: state.threatCategory
      });
      const data = await fetchJson('/api/analytics/threats?' + params.toString());
      if (seq !== state.requestSeq) return;
      exitOfflineFreeze();
      state.lastUpdatedAt = new Date();
      renderThreats(data);
    } catch (err) {
      enterOfflineFreeze();
      throw err;
    }
  }

  function renderThreats(data) {
    const k = data.kpis || {};
    const mon = data.monitoring || {};
    const total = Number(k.overall_threats || 0);

    setText('overallThreats', total.toLocaleString());

    const deltaEl = $('threatDeltaText');
    const counts = k.delta_counts || {};
    const delta = k.delta_pct;
    if (deltaEl) {
      if (total === 0) {
        deltaEl.textContent = 'No signals match these filters';
        deltaEl.className = 'mt-2 text-xs text-slate-400';
      } else if (delta == null) {
        deltaEl.textContent = `No signals in the prior 30 days (${Number(counts.recent || 0)} in the last 30)`;
        deltaEl.className = 'mt-2 text-xs text-slate-400';
      } else if (Number(delta) === 0) {
        deltaEl.textContent = `No change vs prior 30 days (${Number(counts.recent || 0)} vs ${Number(counts.prior || 0)})`;
        deltaEl.className = 'mt-2 text-xs text-slate-400';
      } else {
        deltaEl.textContent = `${Number(delta) > 0 ? '+' : ''}${Number(delta).toFixed(1)}% vs prior 30 days (${Number(counts.recent || 0)} vs ${Number(counts.prior || 0)})`;
        deltaEl.className = Number(delta) > 0 ? 'mt-2 text-xs text-rose-300' : 'mt-2 text-xs text-slate-400';
      }
      deltaEl.title = 'Signals detected in the last 30 days compared with the 30 days before that (UTC).';
    }

    setText('criticalThreats', Number(k.critical_threats || 0).toLocaleString());
    setText('coordinatedThreats', Number(k.coordinated_clusters || 0).toLocaleString());

    const topTime = mon.peak_top_category_time;
    const topName = mon.highest_threat;
    const peakThreatEl = $('peakThreatTime');
    setText('peakThreatTime', !total || !topName
      ? 'Peak window: no matching signals'
      : topTime
        ? `${topName} peak window: ${topTime}`
        : `Peak window for ${topName}: needs at least 5 signals`);
    if (peakThreatEl) peakThreatEl.title = 'Busiest two-hour UTC window for the top matching threat category (shown when it has at least 5 signals).';
    setText('highestThreat', mon.highest_threat || 'No matching signals');

    const vecDetail = mon.escalating_vector_detail;
    const vecEl = $('escalatingVector');
    if (vecEl) {
      if (mon.escalating_vector && vecDetail) {
        const deltaTxt = vecDetail.delta_pct == null ? 'new vs prior 30d' : `${vecDetail.delta_pct >= 0 ? '+' : ''}${Number(vecDetail.delta_pct).toFixed(1)}% vs prior 30d`;
        vecEl.textContent = `${mon.escalating_vector} · ${deltaTxt} (${Number(vecDetail.recent || 0)} vs ${Number(vecDetail.prior || 0)} signals)`;
      } else {
        vecEl.textContent = 'No threat type is rising versus the prior 30 days';
      }
      vecEl.title = 'Threat type with the largest increase in detected signals over the last 30 days compared with the 30 days before.';
    }

    const evidenceNote = $('threatEvidenceNote');
    if (evidenceNote) {
      evidenceNote.textContent = total > 0
        ? `Evidence hash + at least one indicator present on ${Number(k.evidence_verified_pct || 0).toFixed(1)}% of the ${total.toLocaleString()} matching signals.`
        : 'No threat signals match these filters, so there is no evidence coverage to report.';
    }

    const catLabel = state.threatCategory === 'all' ? 'ALL SIGNALS' : state.threatCategory.replace(/_/g, ' ').toUpperCase();
    const appText = ($('threatApp') && $('threatApp').selectedOptions[0]) ? $('threatApp').selectedOptions[0].textContent : 'All Apps';
    const catText = ($('threatCategory') && $('threatCategory').selectedOptions[0]) ? $('threatCategory').selectedOptions[0].textContent : 'All Threat Categories';
    setText('threatFilterBadge', `${catLabel} · ${appText.toUpperCase()}`);
    setText('threatHeaderSummary', `${appText} · ${catText}`);

    /* ---------------- category chart ---------------- */
    const cats = data.category_bars || [];
    showChart('threatMatrix', 'threatMatrixChart', {
      type: 'bar',
      data: {
        labels: cats.map(c => c.label),
        datasets: [{
          label: 'Signal Count',
          data: cats.map(c => Number(c.count || 0)),
          highCounts: cats.map(c => Number(c.high_count || 0)),
          avgConf: cats.map(c => Number(c.avg_conf || 0)),
          percents: cats.map(c => Number(c.percent || 0)),
          backgroundColor: cats.map((_, i) => THREAT_CHART_COLORS[i % THREAT_CHART_COLORS.length]),
          borderRadius: 8
        }]
      },
      options: chartOptions({
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: item => {
                const i = item.dataIndex;
                const ds = item.dataset || {};
                const high = Number((ds.highCounts || [])[i] || 0);
                const pct = Number((ds.percents || [])[i] || 0);
                const conf = Number((ds.avgConf || [])[i] || 0);
                return ` ${Number(item.raw || 0)} signals (${pct.toFixed(1)}% of matching) · ${high} critical/high · avg confidence ${conf.toFixed(1)}%`;
              }
            }
          }
        },
        scales: {
          x: { grid: { display: false }, border: { display: false } },
          y: { beginAtZero: true, grid: { color: 'rgba(255,255,255,.06)' }, border: { display: false }, ticks: { precision: 0 } }
        }
      })
    }, cats.length === 0, 'No threat signals match the selected platform and threat category.');

    /* ---------------- region bars ---------------- */
    const regions = data.region_bars || [];
    const audEl = $('threatAudienceBars');
    if (audEl) {
      audEl.innerHTML = regions.length === 0
        ? '<p class="text-xs leading-5 text-slate-400">No matching signals to break down by region.</p>'
        : regions.map(r =>
            `<div>
              <div class="mb-1 flex justify-between gap-3 text-xs">
                <span class="text-slate-300">${escapeHtml(r.region)}</span>
                <span class="text-right font-semibold text-slate-400">${Number(r.count || 0)} (${Number(r.percent || 0).toFixed(1)}% · ${Number(r.high_count || 0)} high/crit)</span>
              </div>
              <div class="h-2 overflow-hidden rounded-full bg-white/5">
                <div class="h-full rounded-full bg-gradient-to-r from-indigo-400 to-violet-400 transition-all duration-500" style="width:${Number(r.intensity || 0)}%"></div>
              </div>
            </div>`
          ).join('');
    }

    /* ---------------- priority feed ---------------- */
    const feedEl = $('threatFeed');
    if (feedEl) {
      const feed = data.priority_feed || [];
      feedEl.innerHTML = feed.length === 0
        ? '<p class="py-4 text-xs text-slate-400">No threat signals match the selected filters.</p>'
        : feed.map(f => {
            const sev = String(f.severity || 'low').toUpperCase();
            const dotCls = sev === 'CRITICAL' ? 'bg-rose-400' : sev === 'HIGH' ? 'bg-orange-400' : sev === 'MEDIUM' ? 'bg-amber-300' : 'bg-violet-300';
            const timeLabel = formatRelativeTime(f.detected_at);
            const desc = truncate(f.description || '', 190);
            return `<div class="flex gap-3 py-3">
              <span class="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${dotCls}"></span>
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-2">
                  <p class="text-sm font-bold text-white">${escapeHtml(f.title)}</p>
                  <span class="text-[10px] text-slate-500">${escapeHtml(f.platform_name)} · ${escapeHtml(f.city)} · ${escapeHtml(String(f.status || '').replace(/_/g, ' '))} · ${escapeHtml(timeLabel)}</span>
                  <span class="ml-auto text-[10px] font-bold text-rose-300">${escapeHtml(sev)}</span>
                </div>
                <p class="mt-1 text-xs leading-5 text-slate-500" title="${escapeHtml(f.description || '')}">${escapeHtml(desc)}</p>
              </div>
            </div>`;
          }).join('');
    }

    /* ---------------- exposure by platform ---------------- */
    const appBarsEl = $('threatAppBars');
    if (appBarsEl) {
      const apps = data.app_bars || [];
      appBarsEl.innerHTML = apps.length === 0
        ? '<p class="text-xs leading-5 text-slate-400">No matching signals to attribute to platforms.</p>'
        : apps.map(a =>
            `<div>
              <div class="mb-1 flex justify-between gap-3 text-xs">
                <span class="text-slate-300">${escapeHtml(a.name)}</span>
                <span class="text-right text-slate-500">${Number(a.count || 0)} signals (${Number(a.high_count || 0)} high/crit)</span>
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

  function refreshActiveView() {
    if (state.serverOffline) return Promise.resolve();
    if (state.activeView === 'threats') {
      return refreshThreats();
    }
    return refreshOverviewAndSummary();
  }

  async function probeServerHealth() {
    try {
      const health = await fetchJson('/api/health');
      if (health && health.counts) {
        renderDbStatus(health.counts);
      }
      if (state.serverOffline) {
        exitOfflineFreeze();
        await refreshActiveView();
        setText('liveFeedText', 'Back online · synthetic demo data');
      }
    } catch (_) {
      enterOfflineFreeze();
    }
  }

  function startRefreshLoop() {
    if (state.refreshTimer) clearInterval(state.refreshTimer);
    if (state.healthTimer) clearInterval(state.healthTimer);

    state.healthTimer = setInterval(() => {
      if (!state.dashboardEntered) return;
      if (document.visibilityState === 'hidden') return;
      probeServerHealth().catch(() => { });
    }, HEALTH_INTERVAL_MS);

    state.refreshTimer = setInterval(() => {
      if (!state.autoRefresh || !state.dashboardEntered || state.serverOffline) return;
      if (document.visibilityState === 'hidden') return;
      refreshActiveView().catch(() => { });
    }, REFRESH_INTERVAL_MS);
  }

  function bindNavigationAndEntry() {
    const startBtn = $('startBtn');
    if (startBtn) {
      startBtn.addEventListener('click', () => {
        state.dashboardEntered = true;
        $('entry').classList.add('entry-hide');
        $('app').classList.add('app-show');
        setTimeout(() => { $('entry').style.display = 'none'; }, 720);
        refreshActiveView().catch(() => { });
        startRefreshLoop();
      });
    }

    const viewCopy = {
      overview: ['Worldwide Intelligence', 'Synthetic demo view of platform activity, topics and forecasts.'],
      apps: ['Individual App Deep-Dives', 'Per-platform metrics and forecasts for the selected audience.'],
      threats: ['Threat Analysis', 'Synthetic threat signals with platform, category and regional breakdowns.']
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

    function activateView(view) {
      applyViewChrome(view);
      saveLocalState();
      refreshActiveView().catch(console.error);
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
          if (willOpen) refreshThreats().catch(console.error);
          return;
        }
        activateView(view);
      });
    });

    if ($('application')) {
      $('application').addEventListener('change', (e) => {
        state.activeApplication = e.target.value;
        saveLocalState();
        if (state.activeView === 'threats') {
          activateView('overview');
        } else {
          refreshOverviewAndSummary().catch(console.error);
        }
      });
    }

    if ($('audience')) {
      $('audience').addEventListener('change', (e) => {
        state.targetAudienceSegment = e.target.value;
        saveLocalState();
        if (state.activeView === 'threats') {
          activateView('overview');
        } else {
          refreshOverviewAndSummary().catch(console.error);
        }
      });
    }

    if ($('threatApp')) {
      $('threatApp').addEventListener('change', (e) => {
        state.threatApp = e.target.value;
        saveLocalState();
        if (state.activeView !== 'threats') {
          activateView('threats');
        } else {
          refreshThreats().catch(console.error);
        }
      });
    }

    if ($('threatCategory')) {
      $('threatCategory').addEventListener('change', (e) => {
        state.threatCategory = e.target.value;
        saveLocalState();
        if (state.activeView !== 'threats') {
          activateView('threats');
        } else {
          refreshThreats().catch(console.error);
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
        refreshThreats().catch(console.error);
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
        refreshOverviewAndSummary().catch(console.error);
      });
    }

    if ($('liveFeedNow')) {
      $('liveFeedNow').addEventListener('click', () => {
        if (state.serverOffline) {
          probeServerHealth().catch(() => { });
          return;
        }
        refreshActiveView().catch(() => { });
      });
    }

    if ($('liveStreamToggle')) {
      $('liveStreamToggle').addEventListener('click', () => {
        state.autoRefresh = !state.autoRefresh;
        updateLiveChrome();
        if (state.autoRefresh && !state.serverOffline) {
          refreshActiveView().catch(() => { });
        }
      });
    }

    window.addEventListener('resize', () => {
      Object.values(state.charts).forEach(ch => { if (ch && typeof ch.resize === 'function') ch.resize(); });
    });
  }

  async function init() {
    bindNavigationAndEntry();

    const local = loadLocalState();
    // Treat localStorage as untrusted input: only accept values that still
    // exist in this build. Filter values are validated against /api/filters
    // below when the selects are populated.
    if (['overview', 'apps', 'threats'].includes(local.activeView)) state.activeView = local.activeView;
    if (typeof local.activeApplication === 'string') state.activeApplication = local.activeApplication;
    if (typeof local.targetAudienceSegment === 'string') state.targetAudienceSegment = local.targetAudienceSegment;
    if (typeof local.threatApp === 'string') state.threatApp = local.threatApp;
    if (typeof local.threatCategory === 'string') state.threatCategory = local.threatCategory;

    try {
      await loadFilters();

      if (typeof state.applyViewChrome === 'function') {
        state.applyViewChrome(state.activeView);
      }

      await refreshActiveView();
      saveLocalState();
      updateLiveChrome();
    } catch (err) {
      console.error('Failed to initialize Social Sync dashboard from API:', err);
      enterOfflineFreeze();
      startRefreshLoop();
    }
    if (window.lucide) lucide.createIcons();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
