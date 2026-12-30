import { BusinessError } from './business-core.js';

export function cloudConfiguration(endpoint, model, key) {
  let url;
  try {
    url = new URL(endpoint.trim());
  } catch {
    throw new BusinessError('请输入有效的模型 API 地址。');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new BusinessError('模型 API 地址需要是独立的 HTTPS 地址。');
  }
  if (!model.trim() || !key.trim()) throw new BusinessError('请填写模型名称和 API Key。');
  const path = url.pathname.replace(/\/+$/, '');
  url.pathname = path.endsWith('/chat/completions') ? path : path + '/chat/completions';
  return { endpoint: url.href, model: model.trim(), key: key.trim() };
}

function toCloudMessage(message) {
  const { role, content } = message;
  if (role === 'tool') return { role, content, tool_call_id: message.tool_call_id };
  if (!message.tool_calls?.length) return { role, content };
  return {
    role,
    content: content || null,
    tool_calls: message.tool_calls.map((call) => ({
      id: call.id,
      type: 'function',
      function: { name: call.function.name, arguments: JSON.stringify(call.function.arguments) },
    })),
  };
}

export async function cloudChat(config, messages, signal, tools) {
  let response;
  try {
    response = await fetch(config.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.key },
      body: JSON.stringify({
        model: config.model, messages: messages.map(toCloudMessage), tools, temperature: 0,
        max_tokens: 768, stream: false,
        ...(new URL(config.endpoint).hostname === 'api.deepseek.com' && { thinking: { type: 'disabled' } }),
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(50_000)]),
      redirect: 'error',
    });
  } catch (error) {
    if (signal.aborted) throw error;
    if (error.name === 'TimeoutError') throw new BusinessError('云模型响应超时，可以重试。');
    throw new BusinessError('无法从浏览器连接模型。请检查网络，确认 API 支持当前网页来源的跨域请求。');
  }
  if ([401, 403].includes(response.status)) throw new BusinessError('模型服务拒绝访问，请检查 API Key 和模型权限。');
  if ([402, 429].includes(response.status)) throw new BusinessError('模型服务余额或调用额度不足。');
  if (!response.ok) throw new BusinessError('模型请求失败（HTTP ' + response.status + '），请检查模型名称及工具调用支持。');
  const payload = await response.json();
  const message = payload.choices?.[0]?.message;
  if (message?.role !== 'assistant') throw new BusinessError('云模型返回格式异常。');
  return {
    role: 'assistant',
    content: typeof message.content === 'string' ? message.content : '',
    tool_calls: (message.tool_calls || []).map((call) => {
      let args = call.function?.arguments;
      if (typeof args === 'string') {
        try { args = JSON.parse(args); } catch { args = null; }
      }
      if (!call.id || !call.function?.name) throw new BusinessError('云模型返回了不完整的工具调用。');
      return { id: call.id, function: { name: call.function.name, arguments: args } };
    }),
  };
}
