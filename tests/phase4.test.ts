import fs from 'fs';
import path from 'path';
import { PluginStateManager } from '../src/state/state.manager.js';
import { PluginLoader } from '../src/loader/plugin.loader.js';
import { PluginManager } from '../src/manager/plugin.manager.js';
import { CapabilityBroker } from '../src/security/capability.broker.js';
import { PluginState } from '../src/interfaces/plugin.interface.js';

describe('Phase 4: Capability-Based Security Tests', () => {
  const tempPluginsDir = path.resolve('./temp-test-phase4-plugins');
  const testDataDir = path.resolve('./test-data');
  const readableFile = path.join(testDataDir, 'readable.txt');

  let stateManager: PluginStateManager;
  let capabilityBroker: CapabilityBroker;
  let pluginManager: PluginManager;
  let loader: PluginLoader;

  beforeAll(async () => {
    // Create folders
    if (!fs.existsSync(tempPluginsDir)) {
      fs.mkdirSync(tempPluginsDir, { recursive: true });
    }
    if (!fs.existsSync(testDataDir)) {
      fs.mkdirSync(testDataDir, { recursive: true });
    }
    fs.writeFileSync(readableFile, 'This is authorized file content.');

    stateManager = new PluginStateManager();
    capabilityBroker = new CapabilityBroker(stateManager);
    pluginManager = new PluginManager(
      stateManager,
      async (msg, name, version, worker) => {
        await capabilityBroker.handleRequest(msg, name, version, worker);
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
    await loader.stop();
    for (const p of stateManager.list()) {
      await pluginManager.stopPlugin(p.name, p.version);
    }
    if (fs.existsSync(tempPluginsDir)) {
      fs.rmSync(tempPluginsDir, { recursive: true, force: true });
    }
    if (fs.existsSync(testDataDir)) {
      fs.rmSync(testDataDir, { recursive: true, force: true });
    }
  });

  it('should deny filesystem read to a plugin with no permissions', async () => {
    const pluginName = 'no-fs-plugin';
    const pluginVersion = '1.0.0';
    const dir = path.join(tempPluginsDir, `${pluginName}-${pluginVersion}`);
    fs.mkdirSync(dir, { recursive: true });

    fs.writeFileSync(
      path.join(dir, 'index.ts'),
      `
      export default class NoFsPlugin {
        private fs: any;
        async initialize(config: any) {
          this.fs = config.capabilities.fs;
        }
        async execute(payload: any) {
          return await this.fs.readFile(payload.path);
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

    // Try reading package.json -> should fail with Permission Denied
    await expect(
      pluginManager.executePlugin(pluginName, pluginVersion, { path: './package.json' })
    ).rejects.toThrow('Permission Denied');
  });

  it('should allow reading within permitted paths but deny reading outside', async () => {
    const pluginName = 'fs-plugin';
    const pluginVersion = '1.0.0';
    const dir = path.join(tempPluginsDir, `${pluginName}-${pluginVersion}`);
    fs.mkdirSync(dir, { recursive: true });

    fs.writeFileSync(
      path.join(dir, 'index.ts'),
      `
      export default class FsPlugin {
        private fs: any;
        async initialize(config: any) {
          this.fs = config.capabilities.fs;
        }
        async execute(payload: any) {
          return await this.fs.readFile(payload.path);
        }
      }
      `
    );

    fs.writeFileSync(
      path.join(dir, 'plugin.manifest.json'),
      JSON.stringify({
        name: pluginName,
        version: pluginVersion,
        permissions: [`fs:read:${testDataDir}`],
        entry: 'index.ts',
      })
    );

    await new Promise((resolve) => setTimeout(resolve, 2000));

    // Reading from authorized test-data folder should succeed
    const result = await pluginManager.executePlugin(pluginName, pluginVersion, { path: readableFile });
    expect(result).toBe('This is authorized file content.');

    // Reading outside (e.g. package.json) should fail
    await expect(
      pluginManager.executePlugin(pluginName, pluginVersion, { path: './package.json' })
    ).rejects.toThrow('Permission Denied');
  });

  it('should deny network requests to a plugin with no network permissions', async () => {
    const pluginName = 'no-net-plugin';
    const pluginVersion = '1.0.0';
    const dir = path.join(tempPluginsDir, `${pluginName}-${pluginVersion}`);
    fs.mkdirSync(dir, { recursive: true });

    fs.writeFileSync(
      path.join(dir, 'index.ts'),
      `
      export default class NoNetPlugin {
        private net: any;
        async initialize(config: any) {
          this.net = config.capabilities.net;
        }
        async execute(payload: any) {
          return await this.net.request(payload.url);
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

    // Requesting example.com should fail with Permission Denied
    await expect(
      pluginManager.executePlugin(pluginName, pluginVersion, { url: 'https://example.com' })
    ).rejects.toThrow('Permission Denied');
  });

  it('should allow network requests to permitted domains but deny others', async () => {
    const pluginName = 'net-plugin';
    const pluginVersion = '1.0.0';
    const dir = path.join(tempPluginsDir, `${pluginName}-${pluginVersion}`);
    fs.mkdirSync(dir, { recursive: true });

    fs.writeFileSync(
      path.join(dir, 'index.ts'),
      `
      export default class NetPlugin {
        private net: any;
        async initialize(config: any) {
          this.net = config.capabilities.net;
        }
        async execute(payload: any) {
          return await this.net.request(payload.url);
        }
      }
      `
    );

    fs.writeFileSync(
      path.join(dir, 'plugin.manifest.json'),
      JSON.stringify({
        name: pluginName,
        version: pluginVersion,
        permissions: ['net:request:https://jsonplaceholder.typicode.com'],
        entry: 'index.ts',
      })
    );

    await new Promise((resolve) => setTimeout(resolve, 2000));

    // Request to allowed prefix should succeed
    const result = await pluginManager.executePlugin(pluginName, pluginVersion, {
      url: 'https://jsonplaceholder.typicode.com/todos/1',
    });
    expect(result).toBeDefined();
    expect(result.id).toBe(1);

    // Request to other domains (e.g. google.com) should fail
    await expect(
      pluginManager.executePlugin(pluginName, pluginVersion, { url: 'https://www.google.com' })
    ).rejects.toThrow('Permission Denied');
  });
});
