import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as ez from '../index.js';
import { Agent, AgentBuilder } from '../agent.js';
import { ok, tool } from '../tool.js';

/** An inner agent answering `toolDefinitions` / `modelToolDefinitions` from fixtures. */
function definitionsInner(all: any[], offered: any[]) {
  return {
    toolDefinitions: () => all,
    modelToolDefinitions: () => offered,
  } as any;
}

describe('jsbos runtime pin', () => {
  it('runs on the jsbos the package depends on', () => {
    assert.equal(ez.jsbos.version(), '4.1.47');
  });
});

describe('jsbos 4.1.36 advertised array', () => {
  it('withheldTools() names what the request does not carry', () => {
    const agent = new Agent(
      definitionsInner(
        [
          { name: 'echo', deferred: false },
          { name: 'secret', deferred: true },
        ],
        [{ name: 'echo' }]
      )
    );

    assert.deepEqual(agent.withheldTools(), ['secret']);
  });

  it('withheldTools() is empty when the request carries every tool', () => {
    const agent = new Agent(
      definitionsInner(
        [
          { name: 'echo', deferred: false },
          { name: 'add', deferred: false },
        ],
        [{ name: 'echo' }, { name: 'add' }]
      )
    );

    assert.deepEqual(agent.withheldTools(), []);
  });

  it('withheldTools() ignores hosted entries the engine adds itself', () => {
    // `find_tool` and the hosted `web_search` ride the request without being
    // registered tools, so they must never look withheld.
    const agent = new Agent(
      definitionsInner([{ name: 'echo', deferred: false }], [{ name: 'echo' }, { name: 'find_tool' }])
    );

    assert.deepEqual(agent.withheldTools(), []);
  });
});

describe('jsbos 4.1.36 against the real engine', () => {
  it('a deferred tool leaves the request and stays registered', async () => {
    // No bus and no model call: the agent is only asked what it would send.
    const agent = await new AgentBuilder('hygiene', {
      model: 'test/model',
      baseUrl: 'http://127.0.0.1:1/v1',
      apiKey: 'test',
      timeoutSecs: 5,
    })
      .withTools(
        tool('echo', 'Echo the input back', (args: any) => ok({ echoed: args.text })),
        tool('secret', 'Kept out of the advertised array', () => ok('inner'))
      )
      .deferTool('secret')
      .start();

    try {
      assert.deepEqual(agent.tools, ['echo', 'secret']);
      assert.deepEqual(agent.withheldTools(), ['secret']);

      const offered = agent.modelToolDefinitions().map((d: any) => d.name);
      assert.equal(offered.includes('secret'), false);
      assert.equal(offered.includes('echo'), true);

      const registered = agent.toolDefinitions().find((d: any) => d.name === 'secret');
      assert.equal(registered.deferred, true, 'the registry still holds the definition');
    } finally {
      await agent.close();
    }
  });
});
