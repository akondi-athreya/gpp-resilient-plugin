import fs from 'fs';
import path from 'path';
import fc from 'fast-check';
import { PluginStateManager } from '../src/state/state.manager.js';
import { PluginLoader } from '../src/loader/plugin.loader.js';
import { PluginManager } from '../src/manager/plugin.manager.js';
import { PluginState } from '../src/interfaces/plugin.interface.js';

describe('Phase 7: Chaos and Resilience Testing', () => {
  const tempDir = path.resolve('./temp-chaos-plugins');
  let stateManager: PluginStateManager;
  let pluginManager: PluginManager;
  let loader: PluginLoader;
  const pluginNames = ['plugin-0', 'plugin-1', 'plugin-2'];

  beforeAll(async () => {
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }

    stateManager = new PluginStateManager();
    pluginManager = new PluginManager(
      stateManager,
      async (msg, name, version, worker) => {
        // mock broker
        worker.postMessage({
          type: 'CAPABILITY_RESPONSE',
          correlationId: msg.correlationId,
          error: 'mocked',
        });
      }
    );

    loader = new PluginLoader(
      tempDir,
      stateManager,
      async (manifest, dir) => {
        await pluginManager.startPlugin(manifest.name, manifest.version);
      },
      async (name, version) => {
        await pluginManager.stopPlugin(name, version);
        stateManager.remove(name, version);
      }
    );

    // Create 3 plugins
    for (const name of pluginNames) {
      const pluginDir = path.join(tempDir, `${name}-1.0.0`);
      fs.mkdirSync(pluginDir, { recursive: true });
      fs.writeFileSync(
        path.join(pluginDir, 'index.ts'),
        `
        export default class TestPlugin {
          async execute(payload: any) {
            return { echo: payload };
          }
        }
        `
      );
      fs.writeFileSync(
        path.join(pluginDir, 'plugin.manifest.json'),
        JSON.stringify({
          name,
          version: '1.0.0',
          permissions: [],
          entry: 'index.ts',
        })
      );
    }

    loader.start();
    // Wait for all 3 plugins to load and transition to RUNNING
    await new Promise((resolve) => setTimeout(resolve, 3000));
  });

  afterAll(async () => {
    await loader.stop();
    pluginManager.stopPolling();
    for (const p of stateManager.list()) {
      await pluginManager.stopPlugin(p.name, p.version);
    }
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('should maintain host stability when random plugin workers are terminated abruptly', async () => {
    // We run the chaos sequence 15 times using fast-check generators
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...pluginNames),
        async (targetName) => {
          const instance = stateManager.get(targetName, '1.0.0');
          
          // If the plugin is running, terminate its worker thread abruptly
          if (instance && instance.state === PluginState.RUNNING && instance.worker) {
            const oldWorker = instance.worker;
            
            // Abrupt termination
            await oldWorker.terminate();

            // Wait a brief moment for the exit event to fire and recovery to start
            await new Promise((resolve) => setTimeout(resolve, 200));

            // Assertion 1: Main host process is still running (implied by execution continuing here)
            expect(stateManager).toBeDefined();

            // Assertion 2: Verify state transitioned to CRASHED, RESTARTING, or STOPPED (if limit exceeded)
            expect([PluginState.CRASHED, PluginState.RESTARTING, PluginState.STOPPED]).toContain(instance.state);

            // Assertion 3: Other running plugins should still execute successfully
            const otherPlugins = pluginNames.filter(n => n !== targetName);
            for (const otherName of otherPlugins) {
              const otherInstance = stateManager.get(otherName, '1.0.0');
              if (otherInstance && otherInstance.state === PluginState.RUNNING) {
                const res = await pluginManager.executePlugin(otherName, '1.0.0', 'test');
                expect(res).toEqual({ echo: 'test' });
              }
            }

            // Wait for recovery timeout (1 sec backoff) to complete and let it boot back up
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
        }
      ),
      { numRuns: 15 }
    );
  }, 30000);
});
