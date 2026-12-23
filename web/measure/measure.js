// Counts visits and button presses with Google Analytics, on the website, in the web app and on the setup page.
// build.mjs puts CONFIG in; a build without a measurement ID leaves this file out.
//
// What it may send: which page or screen (its pattern, never its address), which button (its words as they
// stand in our own code), which step. Never what a person typed, a name, a habit, a board or an account.
// Nothing is loaded from Google before a person may be counted: in the United States from the start, unless the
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
  // What Google may know of the address. Its script reads the real one wherever these are missing.
  let page = null;
  // Everything that happens before the answer waits here, and is thrown away after a "No".
  let waiting = [];

  function gtag() {
    // Google's script reads the arguments object itself, not an array.
    window.dataLayer.push(arguments);
  }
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

  function start() {
    if (on) return;
    on = true;
    window[`ga-disable-${id}`] = false;
    if (!window.dataLayer) {
      window.dataLayer = [];
      // First of all, and by "set": Google's container for this ID can ignore everything in "config" and send
      // hits of its own. Its settings are listed in README.md.
      gtag("set", page);
      gtag("consent", "default", { ad_personalization: "denied", ad_storage: "denied", ad_user_data: "denied", analytics_storage: "granted" });
      gtag("js", new Date());
      gtag("config", id, {
        allow_ad_personalization_signals: false,
        allow_google_signals: false,
        cookie_expires: 34_128_000, // 13 months
        cookie_flags: "SameSite=Lax;Secure",
        ...page,
        send_page_view: false,
      });
      const script = document.createElement("script");
      script.async = true;
      script.src = `https://www.googletagmanager.com/gtag/js?id=${id}`;
      document.head.append(script);
    }
    for (const [name, params] of waiting) send(name, params);
    waiting = [];
  }

  function stop() {
    on = false;
    waiting = [];
    window[`ga-disable-${id}`] = true;
    for (const name of document.cookie.split("; ").map((part) => part.split("=")[0])) {
      if (name === "_ga" || name.startsWith("_ga_")) {
        document.cookie = `${name}=; path=/; max-age=0`;
        document.cookie = `${name}=; path=/; max-age=0${domain}`;
      }
    }
  }

  function send(name, params) {
    // The answer may have been given in another tab.
    if (on && answer() === "no") stop();
    const all = { area, screen: screen ?? "/", ...page, ...params };
    if (on) gtag("event", name, all);
    else if (answer() !== "no" && !refused() && waiting.length < 100) waiting.push([name, all]);
  }

  // Later screens name our own site: an empty value could make Google's script read the real referrer.
  let first = true;
  page = { page_location: place("/") + campaign(), page_referrer: cameFrom(), page_title: "/" };
  function show(path) {
    if (path === screen) return;
    screen = path;
    page = { page_location: place(path) + (first ? campaign() : ""), page_referrer: first ? cameFrom() : location.origin, page_title: path };
    if (on) gtag("set", page);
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
    document.cookie = `${COOKIE}=${yes ? "yes" : "no"}; path=/; max-age=15552000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}${domain}`;
    close();
    if (yes) start();
    else stop();
  }
  function ask() {
    if (bar) return;
    bar = document.createElement("div");
    bar.dataset.measureBar = "";
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "Analytics choice");
    style(bar, {
      alignItems: "center", background: "#1C1D20", border: "1px solid #ffffff26", borderRadius: "20px", bottom: "max(8px, env(safe-area-inset-bottom))", boxShadow: "0 18px 48px #0008",
      boxSizing: "border-box", color: "#F9F9F9", display: "flex", flexWrap: "wrap", font: "400 15px/1.45 Rubik, system-ui, sans-serif", gap: "12px 20px", left: "16px", margin: "0 auto",
      maxWidth: "820px", padding: "10px 14px", position: "fixed", right: "16px", zIndex: "2147483000",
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
