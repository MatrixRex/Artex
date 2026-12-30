# Artex release notes

Before `pnpm release`, write what changed under **Next**: a few lines for the people using Artex. The release turns
Next into the new version's section, and the release page on GitHub shows exactly that text.

## Next
- MCP and custom API image models get one short prompt written by your text model from the request and the project's
  art guide, so they draw what you asked for instead of the guide.
- The Send to Blender link is gone, with its Export submenu, `Shift+B` and recipe step. 3D model cards, glb / gltf
  import and export and Make 3D model stay; saved recipes skip the removed step.

<!-- What's new or fixed, for users. This comment is left out of the release. -->

- **Help with errors**: when a call to one of your connections fails, your text model explains it and suggests fixes,
  including running a tool of that server if you allow it.
- **Bring your own AI**: Artex no longer comes tied to one provider. Set up a connection under Settings › AI providers
  (OpenAI, or any OpenAI-compatible server), test it and choose the model for text, vision, images and image editing.
  Keys are kept encrypted on your computer. Nothing is made until a connection is set up.
- **Any API or MCP server**: add your own, or start from the Anthropic, Gemini or Meshy preset. Meshy is now such a
  connection: give it your key, test it and turn it on before making 3D models again.
- **Sign-in steps with a click**: after installing, a server's sign-in runs from Artex (the window it opens stays), or
  copy the whole command with its paths.
- **Add an MCP server from a link**: paste its GitHub or instruction page under AI providers › Add from a link. Your
  Text model prepares it, you approve every command, and Artex installs and connects it. Or press Copy prompt and give
  it to a coding agent.
- **MCP tools in chat**: chat can use the tools of your MCP servers. Every tool is off until you set it to Ask or Always.
- **One-click sign-in**: under Settings › AI providers, sign in with ChatGPT, Claude Code or Antigravity (or connect
  OpenCode), or paste an API key. Artex installs the tool if you ask it to, checks the connection and gives it the jobs not yet set.
  The check calls no model; **Test responses** on a connection makes real calls, after asking.
- **Command-line tools as connections**: use the Codex, Claude Code, Antigravity or OpenCode CLI you are signed in to,
  or add any other. What a tool can't do itself (masked edits,
  transparency) is approximated and marked Approximate.
- **Composite** (select cards layered on top of each other › Composite, or /composite): makes a new picture the size of
  the bottom card, with the cards above it lit by its light and casting shadows into it. The layers are flattened into
  a new card (its first version), then edited with the agent over the area where they sit, so the rest of the
  background stays as it was. Say where the sun is in the bar if you want.
- **Transparent cards**: 3D model and image cards have no background fill any more, so a background-removed image or a
  model on a transparent background shows the cards and board behind it. The 3D view's floor grid now shows on a
  transparent background too.

## 1.3.1 (2026-11-11)

- **Image generation works again** on servers that no longer accept a forced image tool. Artex now falls back
  on its own, and uses the Images API if the model still answers in text.
- **Chat Retry**: a chat whose answer failed has a Retry button, and an empty answer is asked once more automatically.
- **Extract** now makes a new card on transparency and leaves the original picture as it is; isolate still edits it.
- Notes on GPT Image 2.6 added for when it arrives.

## 1.3.0 (2026-10-27)

- **Slides**: Make slides… (or /slides, or a make_slides step in Agent mode) turns the selected cards and their
  variations into a 16:9 ideation deck in a card. Edit the whole deck or one page with a prompt, move, duplicate or
  delete pages and set the theme in Slides view, play it in the card, and export it as one offline HTML page.
- **Re-render** (Adjust › Re-render, or the menu of several cards): draws a card again in high quality from its current
  picture and its original, checks it hasn't drifted, and retries the misses. Recipes can now redraw each card of a set
  and check-and-redo the misses themselves.
- **Better inpainting**: the model zooms into each brushed spot on its own, so small props keep their size, place and
  viewing angle, and it sees the whole picture so new objects match the scene's camera and light. Masked edits take
  reference pictures (paste a card or pick one with the paperclip). Opaque pictures no longer get see-through holes.
- **Prompt bar**: Enter runs (Shift+Enter for a new line). The text stays put whatever you select; a clicked card is
  edited, Shift-clicked cards are edited with the earlier ones as references, a box selection makes them all
  references, and ⇄ on a chip swaps a card's role. Reference and preset chips survive copy and paste.
- **Chats** read more like a chat app: plans are full-width blocks with Run plan, each answer has Copy and Insert, and
  new picture cards are smaller. Enter no longer sends mid-IME composition.
- **Pack** (Ctrl+P) packs the selection as close to square as it can.
- Cards working far out on the board show a spinner and a brighter shimmer; a card placed over a chat now hides the
  chat's thread under it; Agent mode edit steps no longer fail on a card outside the set.

## 1.2.2 (2026-10-27)

- **Archive** (the archive button in the top bar): cards you delete from the board, chats included, and pictures no card
  holds any more, in a grid by the day they were deleted. Re-insert puts one back on the board; Clear archive deletes
  them from disk for good.
- **Project memory** (the brain button in the top bar): chats now remember what earlier chats settled. When you delete
  a chat, run a plan it proposed, or leave it alone for an hour, the agent keeps what later chats would need
  (decisions, lists it made, rules, ideas you turned down) as short notes, and every new chat reads them. Ask a chat to
  remember or forget something, or edit the notes yourself.

## 1.2.1 (2026-10-27)

Not published (the release upload failed); these changes went out in 1.2.2.

## 1.2.0 (2026-10-27)

Not published (the Mac build failed); these changes went out in 1.2.2.

- **Archive** (the archive button in the top bar): cards you delete from the board, chats included, and pictures no card
  holds any more, in a grid by the day they were deleted. Re-insert puts one back on the board; Clear archive deletes
  them from disk for good.
- **Project memory** (the brain button in the top bar): chats now remember what earlier chats settled. When you delete
  a chat, run a plan it proposed, or leave it alone for an hour, the agent keeps what later chats would need
  (decisions, lists it made, rules, ideas you turned down) as short notes, and every new chat reads them. Ask a chat to
  remember or forget something, or edit the notes yourself.

