import { BusinessError, categories, periods, periodName } from './business-core.js';

const prompt = `你是中文校园志愿服务助手，操作的是本地虚构演示数据。
用 tools 查询真实业务结果，不能编造名额、活动、时长或报名状态。
报名分两步：先 search_events，再用返回的准确 id 调 prepare_registration。
用户明确要求代选时，按用户条件选择。用户说「最早」时选查询结果中时间最早的可报名活动。
用户没有说要报名时只查询。「报名」但未明确活动和选择规则、有多个候选时先询问。
「有空位」指 available=true。说「周末」时用 scope=weekend。说「图书馆」时用 keyword=图书馆。
统计用 summarize_hours，下载 CSV 要额外调用 export_hours_csv。默认统计上周。我的报名用 list_registrations。
工具返回空结果或错误时用中文解释，成功时简洁说明。模型不能确认报名。`;

const string = (description, values) => values
  ? { type: 'string', description, enum: values }
  : { type: 'string', description };
const tools = [
  ['search_events', '查活动、时间和剩余名额。报名之前必查。按开始时间升序。', {
    scope: string('周末用 weekend，任意近期用 upcoming', ['upcoming', 'weekend']),
    category: string('分类。没有分类限制时省略', categories),
    keyword: string('标题关键词。查图书馆活动用图书馆；没有关键词时省略'),
    available: { type: 'boolean', description: '只查有名额且未报名时传 true' },
  }, ['scope']],
  ['prepare_registration', '发起单个活动报名，生成需要用户操作的确认卡。不会报名。必须先查询。', {
    event_id: string('search_events 返回的活动 id'),
  }, ['event_id']],
  ['list_registrations', '查询已经确认的报名记录', {}, []],
  ['summarize_hours', '统计已完成的志愿服务时长与明细', {
    period: string('上周 last_week，全部 all', periods),
  }, ['period']],
  ['export_hours_csv', '生成志愿时长 CSV 的下载入口。需要先统计同一范围的时长。', {
    period: string('上周 last_week，全部 all', periods),
  }, ['period']],
].map(([name, description, properties, required]) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
}));
const schemas = new Map(tools.map(({ function: tool }) => [tool.name, tool.parameters]));

function validateArgs(name, args) {
  const schema = schemas.get(name);
  if (!schema) throw new BusinessError('未知工具。');
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new BusinessError('工具参数不是对象。');
  if (schema.required.some((field) => !Object.hasOwn(args, field))) throw new BusinessError('缺少工具参数。');
  for (const [key, value] of Object.entries(args)) {
    const field = Object.hasOwn(schema.properties, key) && schema.properties[key];
    if (!field || typeof value !== field.type || (field.enum && !field.enum.includes(value))) {
      throw new BusinessError('工具参数不符合要求：' + key);
    }
  }
}

async function chat(config, messages, signal) {
  let response;
  try {
    response = await fetch(new URL('/api/chat', config.ollamaUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.model, messages, tools, stream: false, think: false,
        options: { temperature: 0, presence_penalty: 0, num_ctx: 4096, num_predict: 280 },
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(55_000)]),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    if (error.name === 'TimeoutError') throw new BusinessError('模型响应超时，请重试。活动查询和手动报名仍可使用。');
    throw new BusinessError('无法连接 Ollama。请启动 Ollama，再重试 Agent。');
  }
  if (response.status === 404) throw new BusinessError('本地模型未找到。请运行 ollama pull ' + config.model + '。');
  if (!response.ok) throw new BusinessError('Ollama 请求失败（HTTP ' + response.status + '），请检查模型和服务。');
  const { message } = await response.json();
  if (!message || message.role !== 'assistant') throw new BusinessError('模型返回格式异常，请重试。');
  return message;
}

export async function runAgent({ text, business, config, emit, signal, modelChat = chat }) {
  const messages = [{ role: 'system', content: prompt }, { role: 'user', content: text }];
  const seenEvents = new Set();
  const summarized = new Set();
  let draft;
  let download;
  let callCount = 0;

  for (let turn = 0; turn < 6; turn += 1) {
    const answer = await modelChat(config, messages, signal, tools);
    const { tool_calls: calls = [], content = '' } = answer;
    if (!calls.length) {
      const reply = typeof content === 'string' && content.trim();
      return { reply: reply || '模型没有返回可读的结果，请重试。', download };
    }
    messages.push({ role: 'assistant', content, tool_calls: calls });
    for (const call of calls) {
      signal.throwIfAborted();
      callCount += 1;
      if (callCount > 10) throw new BusinessError('达到本轮工具调用次数上限，请缩小请求范围。');
      const { name, arguments: args } = call.function ?? {};
      const toolName = typeof name === 'string' ? name.slice(0, 80) : 'unknown';
      let result;
      try {
        validateArgs(name, args);
        if (name === 'search_events') {
          const events = business.search(args);
          result = events.map(({ id, title, start_at, minutes, place, remaining, registered }) =>
            ({ id, title, start_at, minutes, place, remaining, registered }));
          events.forEach((event) => seenEvents.add(event.id));
        }
        if (name === 'prepare_registration') {
          if (!seenEvents.has(args.event_id)) throw new BusinessError('请先搜索该活动，再用返回的编号发起报名。');
          if (draft) throw new BusinessError('每轮最多可发起一张报名确认卡。');
          draft = business.propose(args.event_id);
          result = { status: '待确认', event: draft.event.title, start_at: draft.event.start_at };
        }
        if (name === 'list_registrations') result = business.registrations();
        if (name === 'summarize_hours') {
          result = business.hours(args.period);
          summarized.add(args.period);
        }
        if (name === 'export_hours_csv') {
          if (!summarized.has(args.period)) throw new BusinessError('请先统计同一范围的志愿时长。');
          download = { label: '下载' + periodName[args.period] + '时长 CSV', href: '/api/hours.csv?period=' + args.period };
          result = { status: '可下载', period: args.period };
        }
      } catch (error) {
        if (!(error instanceof BusinessError)) throw error;
        result = { error: error.message };
      }
      emit({ type: 'tool', name: toolName, args, result });
      messages.push({ role: 'tool', tool_name: toolName, tool_call_id: call.id, content: JSON.stringify(result) });
    }
    if (draft) {
      const reply = '已为「' + draft.event.title + '」生成报名确认卡。请核对活动时间与地点，再点击确认报名。';
      return { reply, draft, download };
    }
  }
  throw new BusinessError('模型未能在规定轮数内完成操作，请试着把任务拆成两次。');
}
