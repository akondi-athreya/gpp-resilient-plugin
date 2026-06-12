import express from 'express';
import fs from 'fs';
import path from 'path';
import { PluginStateManager } from './state/state.manager.js';
import { PluginLoader } from './loader/plugin.loader.js';
import { PluginState } from './interfaces/plugin.interface.js';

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

export const stateManager = new PluginStateManager();

// Set up loader callbacks
export const loader = new PluginLoader(
  PLUGIN_DIR,
  stateManager,
  async (manifest, dirPath) => {
    // For Phase 2, we just transition to RUNNING immediately as a mock placeholder
    stateManager.updateState(manifest.name, manifest.version, PluginState.RUNNING);
  },
  async (name, version) => {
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

const server = app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});

// Handle graceful shutdown
process.on('SIGTERM', async () => {
  await loader.stop();
  server.close(() => {
    process.exit(0);
  });
});