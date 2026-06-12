import fs from 'fs';
import path from 'path';
import { PluginStateManager } from '../state/state.manager.js';
import { PluginState } from '../interfaces/plugin.interface.js';

interface IRouteConfig {
  versions: Record<string, number>;
}

interface IStranglerConfig {
  routes: Record<string, IRouteConfig>;
}

export class StranglerRouter {
  private config: IStranglerConfig = { routes: {} };
  private invocations = new Map<string, number>(); // key: name@version
  private configWatcher: fs.FSWatcher | null = null;

  constructor(
    private configPath: string,
    private stateManager: PluginStateManager
  ) {
    this.loadConfig();
    this.watchConfig();
  }

  /**
   * Loads and parses the strangler-config.json file.
   */
  public loadConfig(): void {
    const resolvedPath = path.resolve(this.configPath);
    if (!fs.existsSync(resolvedPath)) {
      console.log(`[StranglerRouter] Config file not found at ${resolvedPath}. Using empty default routing.`);
      this.config = { routes: {} };
      return;
    }

    try {
      const content = fs.readFileSync(resolvedPath, 'utf8');
      const parsed = JSON.parse(content);

      if (parsed && typeof parsed === 'object' && parsed.routes && typeof parsed.routes === 'object') {
        this.config = parsed as IStranglerConfig;
        console.log(`[StranglerRouter] Loaded configuration from ${resolvedPath}.`);
      } else {
        console.error(`[StranglerRouter] Invalid configuration format in ${resolvedPath}. Required 'routes' object.`);
      }
    } catch (err: any) {
      console.error(`[StranglerRouter] Failed to load config from ${resolvedPath}:`, err.message);
    }
  }

  /**
   * Watches the config file for runtime updates.
   */
  private watchConfig(): void {
    const resolvedPath = path.resolve(this.configPath);
    const dir = path.dirname(resolvedPath);
    const filename = path.basename(resolvedPath);

    if (!fs.existsSync(dir)) {
      return;
    }

    try {
      this.configWatcher = fs.watch(dir, (eventType, changedFile) => {
        if (changedFile === filename) {
          console.log(`[StranglerRouter] Config file change detected: ${filename}. Reloading...`);
          this.loadConfig();
        }
      });
    } catch (err: any) {
      console.warn(`[StranglerRouter] Could not watch config directory: ${err.message}. Dynamic updates disabled.`);
    }
  }

  /**
   * Routes traffic to a specific version based on configured percentage weights.
   */
  public route(pluginName: string): string {
    const activeInstances = this.stateManager.list()
      .filter((p) => p.name === pluginName && p.state === PluginState.RUNNING);

    if (activeInstances.length === 0) {
      throw new Error(`No active versions of plugin "${pluginName}" are currently running.`);
    }

    const activeVersions = activeInstances.map((p) => p.version);
    const routeConfig = this.config.routes[pluginName];

    // Fallback to latest active version if no route configuration is defined
    if (!routeConfig || !routeConfig.versions) {
      const latest = activeVersions.sort((a, b) =>
        b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' })
      )[0];
      if (!latest) {
        throw new Error(`Could not find latest version for plugin "${pluginName}".`);
      }
      return latest;
    }

    // Filter configured versions to only those that are currently active/loaded
    const configuredVersions = Object.keys(routeConfig.versions);
    const activeConfigured = configuredVersions.filter((v) => activeVersions.includes(v));

    // Fallback if none of the configured versions are active
    if (activeConfigured.length === 0) {
      const latest = activeVersions.sort((a, b) =>
        b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' })
      )[0];
      if (!latest) {
        throw new Error(`Could not find active fallback version for plugin "${pluginName}".`);
      }
      return latest;
    }

    const weights = activeConfigured.map((v) => routeConfig.versions[v] ?? 0);
    const sum = weights.reduce((acc, w) => acc + w, 0);

    if (sum <= 0) {
      // Equal distribution if sum of weights is zero
      const randomIndex = Math.floor(Math.random() * activeConfigured.length);
      const selected = activeConfigured[randomIndex];
      if (!selected) {
        throw new Error(`Equal distribution failed for plugin "${pluginName}".`);
      }
      return selected;
    }

    // Random split selection using cumulative distribution function
    const rand = Math.random() * sum;
    let cumulative = 0;
    for (let i = 0; i < activeConfigured.length; i++) {
      cumulative += weights[i] ?? 0;
      if (rand <= cumulative) {
        const selected = activeConfigured[i];
        if (!selected) {
          throw new Error(`Cumulative routing selection failed for plugin "${pluginName}".`);
        }
        return selected;
      }
    }

    const finalSelected = activeConfigured[activeConfigured.length - 1];
    if (!finalSelected) {
      throw new Error(`Routing fallback failed for plugin "${pluginName}".`);
    }
    return finalSelected;
  }

  /**
   * Logs an execution invocation for a specific plugin version.
   */
  public incrementInvocation(name: string, version: string): void {
    const key = `${name}@${version}`;
    const current = this.invocations.get(key) ?? 0;
    this.invocations.set(key, current + 1);
  }

  /**
   * Retrieves log counts of all versions.
   */
  public getInvocations(): Record<string, number> {
    const obj: Record<string, number> = {};
    for (const [key, count] of this.invocations.entries()) {
      obj[key] = count;
    }
    return obj;
  }

  /**
   * Resets invocation counts.
   */
  public resetInvocations(): void {
    this.invocations.clear();
  }

  /**
   * Closes the config watcher to release resources.
   */
  public close(): void {
    if (this.configWatcher) {
      this.configWatcher.close();
      this.configWatcher = null;
    }
  }
}
