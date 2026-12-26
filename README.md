<div align="center">

<img src="frontend/src/assets/causify-mark.png" alt="Causify logo" width="96">

# Causify

**A desktop workspace for writing, running and debugging code together.**

[![Release](https://img.shields.io/github/v/release/Vanshdeep001/Causify?label=release)](https://github.com/Vanshdeep001/Causify/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/Vanshdeep001/Causify/total)](https://github.com/Vanshdeep001/Causify/releases)
![Platform](https://img.shields.io/badge/platform-Windows%20x64-0078D4)

[Download](https://github.com/Vanshdeep001/Causify/releases/latest) · [Website](https://causify.vercel.app/) · [Report an issue](https://github.com/Vanshdeep001/Causify/issues)

</div>

![The Causify editor with two people in a session](docs/images/editor.png)

Causify combines a shared code editor, a whiteboard, a terminal, debugging tools and an AI assistant in one app. Your project stays in its folder on your disk. When you want to work with someone, you start a session from that folder and send them a code. The session runs on your computer, so no project files are uploaded to a Causify server.

## Contents

- [Features](#features)
- [Install](#install)
- [Start a session](#start-a-session)
- [Architecture](#architecture)
- [Development](#development)
- [Configuration](#configuration)
- [Security](#security)
- [Building and releasing](#building-and-releasing)

## Features

### Collaboration

- **Shared editing.** Several people can edit the same file, even the same line, without overwriting each other. Cursors and the file each person has open are visible to everyone.
- **Whole-project sharing.** When the owner opens a folder, every participant receives all of its source files, including people who join later.
- **Owner controls.** The owner approves join requests, sets who can edit, and can lock individual files.
- **Voice and follow mode.** Talk in a peer-to-peer voice room, or follow another person's view as they move through the code.

### Debugging

- **Run code** in JavaScript, Python, Java, C and C++, preview web pages, and start development servers.
- **Repair agent.** The agent proposes a small edit, runs the result, and tries again if it still fails, up to three attempts. You see whether the fix was verified, and nothing changes until you accept it.
- **Impact warnings.** You are told when a teammate's change breaks something in the file you have open.
- **Dependency graph.** See how files import each other and follow the path of an error.
- **Session Rewind.** Preview any earlier checkpoint, then restore the whole project to it for everyone.

### Mario, the AI assistant

- **Ask about your project.** Mario reads and searches your files to answer questions, explain code and look for bugs. Type `@` to point to a file, or `/` for commands.
- **Change files.** Describe what you want, and Mario prepares edits across the project, including creating, moving and deleting files and folders. You review all the changes together, then apply or discard them. You can also undo them after applying, as long as those files have not changed since.
- **Draw diagrams.** Mario draws your project, or any flow you describe, on the whiteboard. Shapes that stand for files are linked to them.

Mario uses your own AI key. See [Configuration](#configuration).

### Whiteboard linked to code

![A whiteboard whose shapes are linked to code](docs/images/whiteboard.png)

- **Living diagrams.** Link a shape to a file, folder, function or range of lines. If that code changes, the shape is flagged until someone confirms the drawing is still right.
- **Architecture rules.** Draw a "must not import" arrow between two linked shapes. It turns red when a file on one side directly imports a file on the other.
- **Save drawings.** Export the whole board, or one diagram, as a PNG or SVG file.

### Git, deployment and sharing

- Clone, branch, commit, push and pull, with suggested commit messages.
- Deploy front ends to Vercel and back ends to Render.
- Record the editor, or export a selection of code as an image.

## Install

Causify is available for 64-bit Windows.

1. Download `Causify-Setup-<version>.exe` from the [latest release](https://github.com/Vanshdeep001/Causify/releases/latest).
2. Run the installer. It is not code-signed, so Windows SmartScreen may ask you to confirm.
3. Open Causify. Java is included, so there is nothing else to set up.

Some features use tools from your own machine: Git for version control, Node.js for JavaScript and development servers, Python for Python, and a C/C++ compiler for C and C++.

Updates download in the background and install when you close the app.

> [!NOTE]
> Everyone in a session should use the same version. Version 1.0.6 and earlier cannot join a session hosted by 1.0.7 or later.

## Start a session

**To host**

1. Choose **New Session**, then enter your name and a password.
2. Open your project folder, if it is not open already.
3. Wait for the invitation code to be ready, then send the code and password to your team.
4. Approve each person as they ask to join.

**To join**

1. Choose **Join Session**, then enter your name, the code and the password.
2. Wait for the owner to let you in.

The owner's computer must stay on with Causify open, because the session runs there.

> [!IMPORTANT]
> Sharing a folder shares the source files inside it, including files such as `.env`. Dependency and build folders such as `node_modules` and `dist` are skipped. Move secrets out of the folder before you host.

## Architecture

```mermaid
flowchart LR
    subgraph Host["Owner's computer"]
        UI["Desktop app<br/>Electron + React"]
        API["Backend<br/>Spring Boot"]
        DB[("H2 database")]
        Disk[("Project folder")]
        UI <-->|"REST + WebSocket"| API
        API --> DB
        UI <--> Disk
    end
    Tunnel["Cloudflare Tunnel"]
    Peer["Participants"]
    Lookup["Rendezvous<br/>Cloudflare Worker"]
    API <--> Tunnel
    Tunnel <--> Peer
    UI -->|"publishes current address"| Lookup
    Peer -->|"looks up address"| Lookup
```

| Part | Role | Built with |
| --- | --- | --- |
| [`frontend/src`](frontend/src) | User interface | React 19, Vite, Monaco Editor, Zustand, React Flow |
| [`frontend/electron`](frontend/electron) | Desktop shell: files, terminals, tunnel, deployment, updates | Electron, node-pty, electron-updater |
| [`backend`](backend) | Sessions, code execution, Git and AI requests | Java 17, Spring Boot 3.2, H2 |
| [`rendezvous`](rendezvous) | Maps a session to the host's current address | Cloudflare Workers, KV |

- **Local first.** The folder on disk is the source of truth. The database holds a working copy only so that a session can hand it to participants.
- **Conflict-free editing.** Text is synchronized with [Yjs](https://github.com/yjs/yjs) over a STOMP WebSocket connection.
- **Stable invitations.** A tunnel's address changes each time it starts. The rendezvous service stores the current one, so an invitation keeps working. It never receives files, passwords or session traffic.

## Development

### Requirements

- JDK 17 or later
- Node.js 20.19 or later in the 20.x line, or 22.12 or later
- Git

Maven is included in `tools/`.

### Run from source

Clone the repository and create the backend configuration:

```powershell
git clone https://github.com/Vanshdeep001/Causify.git
cd Causify
copy backend\src\main\resources\application.yml.example backend\src\main\resources\application.yml
```

Start the backend on port 8080. `JAVA_HOME` must point to your JDK:

```powershell
cd backend
..\tools\apache-maven-3.9.6\bin\mvn.cmd spring-boot:run
```

In a second terminal, start the interface:

```powershell
cd frontend
npm install
npm run electron:dev    # desktop app
```

To work in a browser instead, use `npm run dev` and open <http://localhost:5173>. Opening folders in place, terminals, deployment and hosting over the internet need the desktop app.

### Project structure

```text
backend/
  src/main/java/com/debugsync/
    ai/            AI providers
    controller/    REST endpoints
    service/       Execution, Git, repair agent, sessions
    websocket/     Live collaboration
frontend/
  electron/        Main process and IPC handlers
  scripts/         Build, runtime download and release scripts
  src/
    components/    Interface, grouped by feature
    services/      API, WebSocket and synchronization
    store/         Application state
    utils/         Dependency, impact and whiteboard logic
rendezvous/        Address lookup service
```

[`backend/README.md`](backend/README.md) describes the backend in more detail.

## Configuration

AI features are optional and use your own API key. Add it in the app, which checks the key before saving it. You can save several keys and switch between them. In a session, each person uses their own key. Causify works with OpenAI, Google Gemini, Groq, OpenRouter, Amazon Bedrock and any OpenAI-compatible endpoint.

When you run from source, you can use environment variables instead:

| Variable | Purpose | Default |
| --- | --- | --- |
| `AI_API_KEY` | API key for the AI provider | None |
| `AI_PROVIDER` | Provider name | Detected from the key |
| `AI_MODEL` | Model to use | The provider's default |
| `AI_BASE_URL` | Address of a custom OpenAI-compatible endpoint | None |
| `CAUSIFY_DATA_DIR` | Folder for the database | `./data` |
| `CAUSIFY_NO_BACKEND` | Set to `1` to stop the desktop app starting its own backend | Not set |
| `VITE_RENDEZVOUS_URL` | Rendezvous address, set at build time | Set in `frontend/.env.production` |

## Security

- **Treat the invitation code as a secret.** Send it only to the people you are inviting, and use a password you do not use anywhere else. In the app, a guest needs both the code and the password, and waits for the owner's approval while anyone is in the session.
- **Remote requests are refused by default.** From another computer, a guest can only ask to join, check the answer and join. Everything else needs a token, which opens that one session only. AI requests, the database console and system controls are never available to other computers.
- **Passwords are hashed.** Session passwords are stored as salted PBKDF2 hashes, not as text.
- **Credentials stay on your computer.** Vercel and Render credentials are encrypted with the operating system's secure storage where it is available. AI keys are also saved unencrypted in `ai-config.json`, in the app's data folder, so that the backend can load it.
- **AI requests leave your computer.** When you use an AI feature, the relevant code and any error are sent to the provider you chose. Mario can read files across the open project, but not common secret files such as `.env` files, private keys and credential files.

> [!WARNING]
> Code that participants run executes on the owner's computer and is not sandboxed. Only admit people you trust.

Please report security problems privately to the repository owner rather than in a public issue.

## Building and releasing

The release script builds the backend, the interface and the Windows installer. Run these commands from `frontend/`.

1. Update `WHATS_NEW` in [`UpdateNotice.jsx`](frontend/src/components/common/UpdateNotice.jsx).
2. Raise the version, then download the bundled Java runtime and tunnel client:

   ```powershell
   npm version patch
   npm run fetch-cloudflared
   npm run fetch-jre
   ```

3. Build the installer into `frontend/release/` without publishing it, and test it:

   ```powershell
   npm run release:dry
   ```

4. Set `GH_TOKEN` to a GitHub token that can create releases, then publish:

   ```powershell
   npm run release
   ```

Installed copies only update to a higher version number, so the script stops if the version is not newer than the published one.
