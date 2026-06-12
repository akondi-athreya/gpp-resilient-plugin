import { Worker } from 'worker_threads';
import { fileURLToPath } from 'url';
import path from 'path';
import { PluginState } from '../interfaces/plugin.interface.js';
import { PluginStateManager } from '../state/state.manager.js';
import { MetricsCollector } from '../metrics/metrics.collector.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export class PluginManager {
  private activeExecutions = new Map<
    string,
    { resolve: (res: any) => void; reject: (err: any) => void; pluginKey: string }
  >();
  private pollInterval: NodeJS.Timeout | null = null;

  constructor(
    private stateManager: PluginStateManager,
    private capabilityBroker: (
      message: any,
      pluginName: string,
      pluginVersion: string,
      worker: Worker
    ) => Promise<void>,
    private metricsCollector?: MetricsCollector
  ) {
    if (this.metricsCollector) {
      this.startPolling();
    }
  }

  /**
   * Spawns a new worker thread for a plugin and initializes it.
   */
  public async startPlugin(name: string, version: string): Promise<void> {
    const instance = this.stateManager.get(name, version);
    if (!instance) {
      throw new Error(`Plugin ${name}@${version} not registered in state manager.`);
    }

    this.stateManager.updateState(name, version, PluginState.LOADING);

    // Determine path to worker.ts (dev/tsx) or worker.js (dist/production)
    const isDist = __dirname.includes('/dist') || __dirname.includes('\\dist');
    const workerFile = isDist ? 'worker.js' : 'worker.ts';
    const workerPath = path.resolve(__dirname, '../sandbox', workerFile);

    // Spawn the worker. Pass --import tsx for TS support in dev/testing environments.
    const worker = new Worker(workerPath, {
      execArgv: isDist ? [] : ['--import', 'tsx'],
    });

    this.stateManager.updateWorker(name, version, worker);
    const pluginKey = `${name}@${version}`;

    return new Promise<void>((resolve, reject) => {
      let resolvedOrRejected = false;

      worker.on('message', async (message: any) => {
        const { type } = message;

        if (type === 'INIT_SUCCESS') {
          resolvedOrRejected = true;
          this.stateManager.updateState(name, version, PluginState.RUNNING);
          console.log(`[PluginManager] Plugin ${pluginKey} initialized successfully.`);
          resolve();
          return;
        }

        if (type === 'INIT_FAILURE') {
          resolvedOrRejected = true;
          this.stateManager.updateState(name, version, PluginState.STOPPED);
          console.error(`[PluginManager] Plugin ${pluginKey} failed initialization: ${message.error}`);
          reject(new Error(message.error));
          return;
        }

        if (type === 'EXECUTE_SUCCESS') {
          const { result, correlationId } = message;
          const handler = this.activeExecutions.get(correlationId);
          if (handler) {
            this.activeExecutions.delete(correlationId);
            handler.resolve(result);
          }
          return;
        }

        if (type === 'EXECUTE_FAILURE') {
          const { error, correlationId } = message;
          const handler = this.activeExecutions.get(correlationId);
          if (handler) {
            this.activeExecutions.delete(correlationId);
            handler.reject(new Error(error));
          }
          return;
        }

        if (type === 'CAPABILITY_REQUEST') {
          try {
            await this.capabilityBroker(message, name, version, worker);
          } catch (err: any) {
            worker.postMessage({
              type: 'CAPABILITY_RESPONSE',
              correlationId: message.correlationId,
              error: err.message || 'Capability execution error',
            });
          }
          return;
        }

        if (type === 'GET_METRICS_RESPONSE') {
          const { metrics } = message;
          if (this.metricsCollector) {
            this.metricsCollector.updateMetrics(name, version, metrics);
          }
          return;
        }

        if (type === 'WORKER_ERROR') {
          console.error(`[PluginManager] Error message from worker ${pluginKey}:`, message.error);
        }
      });

      worker.on('error', (err) => {
        console.error(`[PluginManager] Worker error for plugin ${pluginKey}:`, err);
        if (!resolvedOrRejected) {
          resolvedOrRejected = true;
          reject(err);
        }
      });

      worker.on('exit', (code) => {
        console.log(`[PluginManager] Worker for plugin ${pluginKey} exited with code ${code}`);
        this.handleWorkerExit(name, version, code);
      });

      // Send INIT event to the worker thread
      const entryFilePath = path.join(instance.dirPath, instance.manifest.entry);
      worker.postMessage({
        type: 'INIT',
        pluginPath: entryFilePath,
        config: {},
      });
    });
  }

  /**
   * Gracefully terminates a plugin worker.
   */
  public async stopPlugin(name: string, version: string): Promise<void> {
    const instance = this.stateManager.get(name, version);
    if (!instance) return;

    this.stateManager.updateState(name, version, PluginState.STOPPED);
    if (instance.worker) {
      await instance.worker.terminate();
      this.stateManager.updateWorker(name, version, null);
    }
  }

  /**
   * Executes plugin logic inside the worker thread.
   */
  public async executePlugin(name: string, version: string, payload: any): Promise<any> {
    const instance = this.stateManager.get(name, version);
    if (!instance) {
      throw new Error(`Plugin ${name}@${version} is not loaded.`);
    }

    if (instance.state !== PluginState.RUNNING) {
      throw new Error(`Plugin ${name}@${version} is in state ${instance.state}, not RUNNING.`);
    }

    const correlationId = Math.random().toString(36).substring(2, 15) + Date.now().toString(36);
    const pluginKey = `${name}@${version}`;

    return new Promise((resolve, reject) => {
      this.activeExecutions.set(correlationId, { resolve, reject, pluginKey });
      instance.worker!.postMessage({
        type: 'EXECUTE',
        payload,
        correlationId,
      });
    });
  }

  /**
   * Automatic recovery logic: restarts worker up to 3 times on crash.
   */
  private handleWorkerExit(name: string, version: string, code: number) {
    const instance = this.stateManager.get(name, version);
    if (!instance) return;

    const pluginKey = `${name}@${version}`;

    // Cancel and reject any active executions pending in this worker
    for (const [correlationId, handler] of this.activeExecutions.entries()) {
      if (handler.pluginKey === pluginKey) {
        this.activeExecutions.delete(correlationId);
        handler.reject(new Error('Plugin execution interrupted: Worker thread exited abruptly.'));
      }
    }

    // Only restart if the exit was unexpected (i.e. not stopped or unloaded intentionally)
    if (
      instance.state === PluginState.RUNNING ||
      instance.state === PluginState.CRASHED ||
      instance.state === PluginState.RESTARTING ||
      instance.state === PluginState.LOADING
    ) {
      this.stateManager.updateState(name, version, PluginState.CRASHED);
      this.stateManager.updateWorker(name, version, null);

      const errorCount = this.stateManager.incrementError(name, version);
      if (errorCount <= 3) {
        console.log(`[RecoveryManager] Attempting to restart plugin ${pluginKey} (Attempt ${errorCount}/3)...`);
        this.stateManager.updateState(name, version, PluginState.RESTARTING);

        setTimeout(() => {
          // Verify directory still exists (wasn't deleted)
          const currentInstance = this.stateManager.get(name, version);
          if (currentInstance && currentInstance.state === PluginState.RESTARTING) {
            this.startPlugin(name, version).catch((err) => {
              console.error(`[RecoveryManager] Failed to restart plugin ${pluginKey}:`, err.message);
            });
          }
        }, 1000);
      } else {
        console.error(`[RecoveryManager] Plugin ${pluginKey} crashed 3 times. Stopping automatic recovery.`);
        this.stateManager.updateState(name, version, PluginState.STOPPED);
      }
    }
  }

  /**
   * Triggers a query for memory and CPU usage from all active running plugin workers.
   */
  public pollMetrics(): void {
    if (!this.metricsCollector) return;
    for (const instance of this.stateManager.list()) {
      if (instance.state === PluginState.RUNNING && instance.worker) {
        const correlationId = 'poll-' + Math.random().toString(36).substring(2, 10);
        instance.worker.postMessage({
          type: 'GET_METRICS',
          correlationId,
        });
      }
    }
  }

  /**
   * Starts periodic polling of memory and CPU stats from running worker threads.
   */
  private startPolling(): void {
    this.pollInterval = setInterval(() => {
      this.pollMetrics();
    }, 5000);

    if (this.pollInterval && typeof this.pollInterval.unref === 'function') {
      this.pollInterval.unref();
    }
  }

  /**
   * Cleans up background polling timers.
   */
  public stopPolling(): void {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
  }
}
