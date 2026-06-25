import path from "path";
import fs from 'fs';
import { CWD } from "../constant.ts";
import { parseFrontmatter } from "../utils/index.ts";

const SKILL_REGISTRY: Record<string, any> = {};
const SKILLS_DIR = path.resolve(CWD, 'skills');

export function loadSkill(input: { name: string }): string {
  const { name } = input;
  const skill = SKILL_REGISTRY[name];
  if (!skill) {
    return `Skill not found: ${name}`;
  }
  return skill.content;
}

export function scanSkills() {
  if (!fs.existsSync(SKILLS_DIR)) {
    return;
  }
  const entries = fs.readdirSync(SKILLS_DIR, { withFileTypes: true });
  const sortedDirs = entries.filter(entry => entry.isDirectory())
    .map(e => e.name).sort();
  
  for (const d of sortedDirs) {
    const manifest = path.join(SKILLS_DIR, d, 'SKILL.md');
    if (fs.existsSync(manifest)) {
      const raw = fs.readFileSync(manifest, 'utf-8');
      const [meta] = parseFrontmatter(raw);
      const name = meta.name || d;
      const description = meta.description || (raw.split('\n')[0] || '').replace(/^#+\s*/, '').trim();
      SKILL_REGISTRY[name] = {
        name,
        description,
        content: raw,
      };
    }
  }
}

export function listSkills(): string {
  if (Object.keys(SKILL_REGISTRY).length === 0) {
    return "(no skills found)";
  }
  return Object.values(SKILL_REGISTRY).map(s => `- **${s.name}**: ${s.description}`).join('\n')
}