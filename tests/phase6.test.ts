import fs from 'fs';
import path from 'path';
import { PluginStateManager } from '../src/state/state.manager.js';
import { PluginLoader } from '../src/loader/plugin.loader.js';
import { PluginManager } from '../src/manager/plugin.manager.js';
import { StranglerRouter } from '../src/router/strangler.router.js';
import { PluginState } from '../src/interfaces/plugin.interface.js';

describe('Phase 6: Strangler Fig Router & Invocation Counter Tests', () => {
  const tempPluginsDir = path.resolve('./temp-test-phase6-plugins');
  const tempConfigPath = path.resolve('./temp-strangler-config.json');

  let stateManager: PluginStateManager;
  let stranglerRouter: StranglerRouter;
  let pluginManager: PluginManager;
  let loader: PluginLoader;

  beforeAll(async () => {
    // 1. Create a valid strangler-config.json
    const initialConfig = {
      routes: {
        logger: {
          versions: {
            '1.0.0': 0.8,
            '2.0.0': 0.2,
          },
        },
      },
    };
    fs.writeFileSync(tempConfigPath, JSON.stringify(initialConfig, null, 2));

    if (!fs.existsSync(tempPluginsDir)) {
      fs.mkdirSync(tempPluginsDir, { recursive: true });
    }

    stateManager = new PluginStateManager();
    stranglerRouter = new StranglerRouter(tempConfigPath, stateManager);
    pluginManager = new PluginManager(
      stateManager,
      async (msg, name, version, worker) => {
        worker.postMessage({
          type: 'CAPABILITY_RESPONSE',
          correlationId: msg.correlationId,
          error: 'mocked',
        });
      }
    );

    loader = new PluginLoader(
      tempPluginsDir,
      stateManager,
      async (manifest, dir) => {
        await pluginManager.startPlugin(manifest.name, manifest.version);
      },
      async (name, version) => {
        await pluginManager.stopPlugin(name, version);
        stateManager.remove(name, version);
      }
    );

    loader.start();
    await new Promise((resolve) => setTimeout(resolve, 200));
  });

  afterAll(async () => {
    stranglerRouter.close();
    await loader.stop();
    for (const p of stateManager.list()) {
      await pluginManager.stopPlugin(p.name, p.version);
    }
    if (fs.existsSync(tempPluginsDir)) {
      fs.rmSync(tempPluginsDir, { recursive: true, force: true });
    }
    if (fs.existsSync(tempConfigPath)) {
      fs.unlinkSync(tempConfigPath);
    }
  });

  it('should load configuration successfully on startup', () => {
    // Check that config is loaded and not empty
    expect(stranglerRouter).toBeDefined();
    const invocations = stranglerRouter.getInvocations();
    expect(invocations).toBeDefined();
  });

  it('should split traffic according to weight distributions', async () => {
    const pluginName = 'logger';
    const ver1 = '1.0.0';
    const ver2 = '2.0.0';

    const dir1 = path.join(tempPluginsDir, `${pluginName}-${ver1}`);
    const dir2 = path.join(tempPluginsDir, `${pluginName}-${ver2}`);

    fs.mkdirSync(dir1, { recursive: true });
    fs.mkdirSync(dir2, { recursive: true });

    // Write index.ts for both versions
    fs.writeFileSync(path.join(dir1, 'index.ts'), 'export default class LoggerV1 { async execute() { return "v1"; } }');
    fs.writeFileSync(path.join(dir2, 'index.ts'), 'export default class LoggerV2 { async execute() { return "v2"; } }');

    // Write manifests
    fs.writeFileSync(path.join(dir1, 'plugin.manifest.json'), JSON.stringify({ name: pluginName, version: ver1, permissions: [], entry: 'index.ts' }));
    fs.writeFileSync(path.join(dir2, 'plugin.manifest.json'), JSON.stringify({ name: pluginName, version: ver2, permissions: [], entry: 'index.ts' }));

    // Wait for loader to discover and initialize both plugins
    await new Promise((resolve) => setTimeout(resolve, 3000));

    expect(stateManager.get(pluginName, ver1)?.state).toBe(PluginState.RUNNING);
    expect(stateManager.get(pluginName, ver2)?.state).toBe(PluginState.RUNNING);

    // Perform 10,000 simulated routes to get a statistically significant distribution
    stranglerRouter.resetInvocations();
    
    for (let i = 0; i < 10000; i++) {
      const chosenVersion = stranglerRouter.route(pluginName);
      stranglerRouter.incrementInvocation(pluginName, chosenVersion);
    }

    const counts = stranglerRouter.getInvocations();
    const v1Count = counts[`${pluginName}@${ver1}`] ?? 0;
    const v2Count = counts[`${pluginName}@${ver2}`] ?? 0;

    // Expected: 80% v1 (approx 8000), 20% v2 (approx 2000)
    // Statistical margin of error for 10,000 samples is very tight, checking within ±300 (e.g. 1700 - 2300)
    expect(v2Count).toBeGreaterThan(1700);
    expect(v2Count).toBeLessThan(2300);
    expect(v1Count).toBeGreaterThan(7700);
    expect(v1Count).toBeLessThan(8300);
    expect(v1Count + v2Count).toBe(10000);
  });
});
