# The Noesis folder of Claude Code

The command `noesis-mcp setup` makes this folder. It holds the rule files and the tools that the
`/noesis-` skills share. Each new setup writes them again, so a change of yours in these files is
lost at the next update.

## Your own rules for a skill

Put them in the folder `local/`. The setup never changes anything there.

1. Make a file with the name of the skill, for example `local/noesis-session-note.md`.
2. Write your rules in plain sentences, for example:

   ```markdown
   - Save session notes in ~/Noesis/sessions/.
   - Write each note in Traditional Chinese.
   ```

The skill reads this file first, and your rules come before its own rules.
