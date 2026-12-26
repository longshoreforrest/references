/*!
 * MyPublicAnalytics auto-instrument — generic behavioral tracking companion.
 *
 * Load this AFTER beacon/analytics.js. The beacon sends the automatic
 * 'pageview'; this adds the richer behavioral events the dashboard already
 * understands, WITHOUT any site-specific code:
 *
 *   - section_view   once per `section[id]` (or [data-section]) scrolled into view
 *   - nav_jump       clicks on same-origin page navigation (*.html links)
 *   - click          outbound links, mailto/tel, and PDF opens
 *   - engagement_end visible time + total time + max scroll % + sections seen,
 *                    sent on tab-hide / page-exit (checkpoint-safe)
 *
 * It is a no-op if the beacon (window.mypa) is not present, and never throws.
 * CV does its own bespoke instrumentation in script.js, so it does NOT load
 * this file — this is for sites (PhD, future) that just want sensible defaults.
 *
 * Optional config (set before this script runs):
 *   window.__MYPA_AUTO__ = { sections: true, nav: true, clicks: true, engagement: true,
 *                            hash: true };
 *
 * `hash: false` riisuu #-fragmentin kaikista lähetettävistä osoitteista. Käytä
 * sivustoilla, joilla fragmentti on salaisuus — esim. MyAssistantin salatut
 * raportit, joiden purkuavain on linkin #-osassa. Oletus (true) säilyttää
 * fragmentin, koska muilla sivustoilla se on merkityksellistä navigaatiotietoa.
 */
(function () {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__mypaAutoInit) return;
  window.__mypaAutoInit = true;

  var CFG = window.__MYPA_AUTO__ || {};
  var DO_SECTIONS    = CFG.sections    !== false;
  var DO_NAV         = CFG.nav         !== false;
  var DO_CLICKS      = CFG.clicks      !== false;
  var DO_ENGAGEMENT  = CFG.engagement  !== false;
  var KEEP_HASH      = CFG.hash        !== false;
  var PAGE = window.__MYPA_PAGE__ || null;

  // Riisu #-fragmentti kun se on salaisuus (KEEP_HASH === false).
  function safeUrl(s) {
    var v = String(s == null ? "" : s);
    return KEEP_HASH ? v : v.split("#")[0];
  }

  function send(event, extra) {
    try {
      if (window.mypa && window.mypa.send) {
        var e = extra || {};
        if (PAGE && e.page == null) e.page = PAGE;
        window.mypa.send(event, e);
      }
    } catch (err) { /* never break the page */ }
  }

  // ── section_view ───────────────────────────────────────────────────────────
  var sentSections = {};
  var seenCount = 0;
  function observeSections() {
    if (!DO_SECTIONS || typeof IntersectionObserver === "undefined") return;
    var nodes = document.querySelectorAll(
      "section[id], [data-section], article[id], h2[id], h3[id]"
    );
    if (!nodes.length) return;
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        var t = entry.target;
        var id = t.getAttribute("data-section") || t.id;
        if (!id || sentSections[id]) return;
        sentSections[id] = true;
        seenCount++;
        send("section_view", { section: String(id).slice(0, 80) });
      });
    }, { threshold: 0.25 });
    nodes.forEach(function (n) { io.observe(n); });
  }

  // ── nav_jump + click (outbound / pdf / contact) ─────────────────────────────
  function onClick(e) {
    try {
      var a = e.target && e.target.closest && e.target.closest("a[href]");
      if (!a) return;
      var href = a.getAttribute("href") || "";
      if (!href || href.charAt(0) === "#") return;            // in-page anchor
      var label = (a.textContent || "").trim().slice(0, 80);

      if (href.indexOf("mailto:") === 0) {
        if (DO_CLICKS) send("click", { target: "email", href: href.slice(0, 160) });
        return;
      }
      if (href.indexOf("tel:") === 0) {
        if (DO_CLICKS) send("click", { target: "phone", href: href.slice(0, 160) });
        return;
      }

      // Resolve to compare origins reliably.
      var url = null;
      try { url = new URL(href, window.location.href); } catch (e2) {}
      var external = url && url.origin !== window.location.origin;

      if (/\.pdf($|[?#])/i.test(href)) {
        if (DO_CLICKS) send("click", { target: "pdf", label: label, href: safeUrl(href).slice(0, 160) });
        return;
      }
      if (external) {
        if (DO_CLICKS) send("click", { target: "outbound", label: label, href: safeUrl(href).slice(0, 160) });
        return;
      }
      // Same-origin navigation to another page bundle (*.html) → nav_jump.
      if (DO_NAV && /\.html($|[?#])/i.test(href)) {
        var dest = url
          ? (url.pathname.split("/").pop() + (KEEP_HASH ? (url.hash || "") : ""))
          : safeUrl(href);
        send("nav_jump", { to: String(dest).slice(0, 120), label: label });
      }
    } catch (err) { /* ignore */ }
  }
  if (DO_NAV || DO_CLICKS) {
    document.addEventListener("click", onClick, true);
  }

  // ── engagement_end (visible time, total time, max scroll %, sections) ────────
  var startMs = nowMs();
  var visibleAccum = 0;
  var lastVisibleStart = document.visibilityState === "visible" ? nowMs() : 0;
  var maxScrollPct = 0;
  var sent = false;

  function nowMs() {
    try { return (performance && performance.now) ? performance.timeOrigin + performance.now() : +new Date(); }
    catch (e) { return +new Date(); }
  }
  function updateScrollDepth() {
    try {
      var sh = document.documentElement.scrollHeight - window.innerHeight;
      // Many pages scroll an inner container, not the window — pick the larger.
      var main = document.querySelector(".content, main, .page");
      if (main && main.scrollHeight - main.clientHeight > sh) {
        var sh2 = main.scrollHeight - main.clientHeight;
        if (sh2 > 0) {
          var p2 = Math.round((main.scrollTop / sh2) * 100);
          if (p2 > maxScrollPct) maxScrollPct = Math.min(100, p2);
        }
        return;
      }
      if (sh <= 0) return;
      var pct = Math.round((window.scrollY / sh) * 100);
      if (pct > maxScrollPct) maxScrollPct = Math.min(100, pct);
    } catch (e) {}
  }

  function sendEngagement(reason) {
    if (!DO_ENGAGEMENT || sent) return;
    sent = true;
    if (lastVisibleStart) {
      visibleAccum += nowMs() - lastVisibleStart;
      lastVisibleStart = 0;
    }
    send("engagement_end", {
      reason: reason,
      time_visible_ms: Math.round(visibleAccum),
      time_total_ms: Math.round(nowMs() - startMs),
      max_scroll_pct: maxScrollPct,
      sections_seen: seenCount
    });
  }

  function initEngagement() {
    if (!DO_ENGAGEMENT) return;
    window.addEventListener("scroll", updateScrollDepth, { passive: true, capture: true });
    updateScrollDepth();
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "hidden") {
        sendEngagement("hidden");           // checkpoint — may not be a real exit
      } else if (document.visibilityState === "visible" && sent) {
        sent = false;                        // user returned — new engagement window
        startMs = nowMs();
        visibleAccum = 0;
        lastVisibleStart = nowMs();
      } else if (document.visibilityState === "visible") {
        lastVisibleStart = nowMs();
      }
    });
    window.addEventListener("pagehide", function () { sendEngagement("pagehide"); });
  }

  function boot() {
    observeSections();
    initEngagement();
  }
  if (document.readyState === "complete" || document.readyState === "interactive") {
    boot();
  } else {
    document.addEventListener("DOMContentLoaded", boot);
  }
})();
