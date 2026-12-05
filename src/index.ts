import * as jsbos from '@open1s/jsbos';

export { jsbos };

export * from './errors.js';
export * from './tool.js';
export * from './hook.js';
export * from './plugin.js';
export * from './mcp.js';
export * from './skills.js';
export * from './agent.js';
export * from './brainos.js';
export * from './content.js';

export const version = jsbos.version;
export const initTracing = jsbos.initTracing;
export const logTestMessage = jsbos.logTestMessage;

// jsbos 4.1.27 primitives re-exported so an ezbos program never has to reach
// into the jsbos package for the pieces the wrappers accept.
export {
  McpClient,
  ConfigLoader,
  Config,
  BusManager,
  SessionManager,
  Memory,
  Goal,
  GoalStore,
  JobRegistry,
  ToolDef,
  ToolRegistry,
  FerrisHost,
  FerrisHarness,
  FerrisManifest,
  FerrisManifestBuilder,
  estimateTokens,
  renderTemplate,
  withMemory,
} from '@open1s/jsbos';
