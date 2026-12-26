<div align="center">

<!-- <img src="assets/logo.svg" alt="GSAM logo" width="160" height="160"> -->

# GSAM

**Game Server Addons Manager**

Install, update and undo CS2 and FiveM server addons from the command line.

[![License: MIT with Commons Clause](https://img.shields.io/badge/license-MIT%20%2B%20Commons%20Clause-blue)](LICENSE)
![Node 24 or newer](https://img.shields.io/badge/node-%3E%3D24-339933?logo=nodedotjs&logoColor=white)
![Works on Linux and Windows](https://img.shields.io/badge/works%20on-Linux%20%7C%20Windows-555)
![Games: CS2 and FiveM](https://img.shields.io/badge/games-CS2%20%7C%20FiveM-orange)

[Quick start](#quick-start) · [Commands](#commands) · [Safety](#safety) · [Register an addon](#register-an-addon) · [Development](#development)

</div>

```
$ gsam add matchzy
Will install:
  metamod             2.0.0.1494  (needed by counterstrikesharp)
  counterstrikesharp  1.0.381     (needed by matchzy)
  matchzy             0.9.3
Continue? (Y/n)
```

> [!WARNING]
> GSAM is new. It works on real CS2 and FiveM servers on Windows, but nobody has tried it on a real Linux server yet. Make a backup first.

## Why GSAM

- **One command.** GSAM finds the addon, everything it needs, and versions that work together.
- **Your edits stay.** An update never overwrites a config you edited. The new one is saved beside it as `.new`.
- **All or nothing.** If a change fails halfway, or the power goes out, GSAM puts every file back.
- **One step back.** `gsam rollback` undoes the last update, configs included.
- **Easy to copy.** `gsam.json` lists the exact versions, so another server can get the same setup.
- **No service behind it.** Addons come straight from their authors' GitHub releases.

## Quick start

You need [Node](https://nodejs.org) 24 or newer. GSAM isn't on npm yet, so install it from this repo:

```sh
git clone https://github.com/liorrkorenn/gsam.git
cd gsam
npm install
npm run build
npm link
```

Then run it in your server's main folder:

```sh
gsam init           # finds out which game this is
gsam search         # shows the addons you can install
gsam add matchzy    # installs one, with everything it needs
```

The main folder is the one that has `game/csgo/` for CS2, or `server.cfg` and `resources/` for FiveM. Restart the server after a change.

## Commands

| Command              | What it does                             |
| -------------------- | ---------------------------------------- |
| `gsam init`          | Set up GSAM for this server              |
| `gsam search [word]` | Find addons                              |
| `gsam add <name>`    | Install an addon and everything it needs |
| `gsam remove <name>` | Remove an addon                          |
| `gsam update [name]` | Update all addons, or just one           |
| `gsam rollback`      | Undo the last update                     |
| `gsam install`       | Install everything in `gsam.json`        |
| `gsam list`          | Show installed addons                    |
| `gsam doctor`        | Find and fix problems                    |

Every command shows what it will do and asks before it changes an addon.

### Copy a setup to another server

Copy `gsam.json` to the other server and run `gsam install` there. Both servers need the same operating system.

### Settings

GSAM works without any settings. These environment variables are optional:

| Variable        | What it's for                                                                             |
| --------------- | ----------------------------------------------------------------------------------------- |
| `GITHUB_TOKEN`  | Raises GitHub's hourly limit, if you reach it. A token without any permissions is enough. |
| `GSAM_REGISTRY` | Another addon list: a web address, or the full path of a file                             |

## What GSAM changes on your server

|               | CS2                             | FiveM                                                                      |
| ------------- | ------------------------------- | -------------------------------------------------------------------------- |
| Addons go to  | `game/csgo/`                    | `resources/[gsam]/`                                                        |
| It also edits | Metamod's line in `gameinfo.gi` | The `ensure` lines between `# gsam start` and `# gsam end` in `server.cfg` |

It keeps two things of its own in the main folder:

- **`gsam.json`**: the addons this server should have. Share it as you like.
- **`.gsam/`**: what GSAM installed here, and what `gsam rollback` needs. It can contain copies of your configs, so don't share it.

## Safety

- **Being in the addon list doesn't mean an addon's code was checked.** Only install addons you trust.
- GSAM never overwrites or deletes a file it didn't install, unless you choose to delete an addon's configs and data in `gsam remove`. The only exception is a cache file that an addon makes again itself.
- It checks each download against the hash in `gsam.json`, or the one from GitHub if there is one.
- With `sudo`, it continues as the owner of the server folder instead of root.

## Register an addon

Write a small JSON recipe and open a pull request. Your addon's code stays in your own GitHub repo. The [recipes in this repo](recipes) are good examples, and [src/data/recipe.ts](src/data/recipe.ts) describes every field.

## Development

```sh
npm install
npm test
npm run lint
npm run typecheck
```

[CONTRIBUTING.md](CONTRIBUTING.md) has the rest.

## License

GSAM is free for everyone, including hosting services and servers that earn money. Use it, change it and share it. Just don't resell it.

The full terms are in [LICENSE](LICENSE): MIT with the Commons Clause.
