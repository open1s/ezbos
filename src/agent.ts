import * as jsbos from '@open1s/jsbos';
import { jsbos as jsbosDefault, InternalToolDef } from './tool.js';
import { HookEvent, HookCallback, mergeHooks } from './hook.js';
import { PluginHandlers, mergePlugins } from './plugin.js';
import { SkillDef } from './skills.js';
import { Content } from './content.js';
import { CancelledError } from './errors.js';

export interface JsContent {
  type: string;
  text?: string;
  contentType?: string;
  url?: string;
  base64?: string;
  name?: string;
}

/**
 * A single event from {@link Agent.streamEvents}.
 *
 * - `token` — an incremental token/chunk from the model.
 * - `done`  — terminal; `result` is the final accumulated text.
 * - `error` — terminal; the stream failed. Exactly one terminal event is
 *   emitted per iteration.
 */
export type StreamEvent =
  | { type: 'token'; token: any }
  | { type: 'done'; result: string }
  | { type: 'error'; error: string };

export const DEFAULT_MODEL = 'nvidia/meta/llama-3.1-8b-instruct';
export const DEFAULT_BASE_URL = 'https://integrate.api.nvidia.com/v1';

export type McpStatusCallback = (namespace: string,type: 'process' | 'http',comm: string, status: 'connected' | 'failed', error?: string) => void;

/** One alternate endpoint tried in order when the primary LLM call fails (jsbos 4.1.27 `fallbacks`). */
export interface FallbackProvider {
  baseUrl: string;
  model: string;
  /** API key for the fallback endpoint (empty when it needs none). */
  apiKey?: string;
}

/** Native agent construction options (mirrors jsbos 4.1.27 AgentConfig). */
export interface AgentCreateConfig {
  name: string;
  model: string;
  baseUrl: string;
  apiKey?: string;
  systemPrompt: string;
  temperature: number;
  timeoutSecs: number;
  maxTokens?: number;
  /** Retries after the first attempt on a transient provider failure. */
  maxRetries?: number;
  /** Maximum ReAct steps. */
  maxSteps?: number;
  apiMode?: string;
  reasoningEffort?: string;
  /** Whether `systemPrompt` is the whole prompt (no appended guidance). */
  personaComplete?: boolean;
  /** Token ceiling for one compaction (summarizer) request. */
  compactionInputTokens?: number;
  /** The most text one tool result may add to the model context (0 = default). */
  toolOutputCap?: number;
  /** Run one response's tool calls concurrently. */
  parallelToolCalls?: boolean;
  /** Offer the model the provider's hosted web-search tool. */
  webSearch?: boolean;
  /** Send-side history ceiling for mid-turn compaction (0 disables it). */
  contextBudget?: number;
  /** Advertise skills as a catalogue instead of searching them. */
  skillCatalogue?: boolean;
  /** Alternate endpoints tried in order when the primary fails. */
  fallbacks?: FallbackProvider[];
  circuitBreakerMaxFailures?: number;
  circuitBreakerCooldownSecs?: number;
  rateLimitCapacity?: number;
  rateLimitWindowSecs?: number;
  rateLimitMaxRetries?: number;
  /** Retry backoff in seconds. */
  rateLimitRetryBackoffSecs?: number;
  /** Whether to wait automatically when rate limited. */
  rateLimitAutoWait?: boolean;
  /** Workspace root whose `MODEL.md` tune applies to this agent's sampling (jsbos 4.1.39). */
  workspaceRoot?: string;
}

/** Options accepted by {@link AgentBuilder} and {@link BrainOS.agent}. */
export interface AgentBuilderOptions {
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  systemPrompt?: string;
  temperature?: number;
  timeoutSecs?: number;
  maxTokens?: number;
  maxRetries?: number;
  maxSteps?: number;
  apiMode?: string;
  reasoningEffort?: string;
  personaComplete?: boolean;
  compactionInputTokens?: number;
  toolOutputCap?: number;
  parallelToolCalls?: boolean;
  webSearch?: boolean;
  contextBudget?: number;
  skillCatalogue?: boolean;
  fallbacks?: FallbackProvider[];
  circuitBreakerMaxFailures?: number;
  circuitBreakerCooldownSecs?: number;
  rateLimitCapacity?: number;
  rateLimitWindowSecs?: number;
  rateLimitMaxRetries?: number;
  rateLimitRetryBackoffSecs?: number;
  rateLimitAutoWait?: boolean;
  /** Workspace root whose `MODEL.md` tune applies to this agent's sampling (jsbos 4.1.39). */
  workspaceRoot?: string;
  onMcp?: McpStatusCallback;
  onMcpStatus?: McpStatusCallback;
  session?: any;
}

/** A recall-scoped memory store attached to an agent (see {@link AgentBuilder.withMemory}). */
export interface MemoryAttachment {
  store: any;
  /** How many items a recall returns (default 5). */
  limit: number;
  /** Only recall items whose metadata carries every one of these entries. */
  metadata: Record<string, any> | null;
  /** Store every prompt/answer pair after a call. */
  autoRemember: boolean;
}

/** One entry of the agent's working plan (jsbos `PlanItem`). */
export interface PlanItem {
  text: string;
  /** Defaults to `pending` when omitted. */
  status?: 'pending' | 'in_progress' | 'completed';
}

/**
 * Run one synchronous native setter, waiting out a transient borrow of the
 * agent.
 *
 * jsbos refuses its synchronous setters with "…: the agent is running" whenever
 * any borrow of the agent is in flight — not only during a run, but also during
 * the short borrow the engine takes right after `addTool()` registers a
 * JS-callback tool. A start that registers a tool and then registers features
 * hits that window intermittently, so the builder rides the refusal out instead
 * of failing a valid start.
 */
const AGENT_BORROWED = 'the agent is running';

async function whenWritable<T>(call: () => T, timeoutMs = 2000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return call();
    } catch (e: any) {
      const borrowed = typeof e?.message === 'string' && e.message.includes(AGENT_BORROWED);
      if (!borrowed || Date.now() >= deadline) throw e;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  }
}

export class AgentBuilder {
  private _inner: jsbos.Agent | null = null;
  private _tools: InternalToolDef[] = [];
  private _hooks: Array<{ event: HookEvent, callback: HookCallback }> = [];
  private _plugins: PluginHandlers[] = [];
  private _mcp: Array<{ type: 'process' | 'http', namespace: string, command?: string, args?: string[], url?: string }> = [];
  private _skillsDirs: string[] = [];
  private _inlineSkills: SkillDef[] = [];
  private _liveSkills: Array<{ name: string, description: string, content: string, path?: string | null }> = [];
  private _deferredTools: string[] = [];
  private _deferredPrefixes: string[] = [];
  private _promptSections: string[] = [];
  private _goalStores: any[] = [];
  private _jobRegistries: Array<{ jobs: any, session: string }> = [];
  private _bash: { name: string, workspaceRoot?: string | null, jobs?: any, session?: string | null } | null = null;
  private _planTool = false;
  private _memory: MemoryAttachment | null = null;
  private _onMcpStatus?: McpStatusCallback;
  private _session?: any;
  private _config: AgentCreateConfig;

  constructor(name: string, options: AgentBuilderOptions = {}) {
    this._config = {
      name,
      model: options.model || DEFAULT_MODEL,
      baseUrl: options.baseUrl || DEFAULT_BASE_URL,
      apiKey: options.apiKey ?? '',
      systemPrompt: options.systemPrompt || 'You are a helpful assistant.',
      temperature: options.temperature ?? 0.7,
      timeoutSecs: options.timeoutSecs || 120,
      maxTokens: options.maxTokens ?? 4096,
      maxRetries: options.maxRetries,
      maxSteps: options.maxSteps,
      apiMode: options.apiMode,
      reasoningEffort: options.reasoningEffort,
      personaComplete: options.personaComplete,
      compactionInputTokens: options.compactionInputTokens,
      toolOutputCap: options.toolOutputCap,
      parallelToolCalls: options.parallelToolCalls,
      webSearch: options.webSearch,
      contextBudget: options.contextBudget,
      skillCatalogue: options.skillCatalogue,
      fallbacks: options.fallbacks?.map((f) => ({
        baseUrl: f.baseUrl,
        model: f.model,
        apiKey: f.apiKey ?? '',
      })),
      circuitBreakerMaxFailures: options.circuitBreakerMaxFailures,
      circuitBreakerCooldownSecs: options.circuitBreakerCooldownSecs,
      rateLimitCapacity: options.rateLimitCapacity,
      rateLimitWindowSecs: options.rateLimitWindowSecs,
      rateLimitMaxRetries: options.rateLimitMaxRetries,
      rateLimitRetryBackoffSecs: options.rateLimitRetryBackoffSecs,
      rateLimitAutoWait: options.rateLimitAutoWait,
      workspaceRoot: options.workspaceRoot,
    };
    this._onMcpStatus = options.onMcp ?? options.onMcpStatus;
    this._session = options.session;
  }

  /**
   * Create the underlying native agent. `start()` calls this exactly once —
   * the final system prompt (base + inline skills) is already composed in
   * `config`. Overriding this is the supported test seam for injecting a
   * fake inner agent.
   */
  protected async createInner(config: AgentCreateConfig): Promise<jsbos.Agent> {
    if (this._session) {
      return jsbos.Agent.createWithBus(config as any, this._session);
    }
    return jsbos.Agent.create(config as any);
  }

  /** @deprecated Use {@link withModel}. */
  with_model(model: string): this {
    this._config.model = model;
    return this;
  }

  /** @deprecated Use {@link withBaseUrl}. */
  with_baseUrl(url: string): this {
    this._config.baseUrl = url;
    return this;
  }

  /** @deprecated Use {@link withApiKey}. */
  with_apiKey(key: string): this {
    this._config.apiKey = key;
    return this;
  }

  /** @deprecated Use {@link withSystemPrompt}. */
  with_systemPrompt(prompt: string): this {
    this._config.systemPrompt = prompt;
    return this;
  }

  /** @deprecated Use {@link withPrompt}. */
  with_prompt(prompt: string): this {
    return this.with_systemPrompt(prompt);
  }

  /** @deprecated Use {@link withTemperature}. */
  with_temperature(temp: number): this {
    this._config.temperature = temp;
    return this;
  }

  /** @deprecated Use {@link withTimeout}. */
  with_timeout(secs: number): this {
    this._config.timeoutSecs = secs;
    return this;
  }

  /** @deprecated Use {@link withMaxTokens}. */
  with_maxTokens(tokens: number): this {
    this._config.maxTokens = tokens;
    return this;
  }

  /** @deprecated Use {@link withApiMode}. */
  with_apiMode(mode: string): this {
    this._config.apiMode = mode;
    return this;
  }

  /** @deprecated Use {@link withReasoningEffort}. */
  with_reasoningEffort(effort: string): this {
    this._config.reasoningEffort = effort;
    return this;
  }

  /** @deprecated Use {@link withTools}. */
  with_tools(...tools: any[]): this {
    for (const t of tools) {
      if (t && typeof t === 'object' && 'name' in t && 'description' in t && 'callback' in t) {
        this._tools.push(t as InternalToolDef);
      } else if (typeof t === 'function' && (t as any).toolDef) {
        this._tools.push((t as any).toolDef);
      }
    }
    return this;
  }

  register(...tools: any[]): this {
    return this.with_tools(...tools);
  }

  // camelCase aliases (preferred). The with_snake_case names stay available
  // for backwards compatibility.
  withModel(model: string): this { return this.with_model(model); }
  withBaseUrl(url: string): this { return this.with_baseUrl(url); }
  withApiKey(key: string): this { return this.with_apiKey(key); }
  withSystemPrompt(prompt: string): this { return this.with_systemPrompt(prompt); }
  withPrompt(prompt: string): this { return this.with_prompt(prompt); }
  withTemperature(temp: number): this { return this.with_temperature(temp); }
  withTimeout(secs: number): this { return this.with_timeout(secs); }
  withMaxTokens(tokens: number): this { return this.with_maxTokens(tokens); }
  withApiMode(mode: string): this { return this.with_apiMode(mode); }
  withReasoningEffort(effort: string): this { return this.with_reasoningEffort(effort); }
  withTools(...tools: any[]): this { return this.with_tools(...tools); }
  withHooks(...sources: any[]): this { return this.with_hooks(...sources); }
  withPlugins(...sources: any[]): this { return this.with_plugins(...sources); }
  withMcpProcess(namespace: string, command: string, args: string[]): this {
    return this.with_mcp_process(namespace, command, args);
  }
  withMcpHttp(namespace: string, url: string): this { return this.with_mcp_http(namespace, url); }
  withSkillsDir(dirPath: string): this { return this.with_skills_dir(dirPath); }
  withSkills(...skills: SkillDef[]): this { return this.with_skills(...skills); }
  withResilience(opts: {
    circuitBreakerMaxFailures?: number;
    circuitBreakerCooldownSecs?: number;
    rateLimitCapacity?: number;
    rateLimitWindowSecs?: number;
    rateLimitMaxRetries?: number;
    rateLimitRetryBackoffSecs?: number;
    rateLimitAutoWait?: boolean;
  }): this { return this.with_resilience(opts); }

  // ---- jsbos 4.1.27 run-shape options --------------------------------

  /** Retries after the first attempt on a transient provider failure. */
  withMaxRetries(retries: number): this {
    this._config.maxRetries = retries;
    return this;
  }

  /** Maximum ReAct steps per run. */
  withMaxSteps(steps: number): this {
    this._config.maxSteps = steps;
    return this;
  }

  /** Treat the system prompt as the whole prompt (no appended engine guidance). */
  withPersonaComplete(complete = true): this {
    this._config.personaComplete = complete;
    return this;
  }

  /** Ceiling on the tokens one compaction (summarizer) request may read. */
  withCompactionInputTokens(tokens: number): this {
    this._config.compactionInputTokens = tokens;
    return this;
  }

  /** Ceiling on the text one tool result may add to the model context. */
  withToolOutputCap(bytes: number): this {
    this._config.toolOutputCap = bytes;
    return this;
  }

  /** Run one response's tool calls concurrently. */
  withParallelToolCalls(enabled = true): this {
    this._config.parallelToolCalls = enabled;
    return this;
  }

  /** Offer the model the provider's hosted web-search tool. */
  withWebSearch(enabled = true): this {
    this._config.webSearch = enabled;
    return this;
  }

  /** History ceiling for mid-turn compaction (0 disables it). */
  withContextBudget(tokens: number): this {
    this._config.contextBudget = tokens;
    return this;
  }

  /** Advertise skills as a catalogue instead of searching them on demand. */
  withSkillCatalogue(enabled = true): this {
    this._config.skillCatalogue = enabled;
    return this;
  }

  /**
   * Name the workspace root whose `MODEL.md` tunes this agent's sampling
   * (jsbos 4.1.39). Only sampling keys apply — a `MODEL.md` never picks a
   * model or an endpoint.
   */
  withWorkspaceRoot(root: string): this {
    this._config.workspaceRoot = root;
    return this;
  }

  /** Add one alternate endpoint tried in order when the primary fails. */
  withFallback(baseUrl: string, model: string, apiKey = ''): this {
    const fallbacks = this._config.fallbacks ?? (this._config.fallbacks = []);
    fallbacks.push({ baseUrl, model, apiKey });
    return this;
  }

  // ---- jsbos 4.1.27 agent features -----------------------------------

  /** Register the `update_plan` tool so the model can record its working plan. */
  withPlanTool(enabled = true): this {
    this._planTool = enabled;
    return this;
  }

  /** Keep `name` out of the advertised tool array (it stays callable). */
  deferTool(name: string): this {
    this._deferredTools.push(name);
    return this;
  }

  /** Keep every tool whose name starts with `prefix` out of the advertised array. */
  deferToolPrefix(prefix: string): this {
    this._deferredPrefixes.push(prefix);
    return this;
  }

  /** Append a prompt fragment that live turns see without a restart. */
  withPromptSection(section: string): this {
    this._promptSections.push(section);
    return this;
  }

  /** Register an inline skill with the engine (no `SKILL.md` file needed). */
  registerSkill(name: string, description: string, content: string, path?: string | null): this {
    this._liveSkills.push({ name, description, content, path });
    return this;
  }

  /** Register a sandboxed bash tool. */
  withBash(name = 'bash', workspaceRoot?: string | null, jobs?: any, session?: string | null): this {
    this._bash = { name, workspaceRoot, jobs, session };
    return this;
  }

  /** Register the `get_goal` / `update_goal` tools against `store`. */
  withGoalTools(store: any): this {
    this._goalStores.push(store);
    return this;
  }

  /** Register the `job_output` / `job_kill` tools against `jobs`. */
  withJobTools(jobs: any, session = 'default'): this {
    this._jobRegistries.push({ jobs, session });
    return this;
  }

  /**
   * Attach a lexical long-term memory store (see `Memory` in jsbos).
   *
   * With `autoRemember`, every prompt/answer pair is stored after a call;
   * recalled items are prepended to the prompt before each call.
   */
  withMemory(store: any, opts: { limit?: number, metadata?: Record<string, any> | null, autoRemember?: boolean } = {}): this {
    this._memory = {
      store,
      limit: opts.limit ?? 5,
      metadata: opts.metadata ?? null,
      autoRemember: opts.autoRemember ?? false,
    };
    return this;
  }

  /** Store `content` in the attached memory. */
  remember(content: string, metadata?: Record<string, any> | null): any {
    return this._memoryStore().add(content, metadata ?? null);
  }

  /** Remove one memory item by id. */
  forget(id: string): boolean {
    return this._memory ? this._memory.store.remove(id) : false;
  }

  /** Drop every memory item; false when there was none. */
  forgetAll(): boolean {
    if (!this._memory) return false;
    const hadItems = !this._memory.store.isEmpty();
    this._memory.store.clear();
    return hadItems;
  }

  /** Recall memory items matching `query`. */
  recall(query: string, limit = 5): any[] {
    if (!this._memory) return [];
    return this._memory.store.search(query, limit, this._memory.metadata);
  }

  /** The recalled-memory block for `query`, or null when nothing matched. */
  recalledContext(query: string, limit = 5): string | null {
    if (!this._memory) return null;
    return this._memory.store.recallBlock(query, limit, this._memory.metadata) || null;
  }

  private _memoryStore(): any {
    if (!this._memory) throw new Error('no memory store is attached');
    return this._memory.store;
  }

  /** @deprecated Use {@link withHooks}. */
  with_hooks(...sources: any[]): this {
    const merged = mergeHooks(...sources);
    this._hooks.push(...merged);
    return this;
  }

  /** @deprecated Use {@link withPlugins}. */
  with_plugins(...sources: any[]): this {
    const merged = mergePlugins(...sources);
    this._plugins.push(...merged);
    return this;
  }

  /** @deprecated Use {@link withMcpProcess}. */
  with_mcp_process(namespace: string, command: string, args: string[]): this {
    this._mcp.push({ type: 'process', namespace, command, args });
    return this;
  }

  /** @deprecated Use {@link withMcpHttp}. */
  with_mcp_http(namespace: string, url: string): this {
    this._mcp.push({ type: 'http', namespace, url });
    return this;
  }

  /** @deprecated Use {@link withSkillsDir}. */
  with_skills_dir(dirPath: string): this {
    this._skillsDirs.push(dirPath);
    return this;
  }

  /** @deprecated Use {@link withSkills}. */
  with_skills(...skills: SkillDef[]): this {
    this._inlineSkills.push(...skills);
    return this;
  }

  /** @deprecated Use {@link withResilience}. */
  with_resilience(opts: {
    circuitBreakerMaxFailures?: number;
    circuitBreakerCooldownSecs?: number;
    rateLimitCapacity?: number;
    rateLimitWindowSecs?: number;
    rateLimitMaxRetries?: number;
    rateLimitRetryBackoffSecs?: number;
    rateLimitAutoWait?: boolean;
  }): this {
    if (opts.circuitBreakerMaxFailures !== undefined) {
      this._config.circuitBreakerMaxFailures = opts.circuitBreakerMaxFailures;
    }
    if (opts.circuitBreakerCooldownSecs !== undefined) {
      this._config.circuitBreakerCooldownSecs = opts.circuitBreakerCooldownSecs;
    }
    if (opts.rateLimitCapacity !== undefined) {
      this._config.rateLimitCapacity = opts.rateLimitCapacity;
    }
    if (opts.rateLimitWindowSecs !== undefined) {
      this._config.rateLimitWindowSecs = opts.rateLimitWindowSecs;
    }
    if (opts.rateLimitMaxRetries !== undefined) {
      this._config.rateLimitMaxRetries = opts.rateLimitMaxRetries;
    }
    if (opts.rateLimitRetryBackoffSecs !== undefined) {
      this._config.rateLimitRetryBackoffSecs = opts.rateLimitRetryBackoffSecs;
    }
    if (opts.rateLimitAutoWait !== undefined) {
      this._config.rateLimitAutoWait = opts.rateLimitAutoWait;
    }
    return this;
  }

  async start(): Promise<Agent> {
    // Compose the final system prompt BEFORE creating the agent: inline skills
    // must be baked into the one and only agent instance, so the hooks,
    // plugins, MCP servers and skill dirs registered below can never be lost
    // to a prompt rebuild (the old rebuild path re-added tools only).
    let systemPrompt = this._config.systemPrompt || '';
    for (const skill of this._inlineSkills) {
      systemPrompt += `\n\n# Skill: ${skill.name}\n${skill.content}`;
    }
    this._config.systemPrompt = systemPrompt;

    this._inner = await this.createInner(this._config);

    for (const tool of this._tools) {
      await whenWritable(() =>
        this._inner!.addTool(
          tool.name,
          tool.description,
          JSON.stringify(tool.schema.properties || {}),
          JSON.stringify(tool.schema),
          (err: any, args: any) => {
            if (err) return String(err);
            try {
              return tool.callback(args);
            } catch (e: any) {
              return String(e);
            }
          },
          !!tool.cancelable,
          tool.cancelCallback
            ? (_err: any, callId: string) => tool.cancelCallback!(callId)
            : undefined
        )
      );
    }

    for (const { event, callback } of this._hooks) {
      this._inner.registerHook(event, async (e, ctx) => {
        if (e) return 'continue';
        return await callback(ctx);
      });
    }

    for (const plugin of this._plugins) {
      this._inner.registerPlugin(
        plugin.name || 'plugin',
        plugin.on_llm_request ? ((err: any, arg: any) => {
          if (err) return;
          return plugin.on_llm_request!(arg);
        }) : undefined,
        plugin.on_llm_response ? ((err: any, arg: any) => {
          if (err) return;
          return plugin.on_llm_response!(arg);
        }) : undefined,
        plugin.on_tool_call ? ((err: any, arg: any) => {
          if (err) return;
          return plugin.on_tool_call!(arg);
        }) : undefined,
        plugin.on_tool_result ? ((err: any, arg: any) => {
          if (err) return;
          return plugin.on_tool_result!(arg);
        }) : undefined
      );
    }

    for (const mcp of this._mcp) {
      let added = false;
      try {
        if (mcp.type === 'process' && mcp.command && mcp.args) {
          await this._inner.addMcpServer(mcp.namespace, mcp.command, mcp.args);
          added = true;
        } else if (mcp.type === 'http' && mcp.url) {
          await this._inner.addMcpServerHttp(mcp.namespace, mcp.url);
          added = true;
        }
        if (added) {
          this._onMcpStatus?.(mcp.namespace, mcp.type, mcp.type === 'process' ? mcp.command! : mcp.url!, 'connected');
        }
      } catch (err) {
        this._onMcpStatus?.(mcp.namespace, mcp.type, mcp.type === 'process' ? mcp.command! : mcp.url!, 'failed', String(err));
        console.warn(`[agent] MCP server "${mcp.namespace}" connection failed, skipping:`, err);
      }
    }

    for (const dir of this._skillsDirs) {
      await this._inner.registerSkillsFromDir(dir);
    }

    for (const skill of this._liveSkills) {
      await whenWritable(() =>
        this._inner!.registerSkill(skill.name, skill.description, skill.content, skill.path ?? null)
      );
    }

    for (const name of this._deferredTools) {
      await whenWritable(() => this._inner!.deferTool(name));
    }
    for (const prefix of this._deferredPrefixes) {
      await whenWritable(() => this._inner!.deferToolPrefix(prefix));
    }
    if (this._planTool) {
      await whenWritable(() => this._inner!.addPlanTool());
    }
    for (const section of this._promptSections) {
      await whenWritable(() => this._inner!.addLivePromptSection(section));
    }

    if (this._bash) {
      await this._inner.addBashTool(
        this._bash.name,
        this._bash.workspaceRoot ?? null,
        this._bash.jobs ?? null,
        this._bash.session ?? null
      );
    }
    for (const store of this._goalStores) {
      await whenWritable(() => this._inner!.addGoalTools(store));
    }
    for (const { jobs, session } of this._jobRegistries) {
      await whenWritable(() => this._inner!.addJobTools(jobs, session));
    }

    return new Agent(this._inner!, this._memory ?? undefined);
  }

  async ask(prompt: string | Array<JsContent>): Promise<string> {
    if (!this._inner) await this.start();
    const content = this._resolveContent(prompt);
    const reply = await this._inner!.react(this._applyMemory(prompt, content) as any);
    this._rememberExchange(prompt, reply);
    return reply;
  }

  async runSimple(prompt: string | Array<JsContent>): Promise<string> {
    if (!this._inner) await this.start();
    const content = this._resolveContent(prompt);
    const reply = await this._inner!.runSimple(this._applyMemory(prompt, content) as any);
    this._rememberExchange(prompt, reply);
    return reply;
  }

  async react(task: string | Array<JsContent>): Promise<string> {
    if (!this._inner) await this.start();
    const content = this._resolveContent(task);
    const reply = await this._inner!.react(this._applyMemory(task, content) as any);
    this._rememberExchange(task, reply);
    return reply;
  }

  async stop() {
    if (!this._inner) return;
    this._inner!.stop();
  }

  private _resolveContent(input: any): Array<JsContent> {
    if (input && typeof input === 'object' && input.constructor && input.constructor.name === 'Content') {
      if (input._text !== null && input._text !== undefined) {
        return [{ type: 'text', text: input._text }];
      }
      const parts = input.toJSON();
      if (!Array.isArray(parts)) return [{ type: 'text', text: typeof parts === 'string' ? parts : JSON.stringify(parts) }];
      return (parts as Array<any>).map((p: any) => {
        if (p.type === 'text') {
          return { type: 'text', text: p.text || '' };
        }
        const b = p.binary || {};
        const source = b.source || {};
        const result: JsContent = { type: 'binary', contentType: b.content_type || 'image/jpeg', name: b.name };
        if (source.url !== undefined) result.url = source.url;
        else if (source.base64 !== undefined) result.base64 = source.base64;
        else if (source.type === 'url') result.url = source.data;
        else if (source.type === 'base64') result.base64 = source.data;
        return result;
      });
    }
    if (typeof input === 'string') {
      return [{ type: 'text', text: input }];
    }
    if (Array.isArray(input)) {
      return input;
    }
    return [{ type: 'text', text: String(input) }];
  }

  private _applyMemory(prompt: any, content: Array<JsContent>): Array<JsContent> {
    return applyMemory(this._memory, prompt, content);
  }

  private _rememberExchange(prompt: any, reply: string): void {
    rememberExchange(this._memory, prompt, reply);
  }
}

/** Prepend the recalled-memory block to the first text part (jsbos `withMemory`). */
function applyMemory(
  memory: MemoryAttachment | undefined | null,
  prompt: any,
  content: Array<JsContent>
): Array<JsContent> {
  if (!memory || typeof prompt !== 'string') return content;
  const block = memory.store.recallBlock(prompt, memory.limit, memory.metadata);
  if (!block) return content;
  if (content.length > 0 && content[0].type === 'text') {
    return [{ ...content[0], text: block + '\n\n' + (content[0].text ?? '') }, ...content.slice(1)];
  }
  return content;
}

/** Store a prompt/answer pair when the memory was attached with `autoRemember`. */
function rememberExchange(
  memory: MemoryAttachment | undefined | null,
  prompt: any,
  reply: any
): void {
  if (!memory || !memory.autoRemember) return;
  if (typeof prompt !== 'string' || !prompt.trim()) return;
  if (typeof reply !== 'string' || !reply.trim()) return;
  memory.store.add('User: ' + prompt.trim() + '\nAssistant: ' + reply.trim().slice(0, 4000));
}

export class Agent {
  constructor(private _inner: jsbos.Agent, private _memory?: MemoryAttachment) {}

  private _resolveContent(input: any): Array<JsContent> {
    if (input && typeof input === 'object' && input.constructor && input.constructor.name === 'Content') {
      if (input._text !== null && input._text !== undefined) {
        return [{ type: 'text', text: input._text }];
      }
      const parts = input.toJSON();
      if (!Array.isArray(parts)) return [{ type: 'text', text: typeof parts === 'string' ? parts : JSON.stringify(parts) }];
      return (parts as Array<any>).map((p: any) => {
        if (p.type === 'text') {
          return { type: 'text', text: p.text || '' };
        }
        const b = p.binary || {};
        const source = b.source || {};
        const result: JsContent = { type: 'binary', contentType: b.content_type || 'image/jpeg', name: b.name };
        if (source.url !== undefined) result.url = source.url;
        else if (source.base64 !== undefined) result.base64 = source.base64;
        else if (source.type === 'url') result.url = source.data;
        else if (source.type === 'base64') result.base64 = source.data;
        return result;
      });
    }
    if (typeof input === 'string') {
      return [{ type: 'text', text: input }];
    }
    if (Array.isArray(input)) {
      return input;
    }
    return [{ type: 'text', text: String(input) }];
  }

  /**
   * Single-shot completion — NO tool loop (jsbos `runSimple`).
   * Use {@link ask} when the model should call registered tools.
   */
  async run(task: string | Array<JsContent>): Promise<string> {
    const content = this._resolveContent(task);
    const reply = await this._inner.runSimple(applyMemory(this._memory, task, content) as any);
    rememberExchange(this._memory, task, reply);
    return reply;
  }

  /**
   * ReAct loop WITH the registered tools — the main entry point (jsbos
   * `react`): the model may reason, call tools and iterate until done.
   */
  async ask(prompt: string | Array<JsContent>): Promise<string> {
    const content = this._resolveContent(prompt);
    const reply = await this._inner.react(applyMemory(this._memory, prompt, content) as any);
    rememberExchange(this._memory, prompt, reply);
    return reply;
  }

  async runSimple(prompt: string | Array<JsContent>): Promise<string> {
    const content = this._resolveContent(prompt);
    const reply = await this._inner.runSimple(applyMemory(this._memory, prompt, content) as any);
    rememberExchange(this._memory, prompt, reply);
    return reply;
  }

  async react(task: string | Array<JsContent>): Promise<string> {
    const content = this._resolveContent(task);
    const reply = await this._inner.react(applyMemory(this._memory, task, content) as any);
    rememberExchange(this._memory, task, reply);
    return reply;
  }

  async compactSession(): Promise<void> {
    const sessionJson = this._inner.getSessionJson();

    const compactedJson = await this.ask(`Compact this session JSON. Preserve all important context, facts, and decisions while removing redundant messages. Return ONLY valid JSON. Use exact role names: "System", "User", "Assistant", "AssistantToolCall", "ToolResult".\n\nSession JSON:\n${sessionJson}`);

    let cleaned = compactedJson.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();

    cleaned = cleaned.replace(/"user"/g, '"User"')
                     .replace(/"assistant"/g, '"Assistant"')
                     .replace(/"system"/g, '"System"')
                     .replace(/"toolresult"/g, '"ToolResult"')
                     .replace(/"assistanttoolcall"/g, '"AssistantToolCall"');

    this._inner.restoreSessionJson(cleaned);
  }

  /**
   * Ask the model to fold the session into a checkpoint now (jsbos 4.1.27
   * `compactNow`). Resolves to null when there is nothing worth folding.
   */
  compactNow(retainTokens = 0): Promise<any> {
    return this._inner.compactNow(retainTokens);
  }

  saveSession(path: string): void {
    this._inner.saveSession(path);
  }

  restoreSession(path: string): void {
    this._inner.restoreSessionFromFile(path);
  }

  clearSession(): void {
    this._inner.clearSession();
  }

  exportSession(): string {
    return this._inner.getSessionJson();
  }

  importSession(json: string): void {
    this._inner.restoreSessionJson(json);
  }

  /** The conversation history as jsbos serializes it. */
  get messages(): any {
    return this._inner.getMessages();
  }

  /** Append a role/content message to the conversation. */
  addMessage(role: string, content: string): this {
    this._inner.addMessage({ role, content });
    return this;
  }

  /** Persist the conversation (messages only) to `path`. */
  saveMessageLog(path: string): void {
    this._inner.saveMessageLog(path);
  }

  /** Load a conversation saved with {@link saveMessageLog}. */
  restoreMessageLog(path: string): void {
    this._inner.restoreMessageLog(path);
  }

  /** The opaque session context carried over the bus. */
  get sessionContext(): any {
    return this._inner.sessionContext();
  }

  set sessionContext(context: any) {
    this._inner.setSessionContext(context);
  }

  clearSessionContext(): void {
    this._inner.clearSessionContext();
  }

  stream(task: string | Array<JsContent>, onToken: (token: any) => void): Promise<string> {
    const content = this._resolveContent(task);
    return this._inner
      .stream(applyMemory(this._memory, task, content) as any, (err, token) => {
        if (err) {
          onToken({ type: 'Error', error: err.message });
        } else {
          onToken(token);
        }
      })
      .then((result) => {
        rememberExchange(this._memory, task, result);
        return result;
      });
  }

  /**
   * Stream the task as an async iterable — the modern, backpressure-friendly
   * alternative to callback streaming:
   * ```ts
   * for await (const ev of agent.streamEvents('Write a haiku')) {
   *   if (ev.type === 'token') process.stdout.write(ev.token.text ?? '');
   *   if (ev.type === 'error') throw new Error(ev.error);
   * }
   * ```
   *
   * The iterator always terminates with exactly one `done` or `error` event.
   * Pass `signal` to cancel mid-stream (calls `stop()` and ends iteration).
   */
  async *streamEvents(
    task: string | Array<JsContent>,
    opts?: { signal?: AbortSignal }
  ): AsyncGenerator<StreamEvent, void, void> {
    const queue: StreamEvent[] = [];
    let notify: (() => void) | null = null;
    let finished = false;
    let sawError = false;
    const wake = () => { const n = notify; notify = null; n?.(); };
    const push = (ev: StreamEvent) => { queue.push(ev); wake(); };

    if (opts?.signal?.aborted) throw new CancelledError('stream aborted before it started');
    const onAbort = () => { try { this._inner.stop(); } catch { /* already stopped */ } };
    opts?.signal?.addEventListener('abort', onAbort, { once: true });

    const content = this._resolveContent(task);
    const settled = this._inner
      .stream(applyMemory(this._memory, task, content) as any, (err, token) => {
        if (err) {
          sawError = true;
          push({ type: 'error', error: err.message });
        } else if (token && token.type !== 'Done') {
          push({ type: 'token', token });
        }
      })
      .then(
        (result) => {
          rememberExchange(this._memory, task, result);
          return { ok: true, result } as const;
        },
        (e) => ({ ok: false, error: e instanceof Error ? e.message : String(e) } as const)
      )
      .finally(() => { finished = true; wake(); });

    try {
      for (;;) {
        while (queue.length > 0) {
          const ev = queue.shift()!;
          yield ev;
          if (ev.type === 'error') return; // terminal: exactly one of done|error
        }
        if (finished) break;
        await new Promise<void>((r) => { notify = r; });
      }
      // Drain anything the callback pushed during the final wake, then emit
      // exactly one terminal event.
      while (queue.length > 0) {
        const ev = queue.shift()!;
        yield ev;
        if (ev.type === 'error') return;
      }
      const terminal = await settled;
      if (terminal.ok) {
        yield { type: 'done', result: terminal.result };
      } else if (!sawError) {
        yield { type: 'error', error: terminal.error };
      }
    } finally {
      opts?.signal?.removeEventListener('abort', onAbort);
    }
  }

  /**
   * Collect every stream token into an array. Terminates on stream
   * completion OR error (the underlying promise always settles).
   */
  async streamCollect(task: string | Array<JsContent>): Promise<any[]> {
    const tokens: any[] = [];
    await this.stream(task, (token) => {
      tokens.push(token);
    });
    return tokens;
  }

  get tools(): string[] {
    return this._inner.listTools();
  }

  get config(): any {
    return this._inner.config();
  }

  get inner(): jsbos.Agent {
    return this._inner;
  }

  async listMcpTools(): Promise<any[]> {
    return this._inner.listMcpTools();
  }

  /** List the resources one MCP namespace exposes. */
  async listMcpResources(namespace: string): Promise<any[]> {
    return this._inner.listMcpResources(namespace);
  }

  /** List prompts across every connected MCP server. */
  async listMcpPrompts(): Promise<any[]> {
    return this._inner.listMcpPrompts();
  }

  // ---- tools ---------------------------------------------------------

  /** Every registered tool as a full definition, including live and MCP tools. */
  toolDefinitions(): any {
    return this._inner.toolDefinitions();
  }

  /** The tool array the model is actually offered, as full definitions. */
  modelToolDefinitions(): any {
    return this._inner.modelToolDefinitions();
  }

  /**
   * Names that are registered but withheld from the request the model is
   * offered.
   *
   * That is the tools `deferTool` / `deferToolPrefix` hide, plus — since jsbos
   * 4.1.36 rebuilds the array per request — any definition that was aged out,
   * a `find_tool` discovery the model never called or a name the conversation
   * stopped using. A withheld tool stays registered and stays callable by
   * name; only its schema leaves the request. Hosted entries the engine adds
   * itself (`find_tool`, the provider's `web_search`) are not registered tools
   * and never appear here.
   */
  withheldTools(): string[] {
    const offered = new Set<string>(
      (this._inner.modelToolDefinitions() as any[]).map((d: any) => d?.name)
    );
    return (this._inner.toolDefinitions() as any[])
      .map((d: any) => d?.name)
      .filter((name: any) => typeof name === 'string' && !offered.has(name));
  }

  /** Remove asynchronous tools by name; returns how many were removed. */
  removeTools(names: string[]): number {
    return this._inner.removeTools(names);
  }

  /** Register a tool a running turn can see immediately. */
  async addLiveTool(tool: InternalToolDef): Promise<this> {
    await this._inner.addLiveTool(
      tool.name,
      tool.description,
      JSON.stringify(tool.schema.properties || {}),
      JSON.stringify(tool.schema),
      (err: any, args: any) => {
        if (err) return String(err);
        try {
          return tool.callback(args);
        } catch (e: any) {
          return String(e);
        }
      },
      !!tool.cancelable,
      tool.cancelCallback ? (_err: any, callId: string) => tool.cancelCallback!(callId) : undefined
    );
    return this;
  }

  /** Remove live extension tools by name. */
  removeLiveTools(names: string[]): number {
    return this._inner.removeLiveTools(names);
  }

  /** Keep `name` out of the advertised tool array; it stays callable. */
  deferTool(name: string): void {
    this._inner.deferTool(name);
  }

  /** Keep every tool whose name starts with `prefix` out of the advertised array. */
  deferToolPrefix(prefix: string): void {
    this._inner.deferToolPrefix(prefix);
  }

  /** Whether a tool is withheld from the advertised array. */
  isDeferredTool(name: string): boolean {
    return this._inner.isDeferredTool(name);
  }

  /** Whether any registered tool is withheld from the advertised array. */
  hasDeferredTools(): boolean {
    return this._inner.hasDeferredTools();
  }

  // ---- plan / steering -----------------------------------------------

  /** Snapshot the working plan as `{ text, status }` items. */
  planItems(): PlanItem[] {
    return this._inner.planItems();
  }

  /**
   * Replace the working plan; an empty list clears it.
   *
   * Plain strings are accepted and become `pending` items, so
   * `setPlan(['write', 'test'])` works without spelling out the struct.
   */
  setPlan(items: Array<string | PlanItem>): this {
    this._inner.setPlan(
      items.map((item) =>
        typeof item === 'string' ? { text: item, status: 'pending' } : { status: 'pending', ...item }
      )
    );
    return this;
  }

  /** Forget the whole working plan. */
  clearPlan(): this {
    this._inner.clearPlan();
    return this;
  }

  /** Register the `update_plan` tool; false when it already exists. */
  addPlanTool(): boolean {
    return this._inner.addPlanTool();
  }

  /** Queue a message for the running turn's next step. */
  steer(content: string, ticket: number): boolean {
    return this._inner.steer(content, ticket);
  }

  /** Number of steered messages waiting for the running turn. */
  steerDepth(): number {
    return this._inner.steerDepth();
  }

  /** Take back every steered message no step ever delivered. */
  takeUndeliveredSteers(): number[] {
    return this._inner.takeUndeliveredSteers();
  }

  // ---- prompt / skills -----------------------------------------------

  /** Append a prompt fragment a running turn sees immediately. */
  addLivePromptSection(section: string): this {
    this._inner.addLivePromptSection(section);
    return this;
  }

  /** Remove one live prompt fragment. */
  removeLivePromptSection(section: string): boolean {
    return this._inner.removeLivePromptSection(section);
  }

  /** Register an inline skill (no `SKILL.md` file needed). */
  registerSkill(name: string, description: string, content: string, path?: string | null): this {
    this._inner.registerSkill(name, description, content, path ?? null);
    return this;
  }

  /** Register a skill a running turn sees immediately. */
  addLiveSkill(name: string, description: string, content: string, path?: string | null): this {
    this._inner.addLiveSkill(name, description, content, path ?? null);
    return this;
  }

  /** Load every skill in `dirPath` into the live overlay; returns the count. */
  addLiveSkillsFromDir(dirPath: string): number {
    return this._inner.addLiveSkillsFromDir(dirPath);
  }

  /** Remove live skills whose directory is one of `paths`. */
  removeLiveSkillsByPaths(paths: string[]): number {
    return this._inner.removeLiveSkillsByPaths(paths);
  }

  /** Every skill in the live overlay. */
  liveSkills(): any {
    return this._inner.liveSkills();
  }

  /** Every registered skill as JSON. */
  listSkills(): any {
    return this._inner.listSkills();
  }

  /** Remove skills by name from the build's list and the live overlay. */
  removeSkillsByNames(names: string[]): number {
    return this._inner.removeSkillsByNames(names);
  }

  // ---- goal / jobs / bash --------------------------------------------

  /** Register `get_goal` / `update_goal` against `store`; returns the count. */
  addGoalTools(store: any): number {
    return this._inner.addGoalTools(store);
  }

  /** Register `job_output` / `job_kill` against `jobs`; returns the count. */
  addJobTools(jobs: any, session = 'default'): number {
    return this._inner.addJobTools(jobs, session);
  }

  /** Register a sandboxed bash tool. */
  async addBashTool(name = 'bash', workspaceRoot?: string | null, jobs?: any, session?: string | null): Promise<this> {
    await this._inner.addBashTool(name, workspaceRoot ?? null, jobs ?? null, session ?? null);
    return this;
  }

  // ---- memory --------------------------------------------------------

  /** Attach or replace the memory store this agent recalls from. */
  withMemory(store: any, opts: { limit?: number, metadata?: Record<string, any> | null, autoRemember?: boolean } = {}): this {
    this._memory = {
      store,
      limit: opts.limit ?? 5,
      metadata: opts.metadata ?? null,
      autoRemember: opts.autoRemember ?? false,
    };
    return this;
  }

  /** Whether a memory store is attached. */
  get hasMemory(): boolean {
    return !!this._memory;
  }

  /** Store `content` in the attached memory. */
  remember(content: string, metadata?: Record<string, any> | null): any {
    if (!this._memory) throw new Error('no memory store is attached');
    return this._memory.store.add(content, metadata ?? null);
  }

  /** Remove one memory item by id. */
  forget(id: string): boolean {
    return this._memory ? this._memory.store.remove(id) : false;
  }

  /** Drop every memory item; false when there was none. */
  forgetAll(): boolean {
    if (!this._memory) return false;
    const hadItems = !this._memory.store.isEmpty();
    this._memory.store.clear();
    return hadItems;
  }

  /** Recall memory items matching `query`. */
  recall(query: string, limit = 5): any[] {
    if (!this._memory) return [];
    return this._memory.store.search(query, limit, this._memory.metadata);
  }

  /** The recalled-memory block for `query`, or null when nothing matched. */
  recalledContext(query: string, limit = 5): string | null {
    if (!this._memory) return null;
    return this._memory.store.recallBlock(query, limit, this._memory.metadata) || null;
  }

  // ---- lifecycle -----------------------------------------------------

  get metrics(): jsbos.PerfSnapshot {
    return this._inner.getPerfMetrics();
  }

  resetMetrics(): void {
    this._inner.resetPerfMetrics();
  }

  /** Whether a run is in flight. */
  isRunning(): boolean {
    return this._inner.isRunning();
  }

  async stop(options?: { clearSession?: boolean }): Promise<void> {
    this._inner.stop(options as any);
  }

  async close(): Promise<void> {
    try {
      this._inner.stop();
    } catch { /* not running */ }
    this._inner.close();
  }
}
