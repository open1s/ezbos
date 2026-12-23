# @open1s/ezbos

Simple BrainOS - Easy wrapper for [@open1s/jsbos](https://www.npmjs.com/package/@open1s/jsbos). Build AI agents with tools, hooks, plugins, MCP, skills, and messaging.

This release tracks `@open1s/jsbos` 4.1.49. Every run-shape option and agent
capability that 4.1.27 added stays reachable from ezbos, the 4.1.36 request
hygiene and 4.1.48's run safety (finite execution budget, deterministic loop
detection and bounded recovery) run underneath unchanged code, and 4.1.39's
`MODEL.md` workspace tune is steerable from ezbos: `workspaceRoot`
(constructor option, `withWorkspaceRoot()`, or a `BrainOS`-level default) names
the workspace whose `MODEL.md` tunes an agent's sampling. The rate limiter also
gained `rateLimitRetryBackoffSecs` and `rateLimitAutoWait`, both exposed
through `withResilience()`.

## Install

```bash
npm install @open1s/ezbos
```

## Quick Start

```ts
import { BrainOS, defineTool } from '@open1s/ezbos';
import { z } from 'zod';

const brain = new BrainOS();
await brain.start();

const addTool = defineTool({
  name: 'add',
  description: 'Add two numbers',
  parameters: z.object({ a: z.number(), b: z.number() }),
  execute: ({ a, b }) => String(a + b),
});

const agent = await brain
  .agent('assistant')
  .withTools(addTool)
  .withSystemPrompt('You are a helpful assistant.')
  .start();

console.log(await agent.ask('What is 5 + 3?'));

await agent.close();
await brain.stop();
```

## Configuration

BrainOS loads bos TOML configuration from the standard locations on `start()`.
Sources merge in order — later files override earlier ones:

1. `/etc/bos/conf`
2. `~/.bos/conf`
3. `~/.config/bos/conf`
4. `./bos/conf` (current working directory — wins)

Example `bos/conf/config.toml`:

```toml
[global_model]
model = "nvidia/meta/llama-3.1-8b-instruct"
base_url = "https://integrate.api.nvidia.com/v1"
api_key = "your-key"
api_mode = "chat"          # or "responses"
reasoning_effort = "high"
```

This repository ships its own [`bos/conf/config.toml`](bos/conf/config.toml)
so the bundled examples run against a local Ollama server out of the box.

Option precedence for every agent:

```
per-agent options > BrainOS-level options > config file > built-in defaults
```

You can also pass options directly:

```ts
const brain = new BrainOS({
  model: 'nvidia/meta/llama-3.1-8b-instruct',
  baseUrl: 'https://integrate.api.nvidia.com/v1',
  apiKey: 'nvapi-xxx',
  apiMode: 'responses',
  reasoningEffort: 'high',
});
await brain.start();
```

## Agent Builder

Fluent builder for creating agents. camelCase names (`withModel`) are
preferred; the original `with_snake_case` names (`with_model`) keep working
for backwards compatibility.

```ts
const agent = brain.agent('name')
  .withSystemPrompt('You are helpful.')
  .withModel('nvidia/meta/llama-3.1-8b-instruct')
  .withBaseUrl('https://integrate.api.nvidia.com/v1')
  .withApiKey('your-key')
  .withTemperature(0.7)
  .withTimeout(120)
  .withMaxTokens(4096)
  .withApiMode('responses') // 'chat' (default) or 'responses'
  .withReasoningEffort('high') // e.g. 'low' | 'medium' | 'high'
  .withMaxRetries(3)             // retries after the first transient failure
  .withMaxSteps(12)              // ReAct step ceiling
  .withToolOutputCap(32_000)     // most text one tool result may add
  .withParallelToolCalls()       // run one response's tool calls concurrently
  .withWebSearch()               // offer the provider's hosted web-search tool
  .withContextBudget(96_000)     // mid-turn compaction ceiling (0 disables)
  .withSkillCatalogue()          // advertise skills instead of find_skill
  .withFallback('https://backup.example/v1', 'vendor/model', 'backup-key')
  .withTools(tool1, tool2)
  .withHooks(hook1, hook2)
  .withPlugins(plugin1)
  .withMcpProcess('fs', 'npx', ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'])
  .withMcpHttp('math', 'http://127.0.0.1:8000/mcp')
  .withSkillsDir('./skills')
  .withSkills({ name: 'Code Review', content: '...' })
  .withResilience({ circuitBreakerMaxFailures: 3, rateLimitCapacity: 5 });

const started = await agent.start();
```

## Run Shape

jsbos 4.1.27 added run-shape options; ezbos exposes each as a builder method
(camelCase) and as a constructor option, so `brain.agent(name, { ... })` can
set them too.

| Method | Config field | Effect |
|--------|--------------|--------|
| `withMaxRetries(n)` | `maxRetries` | Retries after the first transient provider failure (`0` = no retries) |
| `withMaxSteps(n)` | `maxSteps` | ReAct step ceiling for one run |
| `withPersonaComplete(flag?)` | `personaComplete` | The system prompt is the whole prompt (no engine guidance appended) |
| `withCompactionInputTokens(n)` | `compactionInputTokens` | Token ceiling for one compaction (summarizer) request |
| `withToolOutputCap(n)` | `toolOutputCap` | Most text one tool result may add to the context (`0` = default) |
| `withParallelToolCalls(flag?)` | `parallelToolCalls` | Run one response's tool calls concurrently |
| `withWebSearch(flag?)` | `webSearch` | Offer the model the provider's hosted web-search tool |
| `withContextBudget(n)` | `contextBudget` | Send-side history ceiling for mid-turn compaction (`0` disables) |
| `withSkillCatalogue(flag?)` | `skillCatalogue` | Advertise skills as a catalogue instead of searching them |
| `withFallback(baseUrl, model, apiKey?)` | `fallbacks[]` | Alternate endpoint tried in order when the primary fails |
| `withWorkspaceRoot(root)` | `workspaceRoot` | Workspace whose `MODEL.md` tunes this agent's sampling (jsbos 4.1.39) |

```ts
const agent = brain.agent('resilient', {
  maxRetries: 1,
  maxSteps: 8,
  toolOutputCap: 16_000,
  parallelToolCalls: true,
});
```

### MODEL.md Workspace Tune (jsbos 4.1.39)

A workspace's `MODEL.md` frontmatter can tune sampling — `temperature`,
`max_tokens`, `reasoning_effort`, `api_mode` — over the settings files for
every turn in that workspace. It never picks a model or an endpoint. Name the
workspace and the tune applies; omit it and the settings alone decide:

```ts
const agent = brain.agent('tuned', { workspaceRoot: '/path/to/workspace' });
// or: brain.agent('tuned').withWorkspaceRoot('/path/to/workspace');
// or once for every agent: new BrainOS({ workspaceRoot: '/path/to/workspace' });
```

## Request Hygiene (jsbos 4.1.36)

jsbos 4.1.36 makes a request carry less of what the conversation already holds.
Nothing here is opt-in: the array a turn offers is rebuilt on every step, and
each pass below runs by itself.

| Pass | What it does |
|------|--------------|
| Discovery ageing | A `find_tool` definition the model never called expires after 300 s; a name the conversation has stopped using is withheld once the request passes the mid-turn ceiling. Either way the tool stays registered and stays callable. |
| Result folding | A byte-identical tool result repeated later keeps its newest body verbatim; every older copy becomes one line naming the tool and the turn that holds it, so each `tool_call_id` stays paired. |
| Skill ageing | A loaded skill body unused for 8 user turns keeps its framing and place, and its interior becomes one line naming the skill and the `load_skill` call that restores it. |
| Context dedup | A context block injected twice in one turn, and the same per-turn slot across turns (runtime snapshot, time context, instructions), is placed once. |

So the offer can be smaller than the registry. Ask for either side, or for the
difference:

```ts
agent.tools;                    // ['echo', 'secret', ...]
agent.toolDefinitions();        // every registered definition, each with `deferred`
agent.modelToolDefinitions();   // what the next request advertises
agent.withheldTools();          // ['secret'] — registered, not advertised
```

A withheld tool is not removed: it is missing from the advertised array, still
callable by name, and returns to the array when it is called.
`withContextBudget(n)` arms the ceiling-based passes (aged definitions, aged
skill bodies); folding, the 300 s discovery clock and context dedup need no
setting.

## Planning, Steering and Deferral

`withPlanTool()` registers the `update_plan` tool so the model keeps a working
plan; a running agent reads and edits it with `planItems()`, `setPlan()`,
`clearPlan()` and `addPlanTool()`.

```ts
const started = await brain.agent('planner').withPlanTool().start();
console.log(started.planItems()); // [{ text, status }]
started.setPlan([{ text: 'read the failing test', status: 'pending' }]);
// Plain strings are accepted too; they become `pending` items.
started.setPlan(['read the failing test', 'fix it', { text: 'ship', status: 'completed' }]);
```

`status` is one of `pending`, `in_progress` or `completed` and defaults to
`pending`. ezbos normalizes the items, so a bare string never reaches jsbos's
strict `PlanItem` decoder.

A turn can be steered mid-run, and tools can be kept out of the advertised
array while staying callable:

```ts
started.steer('also check the changelog', /* ticket */ 1);
console.log(started.steerDepth());            // queued steers
started.takeUndeliveredSteers();              // recall what no step consumed

brain.agent('quiet')
  .deferTool('internal_debug')
  .deferToolPrefix('mcp__')
  .start()
  .then((a) => {
    a.isDeferredTool('internal_debug'); // true — still callable by name
    a.hasDeferredTools();               // true
    a.withheldTools();                  // ['internal_debug', ...] — not advertised
  });
```

## Live Additions

A running turn sees live tools, prompt sections and skills without a restart.

```ts
await started.addLiveTool(defineTool({ /* ... */ }));
started.removeLiveTools(['my_tool']);

started.addLivePromptSection('Workspace rules: ...');
started.removeLivePromptSection('Workspace rules: ...');

started.registerSkill('reviewer', 'Code review', 'Be thorough.');
started.addLiveSkill('api', 'API design', 'Follow REST.');
started.addLiveSkillsFromDir('./skills');
started.listSkills();
started.removeSkillsByNames(['reviewer']);
```

Builder-side equivalents register before the first turn:
`registerSkill(name, description, content, path?)` and
`withPromptSection(section)`.

## Memory

Attach a lexical memory store (`Memory` from jsbos) and the agent recalls
matching items into the prompt. With `autoRemember`, every prompt/answer pair
is stored after the call.

```ts
import { BrainOS, Memory } from '@open1s/ezbos';

const memory = new Memory();
memory.add('Deploys run on Fridays');

const agent = await brain.agent('assistant')
  .withMemory(memory, { limit: 5, autoRemember: true })
  .start();

await agent.ask('When do deploys run?'); // recalled block is prepended
agent.recall('deploys');
agent.remember('A new fact');
agent.forget(id);
agent.forgetAll();
```

`withMemory`, `remember`, `recall`, `recalledContext`, `forget` and
`forgetAll` exist on both the builder and the started agent.

## Goal, Jobs and Bash Tools

```ts
import { Goal, GoalStore, JobRegistry } from '@open1s/ezbos';

const jobs = new JobRegistry();
const goal = Goal.create('Ship the 4.1.27 update', 5);
const agent = await brain.agent('worker')
  .withGoalTools(new GoalStore(goal)) // get_goal / update_goal
  .withJobTools(jobs, 'session-1')    // job_output / job_kill
  .withBash('bash', process.cwd(), jobs, 'session-1')
  .start();
```

The started agent exposes the same registrations directly —
`addGoalTools(store)`, `addJobTools(jobs, session)`, `addBashTool(name?,
workspaceRoot?, jobs?, session?)`.

## Multimodal Content

Send images, audio, and other binary content alongside text.

```ts
import { Content, ContentPart, Binary } from '@open1s/ezbos';

// Text only
const textContent = Content.text('What is 2 + 2?');

// Single image (URL)
const imageContent = Content.image('https://example.com/photo.jpg');

// Audio from base64 data
const audioContent = Content.audio(base64Data, 'mp3');

// Multi-part: text + image
const multiContent = Content.parts([
  ContentPart.text('Describe this image'),
  ContentPart.image('https://example.com/photo.jpg'),
]);

// Local backends (e.g. Ollama) reject remote image URLs — download once
// and send the image as a base64 data URL that every backend accepts:
import { fetchImageAsDataUrl } from '@open1s/ezbos';
const localImage = await fetchImageAsDataUrl('https://example.com/photo.jpg');
const localContent = Content.parts([
  ContentPart.text('Describe this image'),
  ContentPart.image(localImage),
]);

// Pass to any LLM method
const result = await agent.ask(multiContent);
await agent.stream(multiContent, (token) => {
  if (token.type === 'Text') process.stdout.write(token.text);
});
```

### Content API

| Method | Description |
|--------|-------------|
| `Content.text(text)` | Simple text content |
| `Content.image(url, name?)` | Single image (URL) |
| `Content.audio(data, format)` | Single audio (base64) |
| `Content.audioUrl(url, format)` | Single audio (URL) |
| `Content.parts([...])` | Multi-part content |

Top-level shorthands (same functions): `text(...)`, `image(...)`, `parts(...)` —
`import { text, image, parts } from '@open1s/ezbos'`.

### ContentPart API

| Method | Description |
|--------|-------------|
| `ContentPart.text(text)` | Create text part |
| `ContentPart.image(url, name?)` | Create image part |
| `ContentPart.audio(data, format)` | Create audio part (base64) |
| `ContentPart.audioUrl(url, format)` | Create audio part (URL) |
| `ContentPart.binary(type, data, name?)` | Create binary part |

### Resilience

Configure circuit breaker and rate limiting:

```ts
agent.withResilience({
  circuitBreakerMaxFailures: 3,    // trip after 3 failures
  circuitBreakerCooldownSecs: 10,  // wait 10s before retry
  rateLimitCapacity: 5,            // allow 5 requests
  rateLimitWindowSecs: 60,         // per 60 seconds
  rateLimitMaxRetries: 3,          // retry 3 times when limited
  rateLimitRetryBackoffSecs: 2,    // backoff between rate-limit retries
  rateLimitAutoWait: true,         // wait automatically when rate limited
});
```

## Tools

Define tools the LLM can call.

### Typed Tool (zod)

The preferred way to define tools — the zod schema gives the LLM a JSON
Schema **and** validates arguments at runtime:

```ts
import { defineTool, ok } from '@open1s/ezbos';
import { z } from 'zod';

const getWeather = defineTool({
  name: 'get_weather',
  description: 'Get the weather for a city',
  parameters: z.object({
    city: z.string().describe('City name'),
    unit: z.enum(['c', 'f']).optional(),
  }),
  execute: async ({ city, unit }) => ok({ city, unit, temp: 21 }),
});
```

Invalid arguments are returned to the model as
`Error: tool "get_weather" received invalid arguments: ...`; thrown errors
as `Error: tool "get_weather" failed: ...`. The legacy builder form below
still works.

### Simple Tool

```ts
import { tool } from '@open1s/ezbos';

const add = tool('Add', 'Add two numbers', (args) => String(args.a + args.b));
```

### Tool Builder

For tools with schema and optional parameters:

```ts
import { defineTool, ok, err } from '@open1s/ezbos';

const greet = defineTool('Greet', 'Greet someone')
  .required('name', 'string', 'Name to greet')
  .param('language', 'string', 'Language code', 'en')
  .handle((args) => `Hello, ${args.name}!`);

const divide = defineTool('Divide', 'Divide two numbers')
  .required('n', 'number', 'Numerator')
  .required('d', 'number', 'Denominator')
  .handle((args) => {
    if (args.d === 0) return err('Division by zero');
    return ok(args.n / args.d);
  });
```

### Result Helpers

```ts
const success = ok({ value: 42 }, { cached: true });
const failure = err('Not found', { code: 404 });
```

**Note:** Tool callbacks may be `async` — promises are awaited before the result is returned to the model.

### Cancellation

Cancel a running tool invocation via the message bus. Mark a tool as cancelable and optionally provide a cancel handler:

```ts
import { defineTool, ok } from '@open1s/ezbos';

const slowOp = defineTool('slowOp', 'A slow operation (~7s)')
  .required('key', 'string', 'A key to process')
  .cancelable()
  .onCancel((callId) => {
    console.log(`slowOp cancelled: ${callId}`);
  })
  .handle(async (args) => {
    await new Promise((r) => setTimeout(r, 7000));
    return ok({ key: args.key, result: 'done' });
  });
```

To cancel a running tool, subscribe to lifecycle events and publish a cancel message:

```ts
const brain = new BrainOS();
await brain.start();

const agent = brain.agent('my-agent')
  .withTools(slowOp)
  .withSystemPrompt('Use slowOp with key "demo"');

const started = await agent.start();

const agentName = 'my-agent';
const eventsTopic = `agent/${agentName}/tool/events`;
const cancelTopic = `agent/${agentName}/tool/cancel`;

const sub = await brain.subscriber(eventsTopic);
const activeCallIds = [];
sub.runJson((data) => {
  const { call_id, tool, status } = data;
  if (status === 'started') activeCallIds.push(call_id);
});

const task = started.ask('Use slowOp with key "demo"');

// Wait for the tool to start, then cancel
for (let i = 0; i < 600; i++) {
  await new Promise((r) => setTimeout(r, 100));
  if (activeCallIds.length > 0) break;
}
if (activeCallIds[0]) {
  await brain.publish(cancelTopic, { call_id: activeCallIds[0] }, true);
}

await task;
await sub.stop();
await started.close();
await brain.stop();
```

**Lifecycle events** published by the engine on `agent/{name}/tool/events`:

| Status | Description |
|--------|-------------|
| `started` | Tool invocation began |
| `completed` | Tool completed successfully |
| `cancelled` | Tool was cancelled |
| `failed` | Tool invocation failed |

```json
{"call_id":"call-xxx","tool":"slowOp","status":"started","timestamp_ms":...}
```

**How it works:** The engine auto-subscribes to `agent/{name}/tool/cancel`. When a `{ "call_id": "..." }` message arrives, the engine cancels the running invocation and calls the `onCancel` handler you defined on the tool.

## Hooks

Intercept agent lifecycle events.

```ts
import { HookEvent, defineHook } from '@open1s/ezbos';

const logHook = defineHook(HookEvent.BeforeToolCall, (ctx) => {
  console.log('About to call:', ctx.data?.tool_name);
  return 'continue';  // or 'abort'
});

agent.withHooks(logHook);
```

Available events:

| Event | Description |
|-------|-------------|
| `BeforeToolCall` | Before a tool is invoked |
| `AfterToolCall` | After a tool returns |
| `BeforeLlmCall` | Before sending to LLM |
| `AfterLlmCall` | After receiving from LLM |
| `OnMessage` | On each message |
| `OnComplete` | When task completes |
| `OnError` | On error |

### Merge Hooks

```ts
import { mergeHooks } from '@open1s/ezbos';

const allHooks = mergeHooks(beforeHook, afterHook, beforeLlmHook);
agent.withHooks(allHooks);
```

## Plugins

Register plugins for LLM/tool lifecycle events.

### Plain Plugin

```ts
import { definePlugin } from '@open1s/ezbos';

const loggerPlugin = definePlugin({
  name: 'logger',
  on_llm_request: (req) => { console.log('LLM request:', req.model); return req; },
  on_llm_response: (resp) => { console.log('LLM response'); return resp; },
  on_tool_call: (call) => { console.log('Tool call:', call.name); return call; },
  on_tool_result: (result) => { console.log('Tool result'); return result; },
});

agent.withPlugins(loggerPlugin);
```

### Class-based Plugin

```ts
import { getPluginHandlers } from '@open1s/ezbos';

class MyPlugin {
  __pluginName = 'my-plugin';

  on_llm_request(req: any) { return req; }
  on_llm_response(resp: any) { return resp; }
  on_tool_call(call: any) { return call; }
  on_tool_result(result: any) { return result; }
}

const plugin = new MyPlugin();
const handlers = getPluginHandlers(plugin);
agent.withPlugins(plugin);
```

### Merge Plugins

```ts
import { mergePlugins } from '@open1s/ezbos';

const merged = mergePlugins(pluginA, pluginB);
agent.withPlugins(merged);
```

## MCP

Connect to MCP (Model Context Protocol) servers.

### Process-based

```ts
import { defineMcpProcess } from '@open1s/ezbos';

const config = defineMcpProcess('files', 'npx', [
  '-y', '@modelcontextprotocol/server-filesystem', '/tmp'
]);

agent.with_mcp_process('files', 'npx', [
  '-y', '@modelcontextprotocol/server-filesystem', '/tmp'
]);
```

A stdio server launched this way inherits the environment of the program that
started it, so a proxy, a region or a token it needs comes from `process.env`.
jsbos 4.1.36 can also bind an `env` map to a server in a settings file
(`[[agent.mcp_servers]]` with `env = { … }` inside the block that owns it), but
that file is read by the BSH runtime's own agent build: the jsbos JavaScript API
takes no environment argument, so an ezbos program sets the variables on its own
process before `start()`.

### HTTP-based

```ts
import { defineMcpHttp } from '@open1s/ezbos';

const config = defineMcpHttp('hello-mcp', 'http://127.0.0.1:8000/mcp');

agent.with_mcp_http('hello-mcp', 'http://127.0.0.1:8000/mcp');
```

### MCP Builder

```ts
import { McpBuilder } from '@open1s/ezbos';

const configs = new McpBuilder()
  .process('files', 'npx', ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'])
  .http('hello-mcp', 'http://127.0.0.1:8000/mcp')
  .build();
```

### List MCP Tools

```ts
const mcpTools = await started.listMcpTools();
console.log(`MCP tools available: ${mcpTools.length}`);
```

### MCP Status Callback

Get real-time notifications when each MCP server connects or fails. Useful for UI status updates.

```ts
const agent = brain.agent('my-agent', {
  onMcpStatus: (namespace, status, error) => {
    console.log(`[MCP] ${namespace}: ${status}`);
    // Update UI status indicator
  },
})
  .with_mcp_process('files', 'npx', ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'])
  .with_mcp_http('api', 'http://localhost:3000/mcp');

const started = await agent.start();
```

Callback parameters:
- `namespace` - MCP server name
- `status` - `'connected'` | `'failed'`
- `error` - error message string (only present when `status === 'failed'`)

The build continues even if an MCP server fails — use the callback to track which ones succeeded or failed.

Also works with `BrainOS.with()`:

```ts
const agent = await BrainOS.with('my-agent', {
  onMcpStatus: (ns, s, e) => { /* ... */ },
});
```

## Skills

Add domain-specific instructions to the system prompt.

### Define Skill

```ts
import { defineSkill } from '@open1s/ezbos';

const skill = defineSkill('math-expert', 'You are a math expert. Always show your work step by step.');
```

### Directory-based

Auto-discovers `SKILL.md` files in a directory:

```ts
agent.with_skills_dir('./skills');
```

Directory structure:
```
skills/
  code-review/
    SKILL.md
```

### Skills Builder

```ts
import { SkillsBuilder } from '@open1s/ezbos';

const built = new SkillsBuilder()
  .from_dir('./skills')
  .add('code-review', 'You are a code reviewer. Be thorough.')
  .add('api-design', 'You are an API designer. Follow REST best practices.')
  .build();
```

## Agent (Started)

The running agent instance.

### LLM Calls

```ts
// ReAct loop (tools + reasoning)
const result = await started.ask('What is 5 + 3?');

// ReAct with explicit task
const result2 = await started.react('Calculate the sum');

// Simple LLM call (no tools)
const result3 = await started.runSimple('Say hello');
```

All methods accept multimodal content (text, images, audio):

```ts
import { Content, ContentPart } from '@open1s/ezbos';

// Text + image
const content = Content.parts([
  ContentPart.text('What do you see?'),
  ContentPart.image('https://example.com/photo.jpg'),
]);
const result = await started.ask(content);

// Image only
const imageOnly = Content.image('https://example.com/photo.jpg');
await started.stream(imageOnly, (token) => {
  if (token.type === 'Text') process.stdout.write(token.text);
});
```

### Streaming

```ts
// Stream tokens
await started.stream('Task', (token) => {
  if (token.type === 'Text') process.stdout.write(token.text);
  if (token.type === 'ReasoningContent') process.stdout.write(token.text);
});

// Collect all tokens (also terminates when the stream errors)
const tokens = await started.streamCollect('Task');
const text = tokens.filter(t => t.text).map(t => t.text).join('');

// Async iteration (recommended): typed events, cancel via AbortSignal
const controller = new AbortController();
for await (const ev of started.streamEvents('Task', { signal: controller.signal })) {
  if (ev.type === 'token' && ev.token.type === 'Text') process.stdout.write(ev.token.text);
  if (ev.type === 'done') console.log('\nfinal:', ev.result);
  if (ev.type === 'error') throw new Error(ev.error);
}
```

### Session Management

```ts
// AI-powered compaction (replaces old messages with LLM summary)
await started.compactSession();

// Model-driven checkpoint now (null when there is nothing to fold)
const checkpoint = await started.compactNow();      // { replaced, before_tokens, after_tokens, summary }

// Save/restore
started.saveSession('./session.json');
started.restoreSession('./session.json');

// Clear
started.clearSession();

// Export/import as JSON
const json = started.exportSession();
started.importSession(json);
```

4.1.27 adds direct history access and an opaque session context:

```ts
started.messages;                       // the conversation as jsbos serializes it
started.addMessage('user', 'hello');    // append a turn
started.saveMessageLog('./log.json');   // messages only
started.restoreMessageLog('./log.json');

started.sessionContext = { tenant: 'acme' };
started.sessionContext;                 // carried over the bus
started.clearSessionContext();
```

### Lifecycle

`BrainOS.stop()` closes the bus — jsbos 4.1.27's `Bus.close()` shuts the
underlying Zenoh session and aborts running bus tasks, which is what lets a
finished process exit. Servers stop explicitly:

```ts
const q = await brain.queryable('math', (input) => String(Number(input) * 2));
await q.start();
// ...
await q.stop();      // QueryableServer.stop()
await rpc.stop();    // CallableServer.stop()

await agent.close(); // stop any in-flight run, release the agent
await brain.stop();  // close the bus
```

`agent.stop({ clearSession: true })` stops a run and optionally clears the
session; `agent.isRunning()` reports whether a run is in flight.

`start()` also waits out a transient borrow of the agent: jsbos refuses its
synchronous setters with `…: the agent is running` while any borrow is in
flight, including the short one the engine takes right after a JS-callback tool
is registered. A start that registers tools and then features would otherwise
fail intermittently; ezbos retries those registrations for up to two seconds and
rethrows anything that is not that refusal.

## jsbos Re-exports

An ezbos program never reaches into `@open1s/jsbos` for the pieces the wrappers
accept — these are exported from `@open1s/ezbos` too:

| Export | Used for |
|--------|----------|
| `Memory`, `withMemory` | lexical long-term memory (see [Memory](#memory)) |
| `Goal`, `GoalStore` | goal state behind `get_goal` / `update_goal` |
| `JobRegistry` | the job roster behind `job_output` / `job_kill` |
| `ToolDef`, `ToolRegistry` | native tool definitions and the registry |
| `SessionManager`, `Config`, `ConfigLoader`, `BusManager` | engine plumbing |
| `FerrisHost`, `FerrisHarness`, `FerrisManifest`, `FerrisManifestBuilder` | Rust extension hosting |
| `estimateTokens`, `renderTemplate` | token estimate and prompt templating |
| `jsbos` | the whole upstream namespace |

`version` and `initTracing` are re-exported as before.

### Metrics

```ts
const metrics = started.metrics;
console.log(metrics.llmCallCount);
console.log(metrics.toolInvocationCount);
console.log(metrics.totalWallTimeUs);

started.resetMetrics();
```

### Info

```ts
console.log(started.tools);    // ['Add', 'Greet']
console.log(started.config);   // { model, baseUrl, temperature, ... }

// What the next request advertises, and what it leaves out.
console.log(started.modelToolDefinitions());
console.log(started.withheldTools());   // registered but not advertised
```

## Errors

Every failure surfaced by the SDK is an `EzbosError` with a machine-readable
`code`, so you can branch without string-matching messages:

```ts
import { EzbosError, CancelledError, ToolExecutionError } from '@open1s/ezbos';

try {
  await agent.ask(task);
} catch (e) {
  if (e instanceof EzbosError && e.code === 'CANCELLED') return;
  throw e;
}
```

| Class | `code` | Raised when |
|-------|--------|-------------|
| `ConfigurationError` | `CONFIGURATION` | invalid SDK options or unconvertible zod schema |
| `InvalidArgumentsError` | `INVALID_ARGUMENTS` | tool arguments fail schema validation (also returned to the model) |
| `ToolExecutionError` | `TOOL_EXECUTION` | tool callback threw or returned a failure result |
| `StreamError` | `STREAM_ERROR` | stream/network failure |
| `CancelledError` | `CANCELLED` | run aborted via `AbortSignal` or `stop()` |
| `TimeoutError` | `TIMEOUT` | configured timeout exceeded |

## Messaging

Pub/sub, query, and RPC patterns via the message bus.

### Publisher / Subscriber

```ts
// Publisher
const pub = await brain.publisher('events');
await pub.text('Hello');
await pub.json({ event: 'click', x: 100 });

// Subscriber - recv with timeout
const sub = await brain.subscriber('events');
const msg = await sub.recv(3000);

// Subscriber - continuous processing
const sub2 = await brain.subscriber('events');
await sub2.run((msg) => console.log('Received:', msg));
await sub2.stop();
```

### Query / Queryable (request-response)

```ts
// Server
const server = await brain.queryable('math', (input) => {
  const n = parseInt(input);
  return String(n * n);
});
await server.start();
// ... serve, then release the subscription
await server.stop();

// Client
const client = await brain.query('math');
const response = await client.ask('21', 5000);  // "441"
```

### Caller / Callable (RPC)

```ts
// Server
const rpcServer = await brain.callable('add', (input) => {
  const [a, b] = input.split(',').map(Number);
  return String(a + b);
});
await rpcServer.start();

// Client
const rpcClient = await brain.caller('add');
const result = await rpcClient.call('10,20');  // "30"
```

## Quick Agent

One-liner to create and start an agent:

```ts
import { BrainOS } from '@open1s/ezbos';

const agent = await BrainOS.with('assistant', {
  model: 'nvidia/meta/llama-3.1-8b-instruct',
  apiKey: 'nvapi-xxx',
});
const result = await agent.ask('Hello');
await agent.close();
```

## Examples

| Example | Description |
|---------|-------------|
| `01-tools.ts` | Tool definitions (required/optional params), ok/err results, isErrorResult, error handling |
| `02-hooks.ts` | All 7 hook events, defineHook, mergeHooks, hook registry |
| `03-plugins.ts` | Plain plugins, class-based plugins, getPluginHandlers, mergePlugins |
| `04-mcp.ts` | Process-based MCP, HTTP MCP, McpBuilder, listMcpTools |
| `05-skills.ts` | defineSkill, SkillsBuilder, skill directories |
| `06-session.ts` | Multi-turn conversation, compactSession, save/restore, export/import |
| `07-agent-advanced.ts` | Streaming, streamCollect, metrics, resilience, config |
| `08-brainos-messaging.ts` | Query/Queryable, Caller/Callable, Publisher/Subscriber (recv + run) |
| `09-system-prompt.ts` | System prompt management and configuration |
| `10-multimodal.ts` | Multimodal content (images, audio), Content/ContentPart API |
| `11-cancel.ts` | Tool cancellation via message bus, lifecycle events, cancelable tool pattern |
| `12-jsbos-4.1.ts` | The 4.1 surface without a model call: builder knobs, memory, plan, goal/job tools, request hygiene (`withheldTools`), session context, teardown |

```bash
npm run example:tools
npm run example:hooks
npm run example:plugins
npm run example:mcp
npm run example:skills
npm run example:session
npm run example:agent
npm run example:messaging
npm run example:system-prompt
npm run example:multimodal
npm run example:cancel
npm run example:jsbos41
```

## License

MIT
