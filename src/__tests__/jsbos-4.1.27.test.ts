import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as ez from '../index.js';
import { BrainOS, QueryableServer, CallableServer } from '../index.js';
import { Agent, AgentBuilder, AgentCreateConfig } from '../agent.js';

/**
 * A stand-in for the native jsbos Agent. Every method call is recorded in
 * `calls` and answers with a canned value, so the wrapper's forwarding can be
 * asserted without a real engine.
 */
function recordingInner() {
  const calls: Record<string, any[][]> = {};
  const canned: Record<string, any> = {
    listTools: [],
    planItems: [{ text: 'step', status: 'pending' }],
    setPlan: undefined,
    clearPlan: undefined,
    addPlanTool: true,
    steer: true,
    steerDepth: 2,
    takeUndeliveredSteers: [1, 2],
    toolDefinitions: [{ name: 'echo' }],
    modelToolDefinitions: [{ name: 'echo' }],
    removeTools: 3,
    removeLiveTools: 1,
    deferTool: undefined,
    deferToolPrefix: undefined,
    isDeferredTool: true,
    hasDeferredTools: true,
    addLivePromptSection: undefined,
    removeLivePromptSection: true,
    registerSkill: undefined,
    addLiveSkill: undefined,
    addLiveSkillsFromDir: 2,
    removeLiveSkillsByPaths: 1,
    liveSkills: [{ name: 'live' }],
    listSkills: [{ name: 'sk' }],
    removeSkillsByNames: 1,
    addGoalTools: 2,
    addJobTools: 2,
    addBashTool: undefined,
    compactNow: { replaced: 2 },
    getMessages: [{ role: 'user', content: 'hi' }],
    addMessage: undefined,
    saveMessageLog: undefined,
    restoreMessageLog: undefined,
    sessionContext: { a: 1 },
    setSessionContext: undefined,
    clearSessionContext: undefined,
    listMcpTools: [],
    listMcpResources: [{ uri: 'file:///x' }],
    listMcpPrompts: [{ name: 'p' }],
    getPerfMetrics: { llmCallCount: 0 },
    resetPerfMetrics: undefined,
    isRunning: false,
    stop: undefined,
    close: undefined,
    config: { model: 'm' },
    react: 'REPLY',
    runSimple: 'REPLY',
    stream: 'REPLY',
  };

  const inner = new Proxy({} as any, {
    get(_target, prop) {
      // `then` must stay undefined: a function there makes the stub look like
      // a thenable, and `await inner` would never settle.
      if (typeof prop === 'symbol' || prop === 'then' || prop === 'catch') return undefined;
      return (...args: any[]) => {
        (calls[prop] ??= []).push(args);
        if (prop in canned) return canned[prop];
        return Promise.resolve(undefined);
      };
    },
  });

  return { inner, calls };
}

/** An AgentBuilder whose inner agent is the recording stub. */
function fakeBuilder(name: string, options: any = {}) {
  const rec = recordingInner();
  class FakeBuilder extends AgentBuilder {
    captured?: AgentCreateConfig;
    protected async createInner(config: AgentCreateConfig): Promise<any> {
      this.captured = config;
      return rec.inner;
    }
  }
  return { builder: new FakeBuilder(name, options), rec };
}

describe('jsbos 4.1.27 lifecycle', () => {
  it('BrainOS.stop() closes the bus so the process can exit', async () => {
    const brain = new BrainOS();
    let closed = 0;
    (brain as any)._bus = {
      close: async () => {
        closed++;
      },
    };
    (brain as any)._session = { session: true };
    (brain as any)._started = true;

    await brain.stop();

    assert.equal(closed, 1);
    assert.equal(brain.isStarted, false);
    // A second stop must not close the bus twice.
    await brain.stop();
    assert.equal(closed, 1);
  });

  it('BrainOS.stop() survives a failing bus close', async () => {
    const brain = new BrainOS();
    (brain as any)._bus = {
      close: async () => {
        throw new Error('transport already gone');
      },
    };
    await brain.stop();
    assert.equal(brain.isStarted, false);
  });

  it('QueryableServer.stop() stops serving', async () => {
    let stops = 0;
    const inner: any = {
      setHandler() {},
      start: async () => {},
      run: async () => {},
      runJson: async () => {},
      stop: async () => {
        stops++;
      },
    };
    const server = new QueryableServer(inner);
    await server.stop();
    assert.equal(stops, 1);
  });

  it('CallableServer.stop() stops serving', async () => {
    let stops = 0;
    const inner: any = {
      setHandler() {},
      isStarted: () => false,
      start: async () => {},
      run: async () => {},
      runJson: async () => {},
      stop: async () => {
        stops++;
      },
    };
    const server = new CallableServer(inner);
    await server.stop();
    assert.equal(stops, 1);
  });
});

describe('jsbos 4.1.27 run-shape options', () => {
  it('forwards every new AgentConfig field to the native create call', async () => {
    const { builder } = fakeBuilder('caps');
    builder
      .withMaxRetries(0)
      .withMaxSteps(7)
      .withPersonaComplete()
      .withCompactionInputTokens(2048)
      .withToolOutputCap(4096)
      .withParallelToolCalls()
      .withWebSearch()
      .withContextBudget(12000)
      .withSkillCatalogue()
      .withFallback('https://fallback.test/v1', 'vendor/model');

    await builder.start();

    const config = (builder as any).captured as AgentCreateConfig;
    // 0 is a real retry budget (no retries) and must not be dropped.
    assert.equal(config.maxRetries, 0);
    assert.equal(config.maxSteps, 7);
    assert.equal(config.personaComplete, true);
    assert.equal(config.compactionInputTokens, 2048);
    assert.equal(config.toolOutputCap, 4096);
    assert.equal(config.parallelToolCalls, true);
    assert.equal(config.webSearch, true);
    assert.equal(config.contextBudget, 12000);
    assert.equal(config.skillCatalogue, true);
    assert.deepEqual(config.fallbacks, [
      { baseUrl: 'https://fallback.test/v1', model: 'vendor/model', apiKey: '' },
    ]);
  });

  it('accepts the new fields as constructor options (BrainOS defaults route)', async () => {
    const { builder } = fakeBuilder('opts', { maxRetries: 1, maxSteps: 3, webSearch: true });
    await builder.start();
    const config = (builder as any).captured as AgentCreateConfig;
    assert.equal(config.maxRetries, 1);
    assert.equal(config.maxSteps, 3);
    assert.equal(config.webSearch, true);
  });

  it('defaults apiKey to an empty string, as jsbos 4.1.27 does', async () => {
    const { builder } = fakeBuilder('no-key');
    await builder.start();
    assert.equal((builder as any).captured.apiKey, '');
  });
});

describe('jsbos 4.1.27 start under a borrowed agent', () => {
  /** An inner agent whose synchronous setters refuse while it is borrowed. */
  function borrowedInner(refuse: { value: number }) {
    const calls: string[] = [];
    const busy = () => {
      if (refuse.value > 0) {
        refuse.value--;
        const e: any = new Error('Cannot register goal tools: the agent is running');
        e.code = 'GenericFailure';
        throw e;
      }
    };
    const inner: any = {
      addTool: () => calls.push('addTool'),
      registerSkill: () => calls.push('registerSkill'),
      deferTool: () => calls.push('deferTool'),
      deferToolPrefix: () => calls.push('deferToolPrefix'),
      addPlanTool: () => {
        busy();
        calls.push('addPlanTool');
        return true;
      },
      addLivePromptSection: () => calls.push('addLivePromptSection'),
      addGoalTools: () => {
        busy();
        calls.push('addGoalTools');
        return 2;
      },
      addJobTools: () => {
        busy();
        calls.push('addJobTools');
        return 2;
      },
    };
    return { inner, calls };
  }

  function stubBuilder(inner: any) {
    class StubBuilder extends AgentBuilder {
      protected async createInner(): Promise<any> {
        return inner;
      }
    }
    return new StubBuilder('borrowed');
  }

  it('waits out a refusal instead of failing the start', async () => {
    const refuse = { value: 2 };
    const { inner, calls } = borrowedInner(refuse);
    const builder = stubBuilder(inner)
      .withPlanTool()
      .withGoalTools({ snapshot: () => null })
      .withJobTools({ list: () => [] });

    const agent = await builder.start();

    assert.equal(agent instanceof Agent, true);
    assert.equal(refuse.value, 0, 'both refusals must be retried');
    assert.deepEqual(calls, ['addPlanTool', 'addGoalTools', 'addJobTools']);
  });

  it('still propagates a registration error that is not a borrow', async () => {
    const inner: any = {
      addGoalTools: () => {
        throw new Error('duplicate tool: get_goal');
      },
    };
    const builder = stubBuilder(inner).withGoalTools({ snapshot: () => null });

    await assert.rejects(builder.start(), /duplicate tool/);
  });
});

describe('jsbos 4.1.27 builder registrations', () => {
  it('applies plan, deferral, prompt sections, skills, goal/job and bash tools', async () => {
    const store = { snapshot: () => null };
    const jobs = { list: () => [] };
    const { builder, rec } = fakeBuilder('features');
    builder
      .withPlanTool()
      .deferTool('hidden_tool')
      .deferToolPrefix('mcp__')
      .withPromptSection('EXTRA SECTION')
      .registerSkill('reviewer', 'Reviews code', 'Be thorough.', '/skills/reviewer')
      .withGoalTools(store)
      .withJobTools(jobs, 'sess-1')
      .withBash('bash', '/tmp', jobs, 'sess-1');

    await builder.start();

    assert.deepEqual(rec.calls.deferTool, [['hidden_tool']]);
    assert.deepEqual(rec.calls.deferToolPrefix, [['mcp__']]);
    assert.deepEqual(rec.calls.addPlanTool, [[]]);
    assert.deepEqual(rec.calls.addLivePromptSection, [['EXTRA SECTION']]);
    assert.deepEqual(rec.calls.registerSkill, [['reviewer', 'Reviews code', 'Be thorough.', '/skills/reviewer']]);
    assert.deepEqual(rec.calls.addGoalTools, [[store]]);
    assert.deepEqual(rec.calls.addJobTools, [[jobs, 'sess-1']]);
    assert.deepEqual(rec.calls.addBashTool, [['bash', '/tmp', jobs, 'sess-1']]);
  });

  it('registers nothing extra when no 4.1.27 feature is used', async () => {
    const { builder, rec } = fakeBuilder('plain');
    await builder.start();
    for (const name of ['addPlanTool', 'deferTool', 'addGoalTools', 'addJobTools', 'addBashTool']) {
      assert.equal(rec.calls[name], undefined, `${name} must not be called`);
    }
  });
});

describe('jsbos 4.1.27 Agent pass-throughs', () => {
  it('forwards plan, steering, tools, prompt and skill calls', async () => {
    const { inner, calls } = recordingInner();
    const agent = new Agent(inner);

    assert.deepEqual(agent.planItems(), [{ text: 'step', status: 'pending' }]);
    assert.equal(agent.setPlan([{ text: 'a', status: 'pending' }]), agent);
    // Plain strings become pending items; an omitted status defaults to pending.
    agent.setPlan(['write', { text: 'test', status: 'in_progress' }, { text: 'ship' }]);
    assert.deepEqual(calls.setPlan.at(-1)![0], [
      { text: 'write', status: 'pending' },
      { text: 'test', status: 'in_progress' },
      { text: 'ship', status: 'pending' },
    ]);
    assert.equal(agent.clearPlan(), agent);
    assert.equal(agent.addPlanTool(), true);
    assert.equal(agent.steer('more context', 4), true);
    assert.equal(agent.steerDepth(), 2);
    assert.deepEqual(agent.takeUndeliveredSteers(), [1, 2]);

    assert.deepEqual(agent.toolDefinitions(), [{ name: 'echo' }]);
    assert.deepEqual(agent.modelToolDefinitions(), [{ name: 'echo' }]);
    assert.equal(agent.removeTools(['a']), 3);
    assert.equal(agent.removeLiveTools(['b']), 1);
    agent.deferTool('t');
    agent.deferToolPrefix('p');
    assert.equal(agent.isDeferredTool('t'), true);
    assert.equal(agent.hasDeferredTools(), true);

    assert.equal(agent.addLivePromptSection('section'), agent);
    assert.equal(agent.removeLivePromptSection('section'), true);
    assert.equal(agent.registerSkill('n', 'd', 'c'), agent);
    assert.equal(agent.addLiveSkill('n2', 'd', 'c'), agent);
    assert.equal(agent.addLiveSkillsFromDir('/tmp/skills'), 2);
    assert.equal(agent.removeLiveSkillsByPaths(['/tmp/skills']), 1);
    assert.deepEqual(agent.liveSkills(), [{ name: 'live' }]);
    assert.deepEqual(agent.listSkills(), [{ name: 'sk' }]);
    assert.equal(agent.removeSkillsByNames(['sk']), 1);

    assert.deepEqual(calls.steer, [['more context', 4]]);
    assert.deepEqual(calls.registerSkill, [['n', 'd', 'c', null]]);
    assert.deepEqual(calls.removeLiveSkillsByPaths, [[['/tmp/skills']]]);
  });

  it('forwards goal, job, bash, session and MCP calls', async () => {
    const { inner, calls } = recordingInner();
    const agent = new Agent(inner);
    const store = { snapshot: () => null };
    const jobs = { list: () => [] };

    assert.equal(agent.addGoalTools(store), 2);
    assert.equal(agent.addJobTools(jobs, 'sess'), 2);
    assert.equal(await agent.addBashTool(), agent);
    assert.equal(agent.isRunning(), false);

    assert.deepEqual(agent.messages, [{ role: 'user', content: 'hi' }]);
    assert.equal(agent.addMessage('user', 'hello'), agent);
    agent.saveMessageLog('/tmp/log.json');
    agent.restoreMessageLog('/tmp/log.json');
    assert.deepEqual(agent.sessionContext, { a: 1 });
    agent.sessionContext = { b: 2 };
    agent.clearSessionContext();

    assert.deepEqual(await agent.listMcpResources('fs'), [{ uri: 'file:///x' }]);
    assert.deepEqual(await agent.listMcpPrompts(), [{ name: 'p' }]);
    assert.deepEqual(await agent.compactNow(), { replaced: 2 });

    assert.deepEqual(calls.addMessage, [[{ role: 'user', content: 'hello' }]]);
    assert.deepEqual(calls.setSessionContext, [[{ b: 2 }]]);
  });

  it('registers a live tool with its schema and callback', async () => {
    const { inner, calls } = recordingInner();
    const agent = new Agent(inner);
    const tool: any = {
      name: 'live_echo',
      description: 'Echo',
      schema: { type: 'object', properties: { s: { type: 'string' } }, required: ['s'] },
      callback: (args: any) => `echo:${args.s}`,
    };

    assert.equal(await agent.addLiveTool(tool), agent);
    const [name, , params, schema, callback] = calls.addLiveTool[0];
    assert.equal(name, 'live_echo');
    assert.deepEqual(JSON.parse(params), { s: { type: 'string' } });
    assert.deepEqual(JSON.parse(schema), tool.schema);
    assert.equal(callback(null, { s: 'x' }), 'echo:x');
  });
});

describe('jsbos 4.1.27 memory', () => {
  it('prepends recalled memory and auto-remembers the exchange', async () => {
    const memory = new ez.Memory();
    memory.add('The capital of France is Paris');
    const { builder, rec } = fakeBuilder('mem');
    builder.withMemory(memory, { autoRemember: true });
    const agent = await builder.start();

    const reply = await agent.ask('capital of France?');
    assert.equal(reply, 'REPLY');

    const sent = rec.calls.react[0][0];
    assert.match(sent[0].text, /^Relevant memory:/);
    assert.match(sent[0].text, /Paris/);
    assert.match(sent[0].text, /capital of France\?/);

    const stored = memory.all();
    assert.equal(stored.length, 2);
    assert.match(stored[1].content, /^User: capital of France\?\nAssistant: REPLY$/);
  });

  it('leaves prompts alone when nothing matches or no memory is attached', async () => {
    const memory = new ez.Memory();
    memory.add('unrelated note about trains');
    const { builder, rec } = fakeBuilder('nomatch');
    builder.withMemory(memory, { autoRemember: false });
    const agent = await builder.start();
    await agent.ask('xyzzy');

    assert.equal(rec.calls.react[0][0][0].text, 'xyzzy');
    assert.equal(memory.all().length, 1);

    const plain = fakeBuilder('plainmem');
    const plainAgent = await plain.builder.start();
    await plainAgent.ask('hello');
    assert.equal(plain.rec.calls.react[0][0][0].text, 'hello');
  });

  it('exposes remember/recall/forget on the builder and the agent', async () => {
    const memory = new ez.Memory();
    const { builder } = fakeBuilder('mem-api');
    builder.withMemory(memory, { limit: 2 });

    const item = builder.remember('Deploys run on Fridays', { kind: 'policy' });
    assert.equal(builder.recall('deploys').length, 1);
    assert.match(builder.recalledContext('deploys') ?? '', /Fridays/);
    assert.equal(builder.forget(item.id), true);
    assert.equal(builder.forgetAll(), false);

    builder.remember('second');
    assert.equal(builder.forgetAll(), true);

    const agent = await builder.start();
    assert.equal(agent.hasMemory, true);
    agent.remember('work item');
    assert.equal(agent.recall('work').length, 1);
    assert.equal(agent.forgetAll(), true);
  });
});

describe('jsbos 4.1.27 re-exports', () => {
  it('exposes the primitives an ezbos program needs', () => {
    for (const name of [
      'Goal',
      'GoalStore',
      'JobRegistry',
      'Memory',
      'SessionManager',
      'Config',
      'BusManager',
      'ToolDef',
      'ToolRegistry',
      'FerrisHost',
      'FerrisHarness',
      'FerrisManifest',
      'FerrisManifestBuilder',
    ]) {
      assert.equal(typeof (ez as any)[name], 'function', `${name} must be exported`);
    }
    assert.equal(typeof ez.estimateTokens('hello'), 'number');
    assert.equal(typeof ez.renderTemplate, 'function');
    assert.equal(typeof ez.withMemory, 'function');
    // The installed runtime has moved on (see the runtime pin in
    // jsbos-4.1.36.test.ts); what this file pins is that every 4.1.27
    // surface is still reachable through ezbos.
    assert.equal(ez.jsbos.version(), '4.1.54');
  });
});
