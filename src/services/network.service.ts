export class NetworkService {
  /**
   * Performs an HTTP request on behalf of a plugin and returns parsed JSON or text data.
   */
  public static async request(url: string, options?: any): Promise<any> {
    const response = await fetch(url, options);
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      return await response.json();
    } else {
      return await response.text();
    }
  }
}
