import fs from 'fs';
import path from 'path';
import { CWD } from '../constant.ts';
import { extractText, parseFrontmatter } from '../utils/index.ts';
import type { MessageItem } from '../types.ts';
import { getllmClient } from '../instance/llmClient.ts';
import { MODEL } from '../config.ts';

// 记忆系统
const MEMORY_DIR = path.join(CWD, '.memory');
const MEMORY_TYPES = ["user", "feedback", "project", "reference"];
export const MEMORY_INDEX = path.join(MEMORY_DIR, 'MEMORY.md');
const client = getllmClient();

if (!fs.existsSync(MEMORY_DIR)) {
  fs.mkdirSync(MEMORY_DIR, { recursive: true });
}

function rebuildIndex() {
  const lines = [];
  const mdFiles = fs.readdirSync(MEMORY_DIR).filter(f => f.endsWith('.md') && f !== 'MEMORY.md').sort();
  for (const f of mdFiles) {
    const raw = fs.readFileSync(path.join(MEMORY_DIR, f), 'utf-8');
    const [meta, body] = parseFrontmatter(raw);
    const name = meta.name || path.parse(f).name;
    const desc = meta.description || body.split('\n')[0]?.slice(0, 80);
    lines.push(`- [${name}](${f}) — ${desc}`)
  }

  const content = lines.length > 0 ? lines.join('\n') + '\n' : '';
  fs.writeFileSync(MEMORY_INDEX, content, 'utf-8');
}

function writeMemoryFile(name: string, memType: string, description: string, body: string) {
  const slug = name.toLowerCase().replace(' ', '-').replace('/', '-');
  const fileName = `${slug}.md`;
  const filePath = path.join(MEMORY_DIR, fileName);
  fs.writeFileSync(filePath,
    `---\nname: ${name}\ndescription: ${description}\ntype: ${memType}\n---\n\n${body}\n`,
    'utf-8'
  );
  rebuildIndex();
  return filePath;
}

export function readMemoryIndex(): string {
  if (!fs.existsSync(MEMORY_INDEX)) return '';
  const text = fs.readFileSync(MEMORY_INDEX, 'utf-8').trim();
  return text || '';
}

function readMemoryFile(fileName: string): string | null {
  const filePath = path.join(MEMORY_DIR, fileName);
  if (!fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath, 'utf-8');
}

function listMemoryFiles(): Array<Record<string, any>> {
  const result = [];
  const mdFiles = fs.readdirSync(MEMORY_DIR).filter(f => f.endsWith('.md') && f !== 'MEMORY.md').sort();
  for (const f of mdFiles) {
    const raw = fs.readFileSync(path.join(MEMORY_DIR, f), 'utf-8');
    const [meta, body] = parseFrontmatter(raw);
    result.push({
      filename: f,
      name: meta.name || path.parse(f).name,
      description: meta.description || '',
      type: meta.type || 'user',
      body,
    })
  }
  return result;
}

async function selectRelevantMemories(messages: MessageItem[], maxItems: number = 5): Promise<string[]> {
  const files = listMemoryFiles();
  if (!files.length) return [];
  const recentTexts = [];
  const newMessages = [...messages].reverse();
  for (const msg of newMessages) {
    if (msg.role === 'user') {
      let content = msg.content;
      if (Array.isArray(content)) {
        content = content.filter(b => b.type === 'text').map(b => String(b.text || '')).join(' ');
      }
      if (typeof content === 'string') {
        recentTexts.push(content);
      }
      if (recentTexts.length >= 3) break;
    }
  }
  const recent = recentTexts.reverse().join(' ').slice(0, 2000);
  if (!recent.trim()) return [];
  
  const catalogLines: string[] = [];
  files.forEach((f, i) => {
    catalogLines.push(`${i}: ${f['name']} — ${f['description']}`)
  });
  const catalog = catalogLines.join('\n');

  const prompt = `
    Given the recent conversation and the memory catalog below, select the indices of memories that are clearly relevant. 
    Return ONLY a JSON array of integers, e.g. [0, 3]. 
    If none are relevant, return [].

    Recent conversation:\n${recent}

    Memory catalog:\n${catalog}
  `;

  try {
    const response = await client.messages.create({
      model: MODEL!,
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 200,
    });
    const text = extractText(response.content).trim();
    const match = text.match(/\[.*?\]/s);
    if (match) {
      const indices = JSON.parse(match[0]);
      const selected: string[] = [];
      for (const idx of indices) {
        if (Number.isInteger(idx) && idx >= 0 && idx < files.length) {
          selected.push(files[idx]?.filename);
          if (selected.length >= maxItems) {
            break;
          }
        }
      }
      return selected;
    }
  } catch (err) {

  }

  const keywords = recent.split(' ').filter(w => w.length > 3).map(w => w.toLowerCase());
  const selected = [];
  for (const f of files) {
    const text = `${f.name} ${f.description}`.toLowerCase();
    if (keywords.some(kw => text.includes(kw))) {
      selected.push(f.filename);
      if (selected.length >= maxItems) break;
    }
  }
  return selected;
}

export async function loadMemories(messages: MessageItem[]): Promise<string> {
  const selectedFiles = await selectRelevantMemories(messages);
  if (!selectedFiles.length) return '';

  const parts = ["<relevant_memories>"];
  for (const filename of selectedFiles) {
    const content = readMemoryFile(filename);
    if (content) {
      parts.push(content);
    }
  }
  parts.push("</relevant_memories>");
  return parts.join('\n\n');
}

export async function extractMemories(messages: MessageItem[]) {
  const dialogueParts = [];
  for (const msg of messages.slice(-10)) {
    const role = msg.role || '?';
    let content = msg.content || '';
    if (Array.isArray(content)) {
      content = content.filter(b => b.type === 'text').map(b => String(b.text || '')).join(' ');
    }
    if (typeof content === 'string' && content.trim()) {
      dialogueParts.push(`${role}: ${content}`);
    }
  }
  const dialogue = dialogueParts.join('\n');

  if (!dialogue.trim()) return;

  const existing = listMemoryFiles();
  const existingDesc = existing.length ? existing.map(m => `- ${m['name']}: ${m['description']}`).join('\n') : '(none)';

  const prompt = `
    Extract user preferences, constraints, or project facts from this dialogue.
    Return a JSON array. Each item: {name, type, description, body}.
    - name: short kebab-case identifier (e.g. 'user-preference-tabs')
    - type: one of 'user' (user preference), 'feedback' (guidance), 'project' (project fact), 'reference' (external pointer)
    - description: one-line summary for index lookup
    - body: full detail in markdown
    If nothing new or already covered by existing memories, return [].

    Existing memories:\n${existingDesc}

    Dialogue:\n${dialogue.slice(0, 4000)}
  `;

  try {
    const response = await client.messages.create({
      model: MODEL!,
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 800
    });
    const text = extractText(response.content).trim();
    const match = text.match(/\[.*\]/s);

    if (!match) return;

    const items = JSON.parse(match[0]);
    if (!items || items.length === 0) return;

    let count = 0;
    for (const mem of items) {
      const name = mem.name || `memory_${Math.floor(Date.now() / 1000)}`;
      const memType = mem.type || "user";
      const desc = mem.description || "";
      const body = mem.body || "";

      if (desc && body) {
        writeMemoryFile(name, memType, desc, body);
        count++;
      }
    }

    if (count > 0) {
      console.log(`\x1b[33m[Memory: extracted ${count} new memories]\x1b[0m`);
    }
  } catch (err) {
    console.log(err)
  }
}

const CONSOLIDATE_THRESHOLD = 10;

export async function consolidateMemories() {
  const files = listMemoryFiles();
  if (files.length < CONSOLIDATE_THRESHOLD) return;

  const catalog = files.map(f => `## ${f['filename']}\nname: ${f['name']}\ndescription: ${f['description']}\n${f['body']}`).join('\n\n');

  const prompt = `
    Consolidate the following memory files. Rules:
    1. Merge duplicates into one
    2. Remove outdated/contradicted memories
    3. Keep the total under 30 memories
    4. Preserve important user preferences above all
    Return a JSON array. Each item: {name, type, description, body}.

    ${catalog.slice(0, 16000)}
  `;

  try {
    const response = await client.messages.create({
      model: MODEL!,
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 3000
    });
    const text = extractText(response.content).trim();
    const match = text.match(/\[.*\]/s);

    if (!match) return;

    const items = JSON.parse(match[0]);
    
    fs.readdirSync(MEMORY_DIR)
      .filter(f => f.endsWith('.md') && f !== 'MEMORY.md')
      .map(f => fs.unlinkSync(f));

    for (const mem of items) {
      const name = mem.name || `memory_${Math.floor(Date.now() / 1000)}`;
      const memType = mem.type || "user";
      const desc = mem.description || "";
      const body = mem.body || "";

      if (desc && body) {
        writeMemoryFile(name, memType, desc, body);
      }
    }

    console.log(`\n\x1b[33m[Memory: consolidated ${files.length} → ${items.length} memories]\x1b[0m`);
  } catch (err) {

  }
}