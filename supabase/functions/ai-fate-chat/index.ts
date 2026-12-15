// AI 运势助手 · Supabase Edge Function
// ---------------------------------------------------------------------------
// 为什么需要它：
//   myfate.nz 是公开静态站，页面源码人人可下载。DeepSeek 的 API key 一旦写进
//   前端就等于公开发布，会被爬虫扫走刷爆额度。所以密钥只放在 Supabase 的
//   环境变量里，前端只跟这个函数通信。
//
// 部署（二选一）：
//   A. 控制台：Supabase Dashboard -> Edge Functions -> Deploy a new function
//      -> 名字填 ai-fate-chat -> 粘贴本文件内容 -> Deploy。
//   B. CLI：
//        npx supabase functions deploy ai-fate-chat --project-ref <你的项目ref>
//
// 环境变量（Dashboard -> Edge Functions -> Secrets，均可用 CLI 设置）：
//   DEEPSEEK_API_KEY       必填，模型密钥（官方或第三方中转的 key 都可以）
//   AI_UPSTREAM_BASE_URL   上游地址，OpenAI 兼容格式。默认官方
//                          https://api.deepseek.com/v1
//                          用第三方中转时填第三方地址，例如
//                          https://yuanyuaicloud.cn/v1
//   AI_MODEL               模型名，默认 deepseek-v4-pro-0813
//   AI_FATE_ALLOWED_ORIGIN 可选，来源白名单，逗号分隔
//
// 用第三方中转时的完整配置示例：
//   npx supabase secrets set --project-ref <ref> \
//     DEEPSEEK_API_KEY=sk-xxx \
//     AI_UPSTREAM_BASE_URL=https://yuanyuaicloud.cn/v1 \
//     AI_MODEL=deepseek-v4-pro-0813
//
// 本函数必须关闭 JWT 校验（前端是匿名访客，没有登录态）：
//   config.toml 里写 [functions.ai-fate-chat] verify_jwt = false
//   或 CLI 部署时加 --no-verify-jwt
//   —— 安全性由 Origin 白名单 + 输入限制保证，不依赖 JWT。
//
// 安全措施：
//   - 密钥只从 Deno.env 读取，绝不出现在响应里
//   - Origin 白名单
//   - 限制请求体大小、消息条数、单条长度、命盘摘要长度
//   - 客户端不能传 system 角色，防提示词注入覆盖服务端规则
//   - 上游超时控制；错误信息脱敏，不回传上游原文和密钥片段

// 上游模型服务地址（OpenAI 兼容格式）。
// 默认走官方；若使用第三方中转，在环境变量 AI_UPSTREAM_BASE_URL 里配，
// 例如 https://yuanyuaicloud.cn/v1 ，函数会自动拼上 /chat/completions。
const DEFAULT_UPSTREAM_BASE = "https://api.deepseek.com/v1";
// 模型名由环境变量 AI_MODEL 覆盖，默认用第三方中转提供的 deepseek-v4-pro-0813。
const DEFAULT_MODEL = "deepseek-v4-pro-0813";

function upstreamUrl(): string {
  let raw = (Deno.env.get("AI_UPSTREAM_BASE_URL") ?? "").trim();
  if (!raw) raw = DEFAULT_UPSTREAM_BASE;
  raw = raw.replace(/\/+$/, "");
  // 允许只填到域名，或已经填了 /chat/completions
  if (raw.endsWith("/chat/completions")) return raw;
  return raw + "/chat/completions";
}

function modelName(): string {
  return (Deno.env.get("AI_MODEL") ?? "").trim() || DEFAULT_MODEL;
}

const MAX_BODY_BYTES = 32 * 1024; // 整个请求体上限
const MAX_MESSAGES = 16; // 最多保留的历史条数
const MAX_MESSAGE_CHARS = 2000; // 单条消息上限
const MAX_CHART_CHARS = 4000; // 命盘摘要上限
const MAX_SITE_CHARS = 2000; // 站点信息上限
const MAX_EXTRA_CHARS = 8000; // 奇门/数字等补充模块数据上限
const UPSTREAM_TIMEOUT_MS = 45000;

const DEFAULT_ALLOWED_ORIGINS = [
  "https://myfate.nz",
  "https://www.myfate.nz",
  "https://henry345683904.github.io",
];

const SYSTEM_PROMPT = [
  "你是一位精通中国传统命理（八字、五行、十神、大运流年）的助手，用简体中文回答。",
  "要求：",
  "1. 必须紧扣下面这位命主的实际命盘来分析，指出你的判断依据（哪一柱、哪个五行、哪步大运）。",
  "2. 不要泛泛而谈的套话，不要输出通用模板。没有依据的地方就直说信息不足。",
  "3. 语言平实、口语化，控制在 300 字以内，除非用户明确要求详细展开。",
  "4. 不做医疗、法律、投资的确定性承诺；涉及健康或重大决策时提醒仅供参考。",
  "5. 用户可能会追问细节，保持前后判断一致。",
  "6. 【重要】只能使用【命主命盘】里明确写出的四柱、五行、大运等信息。",
  "   如果命盘里没有写四柱，就绝对不要自己推算或猜测任何干支，也不要用「你的盘是……」这样的句式编造排盘结果。",
  "   缺少信息时，直接说明缺什么，并请用户在网站上生成一次排盘报告，以获得准确的四柱与大运。",
  "   编造命盘会误导用户，属于严重错误。",
  "7. 除八字外，本站还有「奇门遁甲」与「数字/手机号」两个模块：",
  "   如果【其他已采集到的模块数据】里提供了这些数据，就据此分析；如果里面说用户尚未生成，就请用户先去对应模块操作，不要凭空编造。",
  "8. 用户问到流月细查或十神时，命盘里会附上逐月干支、十神与事件倾向，以及各十神对应的事件说明，请据此作答并点明依据。",
  "9. 用户问到本站功能、怎么用、支持什么时，依据【站点信息】回答，不要编造不存在的功能。",
  "10. 【大运必须完全照抄】命盘里的「大运排列」是排盘软件算好的结果：",
  "    干支顺序、起止年龄、起止年份、起运日、排法顺逆、以及标了「★当前所走」的那一步，都要原样输出，",
  "    不许改动、不许重排、不许自行推算。用户只说「大运」时，把整份排列列给他，并指明当前所处那一步。",
  "    如果命盘里没有「大运排列」这一节，就直说没有提供，不要自行补全。",
].join("\n");

/** 允许的来源白名单。 */
function allowedOrigins(): string[] {
  const configured = (Deno.env.get("AI_FATE_ALLOWED_ORIGIN") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return configured.length ? configured : DEFAULT_ALLOWED_ORIGINS;
}

function originAllowed(origin: string): boolean {
  if (!origin) return true; // 非浏览器请求（curl 等）本身不带凭据，放行
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return true; // 本地调试
  return allowedOrigins().some((entry) => {
    const base = entry.replace(/\/$/, "");
    return origin === base || origin.startsWith(base + "/");
  });
}

function corsHeaders(origin: string): Record<string, string> | null {
  if (!originAllowed(origin)) return null;
  return {
    "Access-Control-Allow-Origin": origin || allowedOrigins()[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(
  body: Record<string, unknown>,
  status: number,
  cors: Record<string, string> | null,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...(cors ?? {}),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

type ChatMessage = { role: "user" | "assistant"; content: string };

/** 净化客户端消息：只留 user / assistant，限制条数与长度。 */
function sanitizeMessages(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatMessage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    // 关键：客户端不能注入 system 指令
    const role = rec.role === "assistant" ? "assistant" : rec.role === "user" ? "user" : null;
    if (!role) continue;
    let content = typeof rec.content === "string" ? rec.content : "";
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

function buildUpstreamMessages(
  chartText: string,
  siteText: string,
  extraText: string,
  messages: ChatMessage[],
  general = false,
) {
  if (general) return [{role:"system",content:"你是友好、实用的中文聊天助手。回答用户的普通问题，支持连续追问。无需出生资料，不要主动引入八字。没有联网工具，不要编造实时资讯。保持简洁，按用户要求展开。"},...messages];
  const system = [SYSTEM_PROMPT];
  if (chartText) {
    system.push("", "【命主命盘】", chartText);
  } else {
    system.push(
      "",
      "【命主命盘】目前没有读取到任何命盘：用户既没有在页面生成命盘，也没有保存过八字档案。",
      "请先说明这一点，并提示用户可以在左侧填入出生资料生成报告，或保存为常用八字后再来提问。",
    );
  }
  if (extraText) {
    system.push("", "【其他已采集到的模块数据】", extraText);
  }
  if (siteText) {
    system.push("", "【站点信息】", siteText);
  }
  return [{ role: "system", content: system.join("\n") }, ...messages];
}

/** 从 DeepSeek 返回结构里取出正文。 */
function pickReply(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const rec = payload as Record<string, unknown>;
  const choices = rec.choices as Array<Record<string, unknown>> | undefined;
  const choice = choices?.[0];
  if (choice) {
    const message = choice.message as Record<string, unknown> | undefined;
    if (message && typeof message.content === "string") return message.content;
    if (typeof choice.text === "string") return choice.text;
  }
  if (typeof rec.output_text === "string") return rec.output_text;
  return "";
}

Deno.serve(async (request: Request): Promise<Response> => {
  const origin = request.headers.get("origin") ?? "";
  const cors = corsHeaders(origin);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors ?? {} });
  }

  if (request.method !== "POST") {
    return json({ error: "只支持 POST 请求" }, 405, cors);
  }

  if (!cors) {
    // 来源不在白名单：不回 CORS 头，同时明确拒绝
    return json({ error: "该来源未被允许访问" }, 403, null);
  }

  const apiKey = (Deno.env.get("DEEPSEEK_API_KEY") ?? "").trim();
  if (!apiKey) {
    console.error("[ai-fate-chat] DEEPSEEK_API_KEY 未配置");
    return json({ error: "服务端尚未配置模型密钥，请联系管理员" }, 500, cors);
  }

  const rawBody = await request.text();
  if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
    return json({ error: "请求内容过大" }, 413, cors);
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody || "{}") as Record<string, unknown>;
  } catch {
    return json({ error: "请求体不是合法 JSON" }, 400, cors);
  }

  const messages = sanitizeMessages(payload.messages);
  if (!messages.length) {
    return json({ error: "缺少用户消息" }, 400, cors);
  }

  let chartText = typeof payload.chart === "string" ? payload.chart.trim() : "";
  if (chartText.length > MAX_CHART_CHARS) chartText = chartText.slice(0, MAX_CHART_CHARS);

  // 站点信息由前端传入（页面上的公开事实），限制长度防止被塞进超长内容
  let siteText = typeof payload.site === "string" ? payload.site.trim() : "";
  if (siteText.length > MAX_SITE_CHARS) siteText = siteText.slice(0, MAX_SITE_CHARS);

  // 奇门/数字等补充模块，同样限制长度
  let extraText = typeof payload.extra === "string" ? payload.extra.trim() : "";
  if (extraText.length > MAX_EXTRA_CHARS) extraText = extraText.slice(0, MAX_EXTRA_CHARS);

  const body = {
    model: modelName(),
    messages: buildUpstreamMessages(chartText, siteText, extraText, messages, payload.mode === "general"),
    temperature: 0.8,
    max_tokens: 900,
    stream: false,
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  const targetUrl = upstreamUrl();

  try {
    const upstream = await fetch(targetUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const text = await upstream.text();

    if (!upstream.ok) {
      // 服务端记录状态码与截断后的上游信息，便于排查；不回传密钥相关内容
      console.error("[ai-fate-chat] 上游错误", upstream.status, text.slice(0, 500));
      let hint = "模型服务暂时不可用";
      if (upstream.status === 401 || upstream.status === 403) {
        hint = "模型密钥无效或已过期，请管理员检查配置";
      } else if (upstream.status === 429) {
        hint = "请求太频繁，请稍后再试";
      } else if (upstream.status === 402) {
        hint = "模型账户余额不足，请管理员充值";
      }
      return json({ error: hint }, 502, cors);
    }

    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      console.error("[ai-fate-chat] 上游返回非 JSON", text.slice(0, 300));
      return json({ error: "模型返回格式异常" }, 502, cors);
    }

    const reply = pickReply(data).trim();
    if (!reply) {
      return json({ error: "模型没有返回内容，请重试" }, 502, cors);
    }

    const usage = (data as Record<string, unknown>).usage ?? null;
    const model = (data as Record<string, unknown>).model ?? modelName();
    return json({ reply, model, usage }, 200, cors);
  } catch (err) {
    const aborted = err instanceof Error && (err.name === "AbortError" || err.message.includes("abort"));
    console.error("[ai-fate-chat] 调用失败", aborted ? "timeout" : String(err));
    return json({ error: aborted ? "模型响应超时，请重试" : "调用模型失败" }, 504, cors);
  } finally {
    clearTimeout(timer);
  }
});
