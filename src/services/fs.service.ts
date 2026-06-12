import fs from 'fs/promises';
import path from 'path';

export class FilesystemService {
  /**
   * Reads a file asynchronously and returns its text content in UTF-8 format.
   */
  public static async readFile(filePath: string): Promise<string> {
    const resolvedPath = path.resolve(filePath);
    return await fs.readFile(resolvedPath, 'utf8');
  }
}
