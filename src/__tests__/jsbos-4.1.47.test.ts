import { describe, it, test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentBuilder, AgentCreateConfig } from '../agent.js';
import { BrainOS } from '../brainos.js';

/** A builder that records the config it would hand to jsbos.Agent.create. */
class RecordingBuilder extends AgentBuilder {
  configs: AgentCreateConfig[] = [];

  protected async createInner(config: AgentCreateConfig): Promise<any> {
    this.configs.push({ ...config });
    return {
      addTool: () => Promise.resolve(''),
      registerHook: () => {},
      registerPlugin: () => {},
      registerSkillsFromDir: () => Promise.resolve(),
      addMcpServer: async () => {},
      addMcpServerHttp: async () => {},
      listTools: () => [],
      config: () => ({}),
      stop: () => {},
      close: () => {},
    };
  }
}

describe('jsbos 4.1.39 workspaceRoot', () => {
  it('reaches the create config from the constructor option', async () => {
    const builder = new RecordingBuilder('tune', { workspaceRoot: '/ws/tuned' });
    const agent = await builder.start();
    await agent.close();
    assert.equal(builder.configs[0].workspaceRoot, '/ws/tuned');
  });

  it('withWorkspaceRoot() sets it on the builder', async () => {
    const builder = new RecordingBuilder('tune').withWorkspaceRoot('/ws/other');
    const agent = await builder.start();
    await agent.close();
    assert.equal(builder.configs[0].workspaceRoot, '/ws/other');
  });

  it('stays undefined when no root is named', async () => {
    const builder = new RecordingBuilder('plain');
    const agent = await builder.start();
    await agent.close();
    assert.equal(builder.configs[0].workspaceRoot, undefined);
  });

  test('a BrainOS-level workspaceRoot defaults every agent', async () => {
    const brain = new BrainOS({ workspaceRoot: '/ws/brain' });
    await brain.start();
    try {
      const agent = brain.agent('tuned') as any;
      assert.equal(agent._config.workspaceRoot, '/ws/brain');

      const override = brain.agent('specific', { workspaceRoot: '/ws/specific' }) as any;
      assert.equal(override._config.workspaceRoot, '/ws/specific');
    } finally {
      await brain.stop();
    }
  });
});

describe('jsbos rate-limit tuning', () => {
  it('rateLimitRetryBackoffSecs and rateLimitAutoWait reach the create config', async () => {
    const builder = new RecordingBuilder('resilient', {
      rateLimitRetryBackoffSecs: 5,
      rateLimitAutoWait: true,
    });
    const agent = await builder.start();
    await agent.close();
    assert.equal(builder.configs[0].rateLimitRetryBackoffSecs, 5);
    assert.equal(builder.configs[0].rateLimitAutoWait, true);
  });

  it('withResilience() carries the two new fields', async () => {
    const builder = new RecordingBuilder('resilient').withResilience({
      rateLimitRetryBackoffSecs: 2.5,
      rateLimitAutoWait: false,
    });
    const agent = await builder.start();
    await agent.close();
    assert.equal(builder.configs[0].rateLimitRetryBackoffSecs, 2.5);
    assert.equal(builder.configs[0].rateLimitAutoWait, false);
  });
});
