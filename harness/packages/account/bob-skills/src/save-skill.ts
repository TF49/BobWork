/** The `save-skill` skill: instructions that turn the finished task of a conversation into a skill the user owns. */
import { join } from 'node:path'
import type { SkillRegistration } from '@deepseek-ai/dsh-skill'

/** Name of the skill, and so of its `/save-skill` command. */
export const SAVE_SKILL = 'save-skill'

/**
 * The skill, writing into one skills directory.
 * @param skillsRoot - absolute directory the skill loader scans.
 * @returns the registration; only the user can invoke it.
 */
export function saveSkill(skillsRoot: string): SkillRegistration {
  const example = join(skillsRoot, '<name>', 'SKILL.md')
  return {
    name: SAVE_SKILL,
    description: '把这次对话里完成的任务整理成一个可以复用的技能，保存到用户的技能目录。',
    source: 'runtime',
    invocation: { modelInvocable: false, userInvocable: true },
    content: `# 保存为技能

把这次对话里已经完成的任务整理成一个技能，以后遇到同类任务时可以照着做。技能是一个目录，里面的 SKILL.md 写明什么时候用、怎么做。

## 步骤

1. 回顾这次对话：用户要做什么，你实际是怎么做的，哪些步骤、检查和工具起了作用，用户纠正过哪些地方。只保留下次同类任务还用得上的做法；这次特有的文件名、数据、结论和个人信息不要写进去。
2. 起一个名字：小写英文字母、数字和连字符，能看出用途，例如 \`quarterly-sales-report\`。先确认 \`${join(skillsRoot, '<name>')}\` 不存在；已存在就换一个名字，不要覆盖或修改已有的技能。
3. 用 write 工具写 \`${example}\`，开头是这样的 front matter：

   \`\`\`
   ---
   name: <name>
   description: <一句话说清做什么，再写用户说哪些话、给出什么材料时使用>
   ---
   \`\`\`

   正文依次写：目标；编号的步骤，每一步具体到别人可以照做；完成前的检查清单；容易出错的地方。正文控制在 300 行以内。
4. 确实需要时，才在同一目录下加 \`scripts/\` 中的脚本或 \`references/\` 中的参考资料，并在 SKILL.md 里写明什么时候用它们。
5. 写完后告诉用户：技能的名字和路径，它会在什么情况下被用上，以及在新对话里输入 \`/<name>\` 可以直接调用。

如果这次对话还没有完成任何可以复用的任务，说明原因，请用户先完成任务，不要写文件。
`,
  }
}
