/*!
 * AI 运势助手 · 前端交互层
 * ----------------------------------------------------------------------------
 * 职责：可拖动气泡、聊天面板、读取页面里已经排好的八字命盘、把命盘摘要与
 *       用户问题发到后端代理，并把回复流式显示出来。
 *
 * 安全边界（重要）：
 *   本文件是公开静态资源，任何人都能下载阅读。所以这里绝不会出现 DeepSeek
 *   的 API key，也不会直接请求 api.deepseek.com。所有模型调用都必须经过
 *   window.AI_FATE_CONFIG.endpoint 指向的后端代理，由代理持有密钥并做鉴权。
 */
(function () {
  "use strict";

  var DEFAULTS = {
    // 后端代理地址。留空表示尚未接入：聊天会提示"未配置"而不是假装能用。
    endpoint: "",
    // 附加请求头。Supabase Edge Function 网关通常要求 apikey，
    // 这里放的必须是"公开"密钥（sb_publishable / anon key），不是 service_role。
    headers: {},
    // 是否把完整命盘摘要一起发送给模型。
    sendChart: true,
    // 气泡在首次出现时的位置，以及用户拖动后记住的位置。
    storageKey: "aiFateChat.v1"
  };

  // 配置在脚本加载时读取；init 时会再合并一次，允许配置脚本排在后面。
  var CONFIG = Object.assign({}, DEFAULTS, window.AI_FATE_CONFIG || {});

  function mergeConfig() {
    if (window.AI_FATE_CONFIG && typeof window.AI_FATE_CONFIG === "object") {
      CONFIG = Object.assign({}, DEFAULTS, window.AI_FATE_CONFIG);
    }
    return CONFIG;
  }

  var els = {};
  var state = {
    open: false,
    maximized: false,
    busy: false,
    messages: [],          // { role: "user" | "assistant", content: string }
    bubble: { x: null, y: null }
  };

  /* ------------------------------------------------------------------ */
  /* 命盘读取：直接复用页面已经算好的结果，绝不重复推算                    */
  /* ------------------------------------------------------------------ */

  /**
   * 从页面全局变量读取命盘。页面会在排盘完成后把 ctx 存进 chartContext，
   * 其中包含 pillars / state / dayElement / favorable / lucks 等字段。
   */
  function readChart() {
    var ctx = null;
    try {
      // chartContext 是页面顶层 let 变量，正常情况可直接读取。
      ctx = (typeof window.chartContext !== "undefined" && window.chartContext) || null;
    } catch (_) {
      ctx = null;
    }
    if (!ctx || !ctx.pillars) return null;
    return ctx;
  }

  function pillarText(p) {
    if (!p) return "";
    if (typeof p === "string") return p;
    return p.text || [p.stem, p.branch].filter(Boolean).join("") || "";
  }

  /** 把命盘压缩成一段模型可读的纯文本摘要。只放客观信息，不放推断。 */
  function chartSummary(ctx) {
    if (!ctx) return "";
    var st = ctx.state || {};
    var parts = [];

    var year = pillarText(ctx.pillars[0]);
    var month = pillarText(ctx.pillars[1]);
    var day = pillarText(ctx.pillars[2]);
    var hour = pillarText(ctx.pillars[3]);
    var four = [year, month, day, hour].filter(Boolean).join(" ");
    if (four) parts.push("四柱：" + four);

    var who = [];
    if (st.name) who.push("姓名/称呼：" + st.name);
    if (st.gender) who.push("性别：" + st.gender);
    if (st.birthDate) who.push("出生日期：" + st.birthDate);
    if (st.birthTime) who.push("出生时间：" + st.birthTime);
    if (st.city) who.push("出生地：" + st.city);
    if (st.calendar === "solar") who.push("历法：公历");
    else if (st.calendar) who.push("历法：农历已转公历");
    if (st.timeStandard === "trueSolar") who.push("时辰：真太阳时");
    if (who.length) parts.push(who.join("；"));

    if (ctx.dayElement) parts.push("日主五行：" + ctx.dayElement);

    var strength = ctx.strength || ctx.baseStrength;
    if (strength && strength.label) parts.push("日主强弱：" + strength.label);

    if (Array.isArray(ctx.favorable) && ctx.favorable.length) {
      parts.push("喜用五行：" + ctx.favorable.join("、"));
    }

    if (ctx.counts && typeof ctx.counts === "object") {
      var counts = Object.keys(ctx.counts)
        .map(function (k) { return k + (ctx.counts[k]).toFixed ? k + ":" + Number(ctx.counts[k]).toFixed(1) : k + ":" + ctx.counts[k]; })
        .join(" ");
      if (counts) parts.push("五行分布：" + counts);
    }

    if (ctx.pattern && (ctx.pattern.label || ctx.pattern.name)) {
      parts.push("格局：" + (ctx.pattern.label || ctx.pattern.name));
    }

    // 当前所处大运（取与今年对应的一步）
    if (Array.isArray(ctx.lucks) && ctx.lucks.length) {
      var nowYear = new Date().getFullYear();
      var current = null;
      for (var i = 0; i < ctx.lucks.length; i++) {
        var l = ctx.lucks[i];
        var from = Number(l.startYear || l.fromYear || l.start || 0);
        var to = Number(l.endYear || l.toYear || l.end || 0);
        if (from && to && nowYear >= from && nowYear <= to) { current = l; break; }
      }
      if (!current) current = ctx.lucks[0];
      if (current) {
        var luckText = pillarText(current) || current.text || "";
        if (luckText) {
          var range = (current.startYear && current.endYear)
            ? "（" + current.startYear + "-" + current.endYear + "）"
            : "";
          parts.push("当前大运：" + luckText + range);
        }
      }
    }

    if (ctx.currentYearStrengthLabel) {
      parts.push("本年度日主状态：" + ctx.currentYearStrengthLabel);
    }

    return parts.join("\n");
  }

  /* ------------------------------------------------------------------ */
  /* 面板与气泡                                                          */
  /* ------------------------------------------------------------------ */

  function clampBubble(x, y) {
    var size = 60;
    var pad = 6;
    var maxX = Math.max(pad, window.innerWidth - size - pad);
    var maxY = Math.max(pad, window.innerHeight - size - pad);
    return {
      x: Math.min(Math.max(x, pad), maxX),
      y: Math.min(Math.max(y, pad), maxY)
    };
  }

  function placeBubble(x, y) {
    var p = clampBubble(x, y);
    state.bubble = p;
    els.bubble.style.transform = "translate3d(" + p.x + "px," + p.y + "px,0)";
  }

  function defaultBubblePosition() {
    // 右下角，避开底部导航（导航高度约 62px + 底部间距）。
    var size = 60;
    var margin = 16;
    return {
      x: window.innerWidth - size - margin,
      y: window.innerHeight - size - margin - 62
    };
  }

  function savePosition() {
    try {
      localStorage.setItem(CONFIG.storageKey + ".pos", JSON.stringify(state.bubble));
    } catch (_) { /* 隐私模式下忽略 */ }
  }

  function restorePosition() {
    var saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(CONFIG.storageKey + ".pos") || "null");
    } catch (_) { saved = null; }
    if (saved && typeof saved.x === "number" && typeof saved.y === "number") {
      placeBubble(saved.x, saved.y);
    } else {
      var d = defaultBubblePosition();
      placeBubble(d.x, d.y);
    }
  }

  function updateSubject() {
    if (!els.subject) return;
    var ctx = readChart();
    if (!ctx) {
      els.subject.textContent = "尚未排盘，先说说你想问什么";
      return;
    }
    var st = ctx.state || {};
    var day = pillarText(ctx.pillars[2]);
    var bits = [];
    if (st.name) bits.push(st.name);
    if (day) bits.push(day + "日");
    if (ctx.dayElement) bits.push(ctx.dayElement + "日主");
    els.subject.textContent = bits.length ? ("已读取命盘：" + bits.join(" · ")) : "已读取命盘";
  }

  /* ------------------------------------------------------------------ */
  /* 消息渲染                                                            */
  /* ------------------------------------------------------------------ */

  function addMessage(role, content, isError) {
    var node = document.createElement("div");
    node.className = "ai-fate-msg " + (isError ? "err" : (role === "user" ? "me" : "ai"));
    if (!isError && role === "assistant" && !content) {
      node.innerHTML = '<span class="ai-fate-typing">正在推演</span>';
    } else {
      node.textContent = content;
    }
    els.body.appendChild(node);
    scrollToBottom();
    return node;
  }

  function scrollToBottom() {
    els.body.scrollTop = els.body.scrollHeight;
  }

  function clearThread() {
    state.messages = [];
    els.body.replaceChildren();
    greet();
  }

  function greet() {
    var ctx = readChart();
    if (ctx) {
      var st = ctx.state || {};
      var day = pillarText(ctx.pillars[2]);
      var hello = [];
      if (st.name) hello.push(st.name);
      hello.push("我已经读到你" + (day ? " " + day + "日" : "") + "的命盘");
      addMessage("assistant", hello.join("") + "。想看哪方面的运势？可以直接问，或者点下面的快捷问题。");
    } else {
      addMessage("assistant", "你好，我是 AI 运势助手。请先在页面里填入出生资料并生成八字命盘，我就能结合你的命盘具体分析；也可以先直接问我命理上的问题。");
    }
  }

  /* ------------------------------------------------------------------ */
  /* 请求后端代理                                                        */
  /* ------------------------------------------------------------------ */

  function buildSystemPrompt(summary) {
    var lines = [
      "你是一位精通中国传统命理（八字、五行、十神、大运流年）的助手，用简体中文回答。",
      "要求：",
      "1. 必须紧扣下面这位命主的实际命盘来分析，指出你的判断依据（哪一柱、哪个五行、哪步大运）。",
      "2. 不要泛泛而谈的套话，不要输出通用模板。没有依据的地方就直说信息不足。",
      "3. 语言平实、口语化，控制在 300 字以内，除非用户明确要求详细展开。",
      "4. 不做医疗、法律、投资的确定性承诺；涉及健康或重大决策时提醒仅供参考。",
      "5. 用户可能会追问细节，保持前后判断一致。"
    ];
    if (summary) {
      lines.push("");
      lines.push("【命主命盘】");
      lines.push(summary);
    } else {
      lines.push("");
      lines.push("【命主命盘】用户尚未生成命盘，无法获取四柱信息。请先说明这一点，再回答用户能回答的部分。");
    }
    return lines.join("\n");
  }

  function extractReply(payload) {
    if (!payload) return "";
    if (typeof payload === "string") return payload;
    if (typeof payload.reply === "string") return payload.reply;
    if (typeof payload.content === "string") return payload.content;
    if (typeof payload.text === "string") return payload.text;
    // 兼容 OpenAI / DeepSeek 原始返回结构
    if (payload.choices && payload.choices[0]) {
      var c = payload.choices[0];
      if (c.message && typeof c.message.content === "string") return c.message.content;
      if (typeof c.text === "string") return c.text;
    }
    return "";
  }

  function requestReply() {
    // 每次请求前重新合并一次配置，避免配置脚本晚于本脚本执行时读不到地址
    mergeConfig();
    var summary = CONFIG.sendChart ? chartSummary(readChart()) : "";
    var history = state.messages.slice(-12).map(function (m) {
      return { role: m.role, content: m.content };
    });

    if (!CONFIG.endpoint) {
      return Promise.reject(new Error(
        "聊天后端尚未配置。\n\n原因：DeepSeek 的 API key 不能写进这个公开页面，" +
        "必须由一个后端代理持有密钥并转发请求。\n\n" +
        "请把部署好的代理地址填到页面底部的 window.AI_FATE_CONFIG.endpoint。"
      ));
    }

    var headers = { "Content-Type": "application/json" };
    // 合并额外的公开请求头（例如 Supabase 网关要求的 apikey）
    if (CONFIG.headers && typeof CONFIG.headers === "object") {
      Object.keys(CONFIG.headers).forEach(function (k) {
        var v = CONFIG.headers[k];
        if (typeof v === "string" && v) headers[k] = v;
      });
    }

    return fetch(CONFIG.endpoint, {
      method: "POST",
      headers: headers,
      body: JSON.stringify({
        system: buildSystemPrompt(summary),
        messages: history,
        chart: summary
      })
    }).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        try { data = JSON.parse(text); } catch (_) { data = text; }
        if (!res.ok) {
          var detail = extractReply(data) || text || ("HTTP " + res.status);
          throw new Error("后端返回错误（" + res.status + "）：" + String(detail).slice(0, 400));
        }
        var reply = extractReply(data);
        if (!reply) throw new Error("后端没有返回可用的回复内容。");
        return reply;
      });
    });
  }

  function send(text) {
    var content = String(text || "").trim();
    if (!content || state.busy) return;

    state.busy = true;
    els.send.disabled = true;
    els.input.value = "";
    autoGrow();

    addMessage("user", content);
    state.messages.push({ role: "user", content: content });

    var pending = addMessage("assistant", "");

    requestReply().then(function (reply) {
      pending.textContent = reply;
      state.messages.push({ role: "assistant", content: reply });
    }).catch(function (err) {
      if (pending.parentNode) pending.parentNode.removeChild(pending);
      addMessage("system", err && err.message ? err.message : String(err), true);
    }).then(function () {
      state.busy = false;
      els.send.disabled = false;
      scrollToBottom();
      els.input.focus();
    });
  }

  /* ------------------------------------------------------------------ */
  /* 打开 / 关闭                                                         */
  /* ------------------------------------------------------------------ */

  function openPanel() {
    state.open = true;
    els.panel.classList.add("is-open");
    els.panel.setAttribute("aria-hidden", "false");
    els.bubble.setAttribute("aria-expanded", "true");
    updateSubject();
    if (!els.body.childElementCount) greet();
    // 面板盖住气泡时先隐藏气泡，收起后再回来
    els.bubble.style.opacity = "0";
    els.bubble.style.pointerEvents = "none";
    setTimeout(function () { if (state.open) els.input.focus(); }, 60);
  }

  function closePanel() {
    state.open = false;
    els.panel.classList.remove("is-open");
    els.panel.setAttribute("aria-hidden", "true");
    els.bubble.setAttribute("aria-expanded", "false");
    els.bubble.style.opacity = "";
    els.bubble.style.pointerEvents = "";
  }

  /* ------------------------------------------------------------------ */
  /* 拖拽：鼠标 + 触摸统一用 Pointer Events                              */
  /* ------------------------------------------------------------------ */

  function initDrag() {
    var drag = null;
    // 拖动结束后的那一次 click 要吞掉，否则松手就会误开面板
    var suppressClick = false;

    els.bubble.addEventListener("pointerdown", function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      drag = {
        startX: e.clientX,
        startY: e.clientY,
        originX: state.bubble.x,
        originY: state.bubble.y,
        moved: false,
        pointerId: e.pointerId
      };
      suppressClick = false;
      els.bubble.classList.add("is-dragging");
      try { els.bubble.setPointerCapture(e.pointerId); } catch (_) {}
    });

    els.bubble.addEventListener("pointermove", function (e) {
      if (!drag || e.pointerId !== drag.pointerId) return;
      var dx = e.clientX - drag.startX;
      var dy = e.clientY - drag.startY;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 5) drag.moved = true;
      if (!drag.moved) return;
      placeBubble(drag.originX + dx, drag.originY + dy);
      e.preventDefault();
    });

    function endDrag() {
      if (!drag) return;
      var wasDrag = drag.moved;
      try { els.bubble.releasePointerCapture(drag.pointerId); } catch (_) {}
      drag = null;
      els.bubble.classList.remove("is-dragging");
      if (wasDrag) {
        suppressClick = true;
        savePosition();
      }
    }

    els.bubble.addEventListener("pointerup", endDrag);
    els.bubble.addEventListener("pointercancel", endDrag);

    // 用 click 作为统一的开合入口：鼠标、触摸、键盘 Enter/空格、
    // 以及辅助技术触发的合成 click 都能进来。
    els.bubble.addEventListener("click", function (e) {
      if (suppressClick) {
        suppressClick = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (state.open) closePanel(); else openPanel();
    });

    // 窗口尺寸变化后把气泡拉回可视范围
    window.addEventListener("resize", function () {
      if (state.bubble.x === null) return;
      placeBubble(state.bubble.x, state.bubble.y);
    });
  }

  /* ------------------------------------------------------------------ */
  /* 输入框                                                              */
  /* ------------------------------------------------------------------ */

  function autoGrow() {
    els.input.style.height = "auto";
    els.input.style.height = Math.min(els.input.scrollHeight, 116) + "px";
  }

  function initInput() {
    els.input.addEventListener("input", autoGrow);
    els.input.addEventListener("keydown", function (e) {
      // Enter 发送，Shift+Enter 换行；输入法组合中不拦截
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        send(els.input.value);
      }
    });
    els.send.addEventListener("click", function () { send(els.input.value); });

    els.chips.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-ai-prompt]");
      if (!btn) return;
      var prompt = btn.getAttribute("data-ai-prompt");
      if (!state.open) openPanel();
      send(prompt);
    });
  }

  /* ------------------------------------------------------------------ */
  /* 初始化                                                              */
  /* ------------------------------------------------------------------ */

  function init() {
    mergeConfig();
    els.bubble = document.getElementById("aiFateBubble");
    els.panel = document.getElementById("aiFatePanel");
    els.body = document.getElementById("aiFateBody");
    els.input = document.getElementById("aiFateInput");
    els.send = document.getElementById("aiFateSend");
    els.chips = document.getElementById("aiFateChips");
    els.subject = document.getElementById("aiFateSubject");
    els.close = document.getElementById("aiFateClose");
    els.clear = document.getElementById("aiFateClear");
    els.max = document.getElementById("aiFateMax");

    if (!els.bubble || !els.panel) return;

    els.bubble.setAttribute("aria-expanded", "false");
    restorePosition();
    initDrag();
    initInput();

    els.close.addEventListener("click", closePanel);
    els.clear.addEventListener("click", function () {
      clearThread();
      updateSubject();
    });
    els.max.addEventListener("click", function () {
      state.maximized = !state.maximized;
      els.panel.classList.toggle("is-maximized", state.maximized);
    });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && state.open) closePanel();
    });

    // 页面每次重新排盘后，刷新标题里的命盘摘要
    var lastSignature = null;
    setInterval(function () {
      if (!state.open) return;
      var ctx = readChart();
      var sig = ctx ? [pillarText(ctx.pillars[0]), pillarText(ctx.pillars[1]), pillarText(ctx.pillars[2]), pillarText(ctx.pillars[3])].join() : "";
      if (sig !== lastSignature && !state.busy) {
        lastSignature = sig;
        updateSubject();
      }
    }, 1200);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  // 暴露给页面或调试用
  window.AIFateChat = {
    open: function () { if (!state.open) openPanel(); },
    close: closePanel,
    chartSummary: function () { return chartSummary(readChart()); },
    // 用 getter 返回当前配置，避免 mergeConfig 替换对象后这里仍指向旧引用
    get config() { return CONFIG; }
  };
})();
