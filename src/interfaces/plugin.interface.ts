export interface IPlugin {
  initialize?(config: Record<string, any>): Promise<void>;
  execute(payload: any): Promise<any>;
}

export interface IPluginManifest {
  name: string;
  version: string;
  permissions: string[];
  entry: string;
}

export enum PluginState {
  LOADING = 'LOADING',
  RUNNING = 'RUNNING',
  STOPPED = 'STOPPED',
  CRASHED = 'CRASHED',
  RESTARTING = 'RESTARTING',
  UNLOADED = 'UNLOADED'
}
