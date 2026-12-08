// Filmottak: a customer opens filer.rebelrobotics.no/<customer>, writes the
// password and drops files. The files go straight to the receiver at
// mottak.rebelrobotics.no (Rebel Robotics' server, which encrypts them on
// arrival); this page is static and holds no passwords. When the receiver
// does not answer, the page says the upload is closed.
"use strict";

(() => {
  const PUBLIC_API = "https://mottak.rebelrobotics.no";
  const isLocal = location.hostname === "localhost" || location.hostname === "127.0.0.1";
  const API = isLocal ? new URLSearchParams(location.search).get("api") || "http://127.0.0.1:8471" : PUBLIC_API;
  const CHUNK = 8 * 1024 * 1024;
  const PARALLEL = 3;
  const SKIP = new Set([".ds_store", "thumbs.db", "desktop.ini"]);

  const customer = (location.pathname.split("/").filter(Boolean)[0] || "").toLowerCase();
  const tokenKey = `rr-filmottak-${customer}`;

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const slot = (name) => $(`[data-slot="${name}"]`);

  // --- Small helpers -------------------------------------------------------

  const numberFormat = new Intl.NumberFormat("nb-NO", { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  const wholeFormat = new Intl.NumberFormat("nb-NO");
  const timeFormat = new Intl.DateTimeFormat("nb-NO", { hour: "2-digit", minute: "2-digit" });
  const dateFormat = new Intl.DateTimeFormat("nb-NO", { day: "numeric", month: "long", year: "numeric" });

  // Sizes as Windows Explorer shows them (1 kB = 1024 bytes).
  function bytes(value) {
    if (value < 1024) return `${wholeFormat.format(value)} byte`;
    const units = ["kB", "MB", "GB", "TB"];
    let size = value / 1024;
    let unit = 0;
    while (size >= 1024 && unit < units.length - 1) {
      size /= 1024;
      unit += 1;
    }
    return `${numberFormat.format(size)} ${units[unit]}`;
  }

  function percent(part, whole) {
    if (whole <= 0) return 100;
    return Math.min(100, Math.floor((part / whole) * 100));
  }

  function duration(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return "";
    if (seconds < 60) return "under ett minutt";
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `ca. ${minutes} min`;
    const hours = Math.floor(minutes / 60);
    return `ca. ${hours} t ${minutes % 60} min`;
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function storage(action, value) {
    try {
      if (action === "get") return sessionStorage.getItem(tokenKey);
      if (action === "set") sessionStorage.setItem(tokenKey, value);
      if (action === "remove") sessionStorage.removeItem(tokenKey);
    } catch {
      // Private windows may refuse; the password is then asked for again.
    }
    return null;
  }

  // --- Views ---------------------------------------------------------------

  function show(view) {
    for (const section of $$("[data-view]")) section.hidden = section.dataset.view !== view;
    if (view === "innlogging") setTimeout(() => $("#passord").focus(), 0);
  }

  for (const target of $$('[data-slot="notis"]')) target.append($('[data-template="notis"]').content.cloneNode(true));

  // --- Talking to the receiver --------------------------------------------

  let token = storage("get");

  class ApiError extends Error {
    constructor(status, message, body = {}) {
      super(message || "Ingen kontakt med mottaket.");
      this.status = status;
      this.body = body;
    }
  }

  async function api(method, path, body) {
    let response;
    try {
      response = await fetch(`${API}${path}`, {
        method,
        cache: "no-store",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(0);
    }
    let data = {};
    try {
      data = await response.json();
    } catch {
      // An answer that is not ours (a proxy's error page) counts as no answer.
      throw new ApiError(0);
    }
    if (!response.ok) throw new ApiError(response.status, data.feil, data);
    return data;
  }

  async function checkStatus() {
    show("sjekker");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const response = await fetch(`${API}/api/status?kunde=${encodeURIComponent(customer)}`, { cache: "no-store", signal: controller.signal });
      const data = await response.json();
      if (!response.ok || data.open !== true) throw new Error("stengt");
      if (!data.kunde) return show("ukjent");
      if (token) startUploadView();
      else show("innlogging");
    } catch {
      show("stengt");
    } finally {
      clearTimeout(timer);
    }
  }

  // --- Password -------------------------------------------------------------

  let waitingForLogin = null;

  // An upload that meets an expired session waits here until the password
  // has been written again, then goes on where it was.
  function needLogin() {
    token = null;
    storage("remove");
    if (!waitingForLogin) {
      let resolve;
      waitingForLogin = new Promise((done) => (resolve = done));
      waitingForLogin.resolve = resolve;
      const error = slot("innloggingsfeil");
      error.textContent = "Økten er utløpt. Skriv passordet på nytt, så fortsetter opplastingen.";
      error.hidden = false;
      show("innlogging");
    }
    return waitingForLogin;
  }

  $('[data-form="innlogging"]').addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = $("button", form);
    const error = slot("innloggingsfeil");
    const password = $("#passord").value;
    if (!password) {
      error.textContent = "Skriv passordet først.";
      error.hidden = false;
      return;
    }
    button.disabled = true;
    error.hidden = true;
    try {
      const data = await api("POST", "/api/login", { kunde: customer, passord: password });
      token = data.token;
      storage("set", token);
      $("#passord").value = "";
      slot("kunde").textContent = data.navn ? `Sendes fra ${data.navn}` : "";
      storageName(data.navn);
      if (waitingForLogin) {
        const pending = waitingForLogin;
        waitingForLogin = null;
        pending.resolve();
      }
      startUploadView();
    } catch (caught) {
      error.textContent =
        caught.status === 0
          ? "Fikk ikke kontakt med mottaket. Prøv igjen om litt, eller ring Håvard på 988 59 477."
          : caught.message;
      error.hidden = false;
    } finally {
      button.disabled = false;
    }
  });

  function storageName(name) {
    try {
      if (name) sessionStorage.setItem(`${tokenKey}-navn`, name);
      return sessionStorage.getItem(`${tokenKey}-navn`) || "";
    } catch {
      return name || "";
    }
  }

  function startUploadView() {
    const name = storageName();
    if (name && !slot("kunde").textContent) slot("kunde").textContent = `Sendes fra ${name}`;
    show("opplasting");
  }

  // --- Choosing files --------------------------------------------------------

  const zone = slot("slippsone");
  const filePicker = slot("filvelger");
  const folderPicker = slot("mappevelger");

  $('[data-action="velg-filer"]').addEventListener("click", (event) => {
    event.stopPropagation();
    filePicker.click();
  });
  $('[data-action="velg-mappe"]').addEventListener("click", (event) => {
    event.stopPropagation();
    folderPicker.click();
  });
  zone.addEventListener("click", () => filePicker.click());
  zone.addEventListener("keydown", (event) => {
    if (event.target === zone && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      filePicker.click();
    }
  });
  for (const picker of [filePicker, folderPicker]) {
    picker.addEventListener("change", () => {
      addFiles([...picker.files].map((file) => ({ file, path: file.webkitRelativePath || file.name })));
      picker.value = "";
    });
  }

  // Dropping files anywhere else on the page must not open them in the tab.
  for (const name of ["dragover", "drop"]) window.addEventListener(name, (event) => event.preventDefault());

  let dragDepth = 0;
  zone.addEventListener("dragenter", () => {
    dragDepth += 1;
    zone.classList.add("over");
  });
  zone.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) zone.classList.remove("over");
  });
  zone.addEventListener("drop", (event) => {
    event.preventDefault();
    dragDepth = 0;
    zone.classList.remove("over");
    // The browser empties the drop as soon as this handler returns, so the
    // entries are taken out now and read afterwards.
    const items = [...(event.dataTransfer.items || [])].filter((item) => item.kind === "file");
    const entries = items.map((item) => (item.webkitGetAsEntry ? item.webkitGetAsEntry() : null));
    const plain = [...event.dataTransfer.files];
    if (entries.length > 0 && entries.every(Boolean)) {
      readEntries(entries).then(addFiles);
    } else {
      addFiles(plain.map((file) => ({ file, path: file.name })));
    }
  });

  async function readEntries(entries) {
    const found = [];
    async function walk(entry) {
      if (entry.isFile) {
        const file = await new Promise((resolve, reject) => entry.file(resolve, reject)).catch(() => null);
        if (file) found.push({ file, path: entry.fullPath.replace(/^\/+/, "") });
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        // A folder is read in batches of about a hundred; read until empty.
        for (;;) {
          const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject)).catch(() => []);
          if (batch.length === 0) break;
          for (const child of batch) await walk(child);
        }
      }
    }
    for (const entry of entries) await walk(entry);
    return found;
  }

  // --- Uploading -------------------------------------------------------------

  const queue = [];
  let running = 0;
  let firstStart = 0;
  const samples = [];
  let offline = null; // { until, tries } while the receiver does not answer

  function addFiles(list) {
    let added = 0;
    for (const { file, path } of list) {
      if (SKIP.has(file.name.toLowerCase())) continue;
      const key = `${path}|${file.size}|${file.lastModified}`;
      if (queue.some((item) => item.key === key && item.state !== "feil")) continue;
      const row = $('[data-template="fil"]').content.firstElementChild.cloneNode(true);
      $(".file-name", row).textContent = path;
      slot("filer").append(row);
      queue.push({ key, file, path, size: file.size, sent: 0, inFlight: 0, state: "venter", error: "", row });
      added += 1;
    }
    if (added === 0 && list.length > 0) return render();
    if (added > 0) {
      if (!firstStart) firstStart = Date.now();
      slot("oppsummering").hidden = true;
      slot("total").hidden = false;
      slot("gjenoppta").hidden = false;
    }
    pump();
    render();
  }

  function pump() {
    while (running < PARALLEL) {
      const next = queue.find((item) => item.state === "venter");
      if (!next) break;
      running += 1;
      next.state = "laster";
      upload(next).finally(() => {
        running -= 1;
        pump();
        render();
      });
    }
  }

  function fatal(error) {
    // 404: the receiver dropped an unfinished upload; starting again makes a new one.
    return error.status >= 400 && error.status < 500 && ![401, 404, 409, 429].includes(error.status);
  }

  async function upload(item) {
    let tries = 0;
    for (;;) {
      try {
        // Ask where the receiver is with this file: a new file starts at 0,
        // one sent before continues where it stopped.
        const begun = await api("POST", "/api/start", {
          navn: item.file.name,
          sti: item.path,
          storrelse: item.size,
          sistEndret: item.file.lastModified,
        });
        item.id = begun.id;
        item.sent = begun.mottatt;
        offline = null;
        if (!begun.ferdig) {
          while (item.sent < item.size) {
            item.sent = await sendPart(item);
            item.inFlight = 0;
            tries = 0;
            offline = null;
            render();
          }
          await api("POST", `/api/ferdig/${item.id}`, {});
        }
        item.sent = item.size;
        item.state = "mottatt";
        item.at = new Date();
        return;
      } catch (error) {
        item.inFlight = 0;
        if (error.status === 401) {
          await needLogin();
          continue;
        }
        if (fatal(error) || error.status === 507) {
          item.state = "feil";
          item.error = error.message;
          return;
        }
        tries += 1;
        const wait = Math.min(30, 2 ** Math.min(tries, 5));
        offline = { until: Date.now() + wait * 1000, tries };
        render();
        await sleep(wait * 1000);
      }
    }
  }

  // One part of the file, with progress while it travels. A 409 means the
  // receiver has a different amount than we thought; we go on from there.
  function sendPart(item) {
    const from = item.sent;
    const to = Math.min(from + CHUNK, item.size);
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open("PUT", `${API}/api/del/${item.id}?fra=${from}`);
      request.setRequestHeader("Authorization", `Bearer ${token}`);
      request.setRequestHeader("Content-Type", "application/octet-stream");
      request.timeout = 15 * 60 * 1000;
      request.upload.onprogress = (event) => {
        item.inFlight = event.loaded;
        render();
      };
      request.onload = () => {
        let data = {};
        try {
          data = JSON.parse(request.responseText);
        } catch {
          // handled below
        }
        if ((request.status === 200 || request.status === 409) && Number.isFinite(data.mottatt)) resolve(data.mottatt);
        else reject(new ApiError(request.status === 200 ? 0 : request.status, data.feil, data));
      };
      request.onerror = () => reject(new ApiError(0));
      request.ontimeout = () => reject(new ApiError(0));
      request.send(item.file.slice(from, to));
    });
  }

  // --- Showing progress --------------------------------------------------------

  let frame = 0;
  function render() {
    if (!frame) frame = requestAnimationFrame(draw);
  }

  function draw() {
    frame = 0;
    let total = 0;
    let done = 0;
    let received = 0;
    let failed = 0;
    let active = 0;
    for (const item of queue) {
      const shown = item.state === "mottatt" ? item.size : Math.min(item.size, item.sent + item.inFlight);
      if (item.state !== "feil") {
        total += item.size;
        done += shown;
      }
      if (item.state === "mottatt") received += 1;
      if (item.state === "feil") failed += 1;
      if (item.state === "venter" || item.state === "laster") active += 1;

      item.row.dataset.state = item.state;
      $(".bar-fill", item.row).style.width = `${percent(shown, item.size)}%`;
      const state = $(".file-state", item.row);
      const progress = $(".file-progress", item.row);
      if (item.state === "mottatt") {
        state.textContent = "✓ Mottatt";
        progress.textContent = `${bytes(item.size)} · mottatt kl. ${timeFormat.format(item.at)}`;
      } else if (item.state === "feil") {
        state.textContent = "Ikke sendt";
        progress.textContent = item.error || "Noe gikk galt. Ring Håvard på 988 59 477.";
      } else if (item.state === "laster") {
        state.textContent = `${percent(shown, item.size)} %`;
        progress.textContent = `${bytes(shown)} av ${bytes(item.size)}`;
      } else {
        state.textContent = "Venter";
        progress.textContent = bytes(item.size);
      }
    }

    // Speed over the last ten seconds.
    const now = Date.now();
    samples.push({ time: now, done });
    while (samples.length > 2 && now - samples[0].time > 10000) samples.shift();
    const first = samples[0];
    const speed = now - first.time > 1500 ? ((done - first.done) / (now - first.time)) * 1000 : 0;

    const totalBox = slot("total");
    totalBox.classList.toggle("done", active === 0 && queue.length > 0);
    slot("total-tekst").textContent = `${bytes(done)} av ${bytes(total)} (${percent(done, total)} %)`;
    slot("total-bar").style.width = `${percent(done, total)}%`;
    const fileCount = `${received} av ${queue.length - failed} filer mottatt`;
    let line = fileCount;
    if (active > 0 && offline) {
      const seconds = Math.max(0, Math.ceil((offline.until - now) / 1000));
      line = `Mistet forbindelsen. Prøver igjen ${seconds > 0 ? `om ${seconds} s` : "nå"}.`;
      if (offline.tries >= 4) line += " Får vi ikke kontakt, kan mottaket være stengt. Ring Håvard på 988 59 477.";
    } else if (active > 0 && speed > 0) {
      const left = duration((total - done) / speed);
      line = `${fileCount} · ${bytes(speed)}/s${left ? ` · ${left} igjen` : ""}`;
    }
    slot("total-fart").textContent = line;
    if (active > 0 && offline) render(); // keep the countdown moving

    const summary = slot("oppsummering");
    if (active === 0 && queue.length > 0) {
      const at = new Date();
      const okBytes = queue.filter((item) => item.state === "mottatt").reduce((sum, item) => sum + item.size, 0);
      summary.classList.toggle("has-errors", failed > 0);
      summary.replaceChildren();
      const head = document.createElement("p");
      const strong = document.createElement("strong");
      strong.textContent =
        failed > 0 ? `${failed} ${failed === 1 ? "fil ble" : "filer ble"} ikke sendt.` : "✓ Alt er mottatt.";
      head.append(strong, ` ${received} ${received === 1 ? "fil" : "filer"} (${bytes(okBytes)}) er kommet fram til Rebel Robotics ${dateFormat.format(at)} kl. ${timeFormat.format(at)}.`);
      const tail = document.createElement("p");
      tail.textContent =
        failed > 0
          ? "Se feilmeldingen ved filen under. Ring gjerne Håvard på 988 59 477."
          : "Du trenger ikke gjøre noe mer, og kan lukke siden. Listen under forsvinner da, og filene vises ikke her igjen, men de er trygt mottatt.";
      summary.append(head, tail);
      summary.hidden = false;
      slot("gjenoppta").hidden = true;
    } else {
      summary.hidden = true;
    }
  }

  window.addEventListener("beforeunload", (event) => {
    if (queue.some((item) => item.state === "venter" || item.state === "laster")) {
      event.preventDefault();
      event.returnValue = "";
    }
  });

  $('[data-action="prov-igjen"]').addEventListener("click", checkStatus);

  // --- Start ------------------------------------------------------------------

  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(customer)) show("forside");
  else checkStatus();
})();
