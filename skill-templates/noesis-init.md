---
description: "Set up Noesis on this computer, one step at a time: connect Claude Code to Noesis with a sign-in in the browser, show what is ready and what is missing, and ask what to do next: the first note, the first mark, an AI key, or stop. Safe to run again at any time. Use when the user says '/noesis-init', 'set up Noesis', 'install Noesis', 'connect Claude Code to Noesis', 'my Noesis token expired', 'update Noesis', or 'what is missing in my Noesis setup'."
---

**Your own rules.** When the file `~/.claude/noesis/local/noesis-init.md` exists, read it before you start. It holds this user's own rules for this skill, and they come before the rules below.

Lead the user from a new computer to their first round of learning with Noesis: you write a study note, the user reads it and marks what is not clear, and you improve the note.

## Arguments

$ARGUMENTS

- (none) — the normal case: https://noesisbrain.com.
- `--url <address>` — another Noesis address, for a test server or your own server.

**The address of this run.** It is the `--url` of the user. Without one, it is the field `address` of `login --check` (Part 1). When `address` is `null` too, it is https://noesisbrain.com. When the address of this run is not https://noesisbrain.com, do three things:

- Add `--url <address>` to every `login` command.
- Write it in place of https://noesisbrain.com in every command and link below.
- Name it when you ask for a restart: `/noesis-init --url <address>`.

## Rules for the whole run

- **Speak the user's language.** Use short, plain sentences. Give one step at a time, and say what the user must do in it.
- **First the connection, then the user chooses.** In Parts 1 to 3, start at the first part that is not done, and never repeat a finished one. From Part 4 on, the user says what comes next. Say in one line what is done already.
- **Keep secrets out of the chat.** Claude Code saves this conversation and sends it to Anthropic.
  - Never ask the user for a token or an API key, and never print one.
  - Never read `~/.noesis-agent/credentials.json` or `~/.claude.json`, and never run `claude mcp get noesis`: they hold secrets. `login --check` tells you all you need.
  - If the user pastes a token or a key into the chat, do not use it. Ask them to revoke it (a Noesis token in Settings, API Tokens; an AI key on the page where they created it) and to make a new one. Then continue with the step where you were.
- **Say what a command does before you run it.** If the user or a rule refuses a command, do not try another way around it. Give the user the same command for a second terminal window on this computer, and wait until they say that it is done.

## Part 1 — Check

1. Look for the tool `mcp__noesis__setup_status` (it may be a deferred tool: search for its name).
   - It answers: Noesis is connected. Go to Part 4.
   - It says that the token was refused: continue with step 2.
   - It gives any other answer, for example that the status could not be read: tell the user this answer. Ask them to try again later, and stop.
   - There is no such tool: continue with step 2.
2. Run this command. It changes nothing, and it prints JSON without any secret. The first run downloads our package, so give it up to 2 minutes.

   ```bash
   npx -y @noesis-brain/mcp-server@latest login --check
   ```

   If `npx` is not found, or `node.ok` is false: the user needs Node.js 18 or newer from https://nodejs.org. Tell them to install it and to type `/noesis-init` again. Stop here.

3. Compare the field `address` with the address of this run:
   - `address` is `https://noesis-notes.vercel.app`, the old address of Noesis. Nobody can sign in there any more. The address of this run is then https://noesisbrain.com, and the old address must go: Part 2, step A, then step C. When `claudeCode.entry` is `null`, the old address is in the variable `NOESIS_API_URL`: Part 2, step E.
   - The user gave `--url`, and `address` is another address. The entry `noesis` of Claude Code belongs to another Noesis. Say so, and ask the user what to do. They keep it: use `address` as the address of this run, and continue with step 4. They replace it: Part 2, step C. When `claudeCode.entry` is `null`, the other address is in the variable `NOESIS_API_URL`: Part 2, step E.

4. When other `mcp__noesis__` tools are in this session but `setup_status` is not, an older version of our server is running. If `token.state` is `ok` and `claudeCode.entry` is not `null`, go to Part 4 and use `status` of the JSON there. Tell the user that a restart of Claude Code brings the new version. If they installed our package with `npm install -g`, they must first run `npm install -g @noesis-brain/mcp-server@latest`.

5. Read `token` and `claudeCode.entry` in the JSON, and take the first row that fits:

| `token.state` | `token.from` | `claudeCode.entry` | Go to |
|---|---|---|---|
| `unreachable` | any | any | Stop. The Noesis at `address` does not answer: ask the user to check the network and to try again later. |
| `ok` | any | there is one | Part 3. The server is registered, but this session started before that. When the user has restarted already, ask them to type `/mcp` and to tell you what the line of `noesis` says, and help with that. |
| `ok` | any | `null` | Part 2, step B |
| `expired` | `entry` or `environment` | any | Part 2, step D |
| `revoked` or `invalid` | `environment` | any | Part 2, step E |
| `revoked` or `invalid` | `entry` | there is one | Part 2, step A, then step C |
| anything else | any | `null` | Part 2, step A, then step B |
| anything else | any | there is one | Part 2, step A. When the Noesis tools are in this session, no restart is needed: go back to Part 1. Otherwise Part 3. |

`claudeCode.hidden` names other entries with the name `noesis` that Claude Code does not use here. When it says `project`, a file `.mcp.json` of this folder also holds an entry. If Claude Code asks the user to approve that one after the restart, they can refuse it.

## Part 2 — Connect

### Step A: sign in

1. Tell the user this **before** you start the command: a page of Noesis opens in the browser. They sign in there and press **Allow**. The token then goes straight into a private file on this computer, and you never see it.
2. Start this command **in the background**, because it waits for the user for up to 5 minutes:

   ```bash
   npx -y @noesis-brain/mcp-server@latest login
   ```

3. Read its output at once, and show the user the address that it prints. The browser may not have opened.
4. Wait until the command ends. Do not start it a second time.
   - Exit code 0: signed in.
   - Exit code 2: the user pressed Deny. Ask if they want to try again.
   - Exit code 3: nobody pressed Allow in time. Offer to start it again.
   - Exit code 1: tell the user the last line of the output. At https://noesisbrain.com, ask them to check the network and to try again later. At another address that the user did not name with `--url`, that Noesis may not exist any more: when the second try fails too, offer to use https://noesisbrain.com. Do step A with it, and then step C.

When Claude Code runs on another computer than the browser (for example over SSH), the browser cannot answer. Then the user connects by hand, in a terminal on the computer of Claude Code:

1. They open https://noesisbrain.com/settings#apiTokens and create a token.
2. Below the new token, they open the section **Where do I paste this?**. It shows one command that starts with `claude mcp add` and holds the token. They copy this command, and no other one of the page.
3. They run it in that terminal. The token must not go into this chat. When the command says that `noesis` already exists, the old entry must go first: step C, and then this command again.

Then Part 3.

### Step B: register the server

Tell the user what you add: a server with the name `noesis`. Claude Code starts it with `npx -y @noesis-brain/mcp-server@latest`, and it talks to https://noesisbrain.com. The command holds no token.

macOS and Linux:

```bash
claude mcp add noesis --scope user -e NOESIS_API_URL=https://noesisbrain.com -- npx -y @noesis-brain/mcp-server@latest
```

Windows, in PowerShell (in Git Bash, put `MSYS_NO_PATHCONV=1 ` in front, so that `/c` stays `/c`):

```bash
claude mcp add noesis --scope user -e NOESIS_API_URL=https://noesisbrain.com -- cmd /c npx -y @noesis-brain/mcp-server@latest
```

Then Part 3.

### Step C: remove the old entry

The entry of Claude Code holds a token that does not work, belongs to another Noesis, or starts an old package. The new entry needs no token. `claudeCode.entry.variables` lists the names of all variables of the old entry. If there are others than `NOESIS_API_TOKEN` and `NOESIS_API_URL`, name them: the user must set them again. Ask before you remove the entry. For the scope `project`, also say that it is in the file `.mcp.json`, which other people may use too. Then run the command with the scope from `claudeCode.entry.scope`:

```bash
claude mcp remove noesis --scope <scope>
```

Then go back to Part 1, step 2. There can be a second entry, and the check names it.

### Step D: extend an expired token

The token in the user's own settings has expired. The user opens https://noesisbrain.com/settings#apiTokens and presses **Extend** beside it. The token stays the same, so no restart is needed. When they say that it is done, go back to Part 1.

### Step E: old variables of the shell

The variable `NOESIS_API_TOKEN` of the user's shell holds a token that does not work, or it has no `NOESIS_API_URL` beside it, or `NOESIS_API_URL` names another Noesis. These variables come before the saved sign-in, so they must go.

1. Do step A.
2. If `claudeCode.entry` is `null`, also do step B, but do not ask for a restart yet.
3. Ask the user to remove `NOESIS_API_TOKEN` and `NOESIS_API_URL` from the settings of their shell, for example from `~/.zshrc` or from the Windows environment variables.
4. Then Part 3. The user must open a **new** terminal window for it, because the old window still has the variables.

## Part 3 — Restart

Claude Code reads its list of servers when it starts. Tell the user to do these three steps, and end your turn:

1. Type `/exit`.
2. Run `claude --continue` in the same folder. This conversation comes back.
3. Type `/noesis-init`. Name the address too when it is not https://noesisbrain.com: `/noesis-init --url <address>`.

## Part 4 — Status

Show the answer of `setup_status` as a short list: what is ready, and what is missing. If the token has 7 days or less, tell the user to press **Extend** on https://noesisbrain.com/settings#apiTokens.

### An old package

The last line of the answer names the version of our MCP package that runs here. The package is old when this line says `update available`. It is also old when there is no such line: then it is older than 2.48.0. The field `package` of `login --check` says nothing about it, because it names the package that ran the check.

When it is old, tell the user in one sentence that a newer version is ready, with the version numbers that the answer gives. Say that the update can wait, and ask the question of the next section in the same message. Give these steps when the user wants to update:

1. The user runs `npx -y @noesis-brain/mcp-server@latest setup` in a terminal window of their own, because it can ask questions. It also brings the newest skills.
2. The user restarts Claude Code (Part 3). Claude Code then starts the newest package.
3. When `setup_status` still shows the old package after that restart, run `login --check` (Part 1, step 2). Its answer names the entry of Claude Code, which can start an old package. Do the first of these that was not done yet:
   - Ask the user whether they installed our package with `npm install -g`. If they did, they run `npm install -g @noesis-brain/mcp-server@latest` and restart Claude Code.
   - Remove the entry with Part 2, step C. The check after it leads to step B, which makes an entry with `@latest`.
   - Both are done: tell the user that the old version works too, and go on with the question.

### What next?

Now ask the user what to do next. Ask it every time, also when nothing is missing and when the account has notes already. Use the AskUserQuestion tool when you have it, with the options of this table:

| Option | Go to | Recommend it when |
|---|---|---|
| Make a note ("Make my first note" when there is none) | Part 5 | there is no first note |
| Mark a sentence and ask about it | Part 6 | there is a note, but no first mark or no first update |
| Add an AI key | Part 7 | the first round is done, and a key is `missing` or a `problem` |
| Stop here | The end | the first round is done, and no key is `missing` or a `problem` |

- Offer "Mark a sentence" only when there is a note, and "Add an AI key" only when a key is `missing` or a `problem`.
- Show the option that you recommend first, and add "(Recommended)" to it.
- A key that is `unknown` counts as ready here. Say that Noesis could not read it at this moment.
- The user can also answer in their own words, for example to update an old package.
- After Part 5, Part 6 or Part 7, come back to this question.

## Part 5 — The first note

1. Ask where the note shall come from. Something that the user must understand this week works best. Use the AskUserQuestion tool when you have it, with the options of this table. When this conversation holds only the setup of Noesis, say in the description of "This conversation" that a note about it teaches little.

| Option | Then ask for | Start this skill |
|---|---|---|
| A web page or a topic | the address, or the topic in a few words | `/noesis-create-study-note <address or topic>` |
| A YouTube video | the address | `/noesis-video-slides-note <address>` when the video explains with slides or drawings, otherwise `/noesis-video-to-note <address>` |
| A file on this computer | the path | `/noesis-create-study-note <path>`, or `/noesis-video-to-note <path>` for a video file |
| This conversation | nothing | `/noesis-session-note` |

2. Before you read a file with private content, tell the user two things: Claude Code sends its text to Anthropic, and the note is saved in Noesis.
3. Start the skill, and let it finish. It writes the note and saves it in Noesis.
4. Give the user the link of the note: `https://noesisbrain.com/notes/<id>` (`mcp__noesis__get_note` with the path gives the id). A new account can see the setup page of Noesis in place of the note. Then the user presses **Skip for now** at the end of that page, and opens the link again.

## Part 6 — The first update

1. Ask the user to do this in the browser: read the note, stop at the first sentence that is not clear, select it, and mark it with the small toolbar that appears. Then they come back here and ask about that sentence.
2. When they ask, get the newest text of that note first. If this run did not make the note, ask the user which note it is: `mcp__noesis__sync_notes(files: ["<path of the note>"])`. Answer the question here in the chat.
3. Improve the note: rewrite the sentence that was not clear. Do not only add a new paragraph. Then save it with `mcp__noesis__sync_notes(files: ["<path of the note>"])`.
4. Tell the user to look at the page of the note again. It says that the note was updated elsewhere. They press **Reload**, and then the arrows beside the number of changes at the bottom of the page, which go to the new text. The mark can now be in a list of unanchored markers at the top, because its sentence was rewritten. That is normal, and the user can delete it there.
5. Call `setup_status` again. When the first update is done, tell the user that this was one complete round: each next question makes the note better.

If the user made a mark but the status does not show it, wait a few seconds and ask once more. If the user does not want to mark anything now, go back to the question in Part 4.

## Part 7 — AI keys (optional)

First say that the user can make, mark and improve notes without an AI key, because Claude Code does this work. The keys are for the AI inside the Noesis web app. The provider of a key can charge for its use.

For each key that is `missing`, show its row and its steps below. The page behind the link has the same steps and a field for the key. A key that is a `problem` is repaired in the settings instead: https://noesisbrain.com/settings#apiKeys says what is wrong, and the user can put another key there.

| Key | It is for | Add it here |
|---|---|---|
| Claude | the Chat page, the Reading Companion and the AI buttons | https://noesisbrain.com/setup/ai#claude |
| Gemini | the same places, and also the search by meaning and Live, the voice tutor | https://noesisbrain.com/setup/ai#gemini |

**A Claude key:** open https://platform.claude.com/keys/api-keys and press **Create key**. When the page asks where the code runs, choose **Somewhere else**. Enter a name, and choose when the key expires. The expiry cannot be changed later. Under **Linked account**, choose yourself, and under **Scope**, **Default workspace**. Press **Create key**, and copy the key at once, because the page shows it only once. Then paste it on the Noesis page.

**A Gemini key:** open https://aistudio.google.com/api-keys, create a key, copy it, and paste it on the Noesis page.

- The user types a key only on the web page, never in this chat. When they say that it is saved, call `setup_status` again.
- Some Claude plans include credits for the Claude API: https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers
- Before the user speaks about private notes with a free Gemini key, they should read how Google uses the content of the free tier: https://ai.google.dev/gemini-api/docs/pricing
- `problem` means that a key is saved but cannot answer: it has no credit or no quota left, or it is not valid any more.
- The user may skip this part.

## When a step fails

When a step of this run fails and you cannot solve it, offer to tell the maker of Noesis. Do not offer it when the user pressed Deny, did not answer in time, or stopped on their own.

1. Write a short report into a new file in a temporary folder: what the user wanted to do, the command, its exit code, the last lines of its output, the operating system and the version of Node.js. Write no token, no key and no text of a note.
2. Run this command. It sends nothing. It prints the text as it would be sent, with tokens and keys removed.

```bash
npx -y @noesis-brain/mcp-server@latest report <file>
```

3. Show the user the whole printed text. Say that it goes to the maker of Noesis, who sees their name and email address. Ask whether you may send it. Use the AskUserQuestion tool when you have it.
4. Only after a yes, run this command:

```bash
npx -y @noesis-brain/mcp-server@latest report <file> --send
```

   - It ends with code 0: sent. The answer comes into their Messenger at https://noesisbrain.com, in the conversation with "Noesis".
   - It ends with another code: nothing was sent. Give the user the printed text to copy into that conversation.

When the command of step 2 ends with code 2, this computer has no saved sign-in. Do not run step 4: give the user the printed text to copy into that conversation. When the command does not run at all, give them your own text.

## The end

Say in a few lines what works now. Then name the skills for the next days, each with its moment:

- the next web page or topic: `/noesis-create-study-note <address>`
- the end of a conversation that found something out: `/noesis-session-note`
- a video that explains with slides: `/noesis-video-slides-note <address>`
- an answer that was too long or not clear: `/noesis-concise` or `/noesis-teach`
- an edit in the browser: `/noesis-sync`

The list of all skills is on https://www.npmjs.com/package/@noesis-brain/mcp-server. Tell the user the date when the token ends, and that `/noesis-init` renews it.
