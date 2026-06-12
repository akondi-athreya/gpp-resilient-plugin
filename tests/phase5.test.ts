import fs from 'fs';
import path from 'path';
import { PluginStateManager } from '../src/state/state.manager.js';
import { PluginLoader } from '../src/loader/plugin.loader.js';
import { PluginManager } from '../src/manager/plugin.manager.js';
import { MetricsCollector } from '../src/metrics/metrics.collector.js';
import { PluginState } from '../src/interfaces/plugin.interface.js';

describe('Phase 5: Metrics Collector Tests', () => {
  const tempDir = path.resolve('./temp-test-phase5');
  let stateManager: PluginStateManager;
  let metricsCollector: MetricsCollector;
  let pluginManager: PluginManager;
  let loader: PluginLoader;

  beforeAll(async () => {
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }

    stateManager = new PluginStateManager();
    metricsCollector = new MetricsCollector();
    
    pluginManager = new PluginManager(
      stateManager,
      async (msg, name, version, worker) => {
        // mock broker
        worker.postMessage({
          type: 'CAPABILITY_RESPONSE',
          correlationId: msg.correlationId,
          error: 'mocked',
        });
      },
      metricsCollector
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
    await new Promise((resolve) => setTimeout(resolve, 200));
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

  it('should collect valid resource consumption statistics from active workers', async () => {
    const pluginA = 'metric-plugin-a';
    const pluginB = 'metric-plugin-b';
    const ver = '1.0.0';

    const dirA = path.join(tempDir, `${pluginA}-${ver}`);
    const dirB = path.join(tempDir, `${pluginB}-${ver}`);

    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });

    // Write index.ts for both
    fs.writeFileSync(path.join(dirA, 'index.ts'), 'export default class PluginA { async execute() { return "a"; } }');
    fs.writeFileSync(path.join(dirB, 'index.ts'), 'export default class PluginB { async execute() { return "b"; } }');

    // Write manifests
    fs.writeFileSync(path.join(dirA, 'plugin.manifest.json'), JSON.stringify({ name: pluginA, version: ver, permissions: [], entry: 'index.ts' }));
    fs.writeFileSync(path.join(dirB, 'plugin.manifest.json'), JSON.stringify({ name: pluginB, version: ver, permissions: [], entry: 'index.ts' }));

    // Wait for loader to discover and initialize both plugins
    await new Promise((resolve) => setTimeout(resolve, 3000));

    expect(stateManager.get(pluginA, ver)?.state).toBe(PluginState.RUNNING);
    expect(stateManager.get(pluginB, ver)?.state).toBe(PluginState.RUNNING);

    // Trigger metrics collection manually
    pluginManager.pollMetrics();

    // Wait for the IPC round trip to complete
    await new Promise((resolve) => setTimeout(resolve, 1000));

    // Verify stats exist in the collector
    const statsA = metricsCollector.getMetrics(pluginA, ver);
    const statsB = metricsCollector.getMetrics(pluginB, ver);

    expect(statsA.memoryUsage.rss).toBeGreaterThan(0);
    expect(statsA.memoryUsage.heapTotal).toBeGreaterThan(0);
    expect(statsA.memoryUsage.heapUsed).toBeGreaterThan(0);
    expect(typeof statsA.cpuUsage.user).toBe('number');
    expect(typeof statsA.cpuUsage.system).toBe('number');

    expect(statsB.memoryUsage.rss).toBeGreaterThan(0);
    expect(statsB.memoryUsage.heapTotal).toBeGreaterThan(0);
    expect(statsB.memoryUsage.heapUsed).toBeGreaterThan(0);
    expect(typeof statsB.cpuUsage.user).toBe('number');
    expect(typeof statsB.cpuUsage.system).toBe('number');

    // Verify the stats mapping matching the GET /runtime/stats response schema
    const responseBody = stateManager.list().map((p) => {
      const stats = metricsCollector.getMetrics(p.name, p.version);
      let status = 'stopped';
      if (p.state === PluginState.RUNNING) status = 'running';
      return {
        name: p.name,
        version: p.version,
        status,
        memoryUsage: stats.memoryUsage,
        cpuUsage: stats.cpuUsage,
      };
    });

    expect(responseBody.length).toBe(2);
    expect(responseBody[0]?.status).toBe('running');
    expect(responseBody[0]?.memoryUsage.rss).toBeGreaterThan(0);
    expect(responseBody[1]?.status).toBe('running');
    expect(responseBody[1]?.memoryUsage.rss).toBeGreaterThan(0);
  });
});
