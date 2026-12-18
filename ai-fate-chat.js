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
    bubble: { x: null, y: null },
    selectedSavedId: null  // 选中哪份已保存八字（为空则用置顶/第一份）
  };

  /* ------------------------------------------------------------------ */
  /* 命盘读取：直接复用页面已经算好的结果，绝不重复推算                    */
  /* ------------------------------------------------------------------ */

  /**
   * 从页面全局变量读取命盘。页面会在排盘完成后把 ctx 存进 chartContext，
   * 其中包含 pillars / state / dayElement / favorable / lucks 等字段。
   */
  function readChart() {
    // 注意：页面的 chartContext 是顶层 let 声明的，let 不会挂到 window 上，
    // 所以必须用裸标识符读取（本脚本是普通 script，与页面脚本共享全局词法作用域），
    // 读 window.chartContext 永远是 undefined —— 这是之前的根本缺陷。
    var ctx = null;
    try {
      if (typeof chartContext !== "undefined" && chartContext) ctx = chartContext;
    } catch (_) {
      ctx = null;
    }
    // 兜底：某些构建可能把它挂到 window 上
    if (!ctx) {
      try {
        if (window.chartContext) ctx = window.chartContext;
      } catch (_) {
        ctx = null;
      }
    }
    if (!ctx || !ctx.pillars) return null;
    // 页面排盘的 ctx 本身不带十神分布，这里补算一份（不写回页面对象）
    if (!ctx.tenGodScores && typeof tenGodScores === "function") {
      try {
        var enriched = Object.create(ctx);
        enriched.tenGodScores = tenGodScores(ctx);
        return enriched;
      } catch (_) { /* 补算失败就用原对象 */ }
    }
    return ctx;
  }

  /* ------------------------------------------------------------------ */
  /* 已保存的八字：读取页面「常用八字记录」，支持切换命主                  */
  /* ------------------------------------------------------------------ */

  /**
   * 页面把常用八字存在 localStorage：
   *   未登录代码时   -> "baziBasicRecords"
   *   填了 6 位代码时 -> "baziBasicRecords-code-<code>"
   * 每条记录可能是 { state: {...} } 或直接就是 state 本身。
   */
  function savedRecordsKey() {
    var code = "";
    try {
      code = localStorage.getItem("baziActiveRecordCode") || "";
    } catch (_) {
      code = "";
    }
    return /^\d{6}$/.test(code) ? "baziBasicRecords-code-" + code : "baziBasicRecords";
  }

  /** 读取已保存的八字档案（只要出生参数，不含排盘结果）。 */
  function readSavedCharts() {
    var raw = null;
    var keys = [];
    try {
      keys.push(savedRecordsKey());
      // 同时兜底读取未加代码后缀的旧数据，避免登录代码后旧档案"消失"
      keys.push("baziBasicRecords");
    } catch (_) {
      return [];
    }

    var merged = [];
    var seen = {};
    for (var k = 0; k < keys.length; k++) {
      raw = null;
      try {
        raw = JSON.parse(localStorage.getItem(keys[k]) || "[]");
      } catch (_) {
        raw = null;
      }
      if (!Array.isArray(raw)) continue;
      for (var i = 0; i < raw.length; i++) {
        var rec = raw[i];
        if (!rec || typeof rec !== "object") continue;
        // 记录可能包在 state 字段里
        var st = (rec.state && typeof rec.state === "object" && !Array.isArray(rec.state))
          ? rec.state
          : rec;
        if (!st || !st.birthDate || !st.birthTime) continue;
        var sig = [st.name || "", st.birthDate, st.birthTime, st.gender || "", st.city || ""].join("|");
        if (seen[sig]) continue;
        seen[sig] = true;
        merged.push({
          id: rec._id || rec.id || sig,
          name: st.name || "命主",
          birthDate: st.birthDate,
          birthTime: st.birthTime,
          gender: st.gender || "",
          city: st.city || "",
          calendar: st.calendar || "solar",
          timeStandard: st.timeStandard || "",
          _pinned: !!rec._pinned,
          state: st
        });
      }
    }
    // 置顶的排前面
    merged.sort(function (a, b) {
      return Number(b._pinned) - Number(a._pinned);
    });
    return merged;
  }

  /** 把一份已保存档案压成纯文本，供没有实时排盘时使用。 */
  function savedChartSummary(rec) {
    if (!rec) return "";
    var st = rec.state || {};
    var parts = [];

    // 自动排盘：用页面自己的算法把这份档案算成完整命盘，不再只给出生日期。
    var computed = computeChartForState(st);
    if (computed) {
      // chartSummary 里已经包含姓名/性别/出生资料，不需要再重复一遍
      var detail = chartSummary(computed);
      if (detail) {
        if (rec._pinned) detail += "\n（此档案已被命主设为常用）";
        detail += "\n（以上四柱、五行、十神、大运均由本站排盘算法自动推算得出，可直接据此分析。）";
        return detail;
      }
    }

    // 兜底：自动排盘失败时，只给出生资料，并明确说明缺失
    var who = ["姓名/称呼：" + rec.name];
    if (st.gender) who.push("性别：" + st.gender);
    who.push("出生日期：" + rec.birthDate);
    who.push("出生时间：" + rec.birthTime);
    if (st.city) who.push("出生地：" + st.city);
    if (st.calendar === "solar") who.push("历法：阳历");
    else if (st.calendar) who.push("历法：农历已转阳历");
    if (st.timeStandard === "trueSolar") who.push("时辰：真太阳时");
    parts.push(who.join("；"));
    if (rec._pinned) parts.push("（此档案已被命主设为常用）");

    parts.push("【注意】以上仅为出生资料，未能自动完成排盘（可能是出生地或时间需要校正）。");
    parts.push("不得据此自行推算或猜测任何干支；请让用户在网站上对该档案生成一次排盘报告。");
    return parts.join("\n");
  }

  /**
   * 用页面自身的排盘算法，为任意一份出生资料算出完整命盘。
   * 不碰表单、不渲染、不写 chartContext，纯粹取结果，不会干扰用户当前界面。
   */
  function computeChartForState(st) {
    if (!st || !st.birthDate || !st.birthTime) return null;
    try {
      // 这些函数来自页面主脚本，用裸标识符访问
      if (typeof resolveBirthDate !== "function" ||
          typeof yearPillar !== "function" ||
          typeof buildLuckCycles !== "function") {
        return null;
      }

      // 补齐排盘所需的默认字段（复用页面自己的默认值）
      var state = {
        name: st.name || "",
        gender: st.gender || "",
        birthDate: st.birthDate,
        birthTime: st.birthTime,
        city: st.city || "",
        calendar: st.calendar || "solar",
        lunarLeap: st.lunarLeap || "normal",
        timeStandard: st.timeStandard || "clock",
        timezoneOffset: st.timezoneOffset != null ? String(st.timezoneOffset) : "",
        longitude: st.longitude != null ? String(st.longitude) : "",
        daylightSaving: st.daylightSaving || "no",
        dayBoundary: st.dayBoundary || "midnight",
        focus: st.focus || "overall"
      };

      // 关键：如果档案里没存时区/经度，必须像页面 applyState 那样按城市预设补齐，
      // 否则会落到表单默认值（8 / 116.41），导致时柱、大运与页面显示不一致。
      if (!state.timezoneOffset || !state.longitude) {
        var preset = null;
        try {
          if (typeof cityPreset === "function" && state.city) preset = cityPreset(state.city);
        } catch (_) { preset = null; }
        if (preset) {
          if (!state.timezoneOffset) state.timezoneOffset = String(preset.timezoneOffset);
          if (!state.longitude) state.longitude = String(preset.longitude);
        } else {
          // 没有城市或无预设时，回落到页面表单的默认值，保持与页面一致
          if (!state.timezoneOffset) state.timezoneOffset = "8";
          if (!state.longitude) state.longitude = "116.41";
        }
      }

      var birthMeta = resolveBirthDate(state);
      if (!birthMeta || !birthMeta.date) return null;
      var date = birthMeta.date;

      var y = yearPillar(date, birthMeta.timezoneOffset);
      var m = monthPillar(date, y.index % 10, birthMeta.timezoneOffset);
      var d = dayPillar(date, state.dayBoundary);
      var h = hourPillar(date, d.index % 10);
      var pillars = [y, m, d, h];

      var counts = countElements(pillars);
      var dayElement = stemElement[d.stem];
      var baseStrength = strengthLabel(dayElement, counts, pillars);
      var baseFavorable = favorableElements(dayElement, baseStrength);

      var ctx = {
        state: state,
        birthDate: date,
        birthMeta: birthMeta,
        pillars: pillars,
        counts: counts,
        dayElement: dayElement,
        natalStrength: baseStrength,
        natalFavorable: baseFavorable,
        baseStrength: baseStrength,
        strength: baseStrength,
        favorable: baseFavorable,
        lucks: []
      };

      // 与页面 generate() 完全一致的后处理步骤
      ctx.lucks = buildLuckCycles(ctx);
      if (typeof dynamicStrengthProfile === "function") {
        ctx.dynamicStrength = dynamicStrengthProfile(ctx, new Date());
        if (ctx.dynamicStrength && ctx.dynamicStrength.current) ctx.strength = ctx.dynamicStrength.current;
      }
      if (typeof simpleStrengthLabel === "function") {
        ctx.currentYearStrengthLabel = simpleStrengthLabel(ctx, new Date(new Date().getFullYear(), 0, 1, 12));
      }
      ctx.favorable = favorableElements(dayElement, ctx.strength);
      if (typeof buildPattern === "function") ctx.pattern = buildPattern(ctx);

      // 补充十神分布（页面自带算法，让 AI 能看到比劫财官印的强弱）
      if (typeof tenGodScores === "function") {
        try { ctx.tenGodScores = tenGodScores(ctx); } catch (_) { /* 忽略 */ }
      }

      // 关键：绝不写入页面全局 chartContext，避免污染用户当前排盘
      return ctx;
    } catch (_) {
      return null;
    }
  }

  /** 当前用于对话的命盘：优先实时排盘结果，否则用选中的已保存档案。 */
  function activeChartContext() {
    var live = readChart();
    if (live) return { kind: "live", ctx: live };

    var saved = readSavedCharts();
    if (!saved.length) return { kind: "none" };

    var chosen = null;
    var forcedId = state.selectedSavedId;
    if (forcedId) {
      for (var i = 0; i < saved.length; i++) {
        if (String(saved[i].id) === String(forcedId)) { chosen = saved[i]; break; }
      }
    }
    if (!chosen) chosen = saved[0];
    return { kind: "saved", record: chosen, all: saved };
  }

  function pageFlow(ctx) {
    // readChart may wrap the live chart to add ten-god scores.
    if (!ctx || typeof chartContext === 'undefined' || !chartContext || ctx.lucks !== chartContext.lucks) return null;
    var luck = ctx.lucks?.[selectedLuck];
    var year = ctx.flowYears?.[selectedYear];
    if (!luck || !year || year.year !== luck.startYear + selectedYear) return null;
    return { luck, year, month: ctx.flowMonths?.[selectedMonth], day: ctx.flowDays?.[selectedDay] };
  }

  function flowLabel(flow) {
    return pillarText(flow.luck) + '大运 · ' + flow.year.year + '年' + pillarText(flow.year);
  }

  function pillarText(p) {
    if (!p) return "";
    if (typeof p === "string") return p;
    if (p.text) return p.text;
    // 大运对象形如 { pillar: { stem, branch, text }, startYear, endYear, ... }
    if (p.pillar) {
      var inner = p.pillar;
      if (typeof inner === "string") return inner;
      if (inner && inner.text) return inner.text;
      if (inner && inner.stem) return inner.stem + (inner.branch || "");
    }
    return [p.stem, p.branch].filter(Boolean).join("") || "";
  }

  /* ------------------------------------------------------------------ */
  /* 流月细查 + 十神事件映射                                             */
  /* ------------------------------------------------------------------ */

  function pad2(n) {
    return (n < 10 ? "0" : "") + n;
  }

  function dateText(d) {
    if (!d) return "";
    try {
      return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
    } catch (_) {
      return "";
    }
  }

  /**
   * 找到当前所处的大运。
   * 必须与页面 selectCurrentFlow 的判断完全一致：用 startDate/endDate 精确到日比较，
   * 不能用年份比较 —— 年比较会在起运日前后错位一整年。
   */
  function currentLuck(ctx) {
    if (!ctx || !Array.isArray(ctx.lucks) || !ctx.lucks.length) return null;
    var today = new Date();
    // 与页面一致：优先用精确日期区间
    for (var i = 0; i < ctx.lucks.length; i++) {
      var l = ctx.lucks[i];
      if (l.startDate && l.endDate) {
        var s = new Date(l.startDate);
        var e = new Date(l.endDate);
        if (today >= s && today <= e) return l;
      }
    }
    // 找不到就按页面的兜底逻辑：起运前取第一步，之后取最后一步
    var first = ctx.lucks[0];
    if (first && first.startDate) {
      var firstStart = new Date(first.startDate);
      if (today < firstStart) return first;
      return ctx.lucks[ctx.lucks.length - 1];
    }
    // 极端兜底：没有日期时再按年份比较
    var nowYear = today.getFullYear();
    for (var j = 0; j < ctx.lucks.length; j++) {
      var luck = ctx.lucks[j];
      var from = Number(luck.startYear || luck.fromYear || luck.start || 0);
      var to = Number(luck.endYear || luck.toYear || luck.end || 0);
      if (from && to && nowYear >= from && nowYear <= to) return luck;
    }
    return ctx.lucks[0];
  }

  /**
   * 完整大运列表：把全部九步大运连同起止年份、起止年龄、起运日一并交给模型，
   * 这样 AI 才能与排盘软件显示的排列完全一致。
   */
  function buildLuckList(ctx) {
    if (!ctx || !Array.isArray(ctx.lucks) || !ctx.lucks.length) return "";
    var active = currentLuck(ctx);
    var flow = pageFlow(ctx);
    var lines = [];
    for (var i = 0; i < ctx.lucks.length; i++) {
      var l = ctx.lucks[i];
      if (!l) continue;
      var text = pillarText(l);
      if (!text) continue;
      var bits = [];
      if (l.startAge != null && l.endAge != null) bits.push(l.startAge + "-" + l.endAge + "岁");
      if (l.startYear && l.endYear) bits.push(l.startYear + "-" + l.endYear);
      if (l.startDateText) bits.push("起" + l.startDateText);
      var line = "- " + text + (bits.length ? "：" + bits.join("、") : "");
      if (l === active) line += "  ★当前所走";
      if (flow && l === flow.luck) line += "  【网页选中】";
      lines.push(line);
    }
    if (!lines.length) return "";
    var header = "";
    var first = ctx.lucks[0];
    if (first) {
      var meta = [];
      if (first.direction) meta.push("排法：" + first.direction);
      if (first.boundaryName) meta.push("起运参照节气：" + first.boundaryName);
      if (first.startAgeText) meta.push("第一步起运：" + first.startAgeText);
      if (meta.length) header = meta.join("；") + "\n";
    }
    return header + lines.join("\n");
  }

  /**
   * 当前流年在大运里的位置，以及它对应的十神。
   */
  function currentYearInfo(ctx) {
    var now = new Date();
    var yearPillarObj = null;
    try {
      if (typeof yearPillar === "function") yearPillarObj = yearPillar(now, ctx.birthMeta?.timezoneOffset);
    } catch (_) { yearPillarObj = null; }
    if (!yearPillarObj) return null;
    var dayStem = ctx.pillars[2].stem;
    var god = "";
    try {
      if (typeof tenGod === "function") god = tenGod(dayStem, yearPillarObj.stem);
    } catch (_) { god = ""; }
    return {
      year: now.getFullYear() - Number(now < solarTermDate(now.getFullYear(), 2, ctx.birthMeta?.timezoneOffset)),
      pillar: yearPillarObj,
      stemGod: god
    };
  }

  /**
   * 流月细查：把当年 12 个流月逐一列出，每个都带上十神与具体事件。
   * 复用页面已有的 buildFlowMonths 与 flowPeriodEvent，结果与页面一致。
   */
  function buildMonthlyDetail(ctx, selected) {
    if (!ctx) return "";
    try {
      if (typeof buildFlowMonths !== "function") return "";
      var flow = selected || pageFlow(ctx);
      var yi = flow ? flow.year : currentYearInfo(ctx);
      if (!yi) return "";

      var yearItem = { year: yi.year, pillar: yi.pillar };
      var months = buildFlowMonths(yearItem, ctx);
      if (!Array.isArray(months) || !months.length) return "";

      var luck = flow ? flow.luck : currentLuck(ctx);
      var dayStem = ctx.pillars[2].stem;
      var lines = [];
      lines.push((flow ? "网页选中流年：" : "当年流年：") + yi.year + "年" + yi.pillar.text);
      if (yi.stemGod) lines.push("流年天干十神：" + yi.stemGod);
      if (luck) {
        var luckPillar = pillarText(luck);
        if (luckPillar) {
          var range = (luck.startYear && luck.endYear) ? "（" + luck.startYear + "-" + luck.endYear + "）" : "";
          lines.push("所在大运：" + luckPillar + range);
        }
      }
      lines.push("");
      lines.push("下面 12 个流月各自对应的干支、十神与具体事件（来自本站排盘算法）：");

      var now = new Date();
      for (var i = 0; i < months.length; i++) {
        var m = months[i];
        var label = (m.label || (m.month + "月")) + " " + (m.pillar ? m.pillar.text : "");
        var god = "";
        try {
          if (typeof tenGod === "function" && m.pillar) god = tenGod(dayStem, m.pillar.stem);
        } catch (_) { god = ""; }

        // 是否当前月
        var isNow = false;
        if (m.startDate && m.endDate) {
          var s = new Date(m.startDate); var e = new Date(m.endDate);
          if (now >= s && now < e) isNow = true;
        }
        var span = (m.startDate ? dateText(m.startDate) : "") + (m.endDate ? "~" + dateText(m.endDate) : "");

        var eventText = "";
        try {
          if (typeof flowPeriodEvent === "function") {
            var ev = flowPeriodEvent(ctx, { periodKey: "month", pillar: m.pillar, stemGod: god, date: m.startDate || now });
            if (ev) {
              var segs = [];
              if (ev.main) segs.push("要点：" + ev.main);
              if (ev.risk) segs.push("留意：" + ev.risk);
              if (ev.money) segs.push("财务：" + ev.money);
              if (ev.people) segs.push("人事：" + ev.people);
              eventText = segs.join(" ");
            }
          }
        } catch (_) { eventText = ""; }

        var head = "- " + label + (span ? " [" + span + "]" : "") + (god ? " 十神:" + god : "") + (isNow ? " ★当前月" : "");
        lines.push(head);
        if (eventText) lines.push("  " + eventText);
      }
      return lines.join("\n");
    } catch (_) {
      return "";
    }
  }

  /**
   * 十神与具体事件的映射说明：把十神分布里占比靠前的几个神，
   * 各自对应到页面算法给出的事件倾向。
   */
  function buildTenGodMap(ctx) {
    if (!ctx) return "";
    try {
      if (typeof tenGodScenario !== "function") return "";
      var scores = Array.isArray(ctx.tenGodScores) ? ctx.tenGodScores.slice() : [];
      if (!scores.length) return "";
      scores = scores.filter(function (g) { return g && g.percent >= 3; });
      scores.sort(function (a, b) { return b.percent - a.percent; });
      if (!scores.length) return "";

      var lines = ["十神对应的事件倾向（依本盘占比排序）："];
      for (var i = 0; i < scores.length && i < 5; i++) {
        var g = scores[i];
        var text = "";
        try {
          text = tenGodScenario(g.name, { strength: ctx.strength });
        } catch (_) { text = ""; }
        if (!text) continue;
        lines.push("- " + g.name + " " + Math.round(g.percent) + "%：" + String(text).replace(/\s+/g, " ").slice(0, 160));
      }
      return lines.length > 1 ? lines.join("\n") : "";
    } catch (_) {
      return "";
    }
  }

  /* ------------------------------------------------------------------ */
  /* 按提问意图决定补充哪些细查内容                                      */
  /* ------------------------------------------------------------------ */

  /** 取最新的用户提问，用来判断他想问什么。 */
  function latestUserText() {
    for (var i = state.messages.length - 1; i >= 0; i--) {
      if (state.messages[i] && state.messages[i].role === "user") {
        return String(state.messages[i].content || "");
      }
    }
    return "";
  }

  var MONTH_WORD = /每?月|流月|哪个月|哪月|这个月|本月|下个月|几月|月份|按月|逐月|month/i;
  var TEN_GOD_WORD = /十神|比肩|劫财|食神|伤官|正财|偏财|正官|七杀|正印|偏印|财星|官星|印星|比劫/;

  /**
   * 把按需的细查内容接到摘要后面。
   * 只在用户的问题确实涉及相关话题时才追加，控制上下文长度。
   */
  function appendIntentDetails(summary, ctx) {
    if (!ctx) return summary;
    var q = latestUserText();
    if (!q) return summary;
    var extra = [];

    if (MONTH_WORD.test(q)) {
      var monthly = buildMonthlyDetail(ctx);
      if (monthly) {
        extra.push("");
        extra.push("【流月细查】");
        extra.push(monthly);
      }
    }

    if (TEN_GOD_WORD.test(q)) {
      var map = buildTenGodMap(ctx);
      if (map) {
        extra.push("");
        extra.push("【十神与事件倾向】");
        extra.push(map);
      }
    }

    if (!extra.length) return summary;
    return summary + "\n" + extra.join("\n");
  }

  /**
   * 奇门与数字模块的上下文：这两块与八字相互独立，
   * 所以单独组装，只在用户问题涉及它们时才带上。
   */
  function buildModuleContext() {
    var q = latestUserText();
    if (!q) return "";
    var blocks = [];

    if (QIMEN_WORD.test(q)) {
      var qc = readQimenChart();
      if (qc) {
        var qt = qimenSummary(qc);
        if (qt) {
          blocks.push("");
          blocks.push("【奇门遁甲当前起局】");
          blocks.push(qt);
        }
      } else {
        blocks.push("");
        blocks.push("【奇门遁甲当前起局】用户还没有在「奇门遁甲」里起局，暂无奇门盘可分析。可提示他去该模块点「起局」。");
      }
    }

    if (PHONE_WORD.test(q)) {
      var pi = readPhoneInsight();
      if (pi) {
        blocks.push("");
        blocks.push("【数字/手机号分析】");
        blocks.push(pi);
      } else {
        blocks.push("");
        blocks.push("【数字/手机号分析】用户在「数字/手机号算命」里还没有输入号码，暂无数据。可提示他先填入号码。");
      }
    }

    return blocks.join("\n");
  }

  /* ------------------------------------------------------------------ */
  /* 奇门遁甲：读取页面当前起局结果                                      */
  /* ------------------------------------------------------------------ */

  var QIMEN_WORD = /奇门|起局|遁甲|宫位|八门|九星|八神|失物|找寻|丢失|丢东西/;

  function readQimenChart() {
    try {
      if (typeof currentQimenChart !== "undefined" && currentQimenChart) return currentQimenChart;
    } catch (_) { /* 忽略 */ }
    return null;
  }

  /** 把当前奇门局压成模型可读的文本。 */
  function qimenSummary(chart) {
    if (!chart) return "";
    var lines = [];
    try {
      lines.push("起局时间：" + (chart.timeText || "") );
      if (chart.dun) {
        var yuanName = chart.yuan && (chart.yuan.label || chart.yuan.name) ? " · " + (chart.yuan.label || chart.yuan.name) : "";
        lines.push("局式：" + chart.dun + (chart.ju != null ? chart.ju + "局" : "") + yuanName + (chart.termName ? " · 节气" + chart.termName : ""));
      }
      if (chart.pillars) {
        var four = ["year", "month", "day", "hour"]
          .map(function (k) { return chart.pillars[k] && chart.pillars[k].text; })
          .filter(Boolean).join(" ");
        if (four) lines.push("四柱：" + four);
      }
      if (chart.roleAnalysis && Array.isArray(chart.roleAnalysis.daily) && chart.roleAnalysis.daily.length) {
        lines.push("此刻总断：");
        chart.roleAnalysis.daily.slice(0, 4).forEach(function (t) { lines.push("- " + String(t)); });
      }
      if (chart.dayRole || chart.hourRole) {
        if (chart.dayRole && chart.dayRole.cell && chart.dayRole.cell.info) {
          lines.push("日干（求测者）落宫：" + chart.dayRole.cell.info.name);
        }
        if (chart.hourRole && chart.hourRole.cell && chart.hourRole.cell.info) {
          lines.push("时干（所问之事）落宫：" + chart.hourRole.cell.info.name);
        }
      }
      if (Array.isArray(chart.cells) && chart.cells.length) {
        lines.push("九宫要点：");
        chart.cells.forEach(function (c) {
          if (!c || !c.info) return;
          var bits = [];
          if (c.door && c.door.name) bits.push("门=" + c.door.name);
          if (c.star && c.star.name) bits.push("星=" + c.star.name);
          if (c.god && c.god.name) bits.push("神=" + c.god.name);
          if (c.skyStem || c.earthStem) bits.push("干=" + (c.skyStem || "") + "/" + (c.earthStem || ""));
          if (c.cardPrediction) bits.push("断=" + String(c.cardPrediction).slice(0, 60));
          lines.push("- " + c.info.name + "：" + bits.join("；"));
        });
      }
    } catch (_) { /* 忽略 */ }
    return lines.join("\n");
  }

  /* ------------------------------------------------------------------ */
  /* 数字 / 手机号：复用页面算法                                         */
  /* ------------------------------------------------------------------ */

  var PHONE_WORD = /手机号|手机|号码|数字|尾数|后四位|靓号|号段/;

  /**
   * 读取页面表单里已输入的数字/手机号，并按页面算法算出核心结论。
   * 不触发渲染，只取数据。
   */
  function readPhoneInsight() {
    try {
      var input = document.getElementById("phoneNumber");
      if (!input) return "";
      var raw = input.value || "";
      var digits = raw.replace(/\D/g, "").split("").filter(Boolean);
      if (!digits.length) return "";

      var ownerInput = document.getElementById("phoneOwner");
      var owner = ownerInput && ownerInput.value ? ownerInput.value.trim() : "号码";
      var focusInput = document.getElementById("phoneFocus");
      var focus = focusInput && focusInput.value ? focusInput.value : "overall";

      if (typeof phonePrimaryDigits !== "function" || typeof phoneStrengthProfile !== "function") return "";
      var primaryDigits = phonePrimaryDigits(digits);
      var profile = phoneStrengthProfile(primaryDigits);
      var cells = typeof phoneCells === "function" ? phoneCells(primaryDigits, profile) : [];
      var controlSignals = typeof phoneControlSignals === "function" ? phoneControlSignals(cells) : [];
      var branchSignals = typeof phoneBranchSignals === "function" ? phoneBranchSignals(cells) : [];
      var yearSignals = typeof phoneYearSignals === "function" ? phoneYearSignals(cells, profile) : [];
      var voidSignals = typeof phoneVoidSignals === "function" ? phoneVoidSignals(cells) : [];
      var patternSignals = [];
      if (typeof phonePatternSignals === "function") patternSignals = patternSignals.concat(phonePatternSignals(cells, profile) || []);
      if (typeof phoneFlowSignals === "function") patternSignals = patternSignals.concat(phoneFlowSignals(cells) || []);
      if (typeof phoneRelationshipSignals === "function") patternSignals = patternSignals.concat(phoneRelationshipSignals(cells) || []);
      if (typeof phonePropertySignals === "function") patternSignals = patternSignals.concat(phonePropertySignals(cells, profile) || []);

      var lines = [];
      lines.push("号码：" + raw + "（" + digits.length + " 位）");
      lines.push("使用者：" + owner);
      lines.push("后四位主看：" + primaryDigits.join(""));
      if (profile) {
        if (profile.strongest) lines.push("最旺五行：" + profile.strongest + (profile.weakest ? "；最弱：" + profile.weakest : ""));
        if (profile.counts) {
          var cs = Object.keys(profile.counts).map(function (k) { return k + profile.counts[k]; }).join(" ");
          if (cs) lines.push("五行个数：" + cs);
        }
        if (profile.statuses) {
          var st = Object.keys(profile.statuses).map(function (k) { return k + profile.statuses[k]; }).join(" ");
          if (st) lines.push("旺衰：" + st);
        }
      }
      if (typeof phoneScore === "function") {
        var score = phoneScore(profile, cells, controlSignals, branchSignals, patternSignals);
        if (score != null) lines.push("综合评分：" + score + " 分");
      }
      if (cells && cells.length) {
        lines.push("后四位逐位：");
        cells.forEach(function (cell) {
          if (!cell) return;
          var t = "- " + (cell.position && cell.position.name ? cell.position.name : "") + "：" + cell.digit + cell.branch + cell.element +
            (cell.status ? "（" + cell.status + "）" : "");
          if (cell.position && cell.position.use) t += " 用途=" + cell.position.use;
          lines.push(t);
        });
      }
      var all = controlSignals.concat(branchSignals, yearSignals, voidSignals, patternSignals).filter(Boolean);
      var uniq = [];
      all.forEach(function (t) { var s = String(t); if (s && uniq.indexOf(s) < 0) uniq.push(s); });
      if (uniq.length) {
        lines.push("主要信号：");
        uniq.slice(0, 8).forEach(function (t) { lines.push("- " + t); });
      }
      return lines.join("\n");
    } catch (_) {
      return "";
    }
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
    var flow = pageFlow(ctx);
    if (flow) {
      parts.push('【网页细盘选中】' + flowLabel(flow) + '，虚岁' + (flow.luck.startAge + selectedYear) + '岁');
      parts.push('选中大运天干十神：' + tenGod(ctx.pillars[2].stem, flow.luck.pillar.stem));
      if (flow.month && flow.day) parts.push('选中流月：' + pillarText(flow.month) + '，流日：' + dateText(flow.day.date) + ' ' + pillarText(flow.day));
      parts.push('所选运年：' + document.getElementById('yearStrengthLabel').textContent + '，' + document.getElementById('selectedFlowFavorable').textContent);
      parts.push('默认分析网页选中的大运、流年。明确问现在、今年时用实际当前运年，指定年份时按下列交运日期区分。禁止自行重排。');
    }

    var who = [];
    if (st.name) who.push("姓名/称呼：" + st.name);
    if (st.gender) who.push("性别：" + st.gender);
    if (st.birthDate) who.push("出生日期：" + st.birthDate);
    if (st.birthTime) who.push("出生时间：" + st.birthTime);
    if (st.city) who.push("出生地：" + st.city);
    if (st.calendar === "solar") who.push("历法：阳历");
    else if (st.calendar) who.push("历法：农历已转阳历");
    if (st.timeStandard === "trueSolar") who.push("时辰：真太阳时");
    if (who.length) parts.push(who.join("；"));

    if (ctx.dayElement) parts.push("日主五行：" + ctx.dayElement);

    var strength = ctx.baseStrength || ctx.strength;
    if (strength && strength.label) parts.push("本命日主强弱：" + strength.label);

    if (!flow && Array.isArray(ctx.favorable) && ctx.favorable.length) {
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

    // 大运：当前这一步按精确日期判定，并附上完整九步排列，
    // 只用年份比较会在起运日前后错位，且模型需要完整排列才能与排盘软件对齐。
    if (Array.isArray(ctx.lucks) && ctx.lucks.length) {
      var current = currentLuck(ctx);
      if (current) {
        var luckText = pillarText(current) || current.text || "";
        if (luckText) {
          var range = "";
          if (current.startYear && current.endYear) {
            range = "（" + current.startYear + "-" + current.endYear + "）";
          }
          if (current.startAge != null && current.endAge != null) {
            range += "（" + current.startAge + "-" + current.endAge + "岁";
            if (current.startDateText) range += "，起于" + current.startDateText;
            range += "）";
          }
          parts.push("当前大运：" + luckText + range);
        }
      }
      var luckList = buildLuckList(ctx);
      if (luckList) {
        parts.push("大运排列（共" + ctx.lucks.length + "步，与页面排盘结果一致）：");
        parts.push(luckList);
      }
    }

    if (!flow && ctx.currentYearStrengthLabel) {
      parts.push("本年度日主状态：" + ctx.currentYearStrengthLabel);
    }

    // 十神分布：让模型知道比劫、食伤、财、官杀、印各自强弱
    if (Array.isArray(ctx.tenGodScores) && ctx.tenGodScores.length) {
      var gods = ctx.tenGodScores
        .filter(function (g) { return g && g.percent >= 3; })
        .sort(function (a, b) { return b.percent - a.percent; })
        .map(function (g) { return g.name + " " + Math.round(g.percent) + "%"; });
      if (gods.length) parts.push("十神分布：" + gods.join("、"));
    }

    // 流年：当前年柱与十神，帮助分析当年运势
    try {
      if (typeof yearPillar === "function" && typeof tenGod === "function") {
        var thisYear = currentYearInfo(ctx)?.pillar;
        if (thisYear && thisYear.text) {
          var dayStem = ctx.pillars[2].stem;
          var yGod = tenGod(dayStem, thisYear.stem);
          parts.push("当前流年：" + thisYear.text + (yGod ? "（流年天干为" + yGod + "）" : ""));
        }
      }
    } catch (_) { /* 忽略 */ }

    // 当年大运的十神，进一步减少模型的推测空间
    if (ctx.currentLuckGod) {
      parts.push("当前大运十神：" + ctx.currentLuckGod);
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
    var active = activeChartContext();

    if (active.kind === "live") {
      var ctx = active.ctx;
      var st = ctx.state || {};
      var day = pillarText(ctx.pillars[2]);
      var bits = [];
      if (st.name) bits.push(st.name);
      if (day) bits.push(day + "日");
      var flow = pageFlow(ctx);
      if (flow) bits.push(flowLabel(flow));
      els.subject.textContent = bits.length ? ("当前命盘：" + bits.join(" · ")) : "已读取当前命盘";
      syncSubjectBar();
      return;
    }

    if (active.kind === "saved") {
      var rec = active.record;
      els.subject.textContent = "已读档案：" + rec.name + " · " + rec.birthDate + " " + rec.birthTime;
      syncSubjectBar();
      return;
    }

    els.subject.textContent = "尚未排盘，先说说你想问什么";
    syncSubjectBar();
  }

  /** 同步"命主"下拉框：多份档案才显示，并保持选中项。 */
  function syncSubjectBar() {
    if (!els.subjectBar || !els.subjectSelect) return;
    var saved = readSavedCharts();
    var live = readChart();

    // 已有实时排盘时，命盘就是当前那份，下拉框没有意义
    if (live || saved.length < 2) {
      els.subjectBar.hidden = true;
      return;
    }

    els.subjectBar.hidden = false;
    var wanted = state.selectedSavedId || (saved[0] && saved[0].id);
    els.subjectSelect.replaceChildren();
    saved.forEach(function (rec) {
      var opt = document.createElement("option");
      opt.value = String(rec.id);
      opt.textContent = (rec._pinned ? "★ " : "") + rec.name + "  " + rec.birthDate + " " + rec.birthTime;
      if (String(rec.id) === String(wanted)) opt.selected = true;
      els.subjectSelect.appendChild(opt);
    });
    if (!state.selectedSavedId) state.selectedSavedId = saved[0].id;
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
    state.lastYear = null;
    state.searchChart = null;
    state.lastTopic = null;
    state.messages = [];
    els.body.replaceChildren();
    greet();
  }

  function greet() {
    var active = activeChartContext();

    if (active.kind === "live") {
      var st = active.ctx.state || {};
      var day = pillarText(active.ctx.pillars[2]);
      var four = active.ctx.pillars.map(pillarText).filter(Boolean).join(" ");
      var hello = [];
      if (st.name) hello.push(st.name);
      hello.push("我已经读到你当前排好的命盘");
      var detail = [];
      if (day) detail.push(day + "日");
      if (four) detail.push("四柱 " + four);
      addMessage(
        "assistant",
        hello.join("") + (detail.length ? "（" + detail.join("，") + "）" : "") +
        "。想看哪方面的运势？可以直接问，或者点下面的快捷问题。"
      );
      return;
    }

    if (active.kind === "saved") {
      var rec = active.record;
      var extra = active.all.length > 1 ? "（你一共保存了 " + active.all.length + " 份八字档案，可以在上方切换命主）" : "";
      // 已自动为该档案排盘，直接把四柱报出来，让用户知道 AI 真的算过了
      var auto = computeChartForState(rec.state || {});
      if (auto) {
        var four = auto.pillars.map(pillarText).filter(Boolean).join(" ");
        var dayPillarText = pillarText(auto.pillars[2]);
        var bits2 = [];
        if (dayPillarText) bits2.push(dayPillarText + "日");
        if (auto.dayElement) bits2.push(auto.dayElement + "日主");
        var strengthLabel2 = (auto.strength && auto.strength.label) ? auto.strength.label : "";
        if (strengthLabel2) bits2.push(strengthLabel2);
        addMessage(
          "assistant",
          "我已经读取你保存的八字档案：" + rec.name + "（" + rec.birthDate + " " + rec.birthTime + "）" + extra + "。\n\n" +
          "并已自动为这份档案完成排盘：\n" +
          "四柱 " + four + "\n" +
          (bits2.length ? bits2.join(" · ") + "\n" : "") +
          (auto.favorable && auto.favorable.length ? "喜用 " + auto.favorable.join("、") + "\n" : "") +
          "\n现在可以直接问你想了解的方面。"
        );
        return;
      }
      addMessage(
        "assistant",
        "我已经读取你保存的八字档案：" + rec.name + "（" + rec.birthDate + " " + rec.birthTime + "）" + extra +
        "。不过这份档案的出生资料还不足以自动排盘（可能缺少出生地或需要校正时间），" +
        "建议先点开这份档案生成一次报告。\n\n" +
        "现在想先问什么？"
      );
      return;
    }

    addMessage(
      "assistant",
      "你好，我是 AI 运势助手。\n\n" +
      "我还不知道你是谁 —— 你可以：\n" +
      "1. 在页面填入出生资料生成八字报告，我会自动读取；\n" +
      "2. 或者把八字保存成「常用八字记录」，之后随时可以聊。\n\n" +
      "寻找失物可直接问“钥匙丢了，在哪个方向？”"
    );
  }

  /* ------------------------------------------------------------------ */
  /* 请求后端代理                                                        */
  /* ------------------------------------------------------------------ */

  /**
   * 站点本身的信息，供模型在涉及"这个网站怎么用"时回答。
   * 全部是页面上公开可见的事实，不包含任何密钥或隐私数据。
   */
  var SITE_INFO = {
    name: "My Fate 八字运势测算",
    url: "https://myfate.nz/",
    language: "简体中文，支持中英切换",
    modules: [
      "八字算命：填入出生资料后生成四柱排盘、格局、命理解读、五行分布、运势时间线、专项日期",
      "数字/手机号算命：按号码后四位五行旺衰给出评分与实用预测",
      "奇门遁甲：时家转盘、拆补、宫位解释、失物方位与应期",
      "常用八字记录：可保存多份生日档案，置顶、编辑、删除，随时切换命主"
    ],
    features: [
      "支持阳历/农历、真太阳时校正",
      "内置 2026 丙午年大事件预测专栏",
      "结果可生成分享链接",
      "纯本地计算，排盘不依赖网络"
    ],
    notes: [
      "网站由 Henry 开发，免费使用",
      "若需要针对性的化解方法，页面上提供了联系 Henry 的二维码",
      "结果依传统命理推演，仅供参考，不构成医疗、法律、投资或人生决策建议"
    ]
  };

  function siteInfoText() {
    var lines = [];
    lines.push("名称：" + SITE_INFO.name);
    lines.push("网址：" + SITE_INFO.url);
    lines.push("语言：" + SITE_INFO.language);
    lines.push("功能模块：" + SITE_INFO.modules.join("；"));
    lines.push("站点特点：" + SITE_INFO.features.join("；"));
    lines.push("其他说明：" + SITE_INFO.notes.join("；"));
    return lines.join("\n");
  }

  function buildSystemPrompt(summary, sourceLabel) {
    var lines = [
      "你是一位精通中国传统命理（八字、五行、十神、大运流年）的助手，用简体中文回答。",
      "要求：",
      "1. 必须紧扣下面这位命主的实际命盘来分析，指出你的判断依据（哪一柱、哪个五行、哪步大运）。",
      "2. 不要泛泛而谈的套话，不要输出通用模板。没有依据的地方就直说信息不足。",
      "3. 语言平实、口语化，控制在 300 字以内，除非用户明确要求详细展开。",
      "4. 不做医疗、法律、投资的确定性承诺；涉及健康或重大决策时提醒仅供参考。",
      "5. 用户可能会追问细节，保持前后判断一致。",
      "6. 用户问到本站功能、怎么用、支持什么时，依据下面的【站点信息】回答，不要编造不存在的功能。",
      "7. 关于大运，必须严格照抄【命主命盘】里给出的「大运排列」：干支、起止年龄、起止年份、",
      "   起运日与「★当前所走」的那一步，一个字都不要改，也不要自己重新推算或调整顺序。",
      "   如果命盘里没有「大运排列」这一节，就说没有提供，不要猜。"
    ];
    if (summary) {
      lines.push("");
      lines.push("【命主命盘】");
      lines.push(summary);
      if (sourceLabel) lines.push("（命盘来源：" + sourceLabel + "）");
    } else {
      lines.push("");
      lines.push("【命主命盘】目前没有读取到任何命盘：用户既没有在页面生成命盘，也没有保存过八字档案。");
      lines.push("请先说明这一点，并提示用户可以在左侧填入出生资料生成报告，或保存为常用八字后再来提问。");
    }
    lines.push("");
    lines.push("【站点信息】");
    lines.push(siteInfoText());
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

  function reportLines(html) {
    const root = document.createElement('template');
    root.innerHTML = html;
    root.content.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
    return Array.from(root.content.querySelectorAll('summary,h3,p,li'), el => el.textContent.trim()).filter(Boolean);
  }

  function searchReply(chart, q, follow) {
    const clues = reportLines(qimenLostItemText(chart));
    const timing = reportLines(qimenTimingText(chart));
    const head = `奇门寻物 · ${chart.timeText}\n${chart.dun}${chart.ju}局 · ${chart.pillars.hour.text}时 · ${chart.hourRole.cell.info.name}`;
    if (follow && /时间|时候|几时|应期|哪天|多久/.test(q)) return [head,...timing].join('\n');
    if (follow && /能找|拿走|偷|损坏/.test(q)) return head + '\n盘面无法确认能否找回、是否损坏或被人拿走。';
    return [head,...clues.slice(1,4),...timing.slice(1,3),'传统象意仅供参考，无法确认实际位置和找回时间。'].join('\n');
  }

  function sectionAnswer(ctx, render, title) {
    const box = document.createElement('div');
    render(ctx, box);
    const groups = [...box.querySelectorAll('details')].filter(d => !title || d.querySelector('summary').textContent.includes(title));
    return groups.map(d => reportLines(d.outerHTML).join('\n')).join('\n\n') || `本站此盘未列出${title || '该项'}。`;
  }

  async function generalReply() {
    mergeConfig();
    if (!CONFIG.endpoint) return '通用聊天服务尚未连接，本站排盘与寻物仍可使用。';
    const scope = conversationScope();
    const currentMessage = state.messages[state.messages.length-1];
    if (currentMessage?.role === 'user') currentMessage.route='general';
    const messages = state.messages.filter(m => m.scope === scope && m.route === 'general').slice(-16).map(({role,content})=>({role,content}));
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(),45000);
    try {
      const response = await fetch(CONFIG.endpoint, {
        method:'POST', headers:{'Content-Type':'application/json',...CONFIG.headers},
        signal:controller.signal,
        body:JSON.stringify({mode:'general',messages,chart:'',
          site:siteInfoText(),extra:'【普通聊天模式】这是八字以外的普通问题或连续追问，不需要用户提供生日。直接回答问题，结合对话上下文，不要要求排盘，不要引入命理。没有实时检索能力时不得假装知道最新资讯。'})
      });
      const text = await response.text();
      let data; try {data=JSON.parse(text)}catch(_){data={reply:text}}
      if (!response.ok) throw new Error(data.error || `聊天服务暂不可用（${response.status}）`);
      const reply=extractReply(data);
      if (!reply) throw new Error('聊天服务暂未返回内容，请重试。');
      return reply;
    } finally {clearTimeout(timer)}
  }

  function dailyFortuneReply() {
    const active=activeChartContext();
    const ctx=active.ctx || (active.record && computeChartForState(active.record.state));
    if(!ctx)return '请先生成命盘或选择常用八字，再查看今日运势。';
    const now=beijingDateNow();
    const day=dateText(now);
    // Neither name nor selected flows can cause a redraw of the same natal chart.
    const identity=ctx.pillars.map(pillarText).join('|');
    const tarot=window.MyFateDaily.draw(identity,day);
    const pillar=qimenPillars(now).day;
    const instant = new Date();
    const shifted = new Date(instant.getTime()+(ctx.birthMeta?.timezoneOffset ?? 8)*3600000);
    const date=new Date(shifted.getUTCFullYear(),shifted.getUTCMonth(),shifted.getUTCDate(),shifted.getUTCHours(),shifted.getUTCMinutes(),shifted.getUTCSeconds());
    const actualYear=qimenPillars(now).year;
    const luck=luckForDate(ctx,date);
    const profile=dynamicStrengthProfile(ctx,date,{luck,year:{year:now.getFullYear(),pillar:actualYear}});
    const gods=[];
    // Background counts need a matching daily trigger before becoming a daily signal.
    const pillars=ctx.pillars.concat(luck.pillar,actualYear,pillar);
    for(const p of pillars) {
      gods.push(tenGod(ctx.pillars[2].stem,p.stem));
      const main=hiddenStems[p.branch]?.[0];
      if(main)gods.push(tenGod(ctx.pillars[2].stem,main));
    }
    const dailyGods=[pillar.stem,...(hiddenStems[pillar.branch]||[])].map(s=>tenGod(ctx.pillars[2].stem,s));
    const wealthElement=elementCycle[(elementCycle.indexOf(ctx.dayElement)+2)%5];
    const total=Object.values(profile.power).reduce((a,b)=>a+b,0)||1;
    const wealthShare=(profile.power[wealthElement]||0)/total;
    const visibleGods=pillars.map(p=>tenGod(ctx.pillars[2].stem,p.stem));
    const owlTouchesFood=ctx.pillars.some((p,i)=>i<3 &&
      [tenGod(ctx.pillars[2].stem,p.stem),tenGod(ctx.pillars[2].stem,ctx.pillars[i+1].stem)].includes('偏印') &&
      [tenGod(ctx.pillars[2].stem,p.stem),tenGod(ctx.pillars[2].stem,ctx.pillars[i+1].stem)].includes('食神')) ||
      (tenGod(ctx.pillars[2].stem,pillar.stem)==='偏印' && visibleGods.slice(0,-1).includes('食神'));
    const hints=window.MyFateDaily.signals({
      stars:symbolicStars(ctx,pillar),
      lu:pillar.branch===({甲:'寅',乙:'卯',丙:'巳',丁:'午',戊:'巳',己:'午',庚:'申',辛:'酉',壬:'亥',癸:'子'}[ctx.pillars[2].stem]),
      ghost:pillar.branch===branches[(branches.indexOf(ctx.pillars[1].branch)+4)%12],
      strongWealth:['偏旺','从强','从旺'].includes(profile.current.label) && wealthShare>=.2 && dailyGods.some(g=>g==='正财'||g==='偏财'),
      indirectSealMany:gods.filter(g=>g==='偏印').length>=2,
      owlFood:owlTouchesFood && !visibleGods.includes('偏财'),
      robWealthMany:dailyGods.includes('劫财') && gods.filter(g=>g==='劫财').length>=2
    });
    const text=`今日运势 · ${day}（北京时间）\n${ctx.state.name || '命主'} · ${pillar.text}日\n\n今日塔罗：${tarot.name}（正位）\n${tarot.meaning}\n\n流日简析\n${hints.length?hints.map(t=>'· '+t).join('\n'):'今天未触发你设定的流日简析条件。'}`;
    return {text,tarot};
  }

  function monthlyFortuneReply() {
    const active=activeChartContext();
    const ctx=active.ctx || (active.record && computeChartForState(active.record.state));
    if(!ctx)return '请先生成命盘或选择常用八字，再查看本月运势。';
    const now=beijingDateNow();
    const pillars=qimenPillars(now);
    const year=now.getFullYear()-Number(now<solarTermDate(now.getFullYear(),2,8));
    const annual={year,pillar:pillars.year};
    const luck=luckForDate(ctx,now);
    const profile=dynamicStrengthProfile(ctx,now,{luck,year:annual});
    const monthProfile={...profile,stack:{...profile.stack,
      layers:profile.stack.layers.filter(l=>l.key!=='day').map(l=>l.key==='month'?{...l,pillar:pillars.month}:l),
      day:null}};
    const event=flowPeriodEvent(ctx,{date:now,periodKey:'month',pillar:pillars.month,dynamic:monthProfile});
    const months=buildFlowMonths(annual,{...ctx,birthMeta:{...ctx.birthMeta,timezoneOffset:8}});
    const selected=months.find(m=>now>=m.startDate && now<m.endDate);
    const range=selected?`${dateText(selected.startDate)} 至 ${dateText(selected.endDate)}交节前（北京时间）`:'按北京时间当前节气月';
    const reference=window.MyFateMonthlyVideo?.resolve(pillars.year.text,pillars.month.text,ctx.pillars[2].stem,profile.current.label);
    if(reference) {
      const useful=favorableElements(ctx.dayElement,profile.current);
      const sections=reference.sections.filter(s=>!s.text.includes('且喜金水') || useful.includes('金')&&useful.includes('水'));
      return {
        text:`本月运势 · ${pillars.month.text}月\n${ctx.state.name || '命主'} · ${ctx.pillars[2].stem}日主\n${range}\n\n${sections.map(s=>`${s.label}：${s.text}`).join('\n\n')}`
      };
    }
    return `本月运势 · ${pillars.month.text}月\n${ctx.state.name || '命主'} · ${pillarText(luck)}大运 · ${pillars.year.text}年\n${range}\n\n本月该日主尚未导入视频讲解。以下为本站算法分析，不是视频内容：\n${uniqueList([event.main,event.money,event.people].filter(Boolean)).join('\n')}`;
  }

  function profileReply(q) {
    const active = activeChartContext();
    const ctx = active.ctx || (active.record && computeChartForState(active.record.state));
    const asksAge = /多大|几岁|年龄|多少岁|周岁|虚岁/.test(q) && !/多大面积|多大尺寸|多大风险|退休年龄|法定年龄/.test(q);
    const asksBirth = /生日|出生日期|哪年出生|几几年|什么时候出生|出生时间|几点出生/.test(q);
    const asksIdentity = /我是谁|我叫什么|我的名字|我的姓名|我是男|我是女|我的性别|我的出生地|我在哪出生|我是什么生肖|我属什么|我的属相/.test(q);
    if (!asksAge && !asksBirth && !asksIdentity) return null;
    if (!ctx) return '目前没有选中的生日资料，请先生成命盘或选择一条常用记录，我就能读取年龄、生日等信息。';
    const st = ctx.state;
    const birth = ctx.birthMeta?.solarDateText || st.birthDate;
    const [by,bm,bd] = birth.split('-').map(Number);
    const parts = {};
    new Intl.DateTimeFormat('en-CA',{timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).forEach(p=>parts[p.type]=p.value);
    let year=Number(parts.year),month=Number(parts.month),day=Number(parts.day);
    const explicit=q.match(/(19\d\d|20\d\d|21\d\d)年/);
    if(explicit)year=Number(explicit[1]);
    else if(/明年/.test(q))year++;
    else if(/后年/.test(q))year+=2;
    else if(/去年/.test(q))year--;
    const age=year-by-Number(month<bm || month===bm && day<bd);
    const label=st.name || '当前命主';
    if(asksAge){
      if(age<0)return `${label}的出生日期晚于所问日期，请核对生日。`;
      return `${label}：截至${year}年${month}月${day}日，${age}周岁；按网页年份口径为${year-by+1}虚岁。\n阳历生日：${birth}。${month<bm || month===bm && day<bd?'这一年生日还没到。':'这一年生日已过（含当天）。'}\n周岁按是否过生日计算，网页大运和流年使用虚岁，两者不同。`;
    }
    const facts=[];
    if(asksBirth)facts.push(`阳历出生：${birth} ${st.birthTime || ''}${st.calendar==='lunar'?'（已从农历换算）':''}`);
    if(/我是谁|名字|姓名|叫什么/.test(q))facts.push(st.name?`姓名：${st.name}`:'这份命盘没有填写姓名。');
    if(/性别|我是男|我是女/.test(q))facts.push(`资料中的性别：${st.gender || '未填写'}`);
    if(/出生地|在哪出生/.test(q))facts.push(`填写的出生地：${st.city || '未填写'}`);
    if(/生肖|属什么|属相/.test(q)){
      const animals={子:'鼠',丑:'牛',寅:'虎',卯:'兔',辰:'龙',巳:'蛇',午:'马',未:'羊',申:'猴',酉:'鸡',戌:'狗',亥:'猪'};
      facts.push(`网页按立春换年，年柱${ctx.pillars[0].text}对应${animals[ctx.pillars[0].branch]}。这是立春口径，与按农历春节计算可能不同。`);
    }
    return `${label}\n${facts.join('\n')}`;
  }

  function annualHealthFamilyFocus(ctx, annual) {
    const date=new Date(annual.year,6,1,12);
    const luck=luckForDate(ctx,date);
    const profile=dynamicStrengthProfile(ctx,date,{luck,year:annual});
    const layers=profile.stack.layers.filter(layer=>['luck','year'].includes(layer.key));
    const stack={layers};
    const branch=annual.pillar.branch;
    const element=branchElement[branch];
    const roots=hiddenStems[branch]||[];
    const mainStem=roots[0];
    const mainGod=mainStem?tenGod(ctx.pillars[2].stem,mainStem):'';
    const guided=elementExposedInStems(ctx,stack,element);
    const selfPunishment=['辰','午','酉','亥'].includes(branch)&&ctx.pillars.concat(luck.pillar).some(p=>p.branch===branch);
    const influences=flowBranchInteractions(ctx,stack).filter(item=>item.target.key==='year'&&['冲','刑','破','害'].includes(item.type));
    const taiSui=uniqueList(ctx.pillars.flatMap((pillar,index)=>{
      const types=branchRelationObjects(branch,pillar.branch).filter(item=>['同','刑','冲','破','害'].includes(item.type)).map(item=>item.type==='同'?'值':item.type);
      return types.length?[`${['年','月','日','时'][index]}支${pillar.branch}${uniqueList(types).join('、')}太岁`]:[];
    }));
    const triggers=[];
    if(taiSui.length)triggers.push(`犯太岁：${taiSui.join('；')}`);
    if(selfPunishment)triggers.push(`${branch}${branch}自刑${guided?'，天干有引化':''}；网站命理权重${guided?'15':'7.5'}倍${element}，本气${mainStem}为${mainGod}`);
    const affected=new Set(influences.map(item=>item.base.key));
    const amplifiedElement=selfPunishment?element:null;
    if(amplifiedElement){
      ctx.pillars.forEach((pillar,index)=>{
        if(controlsElement(amplifiedElement,branchElement[pillar.branch])){
          affected.add(['birthYear','birthMonth','birthDay','birthHour'][index]);
          triggers.push(`${element}克${['年','月','日','时'][index]}支${pillar.branch}${branchElement[pillar.branch]}`);
        }
      });
    }
    const organs={木:'肝胆、筋骨、眼睛',火:'心脏、心脑血管、颈部和胸部',土:'脾胃、腹部',金:'肺、呼吸道、皮肤',水:'肾、泌尿系统'};
    const health=[];
    if(selfPunishment||influences.length){
      health.push(organs[element]);
      influences.filter(item=>item.base.key.startsWith('birth')).forEach(item=>health.push(organs[branchElement[item.baseBranch]]));
      if(affected.has('birthMonth'))health.push('腹部');
    }
    const families=[];
    if(affected.has('birthYear'))families.push('父亲、母亲及长辈');
    if(affected.has('birthMonth'))families.push('母亲、兄弟姐妹（含弟弟妹妹）');
    if(affected.has('birthDay'))families.push('本人、配偶');
    if(affected.has('birthHour'))families.push('子女');
    const lines=[];
    if(triggers.length)lines.push('全年重点\n'+uniqueList(triggers).join('；')+'。');
    if(health.length||families.length){
      lines.push('健康与亲属 · 命理象意');
      if(mainGod==='七杀'&&(selfPunishment||influences.length))lines.push('七杀主题：疾病、受伤。');
      if(health.length)lines.push('身体对应：'+uniqueList(health.filter(Boolean)).join('；')+'。');
      if(families.length)lines.push('亲属对应：'+uniqueList(families).join('；')+'。');
    }
    return lines.join('\n');
  }

  function conciseAnnualHalf(ctx, annual, month) {
    const date=new Date(annual.year,month===0?3:9,15,12);
    const luck=luckForDate(ctx,date);
    const profile=dynamicStrengthProfile(ctx,date,{luck,year:annual});
    const layers=profile.stack.layers.filter(layer=>['luck','year'].includes(layer.key));
    const stack={layers};
    const interactions=flowBranchInteractions(ctx,stack);
    const dayStem=ctx.pillars[2].stem;
    const female=ctx.state.gender==='女';
    const texts={
      劫财:'消费多、花钱多'+(female?'':'，夫妻关系容易起争执'),
      比肩:'跟朋友亲人相聚、合作',
      食神:'吃好玩好，有福气，容易胖',
      正财:'财运好'+(female?'':'，夫妻运、异性缘转好'),
      偏财:'财运好'+(female?'':'，夫妻运、异性缘转好'),
      七杀:'受伤和疾病风险增加，容易遇到领导或公检法方面的压力'+(female?'，情人、桃花信号增强':''),
      正印:'有爱心，愿意照顾别人',
      伤官:'有上进心，也容易有口舌'+(female?'，容易责骂丈夫':''),
      偏印:'学习增加，也容易不开心',
      正官:'官运、职位发展较好'
    };
    const scores={};
    const add=(stem,weight)=>{const god=tenGod(dayStem,stem);scores[god]=(scores[god]||0)+weight;};
    const roots=hiddenStems[annual.pillar.branch]||[];
    // Half-year topics stay with their own source; interactions adjust only its strength.
    const activeStems=month===0?[annual.pillar.stem]:roots;
    activeStems.forEach((stem,index)=>add(stem,month===0?1:([0.65,0.25,0.1][index]||0.1)));
    const changes=interactions.filter(item=>item.target.key==='year'&&['合','刑','冲','破','害'].includes(item.type));
    const transforms=profile.combineEffects.filter(item=>item.target?.key==='year'||item.base?.key==='year');
    const visible=ctx.pillars.concat(luck.pillar,annual.pillar).map(p=>stemElement[p.stem]);
    transforms.forEach(item=>{
      const element=elementParts(item.element)[0];
      activeStems.filter(stem=>stemElement[stem]===element).forEach(stem=>add(stem,visible.includes(element)?0.35:0.2));
    });
    const ranked=Object.keys(scores).sort((a,b)=>scores[b]-scores[a]);
    const lines=ranked.filter(god=>scores[god]>0).slice(0,3).map(god=>texts[god]).filter(Boolean);
    const lu=buildLuWealth(ctx).branch;
    if(month!==0&&annual.pillar.branch===lu){
      const selfPenalty=changes.some(item=>item.type==='刑'&&item.baseBranch===lu);
      const guided=visible.includes(branchElement[lu]);
      lines.unshift(selfPenalty?`禄神能量加强（${lu}${lu}自刑${guided?'，天干有引化':''}），财运好`:'流年带禄神，财运好');
    }
    if(month!==0&&annual.pillar.branch===buildFiveGhostWealth(ctx).branch){
      const god=tenGod(dayStem,roots[0]);
      lines.unshift('五鬼运财，'+fiveGhostWealthText(god).replace(/^.*?：/,'').replace(/。$/,''));
    }
    if((scores.偏印||0)>=0.3&&ctx.pillars.some(p=>[p.stem,...(hiddenStems[p.branch]||[])].some(stem=>tenGod(dayStem,stem)==='食神'))){
      lines.push('枭神夺食信号增强，留意情绪低落、食欲及体重下降');
    }
    if((scores.伤官||0)>=0.3&&ctx.pillars.concat(luck.pillar).some(p=>tenGod(dayStem,p.stem)==='正官')){
      lines.push('伤官见官，工作职位、与上级的关系容易受阻');
    }
    return uniqueList(lines).join('；')+'。';
  }

  async function requestReply() {
    let q = latestUserText().replace(/[\s？?。！!]/g, '');
    const ziweiFollow=state.lastRoute==='ziwei'&&state.routeScope===conversationScope()&&/财运|财帛|感情|婚|夫妻|事业|工作|官禄|父母|子女|兄弟|疾厄|健康|田宅|福德|迁移|命宫|四化|继续|详细|今年|明年|后年|去年|流年|20\d{2}/.test(q)&&!/八字|今日运势|本月运势/.test(q);
    if(/紫微|斗数/.test(q)||ziweiFollow){
      const active=activeChartContext();
      const ctx=active.ctx||(active.record&&computeChartForState(active.record.state));
      if(!ctx)return '请先生成命盘或选择已保存的出生资料，再查看紫微分析。';
      state.lastRoute='ziwei';state.routeScope=conversationScope();
      try{return window.MyFateZiwei.analyze(ctx,q);}catch(error){return '紫微命盘暂时无法生成，请检查出生资料后重试。';}
    }
    if (/你是谁|你叫什[么麼]|你是什么|你是什[么麼]|你是哪个|谁开发.*你|谁做.*你|你.*谁开发|介绍.*你自己|自我介绍|who are you/i.test(q)) {
      state.lastRoute='general';state.routeScope=conversationScope();
      state.lastYear=null;state.lastTopic=null;
      return '我是Henry开发的运势小助手，帮你趋吉避凶，逢凶化吉。福生无量天尊，临兵斗者皆阵列前行。';
    }
    if(/今日运势|今天.*(运势|运气)|每日抽牌|今日塔罗|今天抽.*牌/.test(q))return dailyFortuneReply();
    if(/本月运势|这个月.*(运势|运气)|本月.*(运势|运气)/.test(q)) {
      state.lastRoute='bazi';state.routeScope=conversationScope();
      return monthlyFortuneReply();
    }
    if (/^(你好[呀啊哦嘛吗]?|您好|哈[喽啰]|嗨|在吗|早上好|下午好|晚上好|早安|晚安|hello|hi|hey)[~～，,]*$/i.test(q)) {
      state.lastRoute = 'general';
      state.routeScope = conversationScope();
      state.lastYear = null;
      state.lastTopic = null;
      return '你好！可以直接聊日常问题，也可以问网页里的八字分析。东西找不到了，也可以告诉我。';
    }
    const ageFollow=state.lastRoute==='profile' && state.routeScope===conversationScope() && /^(那|那么)?(明年|后年|去年|\d{4}年)(呢|多大|几岁)?$/.test(q);
    if (/我|命主|周岁|虚岁|今年几岁|今年多大|明年几岁|明年多大/.test(q) || ageFollow) {
      const answer=profileReply(ageFollow ? q+'我多大' : q);
      if(answer){state.lastRoute='profile';state.routeScope=conversationScope();return answer;}
    }
    // Expand everyday and abbreviated questions without changing the source calculations.
    if (/灾|劫难|劫数|凶险|凶年|危险|倒霉|出事|意外|事故|不顺|祸|有没有劫|有劫吗/.test(q)) q += '灾祸';
    if (/^(?:我|我的)?(?:财|钱|财气|财如何|钱怎么样)$/.test(q)) q += '财运';
    if (/婚恋|爱情|姻缘|恋情|另一半|结婚|分手|离婚/.test(q)) q += '感情';
    if (/病|住院|生病|伤病|伤痛/.test(q)) q += '健康';
    const topicScope = conversationScope();
    const continuation = /^(那|那么|再|继续|详细|具体|还有|为什么|怎么|哪|什么|会|能|说说|讲讲|解释|分别|每个)/.test(q);
    const explicitTopic = /八字|命盘|排盘|大运|流年|流月|流日|运势|喜用|身强|身弱|旺衰|五行|性格|格局|十神|神煞|财运|感情|健康|灾祸|灾煞|生死劫|七杀|天克地冲|五鬼|禄神|财库|桃花|姻缘|婚姻|事业运/.test(q);
    const shortFollow=/^(那|那么|再|请|具体|详细|继续|还有|说说|讲讲|解释|分别|每个|为什么|怎么回事|哪个月|几月|哪年|几岁|什么时候|何时|会怎样|会如何|财运|感情|健康|工作|事业|上半年|下半年|全年|后年|明年|今年|去年|呢|怎样|怎么样|如何|重点|展开|一点|一些|好吗|好不好|有吗|什么|哪个|最|的|是|好|不好|？|\d+年?)+$/.test(q);
    const isBazi = explicitTopic || (/今年|明年|后年|去年|\d{4}年/.test(q) && /如何|怎么样|运|财|感情|工作/.test(q)) ||
      (shortFollow && state.lastRoute === 'bazi' && state.routeScope === topicScope);
    if (state.routeScope !== topicScope) {state.lastYear=null;state.lastTopic=null}
    if (/^(?:那|具体|再|继续|详细|说说|讲讲|什么|哪|几|会|有|怎么|何时)/.test(q) &&
        /什么时候|哪年|几岁|何时|具体|详细|继续|再说|讲讲|怎么回事/.test(q) &&
        !/灾祸|财运|感情|健康|失物|丢|找|大运|流月|流日/.test(q) &&
        state.lastTopicScope === topicScope && state.lastTopic) q += state.lastTopic;
    const topic = ['灾祸','财运','感情','健康'].find(t => q.includes(t));
    if (topic) { state.lastTopic = topic; state.lastTopicScope = topicScope; }
    const scope = conversationScope();
    const follow = state.searchChart && state.searchScope === scope && /^(那|它|具体|大概|还|在|能|可以|有|会|附近|周围|什么|哪个|哪|几|多|方位|方向|状态|应期|时间|是不是|被|怎么|重新|再起)/.test(q) && /附近|周围|方位|方向|哪里|哪儿|状态|时间|时候|几时|应期|哪天|多久|能找|偷|拿走|损坏|重新起局|再起/.test(q);
    const lost = /失物|寻物|找东西|丢东西|丢失|遗失|遗落|不见了|不见啦|弄丢|丢了|掉了|找不到|找不着|忘在|落在哪|放哪|被偷|(?:钥匙|手机|钱包|耳机|戒指|证件|护照|项链|包包|手表|东西|物品).{0,8}(?:在哪|去哪里|丢|不见|找回)|\b(?:lost|misplaced|missing)\b/i.test(latestUserText()) && !/失去工作|丢了工作|工作丢了|失业|失踪|走失|找不到工作|找不到对象/.test(q);
    const findItem = /(?:找一?下|找找|帮我找|寻找|寻回|找回|找寻).{0,10}(钥匙|手机|钱包|耳机|戒指|证件|护照|项链|包包|手表|东西|物品|眼镜|银行卡|文件|卡片|首饰)|(?:东西|物品|钱包|钥匙|手机|耳机|证件|护照|眼镜|戒指|手表|银行卡).{0,6}(?:放在?哪|去哪了|找不到|没了)|遗失|遗忘在哪|弄没了|找不见|搞丢|弄掉/.test(q);
    if (lost || findItem || follow) {
      if (lost || findItem || /重新|再起/.test(q)) {
        state.searchChart = buildQimenChart(beijingDateNow());
        state.searchScope = scope;
      }
      return searchReply(state.searchChart, q, follow && !lost && !findItem);
    }
    state.searchChart = null;
    if (/本站|这个网站|网站怎么用|操作说明/.test(q)) return siteInfoText();
    if (/手机号|号码预测|数字预测/.test(q)) return readPhoneInsight() || '本站尚未生成号码报告。';
    if (QIMEN_WORD.test(q) || /应期/.test(q)) {
      const chart = (!/起局/.test(q) && readQimenChart()) || buildQimenChart(beijingDateNow());
      return [chart.timeText, chart.dun + chart.ju + '局', ...chart.roleAnalysis.daily.slice(0,3), ...reportLines(qimenTimingText(chart))].join('\n');
    }
    state.routeScope=topicScope;
    state.lastRoute=isBazi?'bazi':'general';
    if (!isBazi) {state.lastYear=null;state.lastTopic=null;return generalReply()}
    const active = activeChartContext();
    const ctx = active.ctx || (active.record && computeChartForState(active.record.state));
    if (!ctx) return '请先生成命盘或选择已保存的八字。寻物可直接问“我的钥匙丢了”。';
    const flow = pageFlow(ctx);
    const parts = [];
    const yearMatch = q.match(/(19\d\d|20\d\d|21\d\d)年?/);
    const year = yearMatch ? Number(yearMatch[1]) : /今天|今年|本年|现在|当前|明年|去年|后年/.test(q) ? new Date().getFullYear() + (/后年/.test(q)?2:/明年/.test(q) ? 1 : /去年/.test(q) ? -1 : 0) : continuation ? state.lastYear : null;
    if (year) state.lastYear=year;
    const date = year ? (year === currentYearInfo(ctx).year ? new Date() : new Date(year,6,1,12)) : flow?.day?.date || new Date();
    const luck = !year && flow ? flow.luck : luckForDate(ctx,date);
    const annual = !year && flow ? flow.year : {year:year || currentYearInfo(ctx).year,pillar:ganzhi((year || currentYearInfo(ctx).year)-1984)};
    const dynamic = dynamicStrengthProfile(ctx,date,{luck,year:annual});
    const annualQuestion=Boolean(year)&&!/大运|起运|交运/.test(q);
    const header = `${ctx.state.name || '命主'} · ${ctx.pillars.map(pillarText).join(' ')}\n${annualQuestion?`${annual.year}年 · ${annual.pillar.text}流年`:flowLabel({luck,year:annual})}`;
    if (/大运|起运|交运/.test(q)) parts.push(buildLuckList(ctx));
    if (/格局|什么格/.test(q)) parts.push(ctx.pattern.name + ' · ' + ctx.pattern.god);
    if (/性格|脾气/.test(q)) parts.push(reportLines(dayPillarPersonality(ctx)).join('\n'));
    if (/身强|身弱|旺衰|喜用|五行|喜忌/.test(q)) {
      const useful = favorableElementProfile(ctx.dayElement,dynamic.current);
      parts.push(`本命${ctx.baseStrength.label}，所查运年${dynamic.current.label}，喜用${useful.elements.length ? '参考：'+useful.elements.join('、') : '待定'}。\n${useful.reason}`);
    }
    if (/神煞/.test(q)) parts.push([['大运',luck],['流年',annual],...(!year && flow ? [['流月',flow.month],['流日',flow.day]] : [])].filter(([,v])=>v).map(([key,v])=>key+'神煞：'+(compactStars(symbolicStars(ctx,v.pillar)).join('、')||'无')).join('\n'));
    const detail = q.match(/五鬼|禄神|财库|身旺财旺|生死劫|天克地冲|灾煞|七杀/);
    if (/健康|身体|疾病|脏腑/.test(q)) parts.push(sectionAnswer(ctx,renderBasicHealthPrediction));
    if (/灾祸|灾煞|七杀|生死劫|天克地冲/.test(q)) parts.push(sectionAnswer(ctx,renderBasicDisasterPrediction,detail?.[0]));
    if (/感情|婚姻|桃花|恋爱|对象|配偶/.test(q)) parts.push(sectionAnswer(ctx,renderBasicLovePrediction,/注意|风险/.test(q)?'需注意':year===2026?'2026感情':'感情综合'));
    if (/财库/.test(q)) parts.push(sectionAnswer(ctx,renderWealthVaultPrediction));
    else if (/财运|赚钱|发财|五鬼|禄神|身旺财旺/.test(q) && (!year || detail)) parts.push(sectionAnswer(ctx,renderBasicWealthPrediction,detail?.[0] || '综合财运'));
    if (/2026注意|犯太岁/.test(q)) parts.push(annual.year===2026 ? buildPersonal2026Notice(ctx).map(s=>s.title+'\n'+s.lines.join('\n')).join('\n') : '本站的注意事项专栏目前仅覆盖2026年。');
    if (/流月|每个月/.test(q)) parts.push(buildMonthlyDetail(ctx, {luck,year:annual}));
    if (/流年|运势|事业|工作|收入|生意|财运|流日|今天|今年|明年|走势|这步|大运如何|大运怎么样/.test(q) || (year && !parts.length)) {
      const daily = /流日|今天/.test(q);
      const when = /今天/.test(q) ? new Date() : date;
      const pillar = daily ? dayPillar(when) : annual.pillar;
      if (daily) {
        const event = flowPeriodEvent(ctx,{date:when,periodKey:'day',pillar,dynamic});
        parts.push(dateText(when)+' '+pillar.text+'日\n'+uniqueList([event.main,event.money,event.people].filter(Boolean)).join('\n'));
      } else {
        const halves=/只.*上半年|上半年/.test(q)&&!/全年|下半年/.test(q)?[0]:/下半年/.test(q)&&!/全年|上半年/.test(q)?[6]:[0,6];
        parts.push(`${annual.year}年运势`);
        const healthFamily=annualHealthFamilyFocus(ctx,annual);
        if(healthFamily)parts.push(healthFamily);
        for (const month of halves) {
          parts.push(`${month===0?'上半年':'下半年'}\n`+conciseAnnualHalf(ctx,annual,month));
        }
      }
    }
    if (!parts.length && /八字|四柱|命盘|排盘/.test(q)) parts.push(ctx.pattern.name,buildLuckList(ctx));
    if (!parts.length && continuation) return [header,'本站已有分析：',reportCategoryModel('overview',ctx).items?.join('\n') || buildLuckList(ctx)].join('\n\n');
    return parts.length ? [header,...parts].join('\n\n') : generalReply();
  }

  function send(text) {
    var content = String(text || "").trim();
    if (!content || state.busy) return;

    state.busy = true;
    els.send.disabled = true;
    els.input.value = "";
    autoGrow();

    addMessage("user", content);
    var scope = conversationScope();
    state.messages.push({ role: "user", content: content, scope });

    var pending = addMessage("assistant", "");

    requestReply().then(function (reply) {
      const text=typeof reply==='string'?reply:reply.text;
      pending.textContent = text;
      if(reply.tarot){
        const card=document.createElement('div');
        card.className='daily-tarot-card';
        card.setAttribute('aria-label','今日塔罗：'+reply.tarot.name);
        const image=document.createElement('img');
        image.className='daily-tarot-art';
        image.alt=reply.tarot.name+'塔罗牌面';
        image.width=180;image.height=312;
        image.src='tarot/major-'+String(reply.tarot.index).padStart(2,'0')+'.jpg';
        image.addEventListener('error',function(){image.hidden=true;});
        const name=document.createElement('strong');name.textContent=reply.tarot.name;
        const note=document.createElement('small');note.textContent='大阿卡那 · 正位';
        card.append(image,name,note);pending.prepend(card);
      }
      if(reply.monthlySource) {
        const link=document.createElement('a');
        link.href=`https://www.youtube.com/watch?v=${encodeURIComponent(reply.monthlySource.videoId)}&t=${reply.monthlySource.seconds}s`;
        link.target='_blank';link.rel='noopener noreferrer';
        link.textContent='查看对应日主的视频片段';
        link.style.cssText='display:block;margin-top:12px;color:inherit;text-decoration:underline';
        pending.append(link);
      }
      if (pending.isConnected) state.messages.push({ role: "assistant", content: text, scope, route:state.lastRoute });
    }).catch(function (err) {
      if (pending.parentNode) pending.parentNode.removeChild(pending);
      addMessage("system", err && err.message ? err.message : String(err), true);
    }).then(function () {
      state.busy = false;
      els.send.disabled = false;
      scrollToBottom();
      if (state.open && !window.matchMedia('(pointer: coarse)').matches) els.input.focus();
    });
  }

  /* ------------------------------------------------------------------ */
  /* 打开 / 关闭                                                         */
  /* ------------------------------------------------------------------ */

  function conversationScope() {
    var active = activeChartContext();
    var flow = pageFlow(active.ctx);
    return JSON.stringify([active.kind, active.ctx?.state || active.record?.state, flow?.luck.startYear, flow?.year.year, flow?.month?.label, flow?.day?.date]);
  }

  function openPanel() {
    if (state.open) return;
    state.open = true;
    els.panel.showModal();
    state.previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    els.panel.classList.add("is-open");
    els.panel.setAttribute("aria-hidden", "false");
    els.bubble.setAttribute("aria-expanded", "true");
    updateSubject();
    if (!els.body.childElementCount) greet();
    // 面板盖住气泡时先隐藏气泡，收起后再回来
    els.bubble.style.opacity = "0";
    els.bubble.style.pointerEvents = "none";
    els.close.focus({ preventScroll: true });
    if (!window.matchMedia('(pointer: coarse)').matches) {
      setTimeout(function () { if (state.open) els.input.focus(); }, 60);
    }
  }

  function closePanel() {
    if (!state.open) return;
    state.open = false;
    els.panel.close();
    document.body.style.overflow = state.previousOverflow || '';
    els.panel.classList.remove("is-open");
    els.panel.setAttribute("aria-hidden", "true");
    els.bubble.setAttribute("aria-expanded", "false");
    els.bubble.style.opacity = "";
    els.bubble.style.pointerEvents = "";
    els.bubble.focus({ preventScroll: true });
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
    els.subjectBar = document.getElementById("aiFateSubjectBar");
    els.subjectSelect = document.getElementById("aiFateSubjectSelect");
    els.close = document.getElementById("aiFateClose");
    els.clear = document.getElementById("aiFateClear");
    els.max = document.getElementById("aiFateMax");

    if (!els.bubble || !els.panel) return;

    els.bubble.setAttribute("aria-expanded", "false");
    restorePosition();
    initDrag();
    initInput();

    els.close.addEventListener("click", closePanel);
    els.panel.addEventListener('cancel', function(e) { e.preventDefault(); closePanel(); });
    els.panel.addEventListener('click', function(e) {
      if (e.target !== els.panel) return;
      const bounds = els.panel.getBoundingClientRect();
      if (e.clientX < bounds.left || e.clientX > bounds.right || e.clientY < bounds.top || e.clientY > bounds.bottom) closePanel();
    });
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

    // 切换命主：记住选择，并重置对话，避免旧命主的讨论串到新命主身上
    if (els.subjectSelect) {
      els.subjectSelect.addEventListener("change", function () {
        state.selectedSavedId = els.subjectSelect.value;
        try {
          localStorage.setItem(CONFIG.storageKey + ".subject", String(state.selectedSavedId));
        } catch (_) { /* 隐私模式下忽略 */ }
        updateSubject();
        clearThread();
      });
    }

    // 恢复上次选择的命主
    try {
      var remembered = localStorage.getItem(CONFIG.storageKey + ".subject");
      if (remembered) state.selectedSavedId = remembered;
    } catch (_) { /* 忽略 */ }

    updateSubject();

    // 页面每次重新排盘后，刷新标题里的命盘摘要
    var lastSignature = null;
    setInterval(function () {
      if (!state.open) return;
      var sig = conversationScope();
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
    open: function () {
      if (!state.open) openPanel();
      // 已经打开时也刷新一次命盘来源，避免页面排盘后状态没跟上
      else updateSubject();
    },
    close: closePanel,
    chartSummary: function () {
      var active = activeChartContext();
      if (active.kind === "live") return chartSummary(active.ctx);
      if (active.kind === "saved") return savedChartSummary(active.record);
      return "";
    },
    savedCharts: readSavedCharts,
    selectSaved: function (id) {
      state.selectedSavedId = id;
      updateSubject();
      clearThread();
    },
    // 用 getter 返回当前配置，避免 mergeConfig 替换对象后这里仍指向旧引用
    get config() { return CONFIG; }
  };
})();
