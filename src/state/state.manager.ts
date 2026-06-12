import { PluginState, type IPluginManifest } from '../interfaces/plugin.interface.js';
import type { Worker } from 'worker_threads';

export interface IPluginInstance {
  name: string;
  version: string;
  manifest: IPluginManifest;
  dirPath: string;
  state: PluginState;
  worker: Worker | null;
  errorCount: number;
  lastRestartTime?: number;
}

export class PluginStateManager {
  private instances = new Map<string, IPluginInstance>(); // key: name@version

  private getPluginKey(name: string, version: string): string {
    return `${name}@${version}`;
  }

  public register(name: string, version: string, manifest: IPluginManifest, dirPath: string): IPluginInstance {
    const key = this.getPluginKey(name, version);
    const instance: IPluginInstance = {
      name,
      version,
      manifest,
      dirPath,
      state: PluginState.LOADING,
      worker: null,
      errorCount: 0,
    };
    this.instances.set(key, instance);
    return instance;
  }

  public get(name: string, version: string): IPluginInstance | undefined {
    return this.instances.get(this.getPluginKey(name, version));
  }

  public getByKey(key: string): IPluginInstance | undefined {
    return this.instances.get(key);
  }

  public updateState(name: string, version: string, state: PluginState): void {
    const instance = this.get(name, version);
    if (instance) {
      instance.state = state;
    }
  }

  public updateWorker(name: string, version: string, worker: Worker | null): void {
    const instance = this.get(name, version);
    if (instance) {
      instance.worker = worker;
    }
  }

  public incrementError(name: string, version: string): number {
    const instance = this.get(name, version);
    if (instance) {
      instance.errorCount++;
      return instance.errorCount;
    }
    return 0;
  }

  public resetError(name: string, version: string): void {
    const instance = this.get(name, version);
    if (instance) {
      instance.errorCount = 0;
    }
  }

  public remove(name: string, version: string): void {
    this.instances.delete(this.getPluginKey(name, version));
  }

  public list(): IPluginInstance[] {
    return Array.from(this.instances.values());
  }

  public getLatestVersion(name: string): string | null {
    const versions = this.list()
      .filter((p) => p.name === name)
      .map((p) => p.version)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' }));
    return versions[0] || null;
  }
}
