/**
 * AI 运势助手 · 后端代理（Netlify Function）
 * ---------------------------------------------------------------------------
 * 为什么必须有这个文件：
 *   myfate.nz 是公开的静态站，页面源码任何人都能下载。一旦把 DeepSeek 的
 *   API key 写进前端，等于把密钥公开，很快就会被爬虫扫走并刷爆额度。
 *   所以密钥只存放在部署平台的环境变量里，前端只跟这个函数通信。
 *
 * 部署要点：
 *   1. 本文件放在仓库的 netlify/functions/ 目录下（已放好）。
 *   2. 在 Netlify 后台 Site configuration -> Environment variables 新增：
 *        DEEPSEEK_API_KEY = sk-xxxxxxxx                必填
 *        AI_FATE_ALLOWED_ORIGIN = https://myfate.nz     可选，逗号分隔多个
 *   3. 前端 ai-fate-chat.js 顶部的 endpoint 指向：
 *        https://<你的 Netlify 站点>/.netlify/functions/ai-fate-chat
 *
 * 注意：本仓库 package.json 是 "type": "module"，所以必须用 ESM 写法，
 *       与同目录下的 bazi-account.js 保持一致（新版 Netlify 函数签名）。
 *
 * 安全措施：
 *   - 密钥只从环境变量读取，绝不返回给客户端
 *   - Origin 白名单
 *   - 限制请求体大小、消息条数、单条长度、命盘摘要长度
 *   - 客户端不能传 system 角色，防提示词注入覆盖服务端规则
 *   - 上游超时控制；错误信息脱敏，不回传上游原文和密钥片段
 */

const DEEPSEEK_URL = "https://api.deepseek.com/chat/completions";
const MODEL = "deepseek-chat";

const MAX_BODY_BYTES = 32 * 1024;   // 整个请求体上限
const MAX_MESSAGES = 16;            // 最多保留的历史条数
const MAX_MESSAGE_CHARS = 2000;     // 单条消息上限
const MAX_CHART_CHARS = 4000;       // 命盘摘要上限
const UPSTREAM_TIMEOUT_MS = 45000;

const SYSTEM_PROMPT = [
  "你是一位精通中国传统命理（八字、五行、十神、大运流年）的助手，用简体中文回答。",
  "要求：",
  "1. 必须紧扣下面这位命主的实际命盘来分析，指出你的判断依据（哪一柱、哪个五行、哪步大运）。",
  "2. 不要泛泛而谈的套话，不要输出通用模板。没有依据的地方就直说信息不足。",
  "3. 语言平实、口语化，控制在 300 字以内，除非用户明确要求详细展开。",
  "4. 不做医疗、法律、投资的确定性承诺；涉及健康或重大决策时提醒仅供参考。",
  "5. 用户可能会追问细节，保持前后判断一致。"
].join("\n");

const BASE_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff"
};

function json(status, data, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...BASE_HEADERS, ...extraHeaders }
  });
}

/** 允许的站点来源。默认只放行正式域名和 GitHub Pages 预览域名。 */
function allowedOrigins() {
  const configured = String(process.env.AI_FATE_ALLOWED_ORIGIN || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (configured.length) return configured;
  return [
    "https://myfate.nz",
    "https://www.myfate.nz",
    "https://henry345683904.github.io"
  ];
}

/** 返回 CORS 头；来源不在白名单则返回 null。 */
function corsHeaders(origin) {
  const list = allowedOrigins();
  const isLocal = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin || "");
  const ok =
    !origin ||
    isLocal ||
    list.some((entry) => origin === entry || origin.startsWith(entry.replace(/\/$/, "") + "/"));

  if (!ok) return null;

  return {
    "Access-Control-Allow-Origin": origin || list[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin"
  };
}

/** 把客户端消息净化成干净的 {role, content} 数组。 */
function sanitizeMessages(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    // 只允许 user / assistant；客户端不能注入 system 指令
    const role =
      item.role === "assistant" ? "assistant" : item.role === "user" ? "user" : null;
    if (!role) continue;
    let content = typeof item.content === "string" ? item.content : "";
    content = content.trim();
    if (!content) continue;
    if (content.length > MAX_MESSAGE_CHARS) content = content.slice(0, MAX_MESSAGE_CHARS);
    out.push({ role, content });
  }
  const trimmed = out.slice(-MAX_MESSAGES);
  // 最后一条必须是用户提问
  while (trimmed.length && trimmed[trimmed.length - 1].role !== "user") trimmed.pop();
  return trimmed;
}

function buildUpstreamMessages(chartText, messages) {
  const system = [SYSTEM_PROMPT];
  if (chartText) {
    system.push("", "【命主命盘】", chartText);
  } else {
    system.push(
      "",
      "【命主命盘】用户尚未生成命盘，无法获取四柱信息。请先说明这一点，再回答用户能回答的部分。"
    );
  }
  return [{ role: "system", content: system.join("\n") }, ...messages];
}

/** 从 DeepSeek 返回结构里取出正文。 */
function pickReply(payload) {
  if (!payload) return "";
  const choice = payload.choices && payload.choices[0];
  if (choice) {
    if (choice.message && typeof choice.message.content === "string") return choice.message.content;
    if (typeof choice.text === "string") return choice.text;
  }
  if (typeof payload.output_text === "string") return payload.output_text;
  return "";
}

export default async function aiFateChat(request) {
  const origin = request.headers.get("origin") || "";
  const cors = corsHeaders(origin);

  if (request.method === "OPTIONS") {
    // 注意：标准 Response 不允许 204 携带非 null body，这里用 null 保证兼容
    return new Response(null, { status: 204, headers: cors || {} });
  }

  if (request.method !== "POST") {
    return json(405, { error: "只支持 POST 请求" }, cors || {});
  }

  if (!cors) {
    // 来源不在白名单：不回 CORS 头，同时明确拒绝
    return json(403, { error: "该来源未被允许访问" });
  }

  const apiKey = String(process.env.DEEPSEEK_API_KEY || "").trim();
  if (!apiKey) {
    console.error("[ai-fate-chat] DEEPSEEK_API_KEY 未配置");
    return json(500, { error: "服务端尚未配置模型密钥，请联系管理员" }, cors);
  }

  const rawBody = await request.text();
  if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) {
    return json(413, { error: "请求内容过大" }, cors);
  }

  let payload;
  try {
    payload = JSON.parse(rawBody || "{}");
  } catch {
    return json(400, { error: "请求体不是合法 JSON" }, cors);
  }

  const messages = sanitizeMessages(payload.messages);
  if (!messages.length) {
    return json(400, { error: "缺少用户消息" }, cors);
  }

  let chartText = typeof payload.chart === "string" ? payload.chart.trim() : "";
  if (chartText.length > MAX_CHART_CHARS) chartText = chartText.slice(0, MAX_CHART_CHARS);

  const body = {
    model: MODEL,
    messages: buildUpstreamMessages(chartText, messages),
    temperature: 0.8,
    max_tokens: 900,
    stream: false
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    const res = await fetch(DEEPSEEK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });

    const text = await res.text();

    if (!res.ok) {
      // 服务端记录状态码与截断后的上游信息，便于排查；不回传密钥相关内容
      console.error("[ai-fate-chat] 上游错误", res.status, text.slice(0, 500));
      let hint = "模型服务暂时不可用";
      if (res.status === 401 || res.status === 403) hint = "模型密钥无效或已过期，请管理员检查配置";
      else if (res.status === 429) hint = "请求太频繁，请稍后再试";
      else if (res.status === 402) hint = "模型账户余额不足，请管理员充值";
      return json(502, { error: hint }, cors);
    }

    let data;
    try {
      data = JSON.parse(text);
    } catch {
      console.error("[ai-fate-chat] 上游返回非 JSON", text.slice(0, 300));
      return json(502, { error: "模型返回格式异常" }, cors);
    }

    const reply = pickReply(data).trim();
    if (!reply) {
      return json(502, { error: "模型没有返回内容，请重试" }, cors);
    }

    return json(200, { reply, model: data.model || MODEL, usage: data.usage || null }, cors);
  } catch (err) {
    const aborted = err && (err.name === "AbortError" || err.code === "ABORT_ERR");
    console.error("[ai-fate-chat] 调用失败", aborted ? "timeout" : (err && err.message));
    return json(504, { error: aborted ? "模型响应超时，请重试" : "调用模型失败" }, cors);
  } finally {
    clearTimeout(timer);
  }
}
