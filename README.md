# Note to Self Chat

Note to Self Chat turns ordinary Markdown notes into conversations with yourself. Create a chat for each topic, write messages in a message box at the bottom, and see them as chat bubbles. Everything stays in your vault, and the plugin works on desktop and mobile.

## Features

- **Chat bubbles:** Messages are grouped by day and timestamp. Search the chat list for chats or message text.
- **Pinned chats:** Pin your most important chats to the top of the chat list, and pin individual messages within a chat.
- **Photos:** Send photos with or without a caption, and use a cropped photo, emoji, or icon as a chat picture.
- **Colors:** Use your vault's accent color, a preset or theme color, or a custom color for each chat.
- **Links:** Type `[[` to search your notes and insert a link, or write other Markdown in your messages.
- **Taglines:** Add a short description of up to 100 characters to any chat.
- **Press-and-hold actions:** Press and hold a message on mobile, or right-click it on desktop, to reply, pin, edit, copy, move, or delete it.
- **Dashboard with Bases:** Show your chats on a dashboard using Obsidian's core Bases plugin.
- **Plain Markdown:** Switch any chat to the normal Markdown view at any time.
- **Reminders:** Set a reminder for a chat when the optional Reminder plugin is installed.

## Screenshots

The screenshots below use a demo vault with sample content.

### Chat list

![The desktop chat list, with pinned Me and Reading List chats at the top and different pictures for each chat.](images/chat-list.png)

*Pinned chats stay at the top of the chat list.*

### Conversation

![The Ideas chat, showing a photo, links to notes, a pinned message, and a reply.](images/chat-conversation.png)

*Write in chat bubbles, link to your notes, send photos, and reply to or pin messages.*

### Link suggestions

![The message composer replying to a message and showing link suggestions.](images/message-link-suggestions.png)

*Type `[[` in the message box to find and insert a link to another note.*

### Message actions

![The message actions menu: Reply, Pin, Edit, Copy, Move to chat, and Delete.](images/message-actions.png)

*Press and hold a message on mobile, or right-click it on desktop, to open its actions.*

### Editing messages

![The Edit message dialog.](images/edit-message.png)

*Edit a sent message without leaving the conversation.*

### Chat options

![The chat options menu, including pinning, an optional reminder, and switching to plain Markdown.](images/chat-options.png)

*Use the chat menu to pin a chat, open plain Markdown, or set a reminder with the optional Reminder plugin.*

### Chat profile and appearance

![The profile editor showing the tagline, picture choices, and all color options.](images/chat-profile.png)

*Customize each chat with a tagline, an emoji, icon, or image, and a color.*

### Circular avatar crop

![The circular crop dialog for a generated fox avatar.](images/avatar-crop.png)

*Move and zoom an image to crop it into a circular chat picture.*

### Search

![Search results across several chats, with the word weekend highlighted.](images/chat-search.png)

*Search your chats and messages; matching text is highlighted.*

### Dashboard

![The dashboard with two embedded Bases: all chats and pinned chats.](images/dashboard.png)

*Collect your chats on a dashboard with embedded Obsidian Bases.*

### Mobile

<p align="center">
<img src="images/mobile-chat-list.png" alt="The mobile chat list" width="45%">
&nbsp;
<img src="images/mobile-chat.png" alt="A chat on a smaller mobile screen" width="30%">
</p>

*Browse and write chats in Obsidian's mobile layout.*

## Installation

Requires Obsidian 1.7.2 or later.

### Community plugins

1. Open **Settings → Community plugins**. If restricted mode is on, turn it off.
2. Select **Browse** and search for **Note to Self Chat**.
3. Select **Install**, then **Enable**.

### Manual installation

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/bshagg/note-to-self-chat/releases/latest).
2. Create a folder named `note-to-self-chat` in your vault's `.obsidian/plugins/` folder. If you use a custom configuration folder, use that folder instead of `.obsidian`.
3. Copy the three files into `.obsidian/plugins/note-to-self-chat/`.
4. Reload Obsidian and enable **Note to Self Chat** under **Settings → Community plugins**.

## Usage

1. Run **Note to Self Chat: New chat** from the command palette, or open the chat list from the ribbon and select **New chat**.
2. Enter a chat name. You can also add a tagline, choose a picture, and pick a color.
3. Write a message and press **Send**. On desktop, **Enter** sends the message and **Shift + Enter** adds a new line. Use **Attach photo** to send photos.
4. Type `[[` in a message to choose a note to link to.

Chats are saved in `Note to Self/Chats`. A chat named `Me` is saved as `Note to Self/Me.md`, and the **Open Me chat** command opens it. Photos are saved in `Note to Self/Attachments`.

To edit a chat's name, tagline, picture, or color, select its name or tagline at the top of the chat, or press and hold (right-click) the chat in the chat list. To pin or unpin a chat, open the chat and choose **Pin chat** or **Unpin chat** from its more options menu.

Any Markdown note with the property `type: chat-note` opens as a chat, except notes in `Note to Self/Templates`. Use **Switch between chat and plain Markdown** to see or edit the underlying note.

### Dashboard with Bases

Bases requires Obsidian 1.9 or later. With the core **Bases** plugin enabled, create a file named `My Chats.base`:

```yaml
filters:
  and:
    - file.ext == "md"
    - note.type == "chat-note"
views:
  - type: table
    name: Chats
    order:
      - file.name
      - note.tagline
      - note.pinned
```

Then create a dashboard note:

```markdown
---
cssclasses:
  - nts-dashboard
---
# Note to Self

![[My Chats.base]]
```

The `nts-dashboard` CSS class applies the plugin's dashboard styling to embedded Bases.

## Privacy

Chats and photos are stored in your vault. The plugin does not require an account and does not collect telemetry or send your data anywhere. If a message contains a link to or an embed from an external website, Obsidian may load that external content as it does in other notes.

### Privacy and permissions

- **Vault file list:** the plugin reads the list of files in your vault (`vault.getMarkdownFiles`, `vault.getFiles`) to build the chat list, to suggest notes when you type `[[` to link a note, and to search messages across chats. It only looks at file paths and note contents inside your vault.
- **Clipboard:** "Copy message" writes the selected message text to the system clipboard. When you paste into the message box, the plugin reads the pasted content from that paste event so it can attach pasted images.
- **No network:** the plugin makes no network requests, and nothing from your vault is sent anywhere.

## Development

```sh
npm ci
npm run build
```

Use `npm run dev` to rebuild automatically when the source changes.

## License

[MIT](./LICENSE)

## Affiliation

Note to Self Chat is an independent plugin. It is not affiliated with, endorsed by, or connected to the iOS app **Note to Self: Chat Notes**. It is also not affiliated with Obsidian.

<sub>Fine print: this plugin was vibe coded.</sub>
