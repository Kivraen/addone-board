// Counts visits and button presses with Google Analytics, on the website, in the web app and on the setup page.
// build.mjs puts CONFIG in; a build without a measurement ID leaves this file out.
//
// What it may send: which page or screen (its pattern, never its address), which button (its words as they
// stand in our own code), which step. Never what a person typed, a name, a habit, a board or an account.
// Nothing goes to Google before a person may be counted: in the United States from the start, unless the
// browser asks not to be tracked (Global Privacy Control, which also wins over an earlier "Yes"); everywhere
// else only after "Yes".
(() => {
  const CONFIG = /*CONFIG*/ null;
  const { id, area, labels, heads, home } = CONFIG;
  const queue = window.addoneMeasure ?? [];
  if (!Array.isArray(queue)) return;

  const COOKIE = "addone_measure";
  const US = /^(US\/|Pacific\/Honolulu$|America\/(New_York|Detroit|Chicago|Denver|Boise|Phoenix|Los_Angeles|Anchorage|Juneau|Sitka|Metlakatla|Yakutat|Nome|Adak|Menominee|Kentucky\/|Indiana\/|Indianapolis$|Louisville$|Fort_Wayne$|North_Dakota\/))/;
  // justadd.one and app.justadd.one share the answer, so nobody is asked twice.
  const domain = location.hostname === home || location.hostname.endsWith(`.${home}`) ? `; domain=.${home}` : "";
  const answer = () => new RegExp(`(?:^|; )${COOKIE}=(yes|no)`).exec(document.cookie)?.[1] ?? null;
  const zone = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
    } catch {
      return "";
    }
  })();
  const refused = () => navigator.globalPrivacyControl === true;
  const mayCount = () => !refused() && (answer() === "yes" || (answer() === null && US.test(zone)));

  let on = false;
  let screen = null;
  // What Google learns of the page, instead of its address.
  let page = null;
  // Everything that happens before the answer waits here, and is thrown away after a "No".
  let waiting = [];

  const place = (path) => `${location.origin}${path}`;
  // Where a visit came from: the plain campaign words of a link, and the other site without its page.
  const campaign = () => {
    const kept = new URLSearchParams();
    for (const [key, value] of new URLSearchParams(location.search)) if (/^utm_(source|medium|campaign|content|term)$/.test(key) && /^[\w-]{1,60}$/.test(value)) kept.set(key, value);
    return kept.size ? `?${kept}` : "";
  };
  const cameFrom = () => {
    try {
      return new URL(document.referrer).origin;
    } catch {
      return "";
    }
  };

  // --- The hits ----------------------------------------------------------------------------
  // Sent by us, in the form Google's own script uses. That script never runs here: on about 1 in 100 page
  // loads it also sends the page's real address, which can hold a board's ID or a person's name.

  const seconds = () => Math.floor(Date.now() / 1000);
  const keep = (name, value) => {
    try {
      document.cookie = `${name}=${value}; path=/; max-age=34128000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}${domain}`; // 13 months
    } catch {
      // Without a cookie the visit still counts, for as long as the page is open.
    }
  };
  const kept = (name, pattern) => {
    for (const part of document.cookie.split("; ")) if (part.startsWith(`${name}=`)) return pattern.exec(part.slice(name.length + 1));
    return null;
  };
  // The names and forms of Google's own cookies, so that a visit goes on where its script began it.
  const SESSION = `_ga_${id.slice(2)}`;
  let visitor = null;
  let session = null;
  let number = 0;
  const load = Math.floor(Math.random() * 2 ** 31);

  // How long the page was in view since the last hit. Counted only while counting is on.
  let since = null;
  let viewed = 0;
  let total = 0;
  const look = () => {
    const now = performance.now();
    if (since !== null) viewed += now - since;
    since = document.visibilityState === "hidden" ? null : now;
  };

  function hit(name, { page_location, page_referrer, page_title, ...params }) {
    const now = seconds();
    const query = new URLSearchParams({ v: "2", tid: id, _p: load, gcs: "G101", npa: "1" }); // measuring yes, advertising no
    const known = kept("_ga", /^GA1\.\d+\.(\d+\.\d+)$/)?.[1] ?? visitor;
    visitor = known ?? `${Math.floor(Math.random() * 2 ** 31)}.${now}`;
    keep("_ga", `GA1.1.${visitor}`);
    const [, began, count, engaged, last] = kept(SESSION, /^GS2\.1\.s(\d+)\$o(\d+)\$g(\d)\$t(\d+)/)?.map(Number) ?? [];
    const before = began ? { began, count, engaged, last } : session;
    // As in Google Analytics, half an hour without a hit ends a visit.
    const goesOn = before !== null && now - before.last < 1800;
    look();
    total = goesOn ? total + viewed : 0;
    session = goesOn ? { ...before, last: now } : { began: now, count: (before?.count ?? 0) + 1, engaged: 0, last: now };
    if (total >= 10_000) session.engaged = 1;
    keep(SESSION, `GS2.1.s${session.began}$o${session.count}$g${session.engaged}$t${now}$j60$l0$h0`);
    number += 1;
    const more = {
      cid: visitor, sid: session.began, sct: session.count, seg: session.engaged, _s: number,
      ul: (navigator.language ?? "").toLowerCase(), sr: window.screen ? `${window.screen.width}x${window.screen.height}` : "",
      dl: page_location, dr: page_referrer, dt: page_title, en: name,
      ...(known ? {} : { _fv: 1 }), ...(goesOn ? {} : { _ss: 1 }), ...(viewed >= 1 ? { _et: Math.round(viewed) } : {}),
    };
    viewed = 0;
    for (const [key, value] of Object.entries(more)) query.set(key, value);
    for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null) query.set(`ep.${key}`, String(value).slice(0, 100));
    // No cookies and no referrer go along, and the answer isn't read.
    fetch(`https://www.google-analytics.com/g/collect?${query}`, { credentials: "omit", keepalive: true, method: "POST", mode: "no-cors", referrerPolicy: "no-referrer" }).catch(() => {});
  }

  function start() {
    if (on) return;
    on = true;
    look();
    const all = waiting;
    waiting = [];
    for (const [name, params] of all) hit(name, params);
  }

  function stop() {
    on = false;
    waiting = [];
    visitor = null;
    session = null;
    since = null;
    viewed = 0;
    total = 0;
    // A browser that refuses to delete a cookie must not keep a "No" from being saved.
    try {
      for (const name of document.cookie.split("; ").map((part) => part.split("=")[0])) {
        if (name === "_ga" || name.startsWith("_ga_")) {
          document.cookie = `${name}=; path=/; max-age=0`;
          document.cookie = `${name}=; path=/; max-age=0${domain}`;
        }
      }
    } catch (error) {
      console.warn("Google's cookies were not deleted:", error);
    }
  }

  // The answer may have been given in another tab: look again before every event, and when this tab comes back into view.
  const heed = () => {
    if (on && answer() === "no") stop();
  };
  document.addEventListener("visibilitychange", () => {
    heed();
    if (!on) return;
    look();
    // The time on the last page would otherwise be lost.
    if (since === null && viewed >= 1000) send("user_engagement", {});
  });

  function send(name, params) {
    heed();
    const all = { area, screen: screen ?? "/", ...page, ...params };
    if (on) hit(name, all);
    else if (answer() !== "no" && !refused() && waiting.length < 100) waiting.push([name, all]);
  }

  let first = true;
  page = { page_location: place("/") + campaign(), page_referrer: cameFrom(), page_title: "/" };
  function show(path) {
    if (path === screen) return;
    heed();
    screen = path;
    page = { page_location: place(path) + (first ? campaign() : ""), page_referrer: first ? cameFrom() : location.origin, page_title: path };
    send("page_view", {});
    first = false;
  }

  // --- Presses ---------------------------------------------------------------------------

  const PRESSABLE = "a[href],button,summary,[role=button],[role=link],[role=tab],[role=switch],[role=checkbox],[role=radio],[role=menuitem]";
  // Icons are letters of an icon font, in the part of Unicode set aside for that.
  const words = (text) => (text ?? "").replace(/\p{Co}/gu, "").replace(/\s+/g, " ").trim().slice(0, 80);
  // On the website every word is ours. In the app a button can hold a name or a habit, so only words
  // that stand in the code are sent, and of "Follow <name>" only "Follow …".
  function label(element) {
    // Buttons that show something a person typed (HOLDS_A_NAME in lib/measure.web.ts): "Aurora" may be our word and a name.
    if (labels && element.closest("[data-measure-private]")) return "(other)";
    // Why a person reports someone is nobody else's business.
    if (labels && /report/.test(screen ?? "")) return "(other)";
    const own = [element.dataset.measure, element.getAttribute("aria-label"), element.textContent].map(words).filter(Boolean);
    if (!labels) return own[0] ?? "";
    for (const text of own) {
      if (labels.includes(text)) return text;
      const head = heads.find((start) => text.startsWith(start));
      if (head) return `${head}…`;
    }
    return "(other)";
  }

  document.addEventListener(
    "click",
    (event) => {
      const element = event.target instanceof Element ? event.target.closest(PRESSABLE) : null;
      if (!element || element.closest("[data-measure-bar]")) return;
      if (element.closest("[data-measure-choice]")) return ask();
      const params = { kind: element.getAttribute("role") ?? element.tagName.toLowerCase(), label: label(element) };
      const section = element.closest("section[id],[id].part,main > [id]")?.id ?? (element.closest("header") ? "header" : element.closest("footer") ? "footer" : "");
      if (!labels && section) params.section = section;
      if (!labels && element instanceof HTMLAnchorElement) {
        const url = new URL(element.href, location.href);
        if (url.protocol === "mailto:") params.link_url = "mailto";
        else if (url.origin !== location.origin) params.link_url = (url.origin + url.pathname).slice(0, 100);
        if (element.hasAttribute("download")) send("file_download", { file_name: url.pathname.split("/").pop(), section });
      }
      send("press", params);
    },
    { capture: true, passive: true },
  );

  // --- The question ------------------------------------------------------------------------

  let bar = null;
  const style = (element, rules) => Object.assign(element.style, rules);
  function close() {
    bar?.remove();
    bar = null;
  }
  function choose(yes) {
    close();
    // Stop before saving: a browser that refuses the cookie with an error must not go on counting.
    if (!yes) stop();
    document.cookie = `${COOKIE}=${yes ? "yes" : "no"}; path=/; max-age=15552000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}${domain}`;
    if (yes) start();
  }
  function ask() {
    if (bar) return;
    bar = document.createElement("div");
    bar.dataset.measureBar = "";
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "Analytics choice");
    // Under an open sheet, which lies at 9999: on a phone the bar would cover the sheet's buttons.
    style(bar, {
      alignItems: "center", background: "#1C1D20", border: "1px solid #ffffff26", borderRadius: "20px", bottom: "max(8px, env(safe-area-inset-bottom))", boxShadow: "0 18px 48px #0008",
      boxSizing: "border-box", color: "#F9F9F9", display: "flex", flexWrap: "wrap", font: "400 15px/1.45 Rubik, system-ui, sans-serif", gap: "12px 20px", left: "16px", margin: "0 auto",
      maxWidth: "820px", padding: "10px 14px", position: "fixed", right: "16px", zIndex: "9000",
    });
    const text = document.createElement("p");
    text.textContent = refused()
      ? "Your browser asks sites not to track you (Global Privacy Control), so AddOne does not count your visits. "
      : "May AddOne count visits and button presses with Google Analytics? No ads, and never what you type. ";
    style(text, { color: "inherit", flex: "3 1 300px", margin: "0" });
    const more = document.createElement("a");
    more.href = `https://${home}/privacy/`;
    more.textContent = "Privacy";
    style(more, { color: "inherit", textDecoration: "underline" });
    text.append(more);
    const buttons = document.createElement("div");
    style(buttons, { display: "flex", flex: "1 0 200px", gap: "10px" });
    for (const [name, yes] of refused() ? [["OK", false]] : [["No", false], ["Yes", true]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = name;
      button.addEventListener("click", () => (refused() ? close() : choose(yes)));
      style(button, { background: "#EAEAE7", border: "0", borderRadius: "22px", color: "#0A0B0D", cursor: "pointer", flex: "1", font: "500 15px/1 Rubik, system-ui, sans-serif", minHeight: "44px", minWidth: "84px", padding: "0 22px" });
      buttons.append(button);
    }
    bar.append(text, buttons);
    document.body.append(bar);
  }

  // --- What the pages tell it ----------------------------------------------------------------

  // Counting may fail, but never stop the page that reports to it.
  const take = ([what, name, params]) => {
    try {
      if (what === "screen") show(name);
      else if (what === "event") send(name, params);
      else if (what === "ask") ask();
    } catch (error) {
      console.warn("Not counted:", error);
    }
  };
  if (area !== "app") show(document.documentElement.dataset.screen ?? location.pathname.replace(/index\.html$/, ""));
  for (const entry of queue.splice(0)) take(entry);
  queue.push = (...entries) => {
    entries.forEach(take);
    return 0;
  };
  window.addoneMeasure = queue;

  if (mayCount()) start();
  else if (refused()) stop();
  else if (answer() === null) ask();

  // Which sections of the home page people reach, once each.
  if (area === "site" && "IntersectionObserver" in window) {
    const seen = new IntersectionObserver(
      (entries) => {
        for (const { isIntersecting, target } of entries) {
          if (!isIntersecting) continue;
          seen.unobserve(target);
          send("section_view", { section: target.id });
        }
      },
      { rootMargin: "-45% 0px -45% 0px" },
    );
    for (const section of document.querySelectorAll("main section[id]")) seen.observe(section);
  }
})();
