# Kevin's Dotfiles

Personal dotfiles repository containing configurations for development tools, window managers, terminal emulators, and various CLI utilities.

## Overview

This repository uses [Dotter](https://github.com/SuperCuber/dotter) for managing symlinked configurations across macOS.

## Quick Start

```bash
# Deploy all configurations
dotter deploy default

# Preview what would be deployed (dry run)
dotter deploy --dry-run
```

## Configuration Categories

### Development Tools

- **nvim/** - Neovim configuration with LazyVim framework
- **git/** - Git global configuration
- **lazygit/** - Git TUI configuration
- **prettier/** - Prettier formatting rules
- **mise/** - Global mise tools (Node, fnox, and npm CLIs)

### Terminal & Shell

- **zsh/** - Zsh configuration with modular setup
- **tmux/** - Tmux terminal multiplexer configuration
- **ghostty/** - Ghostty terminal configuration

### macOS System Management

- **yabai/** - Tiling window manager configuration
- **hammerspoon/** - Lua-based automation and window management
- **karabiner/** - Keyboard remapping and yabai hotkeys, written in `karabiner.edn` and compiled by Goku (run `goku` to apply)
- **raycast/** - Raycast launcher and productivity tool configuration

### CLI Utilities & Productivity

- **espanso/** - Text expansion tool configuration
- **ripgrep/** - Search tool configuration
- **mitmproxy/** - HTTP/HTTPS proxy tool keybindings

## Neovim Configuration

The Neovim setup includes 100+ carefully curated plugins organized by category. See [nvim/README.md](nvim/README.md) for complete documentation.

## Common Commands

### Dotter Management

```bash
# Deploy all configurations
dotter deploy default

# Preview what would be deployed (dry run)
dotter deploy --dry-run

# Undeploy configurations
dotter undeploy
```

### macOS Defaults

`macOS/defaults.sh` applies system preferences

```bash
~/.dotfiles/macOS/defaults.sh
```

### Automatic Package Updates

A launchd job runs `update-packages` every 4 hours to update brew (including self-updating casks), mise tools (node and npm CLIs), pipx, Rust crates, and Neovim plugins (Lazy + Mason). After deploying with dotter, load the job:

```bash
launchctl load ~/Library/LaunchAgents/com.kevin.update-packages.plist
```

Manual update: `ua` (alias) or `update-packages`

Logs: `~/.local/log/update-packages.log`

### Neovim Configuration

```bash
# Sync plugins after config changes
nvim --headless "+Lazy sync" +qa

# Check health for missing dependencies
nvim --headless "+checkhealth" +qa
```

## Development

See [AGENTS.md](AGENTS.md) for detailed guidance on working with this repository.

## License

MIT
