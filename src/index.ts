import express from 'express';
import fs from 'fs';
import path from 'path';
import { PluginStateManager } from './state/state.manager.js';
import { PluginLoader } from './loader/plugin.loader.js';
import { PluginManager } from './manager/plugin.manager.js';
import { PluginState } from './interfaces/plugin.interface.js';

import { CapabilityBroker } from './security/capability.broker.js';
import { MetricsCollector } from './metrics/metrics.collector.js';
import { StranglerRouter } from './router/strangler.router.js';

// Simple manual env loading for local dev if not running in Docker
if (fs.existsSync('.env')) {
  const envContent = fs.readFileSync('.env', 'utf8');
  for (const line of envContent.split('\n')) {
    const parts = line.split('=');
    if (parts.length >= 2) {
      const key = parts[0]?.trim();
      const val = parts.slice(1).join('=').trim();
      if (key && !process.env[key]) {
        process.env[key] = val;
      }
    }
  }
}

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const PLUGIN_DIR = process.env.PLUGIN_DIR || './plugins';
const STRANGLER_CONFIG_PATH = process.env.STRANGLER_CONFIG_PATH || './strangler-config.json';

export const stateManager = new PluginStateManager();
export const capabilityBroker = new CapabilityBroker(stateManager);
export const metricsCollector = new MetricsCollector();
export const stranglerRouter = new StranglerRouter(STRANGLER_CONFIG_PATH, stateManager);

export const pluginManager = new PluginManager(
  stateManager,
  async (message, name, version, worker) => {
    await capabilityBroker.handleRequest(message, name, version, worker);
  },
  metricsCollector
);

// Set up loader callbacks to boot/shutdown worker threads
export const loader = new PluginLoader(
  PLUGIN_DIR,
  stateManager,
  async (manifest, dirPath) => {
    try {
      await pluginManager.startPlugin(manifest.name, manifest.version);
    } catch (err: any) {
      console.error(`Failed to start plugin ${manifest.name}@${manifest.version}:`, err.message);
    }
  },
  async (name, version) => {
    try {
      await pluginManager.stopPlugin(name, version);
    } catch (err: any) {
      console.error(`Failed to stop plugin ${name}@${version}:`, err.message);
    }
    stateManager.remove(name, version);
  }
);

// Start watching plugins directory
loader.start();

app.get('/', (req, res) => {
  res.send('<h3>Welcome to the Resilient Plugin API</h3>');
});

// Endpoint: GET /runtime/plugins
app.get('/runtime/plugins', (req, res) => {
  const list = stateManager.list().map((p) => ({
    name: p.name,
    version: p.version,
    state: p.state,
    dirPath: p.dirPath,
  }));
  res.json(list);
});

// Endpoint: GET /runtime/stats
app.get('/runtime/stats', (req, res) => {
  const list = stateManager.list().map((p) => {
    const stats = metricsCollector.getMetrics(p.name, p.version);
    
    // Map internal PluginState to status string
    let status = 'stopped';
    if (p.state === PluginState.RUNNING) {
      status = 'running';
    } else if (p.state === PluginState.LOADING) {
      status = 'loading';
    } else if (p.state === PluginState.CRASHED) {
      status = 'crashed';
    } else if (p.state === PluginState.RESTARTING) {
      status = 'restarting';
    }

    return {
      name: p.name,
      version: p.version,
      status,
      memoryUsage: stats.memoryUsage,
      cpuUsage: stats.cpuUsage,
    };
  });
  res.json({ plugins: list });
});

// Endpoint: POST /runtime/execute/:pluginName
app.post('/runtime/execute/:pluginName', async (req, res) => {
  const { pluginName } = req.params;
  const payload = req.body;

  try {
    // Route traffic using Strangler Router
    const targetVersion = stranglerRouter.route(pluginName);
    
    // Execute on target version
    const result = await pluginManager.executePlugin(pluginName, targetVersion, payload);
    
    // Increment invocation count
    stranglerRouter.incrementInvocation(pluginName, targetVersion);
    
    res.json({ result });
  } catch (err: any) {
    if (err.message && err.message.includes('No active versions')) {
      res.status(404).json({ error: err.message });
    } else {
      res.status(500).json({ error: err.message || 'Execution failed' });
    }
  }
});

// Endpoint: GET /runtime/control
app.get('/runtime/control', (req, res) => {
  res.json(stranglerRouter.getInvocations());
});

const server = app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});

// Handle graceful shutdown
process.on('SIGTERM', async () => {
  pluginManager.stopPolling();
  stranglerRouter.close();
  await loader.stop();
  for (const p of stateManager.list()) {
    await pluginManager.stopPlugin(p.name, p.version);
  }
  server.close(() => {
    process.exit(0);
  });
});