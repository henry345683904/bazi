# AI 运势助手 · 部署说明

首页右下角的可拖动聊天泡泡，点击后可以就命主的八字命盘向 AI 提问。
模型用 DeepSeek，**密钥只存放在 Supabase，不会出现在网页里**。

## 文件构成

| 文件 | 作用 |
|---|---|
| `ai-fate-chat.js` | 前端：气泡拖动、聊天面板、读取命盘、调用后端 |
| `supabase/functions/ai-fate-chat/index.ts` | 后端：持有密钥，转发请求给 DeepSeek |
| `supabase/config.toml` | 声明该函数 `verify_jwt = false` |
| `bazi-fortune-optimized.html` | 引入了上面两个，并在页尾放了 `AI_FATE_CONFIG` |

## 为什么必须有后端

`myfate.nz` 是 GitHub Pages 公开静态站，页面源码任何人都能下载。
如果把 DeepSeek 的 key 写进前端，等于公开发布密钥，很快会被爬虫扫走并刷爆额度。
所以前端只跟自己的后端通信，密钥只存在于 Supabase 的环境变量中。

---

## 部署步骤

### 1. 登录 Supabase CLI

```bash
npx supabase login
```

会打开浏览器授权。成功后令牌存在本机 `~/.supabase/access-token`。

### 2. 确认目标项目

```bash
npx supabase projects list
```

八字网页代码里当前使用的是 `meczmbrjyutbishvtjjl`。
（注意：`README-GITHUB-PAGES.md` 里写的 `gxgeakhhqfhgcsgmmocj` 是早期方案，与代码不符。）

### 3. 配置模型密钥

> **本项目使用第三方中转**（`https://yuanyuaicloud.cn/v1`）。
> 若换成官方或其他中转，改环境变量即可，不用改代码。


在 Supabase Dashboard → **Project Settings → Edge Functions → Secrets** 添加：

```
DEEPSEEK_API_KEY       = sk-你的真实密钥（官方或第三方中转的都可以）
AI_UPSTREAM_BASE_URL   = https://yuanyuaicloud.cn/v1
AI_MODEL               = deepseek-v4-pro-0813
```

> **本项目实际用的是第三方中转**，所以 `AI_UPSTREAM_BASE_URL` 必须指向中转地址。
> 若换回 DeepSeek 官方，把它删掉即可，函数会自动回落到 `https://api.deepseek.com/v1`。

也可以用 CLI 一次设置：

```bash
npx supabase secrets set --project-ref meczmbrjyutbishvtjjl \
  DEEPSEEK_API_KEY=sk-xxx \
  AI_UPSTREAM_BASE_URL=https://yuanyuaicloud.cn/v1 \
  AI_MODEL=deepseek-v4-pro-0813
```

可选（默认已放行 `myfate.nz` 与 GitHub Pages 预览域名，一般不用配）：

```
AI_FATE_ALLOWED_ORIGIN = https://myfate.nz,https://henry345683904.github.io
```

> 密钥只在服务端读取，函数不会把它返回给客户端。

### 4. 部署函数

从仓库根目录执行：

```bash
npx supabase functions deploy ai-fate-chat --project-ref meczmbrjyutbishvtjjl
```

`supabase/config.toml` 已经声明 `verify_jwt = false`，前端匿名访客无需登录即可调用。

### 5. 验证函数已上线

```bash
curl -i -X OPTIONS "https://meczmbrjyutbishvtjjl.supabase.co/functions/v1/ai-fate-chat" \
  -H "Origin: https://myfate.nz" \
  -H "apikey: <你的 publishable key>"
```

应返回 `204` 且带 `Access-Control-Allow-Origin: https://myfate.nz`。

### 6. 在前端填上地址

编辑 `bazi-fortune-optimized.html` 末尾的配置：

```html
<script>
  window.AI_FATE_CONFIG = {
    endpoint: "https://meczmbrjyutbishvtjjl.supabase.co/functions/v1/ai-fate-chat",
    headers: {
      // Supabase 网关通常要求 apikey；这里用公开的 publishable/anon key，
      // 绝对不能填 service_role key。
      apikey: "<你的 publishable key>"
    },
    sendChart: true
  };
</script>
```

### 7. 推送发布

```bash
git add ai-fate-chat.js supabase/ bazi-fortune-optimized.html
git commit -m "Wire AI fate assistant to Supabase Edge Function"
git push origin main
```

GitHub Pages 会自动部署，稍等片刻刷新 `https://myfate.nz/` 即可。

---

## 安全设计

后端函数 `supabase/functions/ai-fate-chat/index.ts` 做了这些防护：

- **密钥不外泄**：只从 `Deno.env` 读取，响应体与错误信息都不含密钥
- **来源白名单**：只接受 `myfate.nz`、`www.myfate.nz`、GitHub Pages 预览域名与 localhost
- **防提示词注入**：客户端消息里的 `system` 角色一律丢弃，服务端规则不能被覆盖
- **输入限制**：请求体 ≤32KB、单条消息 ≤2000 字、最多 16 条历史、命盘摘要 ≤4000 字
- **超时控制**：上游 45 秒未响应即中止
- **错误脱敏**：401/402/429/超时分别给友好提示，不回传上游原文

## 本地验证

已用 Deno 对函数做过 28 项测试（CORS、注入防护、各类错误码、截断逻辑），全部通过。
重新运行：

```bash
deno run --allow-net --allow-env --allow-read --allow-import <测试脚本>
```

## 排错

| 现象 | 原因 |
|---|---|
| 聊天提示"后端尚未配置" | `AI_FATE_CONFIG.endpoint` 还是空的 |
| 提示"该来源未被允许访问" | 域名不在白名单，配 `AI_FATE_ALLOWED_ORIGIN` |
| 提示"模型密钥无效或已过期" | `DEEPSEEK_API_KEY` 填错或已作废 |
| 提示"服务端尚未配置模型密钥" | Secrets 里没加 `DEEPSEEK_API_KEY` |
| 浏览器控制台报 401 | 缺 `apikey` 请求头，见步骤 6 |
