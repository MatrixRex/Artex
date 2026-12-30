---
name: artex
description: Show images to the user on an Artex board and read back the ones they picked, with the `artex` command. Use when the user asks to present, put, send or compare images "in Artex", or to continue from the images they marked final there.
---

# Artex

Artex is the user's concept-art board. The `artex` command adds images to it and reads cards back. Artex has to be open:
if the command says it isn't running, ask the user to open it.

```
artex projects                      # id, name, number of cards
artex new "Character concepts"           # prints the new project's id
artex add <project> a.png b.png     # one card each, named after the file
artex cards <project> [--final]     # card id, final or -, name, picture file
artex mcp add server.json           # add MCP servers ({"mcpServers": …}), turned off for the user to check
```

`<project>` is an id or a name. Add `--json` to any command for JSON.

## Presenting images
- Use the project the user named. If they named none, ask which one, or make one for the task.
- Name the files before adding them (`fox-01-red.png`): the file name is the card's name.
- Add them in one `add` call, so they land together.
- Adding again makes new cards; it never replaces one.

## Reading what they picked
The user picks by marking cards **final** in Artex. `artex cards <project> --final --json` lists those, with the path of
each card's current picture. Read the files from there; don't change anything inside the project folder.
