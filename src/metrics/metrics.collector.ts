export interface IPluginMetrics {
  memoryUsage: {
    rss: number;
    heapTotal: number;
    heapUsed: number;
  };
  cpuUsage: {
    user: number;
    system: number;
  };
}

export class MetricsCollector {
  private metricsMap = new Map<string, IPluginMetrics>();

  /**
   * Updates the metrics stored for a specific version of a plugin.
   */
  public updateMetrics(name: string, version: string, metrics: IPluginMetrics): void {
    const key = `${name}@${version}`;
    this.metricsMap.set(key, metrics);
  }

  /**
   * Retrieves last known metrics for a plugin, returning 0 values if not yet collected.
   */
  public getMetrics(name: string, version: string): IPluginMetrics {
    const key = `${name}@${version}`;
    return (
      this.metricsMap.get(key) || {
        memoryUsage: { rss: 0, heapTotal: 0, heapUsed: 0 },
        cpuUsage: { user: 0, system: 0 },
      }
    );
  }

  /**
   * Deletes metrics for a plugin version when unloaded.
   */
  public removeMetrics(name: string, version: string): void {
    const key = `${name}@${version}`;
    this.metricsMap.delete(key);
  }
}
