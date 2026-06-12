import chokidar, { FSWatcher } from 'chokidar';
import path from 'path';
import fs from 'fs';
import { ManifestValidator } from '../validator/manifest.validator.js';
import { PluginStateManager } from '../state/state.manager.js';
import type { IPluginManifest } from '../interfaces/plugin.interface.js';

export class PluginLoader {
  private watcher: FSWatcher | null = null;
  private dirToPluginKey = new Map<string, string>(); // maps resolved dirPath -> name@version

  constructor(
    private pluginDir: string,
    private stateManager: PluginStateManager,
    private onPluginLoaded: (manifest: IPluginManifest, dirPath: string) => Promise<void>,
    private onPluginUnloaded: (name: string, version: string) => Promise<void>
  ) {
    // Ensure plugin directory exists
    const resolvedPath = path.resolve(this.pluginDir);
    if (!fs.existsSync(resolvedPath)) {
      fs.mkdirSync(resolvedPath, { recursive: true });
    }
  }

  public start(): void {
    const watchPath = path.resolve(this.pluginDir);

    // Watch the plugin directory directly (depth 2 allows finding plugins/name-version/plugin.manifest.json)
    this.watcher = chokidar.watch(watchPath, {
      persistent: true,
      ignoreInitial: false,
      depth: 2,
      awaitWriteFinish: {
        stabilityThreshold: 300,
        pollInterval: 100
      }
    });

    this.watcher.on('add', async (filePath: string) => {
      if (path.basename(filePath) === 'plugin.manifest.json') {
        await this.handleManifestAddedOrChanged(filePath);
      }
    });

    this.watcher.on('change', async (filePath: string) => {
      if (path.basename(filePath) === 'plugin.manifest.json') {
        await this.handleManifestAddedOrChanged(filePath);
      }
    });

    this.watcher.on('unlink', async (filePath: string) => {
      if (path.basename(filePath) === 'plugin.manifest.json') {
        await this.handleManifestRemoved(filePath);
      }
    });

    this.watcher.on('unlinkDir', async (dirPath: string) => {
      const normalizedDirPath = path.resolve(dirPath);
      const pluginKey = this.dirToPluginKey.get(normalizedDirPath);
      if (pluginKey) {
        const [name, version] = pluginKey.split('@');
        if (name && version) {
          await this.unloadPlugin(name, version);
        }
        this.dirToPluginKey.delete(normalizedDirPath);
      }
    });
  }

  private async handleManifestAddedOrChanged(manifestPath: string): Promise<void> {
    const dirPath = path.resolve(path.dirname(manifestPath));

    // Gather existing active plugins list for duplicate checking
    const existingPlugins = this.stateManager.list()
      .filter((p) => p.dirPath !== dirPath) // exclude our own directory if we are updating it
      .map((p) => ({ name: p.name, version: p.version }));

    const validation = ManifestValidator.validate(dirPath, existingPlugins);
    if (!validation.valid || !validation.manifest) {
      console.error(`[PluginLoader] Validation failed for plugin at ${dirPath}:`, validation.errors.join(', '));
      return;
    }

    const manifest = validation.manifest;
    const key = `${manifest.name}@${manifest.version}`;

    // If already registered and nothing changed in directory location, return
    const existing = this.stateManager.get(manifest.name, manifest.version);
    if (existing && existing.dirPath === dirPath) {
      return;
    }

    this.dirToPluginKey.set(dirPath, key);

    // Register inside State Manager (LOADING state)
    this.stateManager.register(manifest.name, manifest.version, manifest, dirPath);

    console.log(`[PluginLoader] Discovered valid plugin: ${manifest.name} (v${manifest.version}) at ${dirPath}`);

    try {
      await this.onPluginLoaded(manifest, dirPath);
    } catch (err: any) {
      console.error(`[PluginLoader] Error loading plugin ${manifest.name} (v${manifest.version}):`, err.message);
    }
  }

  private async handleManifestRemoved(manifestPath: string): Promise<void> {
    const dirPath = path.resolve(path.dirname(manifestPath));
    const key = this.dirToPluginKey.get(dirPath);
    if (!key) return;

    const [name, version] = key.split('@');
    if (name && version) {
      await this.unloadPlugin(name, version);
    }
    this.dirToPluginKey.delete(dirPath);
  }

  private async unloadPlugin(name: string, version: string): Promise<void> {
    console.log(`[PluginLoader] Unloading plugin: ${name} (v${version})`);
    try {
      await this.onPluginUnloaded(name, version);
    } catch (err: any) {
      console.error(`[PluginLoader] Error unloading plugin ${name} (v${version}):`, err.message);
    }
  }

  public async stop(): Promise<void> {
    if (this.watcher) {
      await this.watcher.close();
    }
  }
}
