import fs from 'fs';
import path from 'path';
import { PluginStateManager } from '../src/state/state.manager.js';
import { PluginLoader } from '../src/loader/plugin.loader.js';
import { PluginManager } from '../src/manager/plugin.manager.js';
import { PluginState } from '../src/interfaces/plugin.interface.js';

describe('Phase 3: Sandbox Workers & Recovery Manager Tests', () => {
  const tempDir = path.resolve('./temp-test-phase3');
  let stateManager: PluginStateManager;
  let pluginManager: PluginManager;
  let loader: PluginLoader;

  beforeAll(async () => {
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }

    stateManager = new PluginStateManager();
    pluginManager = new PluginManager(
      stateManager,
      async (msg, name, version, worker) => {
        worker.postMessage({
          type: 'CAPABILITY_RESPONSE',
          correlationId: msg.correlationId,
          error: 'Capabilities mocked in tests',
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

    loader.start();
    // Wait a brief moment for loader watcher to initialize
    await new Promise((resolve) => setTimeout(resolve, 200));
  });

  afterAll(async () => {
    await loader.stop();
    for (const p of stateManager.list()) {
      await pluginManager.stopPlugin(p.name, p.version);
    }
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('should successfully execute a valid plugin', async () => {
    const pluginName = 'success-plugin';
    const pluginVersion = '1.0.0';
    const dir = path.join(tempDir, `${pluginName}-${pluginVersion}`);
    fs.mkdirSync(dir, { recursive: true });

    // Write index.ts
    fs.writeFileSync(
      path.join(dir, 'index.ts'),
      `
      export default class SuccessPlugin {
        async execute(payload: any) {
          return { output: 'hello ' + payload.name };
        }
      }
      `
    );

    // Write manifest
    fs.writeFileSync(
      path.join(dir, 'plugin.manifest.json'),
      JSON.stringify({
        name: pluginName,
        version: pluginVersion,
        permissions: [],
        entry: 'index.ts',
      })
    );

    // Wait for discovery and initialization
    await new Promise((resolve) => setTimeout(resolve, 2000));

    const instance = stateManager.get(pluginName, pluginVersion);
    expect(instance).toBeDefined();
    expect(instance?.state).toBe(PluginState.RUNNING);

    const result = await pluginManager.executePlugin(pluginName, pluginVersion, { name: 'Alice' });
    expect(result).toEqual({ output: 'hello Alice' });
  });

  it('should isolate errors when a plugin throws an error in execute', async () => {
    const pluginName = 'error-plugin';
    const pluginVersion = '1.0.0';
    const dir = path.join(tempDir, `${pluginName}-${pluginVersion}`);
    fs.mkdirSync(dir, { recursive: true });

    // Write index.ts that throws error
    fs.writeFileSync(
      path.join(dir, 'index.ts'),
      `
      export default class ErrorPlugin {
        async execute() {
          throw new Error('Simulation of critical failure');
        }
      }
      `
    );

    fs.writeFileSync(
      path.join(dir, 'plugin.manifest.json'),
      JSON.stringify({
        name: pluginName,
        version: pluginVersion,
        permissions: [],
        entry: 'index.ts',
      })
    );

    await new Promise((resolve) => setTimeout(resolve, 2000));

    const instance = stateManager.get(pluginName, pluginVersion);
    expect(instance).toBeDefined();
    expect(instance?.state).toBe(PluginState.RUNNING);

    // Execution should reject, but the host/sandbox remains intact
    await expect(
      pluginManager.executePlugin(pluginName, pluginVersion, {})
    ).rejects.toThrow('Simulation of critical failure');

    // State should still be RUNNING (it just reported execute failure, worker did not exit)
    expect(stateManager.get(pluginName, pluginVersion)?.state).toBe(PluginState.RUNNING);
  });

  it('should restart worker when it exits abruptly and stop after 3 crashes', async () => {
    const pluginName = 'crash-plugin';
    const pluginVersion = '1.0.0';
    const dir = path.join(tempDir, `${pluginName}-${pluginVersion}`);
    fs.mkdirSync(dir, { recursive: true });

    // Write simple test plugin
    fs.writeFileSync(
      path.join(dir, 'index.ts'),
      `
      export default class CrashPlugin {
        async execute(payload: any) {
          return 'ok';
        }
      }
      `
    );

    fs.writeFileSync(
      path.join(dir, 'plugin.manifest.json'),
      JSON.stringify({
        name: pluginName,
        version: pluginVersion,
        permissions: [],
        entry: 'index.ts',
      })
    );

    await new Promise((resolve) => setTimeout(resolve, 2000));

    const instance = stateManager.get(pluginName, pluginVersion);
    expect(instance).toBeDefined();
    expect(instance?.worker).toBeDefined();

    // 1st Execution + Crash: terminate worker immediately during execution
    let execPromise = pluginManager.executePlugin(pluginName, pluginVersion, {});
    instance?.worker?.terminate();
    await expect(execPromise).rejects.toThrow('Worker thread exited abruptly');

    // Wait for recovery restart (1 sec timeout inside manager + buffer)
    await new Promise((resolve) => setTimeout(resolve, 1500));
    
    const inst1 = stateManager.get(pluginName, pluginVersion);
    expect(inst1?.errorCount).toBe(1);
    expect(inst1?.state).toBe(PluginState.RUNNING);
    expect(inst1?.worker).toBeDefined();

    // 2nd Execution + Crash
    execPromise = pluginManager.executePlugin(pluginName, pluginVersion, {});
    inst1?.worker?.terminate();
    await expect(execPromise).rejects.toThrow('Worker thread exited abruptly');

    await new Promise((resolve) => setTimeout(resolve, 1500));
    const inst2 = stateManager.get(pluginName, pluginVersion);
    expect(inst2?.errorCount).toBe(2);
    expect(inst2?.state).toBe(PluginState.RUNNING);

    // 3rd Execution + Crash
    execPromise = pluginManager.executePlugin(pluginName, pluginVersion, {});
    inst2?.worker?.terminate();
    await expect(execPromise).rejects.toThrow('Worker thread exited abruptly');

    await new Promise((resolve) => setTimeout(resolve, 1500));
    const inst3 = stateManager.get(pluginName, pluginVersion);
    expect(inst3?.errorCount).toBe(3);
    expect(inst3?.state).toBe(PluginState.RUNNING);

    // 4th Execution + Crash (exceeding limit)
    execPromise = pluginManager.executePlugin(pluginName, pluginVersion, {});
    inst3?.worker?.terminate();
    await expect(execPromise).rejects.toThrow('Worker thread exited abruptly');

    await new Promise((resolve) => setTimeout(resolve, 1500));
    const inst4 = stateManager.get(pluginName, pluginVersion);
    expect(inst4?.errorCount).toBe(4);
    // Since limit (3 restarts) was exceeded, state transitions to STOPPED and no worker is restarted
    expect(inst4?.state).toBe(PluginState.STOPPED);
    expect(inst4?.worker).toBeNull();
  }, 15000);
});
