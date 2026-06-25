import path from "path";
import yaml from 'js-yaml';

export function isPathInside(child: string, parent: string): boolean {
  // 规范化路径，处理 .. 和 .
  const normalizedChild = path.normalize(child);
  const normalizedParent = path.normalize(parent);

  // 在 Windows 上忽略大小写
  const childParts = normalizedChild.split(path.sep);
  const parentParts = normalizedParent.split(path.sep);

  // 如果子路径比父路径短，不可能在内部
  if (childParts.length < parentParts.length) {
    return false;
  }

  for (let i = 0; i < parentParts.length; i++) {
    if (process.platform === 'win32') {
      if (childParts[i]?.toLowerCase() !== parentParts[i]?.toLowerCase()) {
        return false;
      }
    } else {
      if (childParts[i] !== parentParts[i]) return false;
    }
  }

  return true;
}

export function parseFrontmatter(text: string): [Record<string, any>, string] {
  if (!text.startsWith('---')) {
    return [{}, text];
  }
  // 找到第一个和第二个 "---" 的位置
  const firstDash = text.indexOf('---');
  if (firstDash === -1) {
    return [{}, text];
  }

  const secondDash = text.indexOf('---', firstDash + 3);
  if (secondDash === -1) {
    return [{}, text];
  }

  const yamlContent = text.substring(firstDash + 3, secondDash).trim();
  const body = text.substring(secondDash + 3).trim();

  try {
    const meta = yaml.load(yamlContent) as Record<string, any> || {};
    return [meta, body];
  } catch (err) {
    return [{}, body];
  }
}

export function extractText(content: any): string {
  if (!Array.isArray(content)) {
    return String(content);
  }
  const textParts: string[] = [];
  for (const block of content) {
    if (block && typeof block === 'object' && 'type' in block) {
      if (block.type === 'text' && 'text' in block) {
        const text = block.text;
        if (typeof text === 'string') {
          textParts.push(text);
        }
      }
    }
  }
  return textParts.join('\n');
}