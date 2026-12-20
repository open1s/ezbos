import * as jsbos from '@open1s/jsbos';
import {
  AgentBuilder,
  Agent,
  AgentBuilderOptions,
  McpStatusCallback,
  FallbackProvider,
  DEFAULT_MODEL,
  DEFAULT_BASE_URL,
} from './agent.js';

interface BrainOSOptions {
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  apiMode?: string;
  reasoningEffort?: string;
  maxRetries?: number;
  maxSteps?: number;
  maxTokens?: number;
  temperature?: number;
  timeoutSecs?: number;
  toolOutputCap?: number;
  parallelToolCalls?: boolean;
  webSearch?: boolean;
  contextBudget?: number;
  skillCatalogue?: boolean;
  personaComplete?: boolean;
  compactionInputTokens?: number;
  fallbacks?: FallbackProvider[];
  /** Workspace root whose `MODEL.md` tune applies to the agents' sampling (jsbos 4.1.39). */
  workspaceRoot?: string;
  onMcpStatus?: McpStatusCallback;
}

interface BusOptions {
  mode?: string;
  connect?: string[];
  listen?: string[];
  peer?: string;
}

export class BrainOS {
  private _bus: jsbos.Bus | null = null;
  private _session: any = null;
  private _started = false;
  private _config: any = null;
  private _options: BrainOSOptions & { bus?: BusOptions } = {};

  constructor(options: BrainOSOptions = {}) {
    this._options = options;
  }

  async start(): Promise<this> {
    const loader = new jsbos.ConfigLoader();
    loader.discover();
    try {
      this._config = JSON.parse(loader.loadSync());
    } catch (e) {
      console.warn(`[ezbos] failed to load bos config, continuing without it: ${e}`);
      this._config = {};
    }

    const gm = this._config.global_model || {};
    const apiKey = this._options.apiKey || gm.api_key;
    const baseUrl = this._options.baseUrl || gm.base_url || DEFAULT_BASE_URL;
    const model = this._options.model || gm.model || DEFAULT_MODEL;
    const apiMode = this._options.apiMode || gm.api_mode;
    const reasoningEffort = this._options.reasoningEffort || gm.reasoning_effort;
    const maxRetries = this._options.maxRetries ?? gm.max_retries;
    const maxSteps = this._options.maxSteps ?? gm.max_steps;
    const contextBudget = this._options.contextBudget ?? gm.context_budget;
    const toolOutputCap = this._options.toolOutputCap ?? gm.tool_output_cap;
    const parallelToolCalls = this._options.parallelToolCalls ?? gm.parallel_tool_calls;
    const webSearch = this._options.webSearch ?? gm.web_search;
    const skillCatalogue = this._options.skillCatalogue ?? gm.skill_catalogue;
    const compactionInputTokens = this._options.compactionInputTokens ?? gm.compaction_input_tokens;

    this._options.apiKey = apiKey;
    this._options.baseUrl = baseUrl;
    this._options.model = model;
    this._options.apiMode = apiMode;
    this._options.reasoningEffort = reasoningEffort;
    this._options.maxRetries = maxRetries;
    this._options.maxSteps = maxSteps;
    this._options.contextBudget = contextBudget;
    this._options.toolOutputCap = toolOutputCap;
    this._options.parallelToolCalls = parallelToolCalls;
    this._options.webSearch = webSearch;
    this._options.skillCatalogue = skillCatalogue;
    this._options.compactionInputTokens = compactionInputTokens;

    const busConfig = this._options.bus || { mode: 'peer' };
    this._bus = await jsbos.Bus.create(busConfig as any);
    this._session = await this._bus.session();
    this._started = true;

    return this;
  }

  /**
   * Close the bus. jsbos 4.1.27's `Bus.close()` shuts the underlying Zenoh
   * session, aborts running bus tasks and releases their handles — without it
   * a started bus keeps the process alive after `stop()`.
   */
  async stop(): Promise<void> {
    const bus = this._bus;
    this._bus = null;
    this._session = null;
    this._started = false;
    if (!bus) return;
    try {
      await bus.close();
    } catch (e) {
      console.warn(`[ezbos] failed to close the bus: ${e}`);
    }
  }

  get isStarted(): boolean {
    return this._started;
  }

  with_bus(config: BusOptions): this {
    this._options.bus = { ...this._options.bus, ...config };
    return this;
  }

  agent(name: string = 'assistant', options: Omit<AgentBuilderOptions, 'session'> = {}): AgentBuilder {
    if (!this._started) {
      throw new Error('BrainOS not started. Call start() first.');
    }
    // Precedence: per-agent options > BrainOS-level options > config > defaults.
    // The bus config belongs to BrainOS only and never reaches the builder.
    const { bus: _bus, onMcpStatus: brainOnMcpStatus, ...defaults } = this._options;
    return new AgentBuilder(name, {
      ...defaults,
      ...options,
      onMcp: options.onMcpStatus ?? options.onMcp ?? brainOnMcpStatus,
      session: this._session,
    });
  }

  get bus(): jsbos.Bus {
    if (!this._started) throw new Error('BrainOS not started');
    return this._bus!;
  }

  async publish(topic: string, payload: any, isJson: boolean = false): Promise<void> {
    if (!this._started) throw new Error('BrainOS not started');
    if (isJson) {
      await this._bus!.publishJson(topic, payload);
    } else {
      await this._bus!.publishText(topic, String(payload));
    }
  }

  async publisher(topic: string): Promise<PublisherWrapper> {
    if (!this._started) throw new Error('BrainOS not started');
    const pub = await this._bus!.createPublisher(topic);
    return new PublisherWrapper(pub);
  }

  async subscriber(topic: string): Promise<SubscriberWrapper> {
    if (!this._started) throw new Error('BrainOS not started');
    const sub = await this._bus!.createSubscriber(topic);
    return new SubscriberWrapper(sub);
  }

  async query(topic: string): Promise<QueryClient> {
    if (!this._started) throw new Error('BrainOS not started');
    const q = await this._bus!.createQuery(topic);
    return new QueryClient(q);
  }

  async queryable(topic: string, handler?: (input: string) => any): Promise<QueryableServer> {
    if (!this._started) throw new Error('BrainOS not started');
    const q = await this._bus!.createQueryable(topic);
    return new QueryableServer(q, handler);
  }

  async caller(name: string): Promise<CallerClient> {
    if (!this._started) throw new Error('BrainOS not started');
    const c = await this._bus!.createCaller(name);
    return new CallerClient(c);
  }

  async callable(uri: string, handler?: (input: string) => any): Promise<CallableServer> {
    if (!this._started) throw new Error('BrainOS not started');
    const c = await this._bus!.createCallable(uri);
    return new CallableServer(c, handler);
  }

  get config(): any {
    return this._config;
  }

  static async with(name: string = 'assistant', options: BrainOSOptions = {}): Promise<Agent> {
    const brain = new BrainOS(options);
    await brain.start();
    const builder = brain.agent(name);
    return await builder.start();
  }
}

export class PublisherWrapper {
  constructor(private _inner: jsbos.Publisher) {}

  get topic(): string {
    return this._inner.topic;
  }

  async publish(payload: any, isJson: boolean = false): Promise<void> {
    if (isJson) {
      await this._inner.publishJson(payload);
    } else {
      await this._inner.publishText(String(payload));
    }
  }

  async text(payload: string): Promise<void> {
    await this._inner.publishText(payload);
  }

  async json(data: any): Promise<void> {
    await this._inner.publishJson(data);
  }
}

export class SubscriberWrapper {
  constructor(private _inner: jsbos.Subscriber) {}

  get topic(): string {
    return this._inner.topic;
  }

  async recv(timeoutMs?: number): Promise<string | null> {
    if (timeoutMs) {
      return await this._inner.recvWithTimeoutMs(timeoutMs);
    }
    return await this._inner.recv();
  }

  async recvJson(timeoutMs?: number): Promise<any | null> {
    const msg = await this.recv(timeoutMs);
    if (!msg) return null;
    try {
      return JSON.parse(msg);
    } catch {
      return msg;
    }
  }

  async run(callback: (msg: string) => void): Promise<void> {
    await this._inner.run((e, msg) => {
      if (e) return;
      callback(msg as string);
    });
  }

  async runJson(callback: (data: any) => void): Promise<void> {
    await this._inner.runJson((e, data) => {
      if (e) return;
      callback(data);
    });
  }

  async stop(): Promise<void> {
    await this._inner.stop();
  }

  [Symbol.asyncIterator]() {
    return this;
  }

  async next(): Promise<{ done: boolean; value?: string }> {
    const msg = await this.recv();
    return msg === null ? { done: true } : { done: false, value: msg };
  }
}

export class QueryClient {
  constructor(private _inner: jsbos.Query) {}

  get topic(): string {
    return this._inner.topic;
  }

  async ask(payload: string, timeoutMs?: number): Promise<string> {
    if (timeoutMs) {
      return await this._inner.queryTextTimeoutMs(payload, timeoutMs);
    }
    return await this._inner.queryText(payload);
  }

  async askJson(payload: any, timeoutMs?: number): Promise<any> {
    const response = await this.ask(JSON.stringify(payload), timeoutMs);
    try {
      return JSON.parse(response);
    } catch {
      return response;
    }
  }
}

export class QueryableServer {
  private _handler?: (input: string) => any;

  constructor(private _inner: jsbos.Queryable, handler?: (input: string) => any) {
    this._handler = handler;
    if (handler) {
      this._inner.setHandler((e, input) => {
        if (e) throw e;
        return handler(input);
      });
    }
  }

  handle(handler: (input: string) => any): this {
    this._handler = handler;
    this._inner.setHandler((e, input) => {
      if (e) throw e;
      return handler(input);
    });
    return this;
  }

  async start(): Promise<this> {
    await this._inner.start();
    return this;
  }

  async run(handler: (input: string) => any): Promise<void> {
    this._inner.run((e, input) => {
      if (e) throw e;
      return handler(input);
    });
  }

  async runJson(handler: (input: any) => any): Promise<void> {
    this._inner.runJson((e, input) => {
      if (e) throw e;
      return handler(input);
    });
  }

  /** Stop serving, aborting the handler task and dropping the subscription. */
  async stop(): Promise<void> {
    await this._inner.stop();
  }
}

export class CallerClient {
  constructor(private _inner: jsbos.Caller) {}

  async call(payload: string): Promise<string> {
    return await this._inner.callText(payload);
  }

  async callJson(payload: any): Promise<any> {
    const response = await this._inner.callText(JSON.stringify(payload));
    try {
      return JSON.parse(response);
    } catch {
      return response;
    }
  }
}

export class CallableServer {
  private _handler?: (input: string) => any;

  constructor(private _inner: jsbos.Callable, handler?: (input: string) => any) {
    this._handler = handler;
    if (handler) {
      this._inner.setHandler((e, input) => {
        if (e) throw e;
        return handler(input);
      });
    }
  }

  handle(handler: (input: string) => any): this {
    this._handler = handler;
    this._inner.setHandler((e, input) => {
      if (e) throw e;
      return handler(input);
    });
    return this;
  }

  get isStarted(): boolean {
    return this._inner.isStarted();
  }

  async start(): Promise<this> {
    await this._inner.start();
    return this;
  }

  async run(handler: (input: string) => any): Promise<void> {
    this._inner.run((e, input) => {
      if (e) throw e;
      return handler(input);
    });
  }

  async runJson(handler: (input: any) => any): Promise<void> {
    this._inner.runJson((e, input) => {
      if (e) throw e;
      return handler(input);
    });
  }

  /** Stop serving, aborting the handler task and dropping the subscription. */
  async stop(): Promise<void> {
    await this._inner.stop();
  }
}
