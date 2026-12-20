/**
 * 12-jsbos-4.1.ts — The jsbos 4.1 surface, without a model call.
 *
 * Covers: builder options, memory, plan, goal + job tools, tool registry
 * introspection, the 4.1.36 request hygiene (a withheld definition leaves the
 * advertised array but stays registered), the 4.1.39 MODEL.md workspace tune,
 * session context and the explicit lifecycle that lets the process exit.
 *
 *   npm run example:jsbos41
 */
import {
  BrainOS,
  Memory,
  Goal,
  GoalStore,
  JobRegistry,
  tool,
  ok,
  version,
} from '../src/index.js';

async function main() {
  console.log(`\n=== 12-jsbos-4.1.ts — jsbos 4.1 surface (ezbos v${version()}) ===\n`);

  const brain = new BrainOS();
  await brain.start();

  // --- Memory: shared store, injected into the prompt and recalled by hand
  const memory = new Memory();
  memory.add('The user prefers metric units.');
  memory.add('The staging host is 10.0.4.12.');

  // --- Goal and jobs: the stores the goal/job tools read and write
  const goalStore = new GoalStore(Goal.create('Ship the 4.1.36 upgrade', 5));
  const jobs = new JobRegistry();

  // --- Builder: run-shape knobs (jsbos 4.1.27 and later)
  const builder = brain
    .agent('jsbos41-demo')
    .withModel('nvidia/meta/llama-3.1-8b-instruct')
    .withSystemPrompt('You are a terse assistant.')
    .withTemperature(0.2)
    .withTimeout(120)
    .withMaxTokens(4096)
    .withMaxSteps(8)
    .withContextBudget(60000)        // send-side ceiling for mid-turn compaction
    .withToolOutputCap(0)            // 0 = default cap
    .withParallelToolCalls(true)
    .withSkillCatalogue(true)
    .withTools(
      tool('echo', 'Echo the input back', (args: any) => ok({ echoed: args.text })),
      tool('debug_dump', 'Dump internal state', () => ok({ state: 'internal' })),
    )
    .deferTool('debug_dump')         // registered, but not advertised in a request
    .withMemory(memory, { limit: 3, autoRemember: true })
    .withGoalTools(goalStore)
    .withJobTools(jobs)
    .withPlanTool(true)
    // jsbos 4.1.39: the workspace whose MODEL.md frontmatter tunes this
    // agent's sampling (temperature, max_tokens, reasoning_effort, api_mode).
    .withWorkspaceRoot(process.cwd());

  const agent = await builder.start();

  // --- Tools the model can see
  console.log('tools:            ', agent.tools.join(', '));
  console.log('has memory:       ', agent.hasMemory);
  console.log('deferred tools:   ', agent.hasDeferredTools());
  console.log('tool definitions: ', agent.toolDefinitions().length);

  // --- Request hygiene (jsbos 4.1.36): the array a request carries is rebuilt
  // per turn, so it can be smaller than the registry. `withheldTools()` reports
  // the difference: what this agent registered but would not advertise.
  console.log('advertised:       ', agent.modelToolDefinitions().map((d: any) => d.name).join(', '));
  console.log('withheld:         ', agent.withheldTools().join(', ') || '(none)');

  // --- Memory round trip through the agent
  agent.remember('The release branch is `v4.1.36`.', { source: 'demo' });
  console.log('recalled context: ', agent.recalledContext('release branch', 2));

  // --- Plan
  agent.setPlan(['bump jsbos', 'fix tests', 'tag release']);
  console.log('plan items:       ', agent.planItems());

  // --- Session history and the opaque session context
  agent.addMessage('user', 'hello');
  agent.addMessage('assistant', 'hi');
  console.log('messages:         ', agent.messages.length);
  agent.sessionContext = { tenant: 'acme', run: 1 };
  console.log('session context:  ', agent.sessionContext);
  agent.clearSessionContext();

  // --- Live tools come and go without a restart
  await agent.addLiveTool(
    tool('now', 'Current time', () => ok({ now: Date.now() })),
  );
  console.log('live add:         ', agent.tools.includes('now'));
  console.log('live remove:      ', agent.removeLiveTools(['now']));

  console.log('is running:       ', agent.isRunning());

  // --- Teardown: close the agent, then the bus, so the process can exit
  await agent.close();
  await brain.stop();
  console.log('\nDone.\n');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
