/* Shared sync client for 舒尔特练习室 / 数独练习室 / 掼蛋学堂. No module export so it can load as a classic script. */
(function (global) {
  "use strict";

  var API_BASE = "/api/sync";
  var BIND_KEY = "lianxi-sync:binding:v1";
  var APPS = ["schulte", "sudoku", "guandan"];
  var CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  var CODE_LENGTH = 12;
  var timers = {};
  var bootState = { app: "", getLocal: null, applyMerged: null, onChange: null, onStatus: null, syncing: false };
  var flash = { text: "", kind: "" };

  function normalizeCode(input) {
    var s = String(input || "");
    try { s = s.normalize("NFKC"); } catch (e) {}
    return s.toUpperCase().replace(/[^A-Z0-9]/g, "");
  }

  function formatCode(code) {
    var raw = normalizeCode(code);
    var parts = [];
    for (var i = 0; i < raw.length; i += 4) parts.push(raw.slice(i, i + 4));
    return parts.join("-");
  }

  function isValidCode(input) {
    var raw = normalizeCode(input);
    if (raw.length !== CODE_LENGTH) return false;
    for (var i = 0; i < raw.length; i += 1) {
      if (CODE_ALPHABET.indexOf(raw[i]) < 0) return false;
    }
    return true;
  }

  function loadBinding() {
    try {
      var raw = JSON.parse(localStorage.getItem(BIND_KEY) || "null");
      if (!raw || typeof raw !== "object" || !isValidCode(raw.code)) return null;
      return {
        code: formatCode(raw.code),
        boundAt: raw.boundAt || "",
        lastSyncAt: raw.lastSyncAt || "",
        lastStatus: raw.lastStatus || "",
        lastError: raw.lastError || ""
      };
    } catch (e) {
      return null;
    }
  }

  function saveBinding(next) {
    localStorage.setItem(BIND_KEY, JSON.stringify(next));
    return next;
  }

  function clearBinding() {
    try {
      localStorage.removeItem(BIND_KEY);
    } catch (e) {}
  }

  function updateBinding(patch) {
    var cur = loadBinding();
    if (!cur) return null;
    return saveBinding({
      code: cur.code,
      boundAt: cur.boundAt,
      lastSyncAt: patch.lastSyncAt != null ? patch.lastSyncAt : cur.lastSyncAt,
      lastStatus: patch.lastStatus != null ? patch.lastStatus : cur.lastStatus,
      lastError: patch.lastError != null ? patch.lastError : ""
    });
  }

  function formatShanghai(iso) {
    if (!iso) return "尚未同步";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "尚未同步";
    try {
      return new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false
      }).format(d) + "（北京时间）";
    } catch (e) {
      return d.toISOString();
    }
  }

  function api(method, path, body, code) {
    var headers = { Accept: "application/json" };
    if (code) headers.Authorization = "Bearer " + normalizeCode(code);
    var opts = { method: method, headers: headers };
    if (body != null) {
      headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    return fetch(API_BASE + path, opts).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok) {
          var err = new Error((data && data.error) || "同步失败，请稍后再试。");
          err.status = res.status;
          err.payload = data;
          throw err;
        }
        return data;
      }).catch(function (e) {
        if (e && e.status) throw e;
        if (!res.ok) {
          var err = new Error("同步失败，请稍后再试。");
          err.status = res.status;
          throw err;
        }
        throw e;
      });
    });
  }

  function friendlyError(err) {
    var suffix = "本机成绩已保留。";
    if (!err) return "同步失败，请稍后再试。" + suffix;
    var msg = String((err && err.message) || err || "");
    if (err.name === "TypeError" || /Failed to fetch|NetworkError|offline|Load failed|Network request failed/i.test(msg)) {
      return "同步服务暂时连不上，请检查网络后重试。" + suffix;
    }
    if (!msg) msg = "同步失败，请稍后再试。";
    if (msg.indexOf(suffix) >= 0) return msg;
    return /[。.!！]$/.test(msg) ? (msg + suffix) : (msg + "。" + suffix);
  }

  function register() {
    return api("POST", "/v1/register", {}).then(function (data) {
      var code = formatCode(data.code);
      saveBinding({
        code: code,
        boundAt: new Date().toISOString(),
        lastSyncAt: "",
        lastStatus: "bound",
        lastError: ""
      });
      return code;
    });
  }

  function bind(code) {
    var formatted = formatCode(code);
    if (!isValidCode(formatted)) {
      return Promise.reject(new Error("请输入 12 位同步码，可带或不带短横线。"));
    }
    return api("POST", "/v1/session", { code: formatted }).then(function () {
      saveBinding({
        code: formatted,
        boundAt: new Date().toISOString(),
        lastSyncAt: "",
        lastStatus: "bound",
        lastError: ""
      });
      return formatted;
    });
  }

  function unbind() {
    clearBinding();
  }

  function syncNow(app, getLocal, applyMerged) {
    var binding = loadBinding();
    if (!binding) return Promise.resolve(null);
    if (!APPS.includes(app)) return Promise.reject(new Error("未知的应用。"));
    var local = getLocal ? getLocal() : {};
    bootState.syncing = true;
    refreshMounts();
    return api("PUT", "/v1/data/" + app, { payload: local }, binding.code).then(function (data) {
      if (applyMerged && data && data.payload) applyMerged(data.payload);
      updateBinding({ lastSyncAt: new Date().toISOString(), lastStatus: "ok", lastError: "" });
      bootState.syncing = false;
      refreshMounts();
      if (bootState.onChange) bootState.onChange("ok");
      return data.payload;
    }).catch(function (err) {
      var msg = friendlyError(err);
      updateBinding({ lastStatus: "error", lastError: msg });
      bootState.syncing = false;
      refreshMounts();
      if (bootState.onStatus) bootState.onStatus(msg, "error");
      throw err;
    });
  }

  function scheduleSync(app, getLocal, applyMerged) {
    var key = app || bootState.app;
    var getter = getLocal || bootState.getLocal;
    var apply = applyMerged || bootState.applyMerged;
    if (!loadBinding() || !key || !getter) return;
    if (timers[key]) clearTimeout(timers[key]);
    timers[key] = setTimeout(function () {
      timers[key] = null;
      syncNow(key, getter, apply).catch(function () {});
    }, 800);
  }

  function notifyChange(app) {
    scheduleSync(app || bootState.app);
  }

  function boot(opts) {
    opts = opts || {};
    bootState.app = opts.app;
    bootState.getLocal = opts.getLocal;
    bootState.applyMerged = opts.applyMerged;
    bootState.onChange = opts.onChange || null;
    bootState.onStatus = opts.onStatus || null;
    if (!loadBinding()) return Promise.resolve(null);
    return syncNow(bootState.app, bootState.getLocal, bootState.applyMerged).catch(function () {
      return null;
    });
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(function () {
        return fallbackCopy(text);
      });
    }
    return fallbackCopy(text);
  }

  function fallbackCopy(text) {
    return new Promise(function (resolve, reject) {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
        document.body.removeChild(ta);
        resolve();
      } catch (e) {
        document.body.removeChild(ta);
        reject(e);
      }
    });
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function panelHtml() {
    var binding = loadBinding();
    var busy = bootState.syncing;
    var privacy = "成绩保存在服务端，凭同步码访问。请把同步码抄在安全的地方；丢失后无法找回。不收集姓名、邮箱。";
    var intro = "三个练习站（舒尔特、数独、掼蛋学堂）共用一组同步码，各站成绩和进度分开存放，不会互相覆盖。无网络时仍可在本机继续练习，联网后再同步。";
    if (!binding) {
      return (
        '<div class="lxs-panel" id="lianxi-sync">' +
          "<h2>同步成绩</h2>" +
          "<p class=\"lxs-lede\">" + intro + "</p>" +
          '<div class="lxs-actions">' +
            '<button type="button" class="lxs-btn lxs-btn-primary" data-lxs="generate"' + (busy ? " disabled" : "") + ">生成同步码</button>" +
          "</div>" +
          '<form class="lxs-form" data-lxs-form="bind">' +
            '<label class="lxs-label" for="lxs-code-input">已有同步码？在这里输入并绑定</label>' +
            '<div class="lxs-row">' +
              '<input id="lxs-code-input" class="lxs-input" name="code" type="text" inputmode="text" autocomplete="off" spellcheck="false" autocapitalize="characters" maxlength="20" placeholder="XXXX-XXXX-XXXX" aria-label="同步码">' +
              '<button type="button" class="lxs-btn" data-lxs="bind"' + (busy ? " disabled" : "") + ">绑定</button>" +
            "</div>" +
          "</form>" +
          '<p class="lxs-privacy">' + privacy + "</p>" +
          '<p class="lxs-status" data-lxs-status role="status"></p>' +
        "</div>"
      );
    }
    var statusLine = busy
      ? "正在同步…"
      : binding.lastStatus === "error"
        ? escapeHtml(binding.lastError || "上次同步没有成功，可再试一次。")
        : ("上次同步：" + formatShanghai(binding.lastSyncAt));
    return (
      '<div class="lxs-panel is-bound" id="lianxi-sync">' +
        "<h2>同步成绩</h2>" +
        "<p class=\"lxs-lede\">已绑定同步码。换手机或到另外两个练习站时，输入同一组码即可继续用这份成绩。</p>" +
        '<p class="lxs-code-label">同步码</p>' +
        '<p class="lxs-code" data-lxs-code>' + escapeHtml(binding.code) + "</p>" +
        '<div class="lxs-actions">' +
          '<button type="button" class="lxs-btn lxs-btn-primary" data-lxs="sync"' + (busy ? " disabled" : "") + ">立即同步</button>" +
          '<button type="button" class="lxs-btn" data-lxs="copy">复制同步码</button>' +
          '<button type="button" class="lxs-btn lxs-btn-ghost" data-lxs="unbind">解除本机绑定</button>' +
        "</div>" +
        '<p class="lxs-privacy">' + privacy + "</p>" +
        '<p class="lxs-status" data-lxs-status role="status">' + statusLine + "</p>" +
      "</div>"
    );
  }

  function setStatus(root, text, kind) {
    flash.text = text || "";
    flash.kind = kind || "";
    var el = root && root.querySelector("[data-lxs-status]");
    if (!el) return;
    el.textContent = flash.text;
    el.setAttribute("data-kind", flash.kind);
  }

  function panelCtx(root, ctx) {
    if (ctx) root._lxsCtx = ctx;
    return root._lxsCtx;
  }

  function bindPanelEvents(root, ctx) {
    panelCtx(root, ctx);
    if (root._lxsBound) return;
    root._lxsBound = true;
    root.addEventListener("click", function (ev) {
      var btn = ev.target.closest("[data-lxs]");
      if (!btn || !root.contains(btn)) return;
      ev.preventDefault();
      ev.stopPropagation();
      var current = panelCtx(root);
      if (!current) return;
      var act = btn.getAttribute("data-lxs");
      if (act === "generate") onGenerate(root, current);
      else if (act === "copy") onCopy(root);
      else if (act === "sync") onSync(root, current);
      else if (act === "unbind") onUnbind(root, current);
      else if (act === "bind") {
        var form = btn.closest("form") || root.querySelector("[data-lxs-form=bind]");
        var input = form && form.querySelector("input[name=code]");
        onBind(root, current, input && input.value);
      }
    });
    root.addEventListener("submit", function (ev) {
      var form = ev.target.closest ? ev.target.closest("[data-lxs-form=bind]") : ev.target;
      if (!form || !root.contains(form)) return;
      ev.preventDefault();
      ev.stopPropagation();
      var current = panelCtx(root);
      if (!current) return;
      var input = form.querySelector("input[name=code]");
      onBind(root, current, input && input.value);
    });
  }

  function onGenerate(root, ctx) {
    if (!window.confirm("将生成一组同步码。请抄下来，换设备或在另外两个练习站里输入同一组码即可共用成绩。丢失同步码将无法找回。")) return;
    setStatus(root, "正在生成…", "busy");
    register().then(function () {
      return syncNow(ctx.app, ctx.getLocal, ctx.applyMerged);
    }).then(function () {
      remount(root, ctx);
      setStatus(root, "已生成并完成本机同步。请把同步码抄好或复制保存。", "ok");
      if (ctx.onChange) ctx.onChange("generated");
    }).catch(function (err) {
      remount(root, ctx);
      setStatus(root, friendlyError(err), "error");
    });
  }

  function onBind(root, ctx, code) {
    if (!String(code || "").trim()) {
      setStatus(root, "请先输入同步码，再点绑定。", "error");
      return;
    }
    setStatus(root, "正在绑定…", "busy");
    var buttons = root.querySelectorAll("[data-lxs]");
    for (var i = 0; i < buttons.length; i += 1) buttons[i].disabled = true;
    bind(code).then(function () {
      return syncNow(ctx.app, ctx.getLocal, ctx.applyMerged);
    }).then(function () {
      remount(root, ctx);
      setStatus(root, "已绑定，并与云端成绩合并完毕。", "ok");
      if (ctx.onChange) ctx.onChange("bound");
    }).catch(function (err) {
      remount(root, ctx);
      setStatus(root, friendlyError(err), "error");
      if (ctx.onChange) ctx.onChange("error");
    });
  }

  function onSync(root, ctx) {
    setStatus(root, "正在同步…", "busy");
    syncNow(ctx.app, ctx.getLocal, ctx.applyMerged).then(function () {
      remount(root, ctx);
      setStatus(root, "同步完成。上次同步：" + formatShanghai(loadBinding() && loadBinding().lastSyncAt), "ok");
    }).catch(function (err) {
      remount(root, ctx);
      setStatus(root, friendlyError(err), "error");
    });
  }

  function onCopy(root) {
    var binding = loadBinding();
    if (!binding) return;
    copyText(binding.code).then(function () {
      setStatus(root, "同步码已复制。", "ok");
    }).catch(function () {
      setStatus(root, "复制失败，请长按或手动抄写同步码。", "error");
    });
  }

  function onUnbind(root, ctx) {
    if (!window.confirm("解除本机绑定后，这台设备不再自动同步。云端数据仍保留，用同一组码可再次绑定。")) return;
    unbind();
    remount(root, ctx);
    setStatus(root, "已解除本机绑定。", "ok");
    if (ctx.onChange) ctx.onChange("unbound");
  }

  var mounts = [];

  function remount(root, ctx) {
    var html = panelHtml();
    var wrap = document.createElement("div");
    wrap.innerHTML = html;
    var next = wrap.firstElementChild;
    root.innerHTML = "";
    root.appendChild(next);
    bindPanelEvents(root, ctx);
    if (flash.text) setStatus(root, flash.text, flash.kind);
  }

  function mount(el, ctx) {
    if (!el) return;
    var found = false;
    for (var i = 0; i < mounts.length; i += 1) {
      if (mounts[i].el === el) {
        mounts[i].ctx = ctx;
        found = true;
        break;
      }
    }
    if (!found) mounts.push({ el: el, ctx: ctx });
    remount(el, ctx);
  }

  function refreshMounts() {
    for (var i = 0; i < mounts.length; i += 1) {
      var item = mounts[i];
      if (!item.el || !item.el.isConnected) continue;
      var status = item.el.querySelector("[data-lxs-status]");
      var binding = loadBinding();
      if (!status || !binding) continue;
      if (bootState.syncing) status.textContent = "正在同步…";
      else if (binding.lastStatus === "error") status.textContent = binding.lastError || "上次同步没有成功，可再试一次。";
      else status.textContent = "上次同步：" + formatShanghai(binding.lastSyncAt);
    }
  }

  function openPanel() {
    var target = document.getElementById("lianxi-sync") || document.querySelector("[data-sync-mount]");
    if (!target) return;
    if (typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    var input = document.getElementById("lxs-code-input");
    if (input) {
      try { input.focus(); } catch (e) {}
    }
  }

  function autoBootFromDom() {
    var mountsEls = document.querySelectorAll("[data-sync-mount]");
    if (!mountsEls.length) return;
    var app = document.documentElement.getAttribute("data-sync-app") || mountsEls[0].getAttribute("data-app");
    if (app !== "guandan" || !global.GDProgress) return;
    var ctx = {
      app: "guandan",
      getLocal: function () { return global.GDProgress.load(); },
      applyMerged: function (payload) {
        global.GDProgress.save(payload, { silent: true });
        global.GDProgress.refreshAll();
      }
    };
    boot(ctx);
    for (var i = 0; i < mountsEls.length; i += 1) mount(mountsEls[i], ctx);
  }

  var apiObj = {
    API_BASE: API_BASE,
    BIND_KEY: BIND_KEY,
    normalizeCode: normalizeCode,
    formatCode: formatCode,
    isValidCode: isValidCode,
    loadBinding: loadBinding,
    register: register,
    bind: bind,
    unbind: unbind,
    syncNow: syncNow,
    scheduleSync: scheduleSync,
    notifyChange: notifyChange,
    boot: boot,
    mount: mount,
    openPanel: openPanel,
    formatShanghai: formatShanghai
  };

  global.LianxiSync = apiObj;

  if (typeof document !== "undefined") {
    document.addEventListener("DOMContentLoaded", function () {
      autoBootFromDom();
      document.addEventListener("click", function (ev) {
        var btn = ev.target.closest("[data-sync-open]");
        if (!btn) return;
        ev.preventDefault();
        openPanel();
      });
    });
  }
})(typeof window !== "undefined" ? window : globalThis);
