import { relative, sep } from 'node:path';

export function slashPath(file: string): string {
  return file.split(sep).join('/');
}

export function projectPath(root: string, file: string): string {
  return slashPath(relative(root, file));
}
